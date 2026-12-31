import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { HeadlessCetSimulator } from "../cet-headless/headless-cet.js";
import { CapricornOrchestrator } from "../orchestrator.js";
import { audioInvocation, loadFixture, magpie, prepareFixtures } from "./audio-fixtures.js";
import { PlaybackActivity, audioPacing, bytesPerMs, characterErrors, distribution, frameBytes, pcmWav, speechBounds } from "./audio-metrics.js";
import { auditReadback, spokenResultIssue, validVoiceRoute } from "./voice-scenes.js";
import type { BenchmarkScenario } from "./scenarios.js";

const setup = audioInvocation(process.argv.slice(2));
const directory = path.join(setup.dir, "audio");
const hello = await fetch(magpie + "/api/hello", { signal: AbortSignal.timeout(3000) });
if (!hello.ok || !z.object({ name: z.literal("magpie") }).safeParse(await hello.json()).success) {
  throw new Error("Local Magpie gateway unavailable");
}

if (!setup.run) {
  await prepareFixtures(directory, setup.scenes);
} else {
  const port = z.coerce.number().int().positive().max(65535).parse(process.env.CAPRICORN_MAGPIE_LIVE_PORT);
  const target = path.join(setup.dir, setup.run);
  const work = await Promise.all(setup.scenes.map(async scene => {
    const fixture = await loadFixture(directory, scene.id);
    if (fixture.info.reference !== scene.playerUtterance) throw new Error("Stale fixture " + scene.id);
    speechBounds(fixture.pcm);
    return { scene, fixture };
  }));
  await mkdir(target);
  const results = [];
  const interrupted: { id: string; reason: string; characters: number }[] = [];
  for (let index = 0; index < work.length; index += setup.concurrency) {
    const group = work.slice(index, index + setup.concurrency);
    const batch = await Promise.allSettled(group.map(async item => {
      const file = path.join(target, item.scene.id);
      const preflight: (ReturnType<typeof audioPacing> & { elapsedMs: number })[] = [];
      if (setup.paced) {
        // Check before opening a paid session. Never retry a live turn or a
        // write, even when the machine stalls halfway through the recording.
        const metadata = path.join(directory, item.scene.id + ".json");
        for (;;) {
          const start = performance.now();
          const delays = [];
          for (let step = 1; step <= 200; step++) {
            const due = start + step * 20;
            await setTimeout(Math.max(0, due - performance.now()));
            if (step % 5 === 0) await readFile(metadata);
            delays.push(Math.max(0, Math.ceil(performance.now() - due)));
          }
          const window = { ...audioPacing(delays, preflight.at(-1)), elapsedMs: Math.round(performance.now() - start) };
          preflight.push(window);
          if (window.ready) break;
          console.error(JSON.stringify({ waitingForPacing: item.scene.id, window }));
        }
      }
      const result = await evaluate(item.scene, item.fixture.pcm, port, file);
      const row = { id: item.scene.id, fixture: item.fixture.info, preflight, ...result };
      await writeFile(file + ".json", JSON.stringify(row, null, 2));
      console.error(JSON.stringify({ id: row.id, passed: row.passed, text: row.transcript,
        execution: row.executed, heard: row.spoken, latency: row.firstVoiceMs, failures: row.failures }));
      return row;
    }));
    for (const [i, outcome] of batch.entries()) {
      if (outcome.status === "fulfilled") {
        results.push(outcome.value);
        continue;
      }
      const scene = group[i]!.scene;
      const failure = { id: scene.id, reason: String(outcome.reason).slice(0, 300),
        characters: characterErrors(scene.playerUtterance, "").characters };
      interrupted.push(failure);
      console.error(JSON.stringify(failure));
      await writeFile(path.join(target, scene.id + ".error.json"), JSON.stringify(failure));
    }
  }
  const missing = interrupted.reduce((sum, r) => sum + r.characters, 0);
  const edits = results.reduce((sum, r) => sum + r.edits, missing);
  const characters = results.reduce((sum, r) => sum + r.characters, missing);
  const summary = {
    run: setup.run, concurrency: setup.concurrency, paced: setup.paced, total: work.length, interrupted: interrupted.length, edits, characters, cer: edits / characters,
    exact: results.filter(r => !r.edits).length,
    delegated: results.filter(r => r.handoffs.length > 0).length,
    policyRefusals: results.filter(r => r.routing.some(turn => turn.source === "local-policy")).length,
    exactReadbacks: results.filter(r => r.readback.exact).length,
    review: results.filter(r => !r.readback.exact).map(r => r.id),
    worldAndSpeech: results.filter(r => r.response.every(check => check.passed) && r.firstVoiceMs !== null).length,
    executed: results.filter(r => r.executed).length, passed: results.filter(r => r.passed).length,
    usageSeconds: results.reduce((sum, r) => sum + r.usage.seconds, 0),
    firstVoiceMs: distribution(results.flatMap(r => r.firstVoiceMs ?? [])),
    maxLagMs: distribution(results.map(r => r.maxLagMs)),
    gameAckMs: distribution(results.flatMap(r => r.gameAckMs ?? [])),
    receiptMs: distribution(results.flatMap(r => r.receiptMs ?? [])),
    resultVoiceMs: distribution(results.flatMap(r => r.resultVoiceMs ?? []))
  };
  await writeFile(path.join(target, "report.json"), JSON.stringify({ summary, interrupted, results }, null, 2));
  console.log(JSON.stringify(summary));
  if (summary.passed !== summary.total) process.exitCode = 1;
}

