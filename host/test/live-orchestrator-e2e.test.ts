import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import { describe, expect, it, vi } from "vitest";
import { CapricornOrchestrator } from "../src/orchestrator.js";
import { HostToModEnvelopeSchema } from "../src/schema/contracts.js";

describe("CapricornOrchestrator Full L2 Loopback (Fake GPT-Live WS + Fake Decisions + CET IPC + System Proxy Toggle)", () => {
  it("runs full duplex delegation, sanitizes persona leaks, drives HUD audio levels, and hot-switches proxy from in-game settings", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "capricorn-e2e-"));
    const ipcDir = path.join(tempDir, "ipc");
    const runtimeDir = path.join(tempDir, "runtime");
    const soulPath = path.resolve(import.meta.dirname, "../../SOUL.md");

    const receivedLiveEvents: Array<Record<string, unknown>> = [];
    let liveConnectionCount = 0;

    // 1. Ephemeral local HTTP server hosting both /v1/decisions and /v1/live/sessions WS
    const httpServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/decisions") {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk.toString();
        });
        req.on("end", () => {
          const parsed = JSON.parse(raw) as { questions?: Array<{ name: string }> };
          const firstQuestion = parsed.questions?.[0]?.name;
          if (firstQuestion === "persona_leak") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ answers: [{ name: "persona_leak", type: "predicate", probability: 0.02 }] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              answers: [
                { name: "route", type: "choice", choice: "fast_action" },
                { name: "animation", type: "choice", choice: "playful" },
                { name: "glitch_level", type: "score", score: 0.6 },
                { name: "memory_category", type: "choice", choice: "preference" }
              ]
            })
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const wss = new WebSocketServer({ server: httpServer, path: "/v1/live/sessions" });
    wss.on("connection", (ws) => {
      liveConnectionCount += 1;
      ws.on("message", (raw) => {
        const evt = JSON.parse(raw.toString()) as Record<string, unknown>;
        receivedLiveEvents.push(evt);
        if (evt.type === "session.start") {
          ws.send(JSON.stringify({ type: "session.started", session: { id: `sess_${liveConnectionCount}` } }));
        }
        if (evt.type === "session.close") {
          ws.send(JSON.stringify({ type: "session.closed", usage: {} }));
        }
      });
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (httpServer.address() as { port: number }).port;

    const orchestrator = new CapricornOrchestrator({
      soulPath,
      runtimeDir,
      ipcDir,
      openAiApiKey: "sk-test-openai-only",
      openAiHttpBaseUrl: `http://127.0.0.1:${port}`,
      openAiLiveWsUrl: `ws://127.0.0.1:${port}/v1/live/sessions`,
      enableNativeAudio: false,
      offlineSimulateIpc: true,
      proxyProbeDeps: {
        platform: "win32",
        env: {},
        runCommand: async () =>
          "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n"
      }
    });

    try {
      await orchestrator.start();

      // Default mode MUST be direct
      expect(orchestrator.proxyController.snapshot.mode).toBe("direct");
      expect(liveConnectionCount).toBe(1);

      const startEvt = receivedLiveEvents.find((e) => e.type === "session.start") as {
        session: { instructions: string; delegation: { type: string } };
      };
      expect(startEvt.session.instructions).toContain("Project Capricorn");
      expect(startEvt.session.delegation.type).toBe("client");

      // Simulate GPT-Live streaming user transcript + delegation + Capri audio reply
      const activeSocket = [...wss.clients][0]!;
      activeSocket.send(
        JSON.stringify({
          type: "session.input_transcript.delta",
          delta: "摩羯，帮我把 NCPD 通缉星级清掉，我最讨厌条子了"
        })
      );
      activeSocket.send(
        JSON.stringify({
          type: "session.delegation.created",
          delegation: { id: "del_capri_1", type: "delegation", target: "client" }
        })
      );

      // Wait for delegation readback to arrive back on GPT-Live socket
      const deadline = Date.now() + 2500;
      let receiptEvt: Record<string, unknown> | undefined;
      while (Date.now() < deadline && !receiptEvt) {
        receiptEvt = receivedLiveEvents.find(
          (e) => e.type === "session.instructions.append" && e.delegation_id === "del_capri_1"
        );
        if (!receiptEvt) await new Promise((r) => setTimeout(r, 30));
      }

      expect(receiptEvt).toBeDefined();
      expect(String(receiptEvt?.content)).toMatch(/<say>[^<>]*NCPD[^<>]*<\/say>$/);
      expect(receivedLiveEvents.some(event => event.type === "session.commentary.append")).toBe(false);
      expect(String(receiptEvt?.content)).not.toMatch(/cp2077_|Items\./);
      expect(orchestrator.memoryStore.count).toBe(1);

      // Send simulated PCM16 speech audio from GPT-Live -> verify HUD animation switches to "speaking" with non-zero audioLevel
      const pcmSamples = Buffer.alloc(480);
      for (let i = 0; i < 240; i += 1) {
        pcmSamples.writeInt16LE(12000, i * 2);
      }
      activeSocket.send(
        JSON.stringify({
          type: "session.output_audio.delta",
          delta: pcmSamples.toString("base64")
        })
      );
      for (const delta of ["<sa", "y", "切，几颗破警星而已，给你抹干净啦！", "</s", "ay>"]) {
        activeSocket.send(JSON.stringify({ type: "session.output_transcript.delta", delta }));
      }

      const hudDeadline = Date.now() + 2000;
      let hudEnvelope = HostToModEnvelopeSchema.parse(
        JSON.parse(await readFile(path.join(ipcDir, "host-to-mod.json"), "utf8"))
      );
      while (
        Date.now() < hudDeadline &&
        (hudEnvelope.hud.animation !== "speaking" || !hudEnvelope.hud.captionPrimary.includes("抹干净啦"))
      ) {
        await new Promise((r) => setTimeout(r, 25));
        hudEnvelope = HostToModEnvelopeSchema.parse(
          JSON.parse(await readFile(path.join(ipcDir, "host-to-mod.json"), "utf8"))
        );
      }
      expect(hudEnvelope.hud.animation).toBe("speaking");
      expect(hudEnvelope.hud.audioLevel).toBeGreaterThan(0.2);
      expect(hudEnvelope.hud.captionPrimary).toBe("切，几颗破警星而已，给你抹干净啦！");

      // Now simulate player toggling "一键跟随系统代理" in Cyberpunk 2077 in-game settings!
      await writeFile(
        path.join(ipcDir, "mod-settings.json"),
        JSON.stringify({ proxyMode: "system", enabled: true, updatedAtMs: Date.now() }),
        "utf8"
      );
      // tick() can join a poll that started before the settings write.
      // Observe the new mode and socket together on a completed poll.
      await vi.waitFor(() => {
        expect(orchestrator.proxyController.snapshot.mode).toBe("system");
        expect(orchestrator.proxyController.snapshot.proxyUrl).toBe("http://127.0.0.1:7890");
        expect(liveConnectionCount).toBe(2);
      }, { timeout: 2000 });
    } finally {
      await orchestrator.stop();
      wss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
