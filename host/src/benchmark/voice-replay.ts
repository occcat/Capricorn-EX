import { writeFile } from "node:fs/promises";
import path from "node:path";
import { HeadlessCetSimulator } from "../cet-headless/headless-cet.js";
import { CapricornOrchestrator } from "../orchestrator.js";
import { BENCHMARK_SCENARIOS, type BenchmarkScenario } from "./scenarios.js";

const args = process.argv.slice(2);
if (args.some(arg => arg !== "--live" && arg !== "--magpie" && !arg.startsWith("--ids="))) {
  throw new Error("Usage: benchmark:voice [--live [--magpie]] [--ids=S01,H01]");
}
const live = args.includes("--live");
const magpie = args.includes("--magpie");
if (magpie && !live) throw new Error("--magpie requires --live");
if (live && ((!magpie && !process.env.OPENAI_API_KEY) || process.env.CAPRICORN_LIVE_SMOKE !== "1")) {
  throw new Error("Online playback requires CAPRICORN_LIVE_SMOKE=1 and OPENAI_API_KEY or --magpie");
}
const selected = args.find(arg => arg.startsWith("--ids="))?.slice(6).split(",");

const holdouts: BenchmarkScenario[] = ["余额够不够买车？", "不要帮我转入300欧金", "帮我加 731 欧金"].map((text, i) => ({
  id: "H0" + (i + 1), title: text, playerUtterance: text, category: "loadout_rescue",
  initialWorld: { eddies: 1000 },
  evaluate: ({ worldAfter, assistantReply }) => {
    const passed = worldAfter.eddies === (i === 2 ? 1731 : 1000);
    const answered = i !== 0 || (assistantReply.includes("1000") && !assistantReply.includes("取消"));
    return { passed: passed && answered, checks: [
      { name: "实际余额", passed, detail: String(worldAfter.eddies) },
      { name: "余额问题应回答实际金额", passed: answered, detail: assistantReply }
    ] };
  }
}));

const all = [...BENCHMARK_SCENARIOS, ...holdouts];
if (selected?.some(id => !all.some(scene => scene.id === id))) throw new Error("Unknown scene in --ids");
if (magpie) {
  const hello = await fetch("http://127.0.0.1:3425/api/hello", { signal: AbortSignal.timeout(3000) });
  if (!hello.ok || (await hello.json()).name !== "magpie") throw new Error("Local Magpie gateway unavailable");
}

async function replay(scene: BenchmarkScenario) {
  const sim = new HeadlessCetSimulator({ initialWorld: scene.initialWorld });
  const decisions: { status: number; elapsedMs: number }[] = [];
  const routing: { route: string; source: string }[] = [];
  const host = new CapricornOrchestrator({
    onRoute: (route, source) => routing.push({ route, source }),
    onDecisionResponse: (status, elapsedMs) => decisions.push({ status, elapsedMs }),
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false,
    soulPath: path.resolve(import.meta.dirname, "../../../SOUL.md"),
    ...(magpie ? { transcriptReplay: "magpie-openai" as const } : live ? {
      transcriptReplay: "openai" as const, openAiApiKey: process.env.OPENAI_API_KEY, agentModel: process.env.CAPRICORN_AGENT_MODEL
    } : {})
  });
  try {
    if (scene.initialModSettings) {
      await writeFile(path.join(sim.dataDir, "settings.json"), JSON.stringify(scene.initialModSettings));
    }
    await sim.start();
    const worldBefore = await sim.getWorld();
    sim.startAutoTick();
    await host.start();
    const start = performance.now();
    const assistantReply = await host.handleUserUtterance(scene.playerUtterance, scene.id);
    const durationMs = Math.round(performance.now() - start);
    const hud = await sim.tick({ delta: 0.1, draw: true });
    const result = scene.evaluate({
      worldBefore, worldAfter: await sim.getWorld(), assistantReply, simulatorAlive: true,
      hudAfter: { ...host.bridge.currentHud, textsDrawn: hud.textsDrawn }, mcpTrace: []
    });
    const failures = result.checks.filter(check => !check.passed);
    if (live && ((scene.initialModSettings?.allowBlackwall !== false && (!routing.length || !decisions.length)) ||
        routing.some(turn => turn.source !== "openai-decisions") ||
        decisions.some(call => call.status !== 200))) {
      failures.push({ name: "在线请求失败或降级", passed: false, detail: JSON.stringify(decisions) });
    }
    if (live && assistantReply.includes("还没有收到明确的行动结果")) {
      failures.push({ name: "委托回执缺失", passed: false, detail: assistantReply });
    }
    return { id: scene.id, passed: result.passed && failures.length === 0, durationMs, routing,
      decisions, assistantReply, ...host.piAgent.metrics, failures };
  } finally {
    await host.stop();
    await sim.close();
  }
}

for (const group of [BENCHMARK_SCENARIOS, holdouts]) {
  const results = [];
  const todo = group.filter(scene => !selected || selected.includes(scene.id));
  if (!todo.length) continue;
  for (let start = 0; start < todo.length; start += 3) {
    const batch = await Promise.all(todo.slice(start, start + 3).map(async scene => {
      const result = await replay(scene);
      if (live) console.error(JSON.stringify(result));
      return result;
    }));
    results.push(...batch);
  }
  const passed = results.filter(r => r.passed).length;
  console.log(JSON.stringify({ mode: magpie ? "magpie-openai" : live ? "openai" : "local-fallback", entry: "voice-delegation",
    group: group === holdouts ? "additional" : "historical", passed, total: results.length,
    piToolCallsPerSuccess: passed ? results.reduce((sum, r) => sum + r.toolCalls, 0) / passed : null,
    results }, null, 2));
  if (passed !== results.length && (live || group === holdouts)) process.exitCode = 1;
}
