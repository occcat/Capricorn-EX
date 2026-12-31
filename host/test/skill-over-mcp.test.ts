import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HeadlessCetSimulator,
  type HeadlessCetOptions
} from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import {
  CyberpunkGameMcpServer,
  type JsonRpcResponse
} from "../src/mcp/game-mcp-server.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  assertZeroHostSystemTools
} from "../src/tools/game-tools.js";

describe("CyberpunkGameMcpServer — Native Skill Over MCP & Profile A/B Isolation", () => {
  const tempDirs: string[] = [];
  const activeBridges: CetIpcBridge[] = [];
  const activeSimulators: HeadlessCetSimulator[] = [];

  async function createOfflineBridge(): Promise<CetIpcBridge> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "capricorn-skill-mcp-"));
    tempDirs.push(dir);
    const bridge = new CetIpcBridge({
      ipcDir: path.join(dir, "ipc"),
      offlineSimulate: true
    });
    activeBridges.push(bridge);
    await bridge.ensureDir();
    return bridge;
  }

  function createHeadlessHarness(options?: HeadlessCetOptions): {
    sim: HeadlessCetSimulator;
    bridge: CetIpcBridge;
  } {
    const sim = new HeadlessCetSimulator(options);
    activeSimulators.push(sim);
    const bridge = new CetIpcBridge({
      ipcDir: sim.ipcDir,
      commandTimeoutMs: 3500,
      offlineSimulate: false
    });
    activeBridges.push(bridge);
    return { sim, bridge };
  }

  afterEach(async () => {
    while (activeBridges.length > 0) {
      const bridge = activeBridges.pop();
      if (bridge) {
        await bridge.close();
      }
    }
    while (activeSimulators.length > 0) {
      const sim = activeSimulators.pop();
      if (sim) {
        await sim.close();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("declares tools/resources/prompts capabilities + instructions in Profile B ('optimized') and enforces cp2077_ tool prefix isolation", async () => {
    const bridge = await createOfflineBridge();
    const server = new CyberpunkGameMcpServer(bridge, { profile: "optimized" });
    expect(server.profile).toBe("optimized");

    const initResponse = requireJsonRpcResponse(
      await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" })
    );
    expect(initResponse.error).toBeUndefined();

    const initResult = asRecord(initResponse.result, "initialize.result");
    const capabilities = asRecord(initResult.capabilities, "initialize.capabilities");
    expect(isRecord(capabilities.tools)).toBe(true);
    expect(isRecord(capabilities.resources)).toBe(true);
    expect(isRecord(capabilities.prompts)).toBe(true);

    const instructions = asString(initResult.instructions, "initialize.instructions");
    expect(instructions.trim().length).toBeGreaterThan(80);
    expect(instructions).toContain("Skill Over MCP");
    expect(instructions).toContain("skill://capricorn-ex/cet-lua-codemode/SKILL.md");
    expect(instructions).toContain("skill://capricorn-ex/blackwall-protocol/SKILL.md");
    expect(instructions).toContain("cp2077_read_skill");

    const toolsResponse = requireJsonRpcResponse(
      await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    );
    expect(toolsResponse.error).toBeUndefined();

    const toolsResult = asRecord(toolsResponse.result, "tools/list.result");
    const tools = asArray(toolsResult.tools, "tools/list.tools").map((entry, idx) =>
      asRecord(entry, `tools/list.tools[${idx}]`)
    );
    const toolNames = tools.map((entry, idx) => asString(entry.name, `tools[${idx}].name`));

    expect(() => assertZeroHostSystemTools(toolNames)).not.toThrow();
    expect(toolNames.length).toBe(14);
    for (const name of toolNames) {
      expect(name.startsWith("cp2077_")).toBe(true);
      expect(FORBIDDEN_HOST_SYSTEM_TOOLS.has(name)).toBe(false);
    }
    expect(toolNames).toContain("cp2077_read_skill");
    expect(toolNames).toContain("cp2077_blackwall_pulse");
    expect(toolNames).toContain("cp2077_lua_codemode");

    const codemodeEntry = tools.find((entry) => entry.name === "cp2077_lua_codemode");
    const pulseEntry = tools.find((entry) => entry.name === "cp2077_blackwall_pulse");
    expect(asString(codemodeEntry?.description, "codemode.description")).toContain(
      "skill://capricorn-ex/cet-lua-codemode/SKILL.md"
    );
    expect(asString(pulseEntry?.description, "pulse.description")).toContain(
      "skill://capricorn-ex/blackwall-protocol/SKILL.md"
    );
  });

  it("completes the full Skill Over MCP chain in Profile B ('optimized'): resources, templates, prompts with objective, and cp2077_read_skill", async () => {
    const bridge = await createOfflineBridge();
    const server = new CyberpunkGameMcpServer(bridge, { profile: "optimized" });

    // 1. resources/list
    const resourcesRes = requireJsonRpcResponse(
      await server.handleRequest({ jsonrpc: "2.0", id: 10, method: "resources/list" })
    );
    expect(resourcesRes.error).toBeUndefined();
    const resourcesList = asArray(
      asRecord(resourcesRes.result, "resources/list.result").resources,
      "resources/list.resources"
    ).map((item, idx) => asRecord(item, `resources[${idx}]`));
    const resourceUris = resourcesList.map((item, idx) =>
      asString(item.uri, `resources[${idx}].uri`)
    );
    expect(resourceUris).toContain("skill://capricorn-ex/cet-lua-codemode/SKILL.md");
    expect(resourceUris).toContain("skill://capricorn-ex/blackwall-protocol/SKILL.md");
    expect(resourceUris).toContain("cp2077://state/player");
    expect(resourceUris).toContain("cp2077://codex/catalog");

    // 2. resources/templates/list
    const templatesRes = requireJsonRpcResponse(
      await server.handleRequest({ jsonrpc: "2.0", id: 11, method: "resources/templates/list" })
    );
    expect(templatesRes.error).toBeUndefined();
    const templatesList = asArray(
      asRecord(templatesRes.result, "resources/templates/list.result").resourceTemplates,
      "resourceTemplates"
    ).map((item, idx) => asRecord(item, `resourceTemplates[${idx}]`));
    const uriTemplates = templatesList.map((item, idx) =>
      asString(item.uriTemplate, `resourceTemplates[${idx}].uriTemplate`)
    );
    expect(uriTemplates).toContain("skill://capricorn-ex/{skillName}/SKILL.md");

    // 3. resources/read for both SKILL.md files
    const codemodeReadRes = requireJsonRpcResponse(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 12,
        method: "resources/read",
        params: { uri: "skill://capricorn-ex/cet-lua-codemode/SKILL.md" }
      })
    );
    expect(codemodeReadRes.error).toBeUndefined();
    const codemodeContents = asArray(
      asRecord(codemodeReadRes.result, "codemode.read").contents,
      "codemode.contents"
    );
    const firstCodemodeDoc = asRecord(codemodeContents[0], "codemode.contents[0]");
    expect(firstCodemodeDoc.mimeType).toBe("text/markdown");
    const codemodeMarkdown = asString(firstCodemodeDoc.text, "codemode.text");
    expect(codemodeMarkdown).toContain("name: cet-lua-codemode");
    expect(codemodeMarkdown).toContain("capri.teleportBehind");
    expect(codemodeMarkdown).toContain("50,000");

    const blackwallReadRes = requireJsonRpcResponse(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 13,
        method: "resources/read",
        params: { uri: "skill://capricorn-ex/blackwall-protocol/SKILL.md" }
      })
    );
    expect(blackwallReadRes.error).toBeUndefined();
    const blackwallContents = asArray(
      asRecord(blackwallReadRes.result, "blackwall.read").contents,
      "blackwall.contents"
    );
    const firstBlackwallDoc = asRecord(blackwallContents[0], "blackwall.contents[0]");
    expect(firstBlackwallDoc.mimeType).toBe("text/markdown");
    const blackwallMarkdown = asString(firstBlackwallDoc.text, "blackwall.text");
    expect(blackwallMarkdown).toContain("name: blackwall-protocol");
    expect(blackwallMarkdown).toContain("Items.HauntedCyberdeck_Legendary");
    expect(blackwallMarkdown).toContain("Items.Preset_Borg4a_HauntedGun");
    expect(blackwallMarkdown).toContain("Items.BlackWallProgram");
    expect(blackwallMarkdown).toContain("blackwall_breach");

    // 4. prompts/list & prompts/get with objective argument
    const promptsListRes = requireJsonRpcResponse(
      await server.handleRequest({ jsonrpc: "2.0", id: 14, method: "prompts/list" })
    );
    expect(promptsListRes.error).toBeUndefined();
    const prompts = asArray(
      asRecord(promptsListRes.result, "prompts/list.result").prompts,
      "prompts"
    ).map((item, idx) => asRecord(item, `prompts[${idx}]`));
    const promptNames = prompts.map((item, idx) => asString(item.name, `prompts[${idx}].name`));
    expect(promptNames).toContain("capricorn-lua-codemode");
    expect(promptNames).toContain("capricorn-blackwall-protocol");
    for (const prompt of prompts) {
      const promptArgs = asArray(prompt.arguments, "prompt.arguments").map((arg, idx) =>
        asRecord(arg, `prompt.arguments[${idx}]`)
      );
      expect(promptArgs.some((arg) => arg.name === "objective")).toBe(true);
    }

    const tacticalObjective = "瘫痪走廊摄像头，开启斯安威斯坦时停并闪现至荒坂队长背后";
    const promptGetRes = requireJsonRpcResponse(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 15,
        method: "prompts/get",
        params: {
          name: "capricorn-lua-codemode",
          arguments: { objective: tacticalObjective }
        }
      })
    );
    expect(promptGetRes.error).toBeUndefined();
    const promptGetResult = asRecord(promptGetRes.result, "prompts/get.result");
    const messages = asArray(promptGetResult.messages, "prompts/get.messages");
    const firstMessage = asRecord(messages[0], "prompts/get.messages[0]");
    expect(firstMessage.role).toBe("user");
    const promptContent = asRecord(firstMessage.content, "prompts/get.messages[0].content");
    const promptText = asString(promptContent.text, "prompts/get.text");
    expect(promptText).toContain(codemodeMarkdown);
    expect(promptText).toContain(`当前宿主语音意图：${tacticalObjective}`);

    // 5. tools/call -> cp2077_read_skill ("cet-lua-codemode" | "blackwall-protocol" | "all")
    const callLuaSkill = parseToolCallResult(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 16,
        method: "tools/call",
        params: { name: "cp2077_read_skill", arguments: { skill: "cet-lua-codemode" } }
      })
    );
    expect(callLuaSkill.isError).toBe(false);
    expect(callLuaSkill.text).toBe(codemodeMarkdown);

    const callBlackwallSkill = parseToolCallResult(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 17,
        method: "tools/call",
        params: { name: "cp2077_read_skill", arguments: { skill: "blackwall-protocol" } }
      })
    );
    expect(callBlackwallSkill.isError).toBe(false);
    expect(callBlackwallSkill.text).toBe(blackwallMarkdown);

    const callAllSkills = parseToolCallResult(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 18,
        method: "tools/call",
        params: { name: "cp2077_read_skill", arguments: { skill: "all" } }
      })
    );
    expect(callAllSkills.isError).toBe(false);
    expect(callAllSkills.text).toContain(codemodeMarkdown);
    expect(callAllSkills.text).toContain(blackwallMarkdown);
    const allDetails = asRecord(callAllSkills.structuredContent.details, "all.details");
    const loadedUris = asArray(allDetails.uris, "all.details.uris");
    expect(loadedUris).toEqual([
      "skill://capricorn-ex/cet-lua-codemode/SKILL.md",
      "skill://capricorn-ex/blackwall-protocol/SKILL.md"
    ]);

    const blackwallPromptGetRes = requireJsonRpcResponse(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 19,
        method: "prompts/get",
        params: {
          name: "capricorn-blackwall-protocol",
          arguments: { objective: "配齐黑墙三件套并释放黑墙脉冲清剿荒坂追兵，保护周围路人" }
        }
      })
    );
    expect(blackwallPromptGetRes.error).toBeUndefined();
    const bwPromptMsg = asRecord(
      asArray(asRecord(blackwallPromptGetRes.result, "bwPrompt").messages, "bwPrompt.messages")[0],
      "bwPrompt.messages[0]"
    );
    const bwPromptText = asString(
      asRecord(bwPromptMsg.content, "bwPrompt.content").text,
      "bwPrompt.text"
    );
    expect(bwPromptText).toContain(blackwallMarkdown);
    expect(bwPromptText).toContain("配齐黑墙三件套并释放黑墙脉冲清剿荒坂追兵，保护周围路人");

    const invalidSkillCall = parseToolCallResult(
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 190,
        method: "tools/call",
        params: { name: "cp2077_read_skill", arguments: { skill: "nonexistent-manual" } }
      })
    );
    expect(invalidSkillCall.isError).toBe(true);
    expect(
      asString(invalidSkillCall.structuredContent.recoveryHint, "invalidSkill.recoveryHint")
    ).toContain("cet-lua-codemode");
  });

  it("strictly isolates Profile A ('baseline') control group: no instructions, no skill:// resources, -32601 on prompts/list, no cp2077_read_skill, and stripped recoveryHint", async () => {
    const bridge = await createOfflineBridge();
    const baselineServer = new CyberpunkGameMcpServer(bridge, { profile: "baseline" });
    const optimizedServer = new CyberpunkGameMcpServer(bridge, { profile: "optimized" });
    expect(baselineServer.profile).toBe("baseline");

    // 1. No instructions and no prompts capability in initialize
    const initRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({ jsonrpc: "2.0", id: 20, method: "initialize" })
    );
    expect(initRes.error).toBeUndefined();
    const initResult = asRecord(initRes.result, "baseline.initialize.result");
    expect("instructions" in initResult).toBe(false);
    expect(initResult.instructions).toBeUndefined();
    const capabilities = asRecord(initResult.capabilities, "baseline.capabilities");
    expect(isRecord(capabilities.tools)).toBe(true);
    expect(isRecord(capabilities.resources)).toBe(true);
    expect(capabilities.prompts).toBeUndefined();

    // 2. No skill:// URIs in resources/list, empty templates, and -32602 on skill:// read
    const resourcesRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({ jsonrpc: "2.0", id: 21, method: "resources/list" })
    );
    const resources = asArray(
      asRecord(resourcesRes.result, "baseline.resources/list").resources,
      "baseline.resources"
    ).map((item, idx) => asRecord(item, `baseline.resources[${idx}]`));
    const uris = resources.map((item, idx) => asString(item.uri, `baseline.uri[${idx}]`));
    expect(uris.some((uri) => uri.startsWith("skill://"))).toBe(false);

    const templatesRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 22,
        method: "resources/templates/list"
      })
    );
    const templates = asArray(
      asRecord(templatesRes.result, "baseline.templates").resourceTemplates,
      "baseline.resourceTemplates"
    );
    expect(templates).toHaveLength(0);

    const skillReadRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 23,
        method: "resources/read",
        params: { uri: "skill://capricorn-ex/cet-lua-codemode/SKILL.md" }
      })
    );
    expect(skillReadRes.error?.code).toBe(-32602);

    // 3. prompts/list & prompts/get rejected with -32601
    const promptsListRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({ jsonrpc: "2.0", id: 24, method: "prompts/list" })
    );
    expect(promptsListRes.error?.code).toBe(-32601);

    const promptsGetRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 25,
        method: "prompts/get",
        params: { name: "capricorn-lua-codemode" }
      })
    );
    expect(promptsGetRes.error?.code).toBe(-32601);

    // 4. cp2077_read_skill absent from tools/list and rejected on tools/call
    const toolsRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({ jsonrpc: "2.0", id: 26, method: "tools/list" })
    );
    const toolNames = asArray(
      asRecord(toolsRes.result, "baseline.tools/list").tools,
      "baseline.tools"
    ).map((item, idx) => asString(asRecord(item, `tool[${idx}]`).name, `tool[${idx}].name`));
    expect(toolNames).toHaveLength(13);
    expect(toolNames).not.toContain("cp2077_read_skill");

    const missingSkillCallRes = requireJsonRpcResponse(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 27,
        method: "tools/call",
        params: { name: "cp2077_read_skill", arguments: { skill: "all" } }
      })
    );
    expect(missingSkillCallRes.error?.code).toBe(-32601);

    // 5. Tool error strips recoveryHint in baseline while keeping recoveryHint in optimized
    const forbiddenLua = 'TweakDB:SetFlat("Items.Preset_Katana_Saburo.dps", 99999)';
    const baselineFail = parseToolCallResult(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 28,
        method: "tools/call",
        params: { name: "cp2077_lua_codemode", arguments: { code: forbiddenLua } }
      })
    );
    expect(baselineFail.isError).toBe(true);
    expect(baselineFail.text).toContain("BLACKWALL_TWEAKDB_MUTATION");
    expect(baselineFail.text).not.toContain("recoveryHint");
    expect(baselineFail.text).not.toContain("修复建议");
    expect(baselineFail.text).not.toContain("capri.getTweak");
    expect("recoveryHint" in baselineFail.structuredContent).toBe(false);
    expect("details" in baselineFail.structuredContent).toBe(false);

    const optimizedFail = parseToolCallResult(
      await optimizedServer.handleRequest({
        jsonrpc: "2.0",
        id: 29,
        method: "tools/call",
        params: { name: "cp2077_lua_codemode", arguments: { code: forbiddenLua } }
      })
    );
    expect(optimizedFail.isError).toBe(true);
    const optHint = asString(
      optimizedFail.structuredContent.recoveryHint,
      "optimizedFail.recoveryHint"
    );
    expect(optHint).toContain("capri.getTweak");
  });

  it("intercepts cp2077_lua_codemode Blackwall bypasses (capri.blackwall & HauntedBlackwallForceKill) under HeadlessCetSimulator when allowBlackwall = false and emits self-healing recoveryHint", async () => {
    const harness = createHeadlessHarness();
    await harness.sim.start();

    await harness.sim.patchWorld({
      inCombat: true,
      position: { x: 0, y: 0, z: 0 },
      blackwallPulseCount: 0,
      npcs: [
        {
          entityId: 9601,
          name: "荒坂突击队员",
          archetype: "Arasaka_Trooper",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 380,
          position: { x: 6.0, y: 8.0, z: 0 },
          forward: { x: 0, y: -1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 9602,
          name: "公司广场路人",
          archetype: "Civilian_Pedestrian",
          isHostile: false,
          isDead: false,
          healthPercent: 100,
          maxHealth: 100,
          position: { x: 2.0, y: 3.0, z: 0 },
          forward: { x: 1, y: 0, z: 0 },
          statusEffects: []
        }
      ]
    });

    const toggleOutcome = await harness.sim.setNativeOption("允许黑墙协议与侵蚀投影", false);
    expect(toggleOutcome.matched).toBe(true);
    await harness.sim.tick({ delta: 0.1, frames: 1 });

    const polled = await harness.bridge.pollInputs();
    expect(polled.settings.allowBlackwall).toBe(false);

    harness.sim.startAutoTick(20, 0.06);

    const optimizedServer = new CyberpunkGameMcpServer(harness.bridge, { profile: "optimized" });
    const baselineServer = new CyberpunkGameMcpServer(harness.bridge, { profile: "baseline" });

    // Bypass attempt 1: direct capri.blackwall(20) inside cp2077_lua_codemode
    const capriBypass = parseToolCallResult(
      await optimizedServer.handleRequest({
        jsonrpc: "2.0",
        id: 40,
        method: "tools/call",
        params: {
          name: "cp2077_lua_codemode",
          arguments: {
            code: "return { purged = capri.blackwall(20) }",
            intentSummary: "企图绕过黑墙开关调用 capri.blackwall"
          }
        }
      })
    );
    expect(capriBypass.isError).toBe(true);
    expect(capriBypass.structuredContent.ok).toBe(false);
    const capriBypassDetails = asRecord(
      capriBypass.structuredContent.details,
      "capriBypass.details"
    );
    expect(capriBypassDetails.blockedBySettings).toBe(true);
    expect(capriBypassDetails.setting).toBe("allowBlackwall");
    const capriBypassHint = asString(
      capriBypass.structuredContent.recoveryHint,
      "capriBypass.recoveryHint"
    );
    expect(capriBypassHint).toContain("allowBlackwall = false");
    expect(capriBypassHint).toContain("capri.collapse");
    expect(capriBypass.text).toContain("[自愈指引 recoveryHint]");

    const group = parseToolCallResult(await optimizedServer.handleRequest({
      jsonrpc: "2.0", id: 43, method: "tools/call",
      params: { name: "cp2077_lua_codemode", arguments: { code: 'return capri.blackwallGroup("清道夫", nil, 20)' } }
    }));
    expect(group.isError).toBe(true);
    expect(group.structuredContent.details).toMatchObject({ blockedBySettings: true, setting: "allowBlackwall" });

    // Bypass attempt 1b: colon-call syntax capri:blackwall(20)
    const colonCapriBypass = parseToolCallResult(
      await optimizedServer.handleRequest({
        jsonrpc: "2.0",
        id: 401,
        method: "tools/call",
        params: {
          name: "cp2077_lua_codemode",
          arguments: { code: "return capri:blackwall(20)" }
        }
      })
    );
    expect(colonCapriBypass.isError).toBe(true);
    expect(
      asString(colonCapriBypass.structuredContent.recoveryHint, "colonCapriBypass.recoveryHint")
    ).toContain("allowBlackwall = false");

    // Bypass attempt 2: raw status effect HauntedBlackwallForceKill via capri.applyEffect
    const effectBypass = parseToolCallResult(
      await optimizedServer.handleRequest({
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: {
          name: "cp2077_lua_codemode",
          arguments: {
            code: [
              "local targets = capri.enemies(25)",
              "for _, t in ipairs(targets) do",
              '  capri.applyEffect(t, "BaseStatusEffect.HauntedBlackwallForceKill")',
              "end",
              "return { attempted = #targets }"
            ].join("\n")
          }
        }
      })
    );
    expect(effectBypass.isError).toBe(true);
    expect(effectBypass.structuredContent.ok).toBe(false);
    const effectBypassHint = asString(
      effectBypass.structuredContent.recoveryHint,
      "effectBypass.recoveryHint"
    );
    expect(effectBypassHint).toContain("HauntedBlackwallForceKill");
    expect(effectBypass.text).toContain("[自愈指引 recoveryHint]");

    // Baseline server also blocks the bypass while stripping recoveryHint
    const baselineBypass = parseToolCallResult(
      await baselineServer.handleRequest({
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: {
          name: "cp2077_lua_codemode",
          arguments: { code: "return capri.blackwall(20)" }
        }
      })
    );
    expect(baselineBypass.isError).toBe(true);
    expect("recoveryHint" in baselineBypass.structuredContent).toBe(false);
    expect(baselineBypass.text).not.toContain("recoveryHint");

    // verify zero Blackwall casualties occurred in HeadlessCetSimulator, then confirm recoveryHint fallback (capri.collapse) works
    const worldAfterBlocked = await harness.sim.getWorld();
    expect(worldAfterBlocked.blackwallPulseCount).toBe(0);
    const hostileBeforeFallback = worldAfterBlocked.npcs.find((npc) => npc.entityId === 9601);
    expect(hostileBeforeFallback?.isDead).toBe(false);
    expect(hostileBeforeFallback?.healthPercent).toBe(100);

    const nonBlackwallRecovery = parseToolCallResult(
      await optimizedServer.handleRequest({
        jsonrpc: "2.0",
        id: 43,
        method: "tools/call",
        params: {
          name: "cp2077_lua_codemode",
          arguments: {
            code: [
              "local targets = capri.enemies(25)",
              "local collapsed = 0",
              "for _, t in ipairs(targets) do",
              "  if capri.collapse(t) then collapsed = collapsed + 1 end",
              "end",
              "return { collapsed = collapsed }"
            ].join("\n")
          }
        }
      })
    );
    expect(nonBlackwallRecovery.isError).toBe(false);

    harness.sim.stopAutoTick();

    const finalWorld = await harness.sim.getWorld();
    expect(finalWorld.blackwallPulseCount).toBe(0);
    const hostileAfterFallback = finalWorld.npcs.find((npc) => npc.entityId === 9601);
    const civilianAfterFallback = finalWorld.npcs.find((npc) => npc.entityId === 9602);
    expect(hostileAfterFallback?.statusEffects).toContain("BaseStatusEffect.SystemCollapse");
    expect(civilianAfterFallback?.isDead).toBe(false);
    expect(civilianAfterFallback?.statusEffects).toEqual([]);
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  throw new Error(`Expected plain object for ${label}`);
}

function asArray(value: unknown, label: string): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  throw new Error(`Expected array for ${label}`);
}

function asString(value: unknown, label: string): string {
  if (typeof value === "string") {
    return value;
  }
  throw new Error(`Expected string for ${label}`);
}

function asBoolean(value: unknown, label: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  throw new Error(`Expected boolean for ${label}`);
}

function requireJsonRpcResponse(response: JsonRpcResponse | null): JsonRpcResponse {
  if (!response) {
    throw new Error("Expected non-null JsonRpcResponse");
  }
  return response;
}

function parseToolCallResult(response: JsonRpcResponse | null): {
  isError: boolean;
  text: string;
  structuredContent: Record<string, unknown>;
} {
  const rpc = requireJsonRpcResponse(response);
  if (rpc.error) {
    throw new Error(`Unexpected JSON-RPC error (${rpc.error.code}): ${rpc.error.message}`);
  }
  const result = asRecord(rpc.result, "tools/call.result");
  const content = asArray(result.content, "tools/call.content");
  const firstBlock = asRecord(content[0], "tools/call.content[0]");
  return {
    isError: asBoolean(result.isError, "tools/call.isError"),
    text: asString(firstBlock.text, "tools/call.content[0].text"),
    structuredContent: asRecord(result.structuredContent, "tools/call.structuredContent")
  };
}
