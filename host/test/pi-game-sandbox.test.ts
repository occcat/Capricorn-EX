import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PiGameAgent } from "../src/agent/pi-game-agent.js";
import { OpenAiDecisionRouter } from "../src/decisions/openai-decisions.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { CyberpunkGameMcpServer } from "../src/mcp/game-mcp-server.js";
import { createReadSkillToolDescriptor } from "../src/tools/tactical-manuals.js";
import { HostToModEnvelopeSchema } from "../src/schema/contracts.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  SecurityIsolationError,
  createCyberpunkGameTools,
  assertZeroHostSystemTools
} from "../src/tools/game-tools.js";

describe("Zero Host System Tools Security Isolation & PiGameAgent", () => {
  it("limits shared tactical manuals to the two packaged game resources", async () => {
    const tool = createReadSkillToolDescriptor();
    expect((await tool.invoke({ skill: "../SOUL.md" })).ok).toBe(false);
    const result = await tool.invoke({ skill: "all" });
    expect(result.ok).toBe(true);
    expect(result.details.uris).toHaveLength(2);
    expect(result.worldFact).toContain("capri.");
  });

  it("rejects disabled protocols identically via Pi game descriptors and MCP", async () => {
    const ipcDir = await mkdtemp(path.join(os.tmpdir(), "capricorn-switches-"));
    const bridge = new CetIpcBridge({ ipcDir, offlineSimulate: true });
    try {
      const name = "cp2077_lua_codemode";
      const descriptor = createCyberpunkGameTools(bridge).find(tool => tool.name === name)!;
      const server = new CyberpunkGameMcpServer(bridge, { profile: "optimized" });
      for (const enableLuaCodeMode of [true, false]) {
        await writeFile(path.join(ipcDir, "mod-settings.json"), JSON.stringify({ enableLuaCodeMode, allowBlackwall: false }));
        const args = { code: enableLuaCodeMode ? "return capri.blackwall(10)" : "return capri.enemies(10)" };
        const viaPi = await descriptor.invoke(args);
        expect(viaPi).toMatchObject({ ok: false, details: { blockedBySettings: true } });
        const viaMcp = await server.handleRequest({
          jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args }
        });
        expect(viaMcp?.result).toMatchObject({ isError: true });
        expect(JSON.stringify(viaMcp?.result)).toContain(viaPi.worldFact);
      }
    } finally {
      await bridge.close();
      await rm(ipcDir, { recursive: true, force: true });
    }
  });

  it("trips SecurityIsolationError immediately if any host tool is present", () => {
    expect(() => assertZeroHostSystemTools(["cp2077_give_item", "bash"])).toThrow(SecurityIsolationError);
    expect(() => assertZeroHostSystemTools(["read"])).toThrow(SecurityIsolationError);
    expect(() => assertZeroHostSystemTools(["powershell"])).toThrow(SecurityIsolationError);
    expect(() => assertZeroHostSystemTools(["arbitrary_external_tool"])).toThrow(SecurityIsolationError);
  });

  it("mounts ONLY cp2077_* tools inside a real Pi coding-agent session with zero host system tools", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "capricorn-pi-"));
    try {
      const bridge = new CetIpcBridge({ ipcDir: path.join(tempDir, "ipc"), offlineSimulate: true });
      const router = new OpenAiDecisionRouter();
      const agent = new PiGameAgent({
        runtimeDir: path.join(tempDir, "runtime"),
        bridge,
        decisionRouter: router
      });

      const activeTools = await agent.start();
      expect(activeTools.length).toBe(14);
      expect(activeTools).toContain("cp2077_read_skill");
      expect([...activeTools].sort()).toEqual(new CyberpunkGameMcpServer(bridge, { profile: "optimized" }).registeredToolNames.sort());
      expect(activeTools).toContain("cp2077_blackwall_pulse");
      expect(activeTools).toContain("cp2077_lua_codemode");
      for (const toolName of activeTools) {
        expect(toolName.startsWith("cp2077_")).toBe(true);
        expect(FORBIDDEN_HOST_SYSTEM_TOOLS.has(toolName)).toBe(false);
      }

      const fastOutcome = await agent.executeDeterministicFastTrack("帮我清掉 NCPD 通缉星级");
      expect(fastOutcome.ok).toBe(true);
      expect(fastOutcome.worldFact).toContain("NCPD");
      agent.dispose();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("CetIpcBridge & CyberpunkGameMcpServer loopback integration", () => {
  it("exposes strictly game tools over JSON-RPC 2.0 MCP and completes bidirectional CET IPC roundtrip", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "capricorn-mcp-"));
    try {
      const ipcDir = path.join(tempDir, "ipc");
      const bridge = new CetIpcBridge({ ipcDir, commandTimeoutMs: 1500, offlineSimulate: false });
      await bridge.ensureDir();

      // Simulate active Cyberpunk 2077 game telemetry
      await writeFile(
        path.join(ipcDir, "telemetry.json"),
        JSON.stringify({
          timestampMs: Date.now(),
          inGame: true, modSession: "test-session",
          inCombat: false,
          health: 185,
          maxHealth: 200,
          eddies: 12400,
          wantedStars: 2,
          district: "Watson",
          activeWeapon: "Unity",
          events: [{ id: "evt_1", kind: "wanted_change", detail: "2 stars", timestampMs: Date.now() }]
        }),
        "utf8"
      );

      const polled = await bridge.pollInputs();
      expect(polled.telemetry.inGame).toBe(true);
      expect(polled.newEvents.length).toBe(1);
      // Second poll deduplicates edge events
      expect((await bridge.pollInputs()).newEvents.length).toBe(0);

      const mcp = new CyberpunkGameMcpServer(bridge);
      const initRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
      expect(initRes?.error).toBeUndefined();

      const listRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const listedTools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
      expect(listedTools.length).toBeGreaterThanOrEqual(13);
      expect(listedTools.map((t) => t.name)).toEqual(
        expect.arrayContaining(["cp2077_blackwall_pulse", "cp2077_lua_codemode"])
      );
      expect(listedTools.every((t) => t.name.startsWith("cp2077_"))).toBe(true);

      // Simulate CET Lua side watching host-to-mod.json and writing mod-ack.json
      const cetResponder = (async () => {
        const deadline = Date.now() + 1200;
        while (Date.now() < deadline) {
          try {
            const raw = await readFile(path.join(ipcDir, "host-to-mod.json"), "utf8");
            const env = HostToModEnvelopeSchema.parse(JSON.parse(raw));
            const cmd = env.commands[0];
            if (cmd) {
              await writeFile(
                path.join(ipcDir, "mod-ack.json"),
                JSON.stringify({
                  ackSeq: cmd.seq,
                  updatedAtMs: Date.now(),
                  results: [
                    {
                      seq: cmd.seq, hostSession: cmd.hostSession, modSession: cmd.modSession, commandId: cmd.commandId,
                      ok: true,
                      action: cmd.action,
                      worldFact: "已把不朽武士刀「觉」写入宿主随身背包。",
                      data: { itemId: cmd.args.itemId }
                    }
                  ]
                }),
                "utf8"
              );
              return;
            }
          } catch {
            // Wait for host-to-mod.json
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      })();

      const callRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "cp2077_give_item",
          arguments: { item: "觉", quantity: 1 }
        }
      });
      await cetResponder;

      const resultObj = callRes?.result as { isError: boolean; content: Array<{ text: string }> };
      expect(resultObj.isError).toBe(false);
      expect(resultObj.content[0]?.text).toContain("觉");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
