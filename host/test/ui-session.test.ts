import { writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { transcriptTail } from "../src/live/gpt-live-client.js";
import { ConversationMemoryStore } from "../src/memory/memory-store.js";
import { CapricornOrchestrator } from "../src/orchestrator.js";
import { ProxyController } from "../src/proxy/system-proxy.js";
import { HostToModEnvelopeSchema } from "../src/schema/contracts.js";

describe("Host and Studio feedback over real CET files", () => {
  const cleanup: (() => Promise<void>)[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  async function setup() {
    const sim = new HeadlessCetSimulator();
    cleanup.push(() => sim.close());
    await sim.start();
    const filename = path.join(sim.ipcDir, "host-to-mod.json");
    const bridge = new CetIpcBridge({ ipcDir: sim.ipcDir });
    cleanup.push(() => bridge.close());
    const snapshot = async () => HostToModEnvelopeSchema.parse(JSON.parse(await readFile(filename, "utf8")));
    const poll = async () => {
      expect((await sim.tick({ delta: 0.1 })).logs).toEqual([]);
      const state = await sim.evalModChunk('return require("modules/ipc").hostState');
      expect(state.ok).toBe(true);
      return state.result;
    };
    return { sim, bridge, filename, snapshot, poll };
  }

  it("keeps the last valid route while editing and never publishes proxy credentials or long addresses", async () => {
    const h = await setup();
    const proxy = new ProxyController({
      platform: "linux", env: { HTTPS_PROXY: "http://example:private@proxy.local:8080" }
    });
    cleanup.push(() => proxy.close());
    await proxy.configure("system");
    expect(proxy.summaryBadge).toBe("SYSTEM");
    for (const invalid of [
      "", "socks5://bad:7890", "http://127.0.0.1:65536", "http://proxy/path", "http://proxy?token=secret",
      "http://tester:bad%@proxy.test:7890", "http://%ff:private@proxy.test:7890"
    ]) {
      expect(await proxy.configure("custom", invalid)).toMatchObject({
        changed: false, rejected: true, resolved: { mode: "system" }
      });
    }
    const url = `http://tester:private%25@${"proxy-node.".repeat(12)}proxy.local:8080`;
    expect((await proxy.configure("custom", url)).changed).toBe(true);
    expect(proxy.snapshot.proxyUrl).toBe(url);
    await h.bridge.updateHud({ animation: "thinking" }, proxy.summaryBadge);
    expect(JSON.stringify(await h.snapshot())).not.toMatch(/private|tester|proxy\.local|secret/);
    expect(await h.poll()).toMatchObject({ proxySummary: "CUSTOM", hud: { animation: "thinking" } });
    // A player may update the mod before installing the new Host.
    await writeFile(h.filename, JSON.stringify({ ...await h.snapshot(), proxySummary: `CUSTOM ${url}` }));
    expect(await h.poll()).toMatchObject({ proxySummary: "CUSTOM" });
  });

  it("survives short read failures, expires stale speech, ignores stale actions and publishes clean shutdown", async () => {
    const h = await setup();
    h.bridge.startHeartbeat();
    await h.bridge.updateHud({ animation: "speaking", captionPrimary: "keep briefly" });
    const online = await h.snapshot();
    expect(await h.poll()).toMatchObject({ hostOnline: true, hud: { animation: "speaking" } });
    await rm(h.filename);
    expect(await h.poll()).toMatchObject({ hostOnline: true });
    const eddies = (await h.sim.getWorld()).eddies;
    await writeFile(h.filename, JSON.stringify({
      ...online, updatedAtMs: Date.now() - 8000,
      commands: [{ seq: 123, action: "add_eddies", args: { amount: 1000 } }]
    }));
    expect(await h.poll()).toMatchObject({ hostOnline: false, hud: { animation: "idle", captionPrimary: "" } });
    expect((await h.sim.getWorld()).eddies).toBe(eddies);
    await vi.waitFor(async () => expect((await h.snapshot()).updatedAtMs).toBeGreaterThan(online.updatedAtMs),
      { timeout: 4500, interval: 50 });
    expect(await h.poll()).toMatchObject({ hostOnline: true });
    await h.bridge.close();
    expect(await h.snapshot()).toMatchObject({ hostOnline: false, commands: [] });
    expect(await h.poll()).toMatchObject({ hostOnline: false, hud: { animation: "idle" } });
  });

  it("does not replay disabled or timed-out actions after the overlay resumes", async () => {
    const h = await setup();
    const before = (await h.sim.getWorld()).eddies;
    await h.sim.setNativeOption("启用摩羯神经芯片同步", false);
    await h.bridge.pollInputs();
    expect((await h.bridge.dispatchAction("add_eddies", { amount: 800 }, "")).ok).toBe(false);
    await h.sim.setNativeOption("启用摩羯神经芯片同步", true);
    const expired = new CetIpcBridge({ ipcDir: h.sim.ipcDir, commandTimeoutMs: 1 });
    cleanup.push(() => expired.close());
    expect((await expired.dispatchAction("add_eddies", { amount: 800 }, "")).ok).toBe(false);
    expect((await h.snapshot()).commands).toEqual([]);
    await h.poll();
    expect((await h.sim.getWorld()).eddies).toBe(before);
  });

  it("never publishes simulated commands or resends a failed dispatch on a later HUD update", async () => {
    const h = await setup();
    const simulated = new CetIpcBridge({ ipcDir: h.sim.ipcDir, offlineSimulate: true });
    cleanup.push(() => simulated.close());
    const before = (await h.sim.getWorld()).eddies;
    await simulated.updateHud({ animation: "idle" });
    const result = await simulated.dispatchAction("add_eddies", { amount: 125 }, "离线演示");
    expect(result.data).toEqual({ simulated: true });
    expect(result.worldFact).toContain("未发送到游戏");
    expect((await h.snapshot()).commands).toEqual([]);
    await rm(h.filename);
    // Refuse the atomic rename once, then make the destination writable again.
    await mkdir(h.filename);
    await expect(h.bridge.dispatchAction("add_eddies", { amount: 200 }, "")).rejects.toThrow();
    await rm(h.filename, { recursive: true });
    await h.bridge.updateHud({ animation: "thinking" });
    expect((await h.snapshot()).commands).toEqual([]);
    await h.poll();
    expect((await h.sim.getWorld()).eddies).toBe(before);
  });

  it("resumes above a persisted acknowledgement even after a clock rollback", async () => {
    const h = await setup();
    const ackSeq = Date.now() + 60_000;
    const before = (await h.sim.getWorld()).eddies;
    await writeFile(path.join(h.sim.ipcDir, "mod-ack.json"), JSON.stringify({ ackSeq }));
    await h.bridge.pollInputs();
    const pending = h.bridge.dispatchAction("add_eddies", { amount: 125 }, "");
    await vi.waitFor(async () => expect((await h.snapshot()).commands[0]?.seq).toBe(ackSeq + 1));
    await h.poll();
    await expect(pending).resolves.toMatchObject({ ok: true, seq: ackSeq + 1 });
    expect((await h.snapshot()).commands).toEqual([]);
    await h.poll();
    expect((await h.sim.getWorld()).eddies).toBe(before + 125);
  });

  it("rejects mismatched receipts, replays and cross-world actions and verifies the actual balance", async () => {
    const h = await setup();
    const before = (await h.sim.getWorld()).eddies;
    const pending = h.bridge.dispatchAction("add_eddies", { amount: 300 }, "");
    const envelope = await vi.waitFor(async () => {
      const current = await h.snapshot();
      expect(current.commands).toHaveLength(1);
      return current;
    });
    const cmd = envelope.commands[0]!;
    const stale = { ...cmd, ok: true, worldFact: "旧回执", data: {} };
    await writeFile(path.join(h.sim.ipcDir, "mod-ack.json"), JSON.stringify({
      ackSeq: cmd.seq - 1, results: [
        { ...stale, hostSession: crypto.randomUUID() }, { ...stale, modSession: "another" },
        { ...stale, commandId: crypto.randomUUID() }, { ...stale, action: "modify_vital" }
      ]
    }));
    await new Promise(resolve => setTimeout(resolve, 80));
    expect((await h.snapshot()).commands).toHaveLength(1);
    await h.poll();
    expect(await pending).toMatchObject({ status: "verified", ok: true, commandId: cmd.commandId });
    await writeFile(h.filename, JSON.stringify(envelope));
    await h.poll();
    expect((await h.sim.getWorld()).eddies).toBe(before + 300);
    const next = h.bridge.dispatchAction("add_eddies", { amount: 200 }, "");
    await vi.waitFor(async () => expect((await h.snapshot()).commands[0]?.seq).toBeGreaterThan(cmd.seq));
    await h.sim.patchWorld({ inGame: false });
    await h.poll();
    await h.sim.patchWorld({ inGame: true });
    await h.poll();
    expect((await next).ok).toBe(false);
    expect((await h.sim.getWorld()).eddies).toBe(before + 300);
    await h.sim.tick({ delta: 0.6 });
    await h.bridge.pollInputs();
    await h.sim.evalModChunk("Game.AddToInventory = function() return true end");
    h.sim.startAutoTick();
    expect(await h.bridge.dispatchAction("add_eddies", { amount: 50 }, "")).toMatchObject({ ok: false, status: "unknown" });
  });

  it("rereads torn telemetry once before submission without replay or crossing a world boundary", async () => {
    const h = await setup();
    const file = path.join(h.sim.ipcDir, "telemetry.json");
    const phases: string[] = [];
    const original = (await h.bridge.pollInputs()).telemetry;
    const bridge = new CetIpcBridge({
      ipcDir: h.sim.ipcDir,
      onGameCommand: (_, stage) => {
        phases.push(stage);
        // Finish a write precisely between the first read and the retry.
        if (stage === "telemetry-retry") {
          writeFileSync(file, JSON.stringify({ ...original, modSession: phases.length === 1 ? original.modSession : "another" }));
        }
      }
    });
    cleanup.push(() => bridge.close());
    await bridge.pollInputs();
    await writeFile(file, "{");
    const pending = bridge.dispatchAction("set_wanted_level", { stars: 0 }, "");
    await vi.waitFor(async () => expect((await h.snapshot()).commands).toHaveLength(1));
    await h.poll();
    await expect(pending).resolves.toMatchObject({ ok: true, status: "verified" });
    expect(phases).toEqual(["telemetry-retry", "queued", "ack-ok"]);
    await writeFile(file, "");
    expect((await bridge.dispatchAction("add_eddies", { amount: 80 }, "")).ok).toBe(false);
    expect(phases.slice(3)).toEqual(["telemetry-retry", "invalid-world"]);
    await writeFile(file, JSON.stringify({ ...original, inMenu: true }));
    expect((await bridge.dispatchAction("set_wanted_level", { stars: 0 }, "")).ok).toBe(false);
    expect(phases.slice(5)).toEqual(["invalid-world"]);
    expect((await h.snapshot()).commands).toEqual([]);
  });

  it("allows read-only legacy telemetry and requires a current world for writes", async () => {
    const h = await setup();
    await writeFile(path.join(h.sim.ipcDir, "telemetry.json"), JSON.stringify({ inGame: true, timestampMs: Date.now(), health: 33 }));
    expect((await h.bridge.pollInputs()).telemetry.health).toBe(33);
    expect((await h.bridge.dispatchAction("modify_vital", {}, "")).ok).toBe(false);
    expect((await h.snapshot()).commands).toEqual([]);
  });

  async function loopback(sim: HeadlessCetSimulator) {
    const sessions: string[] = [];
    const events: string[] = [];
    const thoughts: string[] = [];
    const commentary: string[] = [];
    const receipts: string[] = [];
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const address = wss.address();
    if (!address || typeof address === "string") throw new Error("Loopback socket not bound");
    wss.on("connection", (socket) => {
      socket.on("message", (frame) => {
        const event = JSON.parse(frame.toString()) as { type: string };
        events.push(event.type);
        if (event.type === "session.instructions.append") receipts.push(frame.toString());
        if (event.type === "session.commentary.append") commentary.push(frame.toString());
        if (event.type === "session.thinking.append") thoughts.push(frame.toString());
        if (event.type === "session.start") {
          sessions.push(frame.toString());
          socket.send(JSON.stringify({ type: "session.started" }));
        }
        if (event.type === "session.close") socket.send(JSON.stringify({ type: "session.closed" }));
      });
    });
    const orchestrator = new CapricornOrchestrator({
      soulPath: path.resolve(import.meta.dirname, "../../SOUL.md"),
      runtimeDir: sim.dataDir,
      ipcDir: sim.ipcDir,
      enableNativeAudio: false,
      openAiApiKey: "sk-loopback",
      openAiHttpBaseUrl: `http://127.0.0.1:${address.port}`,
      openAiLiveWsUrl: `ws://127.0.0.1:${address.port}`
    });
    cleanup.push(() => orchestrator.stop());
    const delta = (type: "input_transcript" | "output_transcript" | "output_audio", text: string) => {
      const socket = [...wss.clients][0];
      if (!socket) throw new Error("No active session");
      socket.send(JSON.stringify({ type: `session.${type}.delta`, delta: text }));
    };
    return { orchestrator, sessions, events, thoughts, commentary, receipts, delta, wss };
  }

  it("routes spoken local commands through the Live socket and waits for a separate confirmation", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    await live.orchestrator.start();
    expect(live.sessions[0]).toContain("绝不代替宿主确认");
    await h.sim.patchWorld(presetWorld);
    h.sim.startAutoTick();
    const delegate = async (id: string, text: string) => {
      live.delta("input_transcript", text);
      [...live.wss.clients][0]!.send(JSON.stringify({ type: "session.delegation.created", delegation: { id } }));
      await vi.waitFor(() => expect(live.receipts.at(-1)).toContain('"delegation_id":"' + id + '"'), { timeout: 4000 });
      return live.receipts.at(-1);
    };
    expect(await delegate("travel", "摩羯，开启随行导览。")).toContain("导览已开启");
    expect(await delegate("scout", "摩羯，潜入侦察！")).toContain("确认预案");
    expect((await h.sim.getWorld()).devices[0]?.active).toBe(true);
    expect(await delegate("commit", "摩羯，确认预案。")).toContain("已请求关闭摄像头");
    expect((await h.sim.getWorld()).devices.map(d => d.active)).toEqual([false, true]);
    expect(await delegate("again", "确认预案")).toContain("没有有效");
    expect(live.receipts).toHaveLength(4);
    expect(live.commentary).toEqual([]);
  });

  it("delivers a complete microphone turn once through the CET press and release controls", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const host = live.orchestrator;
    vi.spyOn(host.decisionRouter, "evaluateTurn").mockResolvedValue({
      route: "fast_action", animation: "thinking", glitchLevel: 0, memoryCategory: "none", source: "openai-decisions"
    });
    vi.spyOn(host.decisionRouter, "isolateWorldOutcome").mockImplementation(async fact => fact);
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    const silence = Buffer.alloc(960).toString("base64");
    await host.start();
    h.sim.startAutoTick();
    const before = (await h.sim.getWorld()).eddies;
    expect(host.pushMicrophoneAudio(silence)).toBe(false);
    await h.sim.triggerInput("capricorn_ptt_hold", true);
    await vi.waitFor(() => expect(live.events).toContain("session.input_audio.unmute"));
    expect(host.pushMicrophoneAudio(silence)).toBe(true);
    await vi.waitFor(() => expect(live.events).toContain("session.input_audio.append"));
    live.delta("input_transcript", "帮我加");
    live.delta("output_audio", silence);
    const delegate = (id: string) => [...live.wss.clients][0]!.send(JSON.stringify({
      type: "session.delegation.created", delegation: { id, target: "client" }
    }));
    delegate("early");
    await vi.waitFor(() => expect(live.thoughts.at(-1)).toContain("early"));
    expect(dispatch).not.toHaveBeenCalled();
    await h.sim.triggerInput("capricorn_ptt_hold", false);
    await vi.waitFor(() => expect(host.bridge.settings.pttPressed).toBe(false));
    expect(host.pushMicrophoneAudio(silence)).toBe(false);
    live.delta("input_transcript", "七三幺欧金");
    delegate("second");
    await vi.waitFor(() => expect(live.receipts.at(-1)).toContain("七百三十一"), { timeout: 4000 });
    expect(live.receipts.at(-1)).not.toContain("731");
    expect(dispatch).toHaveBeenCalledOnce();
    expect((await h.sim.getWorld()).eddies).toBe(before + 731);
  }, 10000);

  it("discards an expired press, even if CET refreshes it before the player releases the button", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const host = live.orchestrator;
    const handle = vi.spyOn(host, "handleUserUtterance").mockResolvedValue("");
    const press = async (pttPressed: boolean, age = 0) => {
      const settings = { ...host.bridge.settings, pttPressed, pickupMode: "ptt", updatedAtMs: Date.now() - age };
      await writeFile(path.join(h.sim.ipcDir, "mod-settings.json"), JSON.stringify(settings));
      await vi.waitFor(() => expect(host.bridge.settings.updatedAtMs).toBe(settings.updatedAtMs));
      await host.tick();
    };
    const delegate = async (id: string, text: string) => {
      live.delta("input_transcript", text);
      [...live.wss.clients][0]!.send(JSON.stringify({ type: "session.delegation.created", delegation: { id } }));
      await vi.waitFor(() => expect(live.thoughts.at(-1)).toContain(id));
    };
    await host.start();
    await press(true);
    expect(host.pushMicrophoneAudio("AA==")).toBe(true);
    await delegate("early", "帮我加");
    await press(true, 3000);
    expect(host.pushMicrophoneAudio("AA==")).toBe(false);
    await delegate("after-expiry", "五千欧金");
    await press(true);
    expect(host.pushMicrophoneAudio("AA==")).toBe(false);
    await press(false);
    await delegate("after-release", "算了");
    expect(handle).not.toHaveBeenCalled();
    await press(true);
    expect(host.pushMicrophoneAudio("AA==")).toBe(true);
    await delegate("fresh", "查一下余额");
    await press(false);
    await vi.waitFor(() => expect(handle).toHaveBeenCalledWith("查一下余额", "fresh"), { timeout: 3000 });
    expect(handle).toHaveBeenCalledOnce();
  }, 10000);

  it("restores special HUD effects for the receipt after a long action outlives its initial animation", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const host = live.orchestrator;
    await host.start();
    vi.spyOn(host.decisionRouter, "evaluateTurn").mockResolvedValue({
      route: "pi_agent", animation: "blackwall_breach", glitchLevel: 2.6, memoryCategory: "none", source: "openai-decisions"
    });
    vi.spyOn(host.decisionRouter, "isolateWorldOutcome").mockImplementation(async fact => fact);
    vi.spyOn(host.piAgent, "executePlayerIntent").mockImplementation(async () => {
      expect(host.bridge.currentHud.animation).toBe("blackwall_breach");
      const future = Date.now() + 5500;
      vi.spyOn(Date, "now").mockReturnValue(future);
      await host.tick();
      await vi.waitFor(() => expect(host.bridge.currentHud.animation).toBe("idle"));
      return { ok: true, worldFact: "黑墙脉冲已释放。" };
    });
    await host.handleUserUtterance("开黑墙清掉敌人，别伤平民", "long");
    live.delta("output_transcript", "黑墙脉冲已释放。");
    await vi.waitFor(() => expect(host.bridge.currentHud).toMatchObject({
      speaker: "capri", animation: "blackwall_breach", glitchLevel: 2.6, captionPrimary: "黑墙脉冲已释放。"
    }));
    const pause = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1300);
    await host.tick();
    live.delta("output_transcript", "平民安全。");
    await vi.waitFor(() => expect(host.bridge.currentHud).toMatchObject({
      animation: "blackwall_breach", captionPrimary: "黑墙脉冲已释放。平民安全。"
    }));
    pause.mockReturnValue(Date.now() + 2400);
    await host.tick();
    expect(host.bridge.currentHud.animation).toBe("idle");
  });

  it("recovers an unexpected close and ignores redelivered delegation IDs", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const handler = vi.spyOn(live.orchestrator, "handleUserUtterance").mockResolvedValue("");
    await live.orchestrator.start();
    for (let i = 0; i < (process.env.CAPRICORN_PTT_STRESS ? 20 : 1); i++) {
      const socket = [...live.wss.clients][0]!;
      live.delta("input_transcript", "加300欧金");
      socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { id: "same" } }));
      await vi.waitFor(() => expect(live.events.at(-1)).toBe("session.thinking.append"));
      socket.terminate();
      await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.statusBadge).toBe("RELIC LINK GLITCH"));
      await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.statusBadge).toBe("CAPRI // LIVE SYNC"), { timeout: 2000 });
      expect(live.wss.clients.size).toBe(1);
    }
    live.delta("input_transcript", "加300欧金");
    [...live.wss.clients][0]!.send(JSON.stringify({ type: "session.delegation.created", delegation: { id: "same" } }));
    await vi.waitFor(() => expect(live.events.at(-1)).toBe("session.thinking.append"));
    expect(handler).toHaveBeenCalledOnce();
  }, 30000);

  if (process.env.CAPRICORN_PTT_STRESS) {
    it("measures PTT while Studio waits on delayed decisions", async () => {
      const h = await setup();
      const live = await loopback(h.sim);
      await live.orchestrator.start();
      await h.sim.setOverlay(true);
      const waitForEvent = async (event: string, from: number) => {
        const end = performance.now() + 1000;
        while (!live.events.includes(event, from) && performance.now() < end) {
          await new Promise(resolve => setTimeout(resolve, 2));
        }
        expect(live.events.slice(from)).toContain(event);
      };
      for (const delay of [0, 800, 2500]) {
        const times: number[] = [];
        vi.spyOn(live.orchestrator.decisionRouter, "evaluateTurn").mockImplementation(async () => {
          await new Promise(resolve => setTimeout(resolve, delay));
          return { route: "chat_only", animation: "playful", glitchLevel: 0, memoryCategory: "none", source: "local-fallback" };
        });
        for (let i = 0; i < 100; i++) {
          if (i % 10 === 0) {
            await h.sim.tick({ delta: 0.1, ui: { tab: "chat", input: { textPrompt: "通信检查", send: true } } });
            void live.orchestrator.tick();
          }
          const from = live.events.length;
          const start = performance.now();
          await h.sim.triggerInput("capricorn_ptt_hold", true);
          await waitForEvent("session.input_audio.unmute", from);
          times.push(performance.now() - start);
          const release = live.events.length;
          await h.sim.triggerInput("capricorn_ptt_hold", false);
          await waitForEvent("session.input_audio.mute", release);
        }
        const p95 = times.sort((a, b) => a - b)[94]!;
        console.log({ delay, p95 });
        expect(p95).toBeLessThanOrEqual(100);
        await live.orchestrator.tick();
      }
    }, 60000);
  }

  it("scopes temporary loadout advice, actual Live context and deletion to the chosen profile", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const host = live.orchestrator;
    await host.start();
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    vi.spyOn(host.decisionRouter, "evaluateTurn").mockResolvedValue({
      route: "chat_only", animation: "playful", glitchLevel: 0, memoryCategory: "none", source: "local-fallback"
    });
    const say = (text: string) => host.handleUserUtterance(text, null);
    const context = async (query = "聊聊配装") => {
      const n = live.thoughts.length;
      await say(query);
      await vi.waitFor(() => expect(live.thoughts.length).toBeGreaterThan(n));
      return live.thoughts.at(-1)!;
    };
    await host.memoryStore.record({ category: "episode", summary: "来生酒吧的私人约定" });
    expect(await say("我偏爱刀")).toContain("长期偏爱刀");
    expect(await say("推荐配装")).toContain("武士刀");
    expect(await context()).toContain("长期偏爱刀");
    expect(await context("聊聊天气")).not.toMatch(/私人约定|偏爱刀/);
    expect(await say("今天改用枪")).toContain("本次用枪");
    expect(await say("推荐配装")).toContain("带枪");
    expect(await context()).toContain("本次用枪");
    expect(live.thoughts.at(-1)).not.toContain("偏爱刀");
    const disk = new ConversationMemoryStore(path.join(h.sim.dataDir, "memories.json"));
    expect((await disk.managePreference("查看配装偏好"))?.reply).toContain("偏爱刀");
    expect(await say("恢复原偏好")).toContain("偏爱刀");
    expect(await context()).toContain("长期偏爱刀");
    expect(await say("切换档案 B")).toContain("没有配装偏好");
    expect(await context("来生酒吧")).not.toContain("私人约定");
    await say("记住我偏爱枪");
    expect(await context()).not.toContain("偏爱刀");
    expect(await say("切换档案 A")).toContain("偏爱刀");
    expect(await context("来生酒吧")).toContain("私人约定");
    await say("配装偏好改为枪");
    expect(await say("推荐武器")).toContain("带枪");
    await say("删除配装偏好");
    expect(await say("推荐配装")).toContain("没有配装偏好");
    expect(await context()).not.toMatch(/偏爱[枪刀]|本次用/);
    expect(live.sessions.at(-1)).not.toMatch(/偏爱[枪刀]|私人约定/);
    expect(await say("切换档案 B")).toContain("偏爱枪");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("guides only after opt-in, sends one fact and persists local mutes without dispatching game actions", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    const host = live.orchestrator;
    await host.start();
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    const say = (message: string) => host.handleUserUtterance(message, null);
    expect(host.memoryStore.guide.enabled).toBe(false);
    expect(await say("这儿以后别说")).toContain("未变");
    expect(await say("开启随行导览")).toContain("已开启");
    const start = Date.now() + 10_000;
    const clock = vi.spyOn(Date, "now");
    for (let i = 0; i <= 8; i++) {
      const timestampMs = start + i * 1000;
      clock.mockReturnValue(timestampMs);
      await writeFile(path.join(h.sim.ipcDir, "telemetry.json"), JSON.stringify({
        inGame: true, modSession: "landmark-test", timestampMs, position: { x: -1425.2, y: 1034.6, z: 16.9 }
      }));
      await host.tick();
    }
    expect(host.bridge.currentHud.captionPrimary).toContain("常在这儿碰头");
    await vi.waitFor(() => expect(live.commentary.filter(line => line.includes("常在这儿碰头"))).toHaveLength(1));
    expect(await say("这儿以后别说")).toContain("不在这儿");
    clock.mockRestore();
    const disk = new ConversationMemoryStore(path.join(h.sim.dataDir, "memories.json"));
    await disk.load();
    expect(disk.guide).toEqual({ enabled: true, muted: ["landmark.afterlife"] });
    await disk.managePreference("切换档案 B");
    expect(disk.guide).toEqual({ enabled: false, muted: [] });
    expect(dispatch).not.toHaveBeenCalled();
    expect((await h.snapshot()).commands).toEqual([]);
  });

  it("clears memory before the first Live handshake and refreshes an open session on wipe", async () => {
    const h = await setup();
    const store = new ConversationMemoryStore(path.join(h.sim.dataDir, "memories.json"));
    await store.record({ category: "preference", summary: "private-before-start" });
    const { orchestrator, sessions } = await loopback(h.sim);
    const settings = path.join(h.sim.ipcDir, "mod-settings.json");
    await writeFile(settings, JSON.stringify({ clearMemoryNonce: 1 }));
    await orchestrator.start();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toContain("private-before-start");
    await orchestrator.memoryStore.record({ category: "episode", summary: "private-while-running" });
    await writeFile(settings, JSON.stringify({ clearMemoryNonce: 2 }));
    await vi.waitFor(async () => {
      await orchestrator.tick();
      expect(sessions).toHaveLength(2);
      expect((await h.snapshot()).studio).toMatchObject({ live: "ready", clearMemoryAck: 2 });
    }, { timeout: 3000 });
    expect(sessions[1]).not.toContain("private-while-running");
    expect(orchestrator.memoryStore.count).toBe(0);
  });

  it("keeps whole graphemes at the start of truncated transcript tails", () => {
    const tail = "a".repeat(219);
    for (const grapheme of ["😀", "e\u0301", "👩‍🚀", "🇨🇳"]) {
      expect(transcriptTail(grapheme + tail, 220)).toBe(tail);
      expect(transcriptTail("超出" + grapheme + tail, grapheme.length + 219)).toBe(grapheme + tail);
    }
  });

  async function localStudio() {
    const h = await setup();
    const orchestrator = new CapricornOrchestrator({
      soulPath: path.resolve(import.meta.dirname, "../../SOUL.md"),
      runtimeDir: h.sim.dataDir, ipcDir: h.sim.ipcDir, enableNativeAudio: false
    });
    cleanup.push(() => orchestrator.stop());
    await orchestrator.start();
    await h.sim.setOverlay(true);
    h.sim.startAutoTick();
    const submit = async (textPrompt: string) => {
      const previous = (await h.snapshot()).studio.textPromptAck;
      await h.sim.tick({ delta: 0.1, ui: { tab: "chat", input: { textPrompt, send: true } } });
      await vi.waitFor(async () => {
        await orchestrator.tick();
        expect((await h.snapshot()).studio.textPromptAck).toBeGreaterThan(previous);
      });
      await h.poll();
    };
    const draft = async () => (await h.sim.evalModChunk('return require("modules/settings_ui").draftPrompt')).result;
    return { ...h, orchestrator, submit, draft };
  }

  const camera = {
    entityId: 8201, name: "安防", kind: "SurveillanceCamera", active: true, jammed: false,
    position: { x: 1, y: 2, z: 3 }
  };
  const guard = {
    entityId: 8101, name: "守卫", archetype: "Guard", isHostile: true, isDead: false, healthPercent: 100,
    maxHealth: 100, position: { x: 2, y: 1, z: 0 }, forward: { x: 0, y: 1, z: 0 }, statusEffects: []
  };
  const presetWorld = {
    position: { x: 0, y: 0, z: 0 },
    npcs: [guard, { ...guard, entityId: 8102, isHostile: false, position: { x: 22, y: 0, z: 0 } }],
    devices: [camera, { ...camera, entityId: 8202, kind: "SecurityTurret" }]
  };

  it("previews a fixed plan in the HUD, consumes consent once and affects just the approved targets", async () => {
    const h = await localStudio();
    await h.sim.patchWorld(presetWorld);
    await h.submit("潜入侦察");
    expect((await h.snapshot()).hud.captionPrimary).toContain("关闭摄像头 ×1");
    expect((await h.sim.getWorld()).devices[0]?.active).toBe(true);
    await h.submit("确认预案");
    expect((await h.sim.getWorld()).devices.map(d => d.active)).toEqual([false, true]);
    const say = (text: string) => h.orchestrator.handleUserUtterance(text, "voice");
    expect(await say("确认预案")).toContain("没有有效预案");
    expect(await say("非致命脱身")).toContain("干扰敌人武器 ×1");
    expect(await say("确认预案")).toContain("已请求");
    const world = await h.sim.getWorld();
    expect(world.npcs[0]?.statusEffects).toEqual(["BaseStatusEffect.Blind", "BaseStatusEffect.WeaponMalfunction"]);
    expect(world.npcs[0]?.isDead).toBe(false);
    expect(world.npcs[1]?.statusEffects).toEqual([]);
  });

  it("rejects cancellation, changed identities, civilians, expiry and disabled protocols before mutation", async () => {
    const h = await localStudio();
    await h.sim.patchWorld(presetWorld);
    const say = (text: string) => h.orchestrator.handleUserUtterance(text, null);
    const plan = async () => expect(await say("潜入侦察")).toContain("确认预案");
    await plan();
    await say("取消预案");
    expect(await say("确认预案")).toContain("没有有效");
    await plan();
    await h.sim.patchWorld({ devices: [{ ...camera, entityId: 9000 }] });
    expect(await say("确认预案")).toContain("目标已变");
    await plan();
    await h.sim.patchWorld({ npcs: [guard, { ...guard, entityId: 8103, isHostile: false }] });
    expect(await say("确认预案")).toContain("非敌对");
    expect(await say("非致命脱身")).toContain("非敌对");
    await h.sim.patchWorld({ npcs: [guard] });
    await plan();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    expect(await say("确认预案")).toContain("没有有效");
    clock.mockRestore();
    await plan();
    await h.sim.evalModChunk('require("modules/config").values.enableLuaCodeMode = false');
    expect(await say("确认预案")).toMatch(/关闭|无效|没有有效/);
    const world = await h.sim.getWorld();
    expect(world.devices[0]?.active).toBe(true);
    expect(world.npcs[0]?.statusEffects).toEqual([]);
  });

  it("reports an unavailable delegation or a closed protocol locally with no dispatch", async () => {
    const h = await localStudio();
    const host = h.orchestrator;
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    expect(await host.handleUserUtterance("早上好", "offline")).toContain("对话链路未接通");
    await h.sim.evalModChunk('local cfg = require("modules/config") cfg.values.allowBlackwall = false cfg.syncToIpc()');
    await host.tick();
    expect(host.bridge.settings.allowBlackwall).toBe(false);
    expect(await host.handleUserUtterance("黑墙协议现在能用吗？", "locked")).toContain("已锁闭");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("retains a local-only chat draft when no Live session can accept it", async () => {
    const h = await localStudio();
    await h.submit("记住我喜欢雨夜");
    expect((await h.snapshot()).studio.textPromptResult).toBe("unavailable");
    expect(await h.draft()).toBe("记住我喜欢雨夜");
    expect(h.orchestrator.memoryStore.count).toBe(0);
    expect(h.orchestrator.bridge.currentHud.captionSecondary).toBe("");
    expect((await h.bridge.pollSettings()).textPrompt).toBe("");
    await h.sim.setNativeOption("启用摩羯神经芯片同步", false);
    await h.orchestrator.tick();
    expect(h.orchestrator.bridge.currentHud).toMatchObject({ animation: "idle", captionSecondary: "" });
  });

  it("retains rejected actions and never presents a missing game service or thrown error as a success", async () => {
    const h = await localStudio();
    await h.submit("召唤石中剑车");
    expect((await h.snapshot()).studio.textPromptResult).toBe("accepted");
    expect((await h.sim.getWorld()).spawnedVehicle).not.toBe("");
    expect(await h.draft()).toBe("");
    const world = await h.sim.getWorld();
    const fault = await h.sim.evalModChunk(`
      Game.GetVehicleSystem = function() return nil end
      Game.AddToInventory = function(id)
        if id == "Items.money" then return false end
        error("internal detail must not reach the UI")
      end
    `);
    expect(fault.ok).toBe(true);
    for (const request of ["给我厄瑞玻斯", "给点钱", "叫车"]) {
      await h.submit(request);
      const state = await h.snapshot();
      expect(state.studio.textPromptResult).toBe("failed");
      expect(state.hud.captionPrimary).toContain("未确认");
      expect(JSON.stringify(state)).not.toContain("internal detail");
      expect(await h.draft()).toBe(request);
    }
    expect((await h.sim.getWorld()).inventory).toEqual(world.inventory);
    expect((await h.sim.getWorld()).eddies).toEqual(world.eddies);
  });

  it("leaves the game unchanged for Blackwall questions and negatives while accepting an explicit pulse", async () => {
    const h = await localStudio();
    await h.sim.patchWorld({
      position: { x: 0, y: 0, z: 0 }, blackwallPulseCount: 0,
      npcs: [{
        entityId: 7152, name: "守卫", archetype: "Agent", isHostile: true, isDead: false,
        healthPercent: 100, maxHealth: 100, position: { x: 3, y: 1, z: 0 },
        forward: { x: 1, y: 0, z: 0 }, statusEffects: []
      }]
    });
    const dispatch = vi.spyOn(h.orchestrator.bridge, "dispatchAction");
    for (const query of ["黑墙是什么？", "别释放黑墙脉冲", "What is Blackwall Pulse?", "Don't trigger Blackwall"]) {
      await h.submit(query);
      expect((await h.snapshot()).studio.textPromptResult).toBe("unavailable");
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect((await h.sim.getWorld()).blackwallPulseCount).toBe(0);
    await h.submit("释放黑墙脉冲");
    expect(dispatch).toHaveBeenCalledOnce();
    expect((await h.sim.getWorld()).blackwallPulseCount).toBe(1);
    expect((await h.snapshot()).studio.textPromptResult).toBe("accepted");
  });

  it("isolates consecutive Studio replies and lets a fresh input supersede the old speaker and timer", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    vi.spyOn(live.orchestrator.decisionRouter, "evaluateTurn").mockResolvedValue({
      route: "chat_only", animation: "blackwall_breach", glitchLevel: 2.8,
      memoryCategory: "none", source: "local-fallback"
    });
    await live.orchestrator.start();
    await h.sim.setOverlay(true);
    const submit = async (textPrompt: string) => {
      await h.sim.tick({ delta: 0.1, ui: { tab: "chat", input: { textPrompt, enter: true } } });
      await vi.waitFor(async () => {
        await live.orchestrator.tick();
        const state = await h.snapshot();
        expect(state.studio.textPromptResult).toBe("accepted");
        expect(state.hud).toMatchObject({ captionPrimary: "", captionSecondary: textPrompt });
      });
      await h.poll();
    };
    await submit("第一轮");
    live.delta("output_transcript", "之前的回复");
    await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.captionPrimary).toBe("之前的回复"));
    await submit("下一轮");
    live.delta("output_audio", Buffer.alloc(480, 36).toString("base64"));
    live.delta("output_transcript", "一段");
    live.delta("output_transcript", "新回复");
    await vi.waitFor(async () => expect((await h.snapshot()).hud).toMatchObject({
      captionPrimary: "一段新回复", captionSecondary: "下一轮", speaker: "capri",
      animation: "blackwall_breach", glitchLevel: 2.8
    }));
    expect(live.orchestrator.bridge.currentHud.audioLevel).toBeGreaterThan(0);
    live.delta("input_transcript", "等一下");
    await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.animation).toBe("listening"));
    const now = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(now + 1100);
    await live.orchestrator.tick();
    expect(live.orchestrator.bridge.currentHud).toMatchObject({
      captionPrimary: "", captionSecondary: "等一下", animation: "listening", audioLevel: 0, glitchLevel: 0
    });
    live.delta("output_transcript", "好的");
    await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.captionPrimary).toBe("好的"));
    time.mockReturnValue(now + 2200);
    await live.orchestrator.tick();
    expect(live.orchestrator.bridge.currentHud).toMatchObject({
      animation: "idle", speaker: "none", captionPrimary: "好的"
    });
    live.delta("input_transcript", "继续");
    await vi.waitFor(() => expect(live.orchestrator.bridge.currentHud.captionSecondary).toBe("继续"));
    time.mockReturnValue(now + 11_000);
    await live.orchestrator.tick();
    expect(live.orchestrator.bridge.currentHud).toMatchObject({
      animation: "idle", captionPrimary: "", captionSecondary: ""
    });
  });

  it("mutes on PTT release even while the Studio command is waiting on a decision", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    let resume = () => {};
    const pending = new Promise<void>((resolve) => { resume = resolve; });
    const decision = vi.spyOn(live.orchestrator.decisionRouter, "evaluateTurn").mockImplementation(async () => {
      await pending;
      return { route: "chat_only", animation: "playful", glitchLevel: 0, memoryCategory: "none", source: "local-fallback" };
    });
    await live.orchestrator.start();
    await h.sim.setOverlay(true);
    await h.sim.triggerInput("capricorn_ptt_hold", true);
    await h.sim.tick({ delta: 0.1, ui: { tab: "chat", input: { textPrompt: "慢一点", send: true } } });
    const submitting = live.orchestrator.tick();
    try {
      await vi.waitFor(() => expect(decision).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(live.events.at(-1)).toBe("session.input_audio.unmute"));
      await h.sim.triggerInput("capricorn_ptt_hold", false);
      await vi.waitFor(() => expect(live.events.at(-1)).toBe("session.input_audio.mute"));
      expect((await h.snapshot()).studio.textPromptAck).toBe(0);
    } finally {
      resume();
      await submitting;
    }
  });

  it("prioritizes critical health over a simultaneous vehicle entry, then clears alerts with chatter off", async () => {
    const h = await setup();
    const live = await loopback(h.sim);
    await h.sim.setNativeOption("摩羯主动吐槽频率", 1);
    await live.orchestrator.start();
    const change = async (health: number, inCombat: boolean, wantedStars = 0) => {
      await h.sim.patchWorld({ health, inCombat, inVehicle: true, wantedStars });
      await h.sim.tick({ delta: 0.55 });
      await live.orchestrator.tick();
      return live.orchestrator.bridge.currentHud;
    };
    expect(await change(18, true)).toMatchObject({ animation: "swarm_eyes", glitchLevel: 2.4 });
    expect(live.orchestrator.bridge.telemetry.events.map((event) => event.kind)).toEqual([
      "combat_enter", "low_health", "vehicle_enter"
    ]);
    await h.sim.setNativeOption("允许「多眼真身」故障闪现", false);
    expect(await change(18, true)).toMatchObject({ animation: "combat_high", glitchLevel: 2.4 });
    expect(await change(95, true)).toMatchObject({ animation: "combat_high", glitchLevel: 1.3 });
    expect(await change(95, false, 2)).toMatchObject({ animation: "combat_high", glitchLevel: 1.3 });
    expect(await change(95, false)).toMatchObject({ animation: "idle", glitchLevel: 0, audioLevel: 0 });
    expect(live.events).not.toContain("session.commentary.append");
  });
});
