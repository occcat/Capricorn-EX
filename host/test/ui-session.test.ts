import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { ConversationMemoryStore } from "../src/memory/memory-store.js";
import { CapricornOrchestrator } from "../src/orchestrator.js";
import { ProxyController } from "../src/proxy/system-proxy.js";
import { HostToModEnvelopeSchema } from "../src/schema/contracts.js";

describe("Host and Studio feedback over real CET files", () => {
  const cleanup: (() => Promise<void>)[] = [];
  afterEach(async () => {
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
    for (const invalid of ["", "socks5://bad:7890", "http://127.0.0.1:65536", "http://proxy/path", "http://proxy?token=secret"]) {
      expect(await proxy.configure("custom", invalid)).toMatchObject({
        changed: false, rejected: true, resolved: { mode: "system" }
      });
    }
    const url = `http://tester:private@${"proxy-node.".repeat(12)}proxy.local:8080`;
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

  it("clears memory before the first Live handshake and refreshes an open session on wipe", async () => {
    const h = await setup();
    const store = new ConversationMemoryStore(path.join(h.sim.dataDir, "memories.json"));
    await store.record({ category: "preference", summary: "private-before-start" });
    const sessions: string[] = [];
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const address = wss.address();
    if (!address || typeof address === "string") throw new Error("Loopback socket not bound");
    wss.on("connection", (socket) => {
      socket.on("message", (frame) => {
        const event = JSON.parse(frame.toString()) as { type: string };
        if (event.type === "session.start") {
          sessions.push(frame.toString());
          socket.send(JSON.stringify({ type: "session.started" }));
        }
        if (event.type === "session.close") socket.send(JSON.stringify({ type: "session.closed" }));
      });
    });
    const orchestrator = new CapricornOrchestrator({
      soulPath: path.resolve(import.meta.dirname, "../../SOUL.md"),
      runtimeDir: h.sim.dataDir,
      ipcDir: h.sim.ipcDir,
      enableNativeAudio: false,
      openAiApiKey: "sk-loopback",
      openAiLiveWsUrl: `ws://127.0.0.1:${address.port}`
    });
    cleanup.push(() => orchestrator.stop());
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
});