async function evaluate(scene: BenchmarkScenario, pcm: Buffer, port: number, file: string) {
  const sim = new HeadlessCetSimulator({ initialWorld: scene.initialWorld });
  const input: { at: number; text: string; cueEcho?: boolean }[] = [];
  const output: { at: number; text: string }[] = [];
  const suppressed: { at: number; text: string; pcmBytes: number }[] = [];
  const handoffs: { at: number; id: string }[] = [];
  const delegations: { at: number; text: string; id: string }[] = [];
  const receipts: typeof delegations = [];
  const commands: { action: string; stage: string; at: number }[] = [];
  const errors: string[] = [];
  const fallbacks: string[] = [];
  const playback = new PlaybackActivity();
  const voice = playback.voice;
  const frames: Buffer[] = [];
  const routing: { at: number; route: string; source: string }[] = [];
  const decisions: { status: number; elapsedMs: number }[] = [];
  const usage = { seconds: 0 };
  const origin = performance.now();
  const clock = () => Math.round(performance.now() - origin);
  const connections: number[] = [];
  const handoffPrompts: number[] = [];
  const progressCues: { id: string; at: number }[] = [];
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false,
    soulPath: path.resolve(import.meta.dirname, "../../../SOUL.md"),
    magpieAudioPort: port, liveModel: "gpt-live-1.1",
    onGameCommand: (action, stage) => commands.push({ action, stage, at: clock() }),
    onDecisionResponse: (status, elapsedMs) => decisions.push({ status, elapsedMs }),
    onRoute: (route, source) => routing.push({ at: clock(), route, source }),
    observeLive: event => {
      const at = clock();
      switch (event.type) {
        case "started": connections.push(at); break;
        case "input": input.push({ at, text: event.text, cueEcho: event.cueEcho }); break;
        case "output": output.push({ at, text: event.text }); break;
        case "suppressed": suppressed.push({ at, text: event.text, pcmBytes: event.pcmBytes }); break;
        case "progress-cue": progressCues.push({ id: event.id, at }); break;
        case "handoff-prompt": handoffPrompts.push(at); break;
        case "handoff": handoffs.push({ at, id: event.id }); break;
        case "delegate": delegations.push({ at, id: event.id, text: event.text }); break;
        case "receipt": receipts.push({ at, id: event.id, text: event.text }); break;
        case "audio":
          playback.observe(event.pcm, at);
          frames.push(event.pcm);
          break;
        case "usage": usage.seconds = event.seconds; break;
        case "fallback": fallbacks.push("Decisions " + event.failure.stage + " " + event.failure.reason); break;
        case "error": errors.push(event.text); break;
      }
    }
  });
  try {
    await writeFile(path.join(sim.dataDir, "settings.json"), JSON.stringify({
      ...scene.initialModSettings, pickupMode: "ptt", proactiveChatter: "off", voiceCloneProfile: "off"
    }));
    await sim.start();
    const worldBefore = await sim.getWorld();
    sim.startAutoTick();
    await host.start();
    if (!connections.length) throw new Error("Live handshake failed: " + errors.join(" "));
    await sim.triggerInput("capricorn_ptt_hold", true);
    const press = clock();
    while (!host.bridge.settings.pttPressed && clock() - press < 2000) await setTimeout(10);
    if (!host.bridge.settings.pttPressed) throw new Error("PTT press not observed");
    await setTimeout(30);
    const bounds = speechBounds(pcm);
    const start = clock();
    const dropped: number[] = [];
    let maxLagMs = 0;
    let speechEnd = start;
    for (let offset = 0; offset < pcm.length; offset += frameBytes) {
      const wait = start + offset / bytesPerMs - clock();
      if (wait > 0) await setTimeout(wait);
      maxLagMs = Math.max(maxLagMs, clock() - start - offset / bytesPerMs);
      if (!host.pushMicrophoneAudio(pcm.subarray(offset, offset + frameBytes).toString("base64"))) dropped.push(offset / bytesPerMs);
      if (offset < bounds.end) speechEnd = clock();
    }
    const droppedFrames = dropped.length;
    const release = clock();
    await sim.triggerInput("capricorn_ptt_hold", false);
    let hud = host.bridge.currentHud;
    const animations = new Set<string>();
    while (clock() - release < 45_000 && !errors.length) {
      await setTimeout(50);
      const now = clock();
      const lastVoice = voice.at(-1);
      const lastTranscript = output.at(-1);
      if (lastVoice && now - lastVoice < 250) hud = host.bridge.currentHud;
      animations.add(host.bridge.currentHud.animation);
      if (delegations.filter(item => item.text).length > receipts.length) continue;
      const anchor = receipts.at(-1)?.at ?? release;
      if (playback.settled(now, anchor, lastTranscript?.at ?? 0, lastTranscript?.text)) break;
      if ((!lastVoice || lastVoice < anchor) && now - anchor > 10000) break;
    }
    const tick = await sim.tick({ delta: 0.1, draw: true });
    const worldAfter = await sim.getWorld();
    const transcript = input.map(part => part.text).join("");
    const spoken = output.filter(part => part.at >= release).map(part => part.text).join("");
    const receipt = receipts.filter(item => item.text.trim()).at(-1);
    const hasReceipt = receipt !== undefined && !receipt.text.includes("还没有收到明确的行动结果");
    const gameAcks = commands.filter(item => item.stage === "ack-ok" || item.stage === "ack-failed")
      .map(item => ({ action: item.action, ok: item.stage === "ack-ok", at: item.at }));
    const firstVoice = voice.find(at => at >= release);
    const resultVoice = receipt && playback.onsets.find(at => at >= Math.max(receipt.at, release));
    const resultText = receipt ? output.filter(part => part.at >= receipt.at).map(part => part.text).join("") : "";
    const context = {
      worldBefore, worldAfter, simulatorAlive: true, mcpTrace: [],
      hudAfter: { ...hud, textsDrawn: tick.textsDrawn }
    };
    const action = scene.evaluate({ ...context, assistantReply: receipt?.text ?? "" });
    const response = scene.evaluate({ ...context, assistantReply: spoken });
    const resultIssue = receipt && spokenResultIssue(scene.id, resultText);
    const readback = auditReadback(receipt?.text ?? "", spoken);
    const failures = [
      ...errors, ...fallbacks, ...(connections.length !== 1 ? ["会话重连"] : []),
      ...(delegations.some(order => order.at < release) ? ["提前下发委托"] : []),
      // Retain every raw delta for CER. Only the exact, host-issued cue echo
      // can be ignored when checking whether the player was still speaking.
      ...(delegations.some(order => input.some(part => !part.cueEcho && part.at > order.at)) ? ["委托后仍有转写"] : []),
      ...(droppedFrames ? ["掉帧"] : []),
      ...(!transcript ? ["无转写"] : []),
      ...(delegations.length !== 1 ? ["委托数量 " + delegations.length] : []),
      ...(!hasReceipt ? ["无执行回执"] : []),
      ...(receipt && (receipts.length !== 1 || receipt.id !== delegations[0]?.id) ? ["委托与回执不匹配"] : []),
      ...(receipt && receipt.at < release ? ["提前执行"] : []),
      ...(delegations.length && !validVoiceRoute(routing, decisions, host.piAgent.metrics.toolCalls, scene.id) ? ["路由缺失或在线请求降级"] : []),
      ...(!resultVoice ? ["回执后无语音"] : []),
      ...(!spoken ? ["无输出转写"] : []),
      ...(resultIssue ? [resultIssue] : []),
      ...(readback.issue ? [readback.issue] : []),
      ...(playback.tailMs < 1200 ? ["语音可能被截断"] : []),
      ...action.checks.filter(c => !c.passed).map(c => "执行 " + c.name),
      ...response.checks.filter(c => !c.passed).map(c => "语音 " + c.name)
    ];
    const executed = delegations.length === 1 && delegations[0]!.at >= release && hasReceipt &&
      receipt.id === delegations[0]!.id && action.passed;
    await writeFile(file + ".wav", pcmWav(Buffer.concat(frames)));
    return {
      passed: executed && response.passed && failures.length === 0, executed, failures, transcript, spoken, resultText, readback,
      onsets: playback.onsets, tailMs: playback.tailMs, suppressed,
      ...characterErrors(scene.playerUtterance, transcript), input, output, voice, start, speechEnd, release,
      firstVoiceMs: firstVoice === undefined ? null : firstVoice - speechEnd,
      commands, gameAcks, gameAckMs: gameAcks.length ? gameAcks.at(-1)!.at - speechEnd : null,
      receiptMs: receipt ? receipt.at - speechEnd : null,
      resultVoiceMs: resultVoice === undefined ? null : resultVoice - speechEnd,
      usage, connections, handoffs, handoffPrompts, progressCues, delegations, receipts, decisions, routing, droppedFrames, dropped, maxLagMs, animations: [...animations],
      action: action.checks, response: response.checks, pi: host.piAgent.metrics
    };
  } finally {
    await host.stop();
    await sim.close();
  }
}
