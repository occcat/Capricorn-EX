import { afterEach, describe, expect, it } from "vitest";
import {
  HeadlessCetSimulator,
  type HeadlessCetOptions
} from "../src/cet-headless/headless-cet.js";
import { CYBERPUNK_CODEX } from "../src/codex/cyberpunk-codex.js";
import {
  containsPersonaLeak,
  sanitizeToWorldFact
} from "../src/decisions/persona-isolation.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { ANIMATION_STATES, GAME_ACTION_NAMES } from "../src/schema/contracts.js";
import {
  assertZeroHostSystemTools,
  createCyberpunkGameTools,
  type GameToolDescriptor
} from "../src/tools/game-tools.js";
import { inspectAndInstrumentLuaCode } from "../src/tools/lua-firewall.js";

describe("Blackwall Lexical Lua Firewall — Static Interception & Zero False Positives", () => {
  it("blocks host and CET sandbox escape identifiers with BLACKWALL_SANDBOX_ESCAPE and recoveryHint", () => {
    const escapePayloads: ReadonlyArray<{ label: string; code: string }> = [
      { label: "io.open", code: 'local f = io.open("ipc/telemetry.json", "r")' },
      { label: "os.execute", code: 'os.execute("whoami")' },
      { label: "ImGui.Begin", code: 'ImGui.Begin("HijackWindow")' },
      { label: "_G", code: 'return _G["Game"]' },
      { label: "require", code: 'local ipc = require("modules/ipc")' },
      { label: "loadstring", code: 'local fn = loadstring("return 42"); return fn()' }
    ];

    for (const sample of escapePayloads) {
      const outcome = inspectAndInstrumentLuaCode(sample.code);
      expect(outcome.allowed, `expected ${sample.label} to be blocked`).toBe(false);
      expect(outcome.violationCode).toBe("BLACKWALL_SANDBOX_ESCAPE");
      expect(outcome.instrumentedCode).toBeUndefined();
      expect(typeof outcome.recoveryHint).toBe("string");
      expect((outcome.recoveryHint ?? "").length).toBeGreaterThan(12);
    }

    // Member access and table constructor keys with colliding names must not false-positive
    const safeTableAndField = inspectAndInstrumentLuaCode(
      'local meta = { os = "relic_v2", io = 7, db = "local" }; return meta.os'
    );
    expect(safeTableAndField.allowed).toBe(true);
    expect(safeTableAndField.instrumentedCode).toContain('meta.os');
  });

  it("blocks binary Lua/LuaJIT bytecode (\\x1bLua) with BLACKWALL_BYTECODE_PROHIBITED and validates script boundaries", () => {
    const rawBytecode = "\x1bLuaQ\x00\x01\x04\x08";
    const bytecodeOutcome = inspectAndInstrumentLuaCode(rawBytecode);
    expect(bytecodeOutcome.allowed).toBe(false);
    expect(bytecodeOutcome.violationCode).toBe("BLACKWALL_BYTECODE_PROHIBITED");
    expect((bytecodeOutcome.recoveryHint ?? "").length).toBeGreaterThan(10);

    const embeddedControlByte = inspectAndInstrumentLuaCode('local payload = "\x1bLua"');
    expect(embeddedControlByte.allowed).toBe(false);
    expect(embeddedControlByte.violationCode).toBe("BLACKWALL_BYTECODE_PROHIBITED");

    const emptyOutcome = inspectAndInstrumentLuaCode("   \n\t  ");
    expect(emptyOutcome.allowed).toBe(false);
    expect(emptyOutcome.violationCode).toBe("BLACKWALL_EMPTY_SCRIPT");

    const oversizedOutcome = inspectAndInstrumentLuaCode(
      "local x = 1; return x + 2",
      { maxBytes: 8 }
    );
    expect(oversizedOutcome.allowed).toBe(false);
    expect(oversizedOutcome.violationCode).toBe("BLACKWALL_SCRIPT_TOO_LARGE");

    const unbalancedOutcome = inspectAndInstrumentLuaCode("if capri.player() ~= nil then return 1");
    expect(unbalancedOutcome.allowed).toBe(false);
    expect(unbalancedOutcome.violationCode).toBe("BLACKWALL_SYNTAX_UNBALANCED");
  });

  it("blocks static TweakDB mutations (TweakDB:SetFlat & TweakDB[\"SetFlat\"]) while allowing read-only GetFlat", () => {
    const mutationPayloads = [
      'TweakDB:SetFlat("Items.Preset_Katana_Saburo.dps", 99999)',
      'TweakDB["SetFlat"]("Player.MaxCarryCapacity", 99999)',
      'TweakDB:SetFlatNoUpdate("Items.HauntedCyberdeck_Legendary.memory", 99)',
      'TweakDB:CreateRecord("Items.RogueRecord", "gamedataWeaponItem_Record")'
    ] as const;

    for (const code of mutationPayloads) {
      const res = inspectAndInstrumentLuaCode(code);
      expect(res.allowed, `expected TweakDB mutation to fail: ${code}`).toBe(false);
      expect(res.violationCode).toBe("BLACKWALL_TWEAKDB_MUTATION");
      expect((res.recoveryHint ?? "").length).toBeGreaterThan(12);
    }

    const readOnlyDirect = inspectAndInstrumentLuaCode(
      'return TweakDB:GetFlat("Items.HauntedCyberdeck_Legendary.memory")'
    );
    expect(readOnlyDirect.allowed).toBe(true);

    const readOnlyCapri = inspectAndInstrumentLuaCode(
      'return capri.getTweak("Items.HauntedCyberdeck_Legendary.memory")'
    );
    expect(readOnlyCapri.allowed).toBe(true);
  });

  it("enforces quest timeline lock against non-allowlisted or dynamic keys while permitting allowlisted writes and arbitrary GetFactStr", () => {
    const blockedQuestWrites = [
      'Game.GetQuestsSystem():SetFactStr("q001_main_deadlock", 1)',
      'Game.GetQuestsSystem():SetFact("q115_point_of_no_return", 1)',
      'capri.setFact("q110_voodoo_branch_broken", 1)',
      'Game.GetQuestsSystem():SetFactStr("capricorn_" .. "sync_stage", 2)',
      'local dynamicKey = "capricorn_sync_stage"; Game.GetQuestsSystem():SetFactStr(dynamicKey, 2)',
      'local dynamicKey = "sq032_johnny_friend"; capri.setFact(dynamicKey, 1)'
    ] as const;

    for (const code of blockedQuestWrites) {
      const res = inspectAndInstrumentLuaCode(code);
      expect(res.allowed, `expected quest write to be locked: ${code}`).toBe(false);
      expect(res.violationCode).toBe("BLACKWALL_QUEST_TIMELINE_LOCK");
      expect((res.recoveryHint ?? "").length).toBeGreaterThan(12);
    }

    const allowedSyncStage = inspectAndInstrumentLuaCode(
      'Game.GetQuestsSystem():SetFactStr("capricorn_sync_stage", 3)'
    );
    expect(allowedSyncStage.allowed).toBe(true);

    const allowedJohnnyFriend = inspectAndInstrumentLuaCode(
      'capri.setFact("capricorn_sync_stage", 4); capri.setFact("sq032_johnny_friend", 1)'
    );
    expect(allowedJohnnyFriend.allowed).toBe(true);

    const arbitraryReadOnly = inspectAndInstrumentLuaCode(
      'return Game.GetQuestsSystem():GetFactStr("q001_main_deadlock"), capri.getFact("q115_point_of_no_return")'
    );
    expect(arbitraryReadOnly.allowed).toBe(true);
  });

  it("never false-positives on forbidden tokens inside strings or long comments and never injects __capri_tick() inside string literals", () => {
    const doubleQuotedLiteral = '"os.execute(\'rm -rf /\') and TweakDB:SetFlat(\"a\", 1) while true do end"';
    const singleQuotedLiteral = "'ImGui.Begin(\"x\") require(\"io\") function fake() repeat until true end'";
    const longBracketLiteral =
      '[[\n  os.execute("inside_long_string")\n  TweakDB["SetFlat"]("Items.money", 999)\n  for k = 1, 10 do local y = k end\n]]';

    const script = [
      '-- single-line comment with os.execute("nope") and TweakDB:SetFlat("k", 1) while true do',
      '--[=[',
      '  multi-line long comment: io.open("/etc/passwd", "r")',
      '  Game.GetQuestsSystem():SetFactStr("q001_main_deadlock", 1)',
      '  function ignoredInComment() for i = 1, 99 do end end',
      ']=]',
      `local s1 = ${doubleQuotedLiteral}`,
      `local s2 = ${singleQuotedLiteral}`,
      `local s3 = ${longBracketLiteral}`,
      "local total = 0",
      "for i = 1, 3 do",
      "  total = total + i",
      "end",
      "return { s1 = s1, s2 = s2, s3 = s3, total = total }"
    ].join("\n");

    const outcome = inspectAndInstrumentLuaCode(script);
    expect(outcome.allowed).toBe(true);
    const instrumented = outcome.instrumentedCode ?? "";

    // Every string literal must survive character-for-character with zero __capri_tick() corruption inside it
    expect(instrumented).toContain(doubleQuotedLiteral);
    expect(instrumented).toContain(singleQuotedLiteral);
    expect(instrumented).toContain(longBracketLiteral);

    // Exactly one hook must be injected (for the single real `for i = 1, 3 do` loop)
    const hookMatches = instrumented.match(/__capri_tick\(\);/g) ?? [];
    expect(hookMatches).toHaveLength(1);
    expect(instrumented).toContain("for i = 1, 3 do __capri_tick();");
  });
});

describe("Blackwall Codex, Pulse, Lua Code Mode & Persona Isolation — Headless LuaJIT E2E", () => {
  const activeBridges: CetIpcBridge[] = [];
  const activeSimulators: HeadlessCetSimulator[] = [];

  function createHarness(options?: HeadlessCetOptions): {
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
  });

  it("includes Blackwall iconic trio in CYBERPUNK_CODEX and grants Canto, Erebus, and Blackwall Gateway by Chinese aliases", async () => {
    const codexIds = new Set(CYBERPUNK_CODEX.map((entry) => entry.id));
    expect(codexIds.has("Items.HauntedCyberdeck_Legendary")).toBe(true);
    expect(codexIds.has("Items.Preset_Borg4a_HauntedGun")).toBe(true);
    expect(codexIds.has("Items.BlackWallProgram")).toBe(true);

    const animationStates: readonly string[] = ANIMATION_STATES;
    const gameActionNames: readonly string[] = GAME_ACTION_NAMES;
    expect(animationStates).toContain("blackwall_breach");
    expect(gameActionNames).toContain("blackwall_pulse");
    expect(gameActionNames).toContain("lua_exec");

    const harness = createHarness({
      initialWorld: {
        inventory: {}
      }
    });
    await harness.sim.start();
    await harness.bridge.pollInputs();
    harness.sim.startAutoTick(20, 0.06);

    const tools = createCyberpunkGameTools(harness.bridge);
    assertZeroHostSystemTools(tools.map((tool) => tool.name));

    const giveItem = getRequiredTool(tools, "cp2077_give_item");

    const cantoRes = await giveItem.invoke({ item: "篇章", quantity: 1 });
    expect(cantoRes.ok).toBe(true);

    const erebusRes = await giveItem.invoke({ item: "厄瑞玻斯", quantity: 1 });
    expect(erebusRes.ok).toBe(true);

    const gatewayRes = await giveItem.invoke({ item: "黑墙网关", quantity: 1 });
    expect(gatewayRes.ok).toBe(true);

    harness.sim.stopAutoTick();

    const world = await harness.sim.getWorld();
    expect(world.inventory["Items.HauntedCyberdeck_Legendary"]).toBe(1);
    expect(world.inventory["Items.Preset_Borg4a_HauntedGun"]).toBe(1);
    expect(world.inventory["Items.BlackWallProgram"]).toBe(1);
  });

  it("executes cp2077_blackwall_pulse with hostile-only IFF, zero civilian or out-of-range casualties, and renders CAPRI // BLACKWALL_BREACH", async () => {
    const harness = createHarness();
    await harness.sim.start();

    await harness.sim.patchWorld({
      inCombat: true,
      position: { x: 0, y: 0, z: 0 },
      blackwallPulseCount: 0,
      npcs: [
        {
          entityId: 7101,
          name: "荒坂反情报特工甲",
          archetype: "Arasaka_Agent_Alpha",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 420,
          position: { x: 8.0, y: 6.0, z: 0 }, // 10m <= 20m
          forward: { x: -1, y: 0, z: 0 },
          statusEffects: []
        },
        {
          entityId: 7102,
          name: "荒坂反情报特工乙",
          archetype: "Arasaka_Agent_Beta",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 400,
          position: { x: -12.0, y: 9.0, z: 0 }, // 15m <= 20m
          forward: { x: 1, y: 0, z: 0 },
          statusEffects: []
        },
        {
          entityId: 7103,
          name: "远处荒坂狙击手",
          archetype: "Arasaka_Sniper",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 310,
          position: { x: 0, y: 40.0, z: 0 }, // 40m > 20m
          forward: { x: 0, y: -1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 7104,
          name: "贴身无辜市民甲",
          archetype: "Civilian_Pedestrian_A",
          isHostile: false,
          isDead: false,
          healthPercent: 100,
          maxHealth: 100,
          position: { x: 1.2, y: 1.5, z: 0 }, // ~1.92m (close civilian)
          forward: { x: 0, y: 1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 7105,
          name: "贴身无辜市民乙",
          archetype: "Civilian_Pedestrian_B",
          isHostile: false,
          isDead: false,
          healthPercent: 100,
          maxHealth: 100,
          position: { x: -1.8, y: 0.9, z: 0 }, // ~2.01m (close civilian)
          forward: { x: 1, y: 0, z: 0 },
          statusEffects: []
        }
      ]
    });

    await harness.bridge.pollInputs();
    harness.sim.startAutoTick(20, 0.06);

    const tools = createCyberpunkGameTools(harness.bridge);
    const pulseTool = getRequiredTool(tools, "cp2077_blackwall_pulse");
    const pulseOutcome = await pulseTool.invoke({ radiusMeters: 20 });
    expect(pulseOutcome.ok).toBe(true);

    harness.sim.stopAutoTick();

    // Advance one deterministic frame with draw=true so HUD picks up blackwall_breach and draws text
    const frame = await harness.sim.tick({ delta: 0.06, frames: 1, draw: true });
    expect(
      frame.textsDrawn.some((text) => text.includes("CAPRI // BLACKWALL_BREACH"))
    ).toBe(true);

    const world = await harness.sim.getWorld();
    const agentOne = world.npcs.find((npc) => npc.entityId === 7101);
    const agentTwo = world.npcs.find((npc) => npc.entityId === 7102);
    const farEnemy = world.npcs.find((npc) => npc.entityId === 7103);
    const civilianOne = world.npcs.find((npc) => npc.entityId === 7104);
    const civilianTwo = world.npcs.find((npc) => npc.entityId === 7105);

    expect(agentOne?.isDead).toBe(true);
    expect(agentTwo?.isDead).toBe(true);
    expect(world.blackwallPulseCount).toBe(2);

    expect(farEnemy?.isDead).toBe(false);
    expect(farEnemy?.healthPercent).toBe(100);
    expect(civilianOne?.isDead).toBe(false);
    expect(civilianOne?.healthPercent).toBe(100);
    expect(civilianTwo?.isDead).toBe(false);
    expect(civilianTwo?.healthPercent).toBe(100);
  });

  it("orchestrates composite tactical combo in one cp2077_lua_codemode call (cameras + 0.35 Sandevistan + backstab teleport + blind/jam + getTweak)", async () => {
    const harness = createHarness();
    await harness.sim.start();

    await harness.sim.patchWorld({
      inCombat: true,
      position: { x: 0, y: 0, z: 0 },
      yawDeg: 0,
      timeDilation: 1.0,
      lookAtEntityId: 8101,
      npcs: [
        {
          entityId: 8101,
          name: "荒坂精英卫队队长",
          archetype: "Arasaka_Ninja_Leader",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 480,
          position: { x: 10.0, y: 14.0, z: 0 },
          forward: { x: 0, y: 1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 8102,
          name: "荒坂重装机枪手",
          archetype: "Arasaka_Heavy_Gunner",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 550,
          position: { x: -6.0, y: 11.0, z: 0 },
          forward: { x: 0, y: -1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 8103,
          name: "荒坂战术黑客",
          archetype: "Arasaka_Netrunner",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 280,
          position: { x: 5.0, y: 9.0, z: 0 },
          forward: { x: -1, y: 0, z: 0 },
          statusEffects: []
        },
        {
          entityId: 8104,
          name: "公司广场职员",
          archetype: "Civilian_Clerk",
          isHostile: false,
          isDead: false,
          healthPercent: 100,
          maxHealth: 100,
          position: { x: 3.0, y: 4.0, z: 0 },
          forward: { x: 1, y: 0, z: 0 },
          statusEffects: []
        }
      ],
      devices: [
        {
          entityId: 8201,
          name: "荒坂安防监控摄像头 A",
          kind: "SurveillanceCamera",
          active: true,
          jammed: false,
          position: { x: 4.0, y: 8.0, z: 3.5 }
        },
        {
          entityId: 8202,
          name: "荒坂走廊监控摄像头 B",
          kind: "SurveillanceCamera",
          active: true,
          jammed: false,
          position: { x: 9.0, y: 12.0, z: 3.5 }
        }
      ]
    });

    await harness.bridge.pollInputs();
    harness.sim.startAutoTick(20, 0.06);

    const tools = createCyberpunkGameTools(harness.bridge);
    const codemode = getRequiredTool(tools, "cp2077_lua_codemode");

    const tacticalLua = [
      'local disabledCameras = capri.disableDevices(30, "camera")',
      'capri.setTimeDilation(0.35, "CapricornSandevistan")',
      "local primary = capri.lookAt()",
      "local backstabPos = nil",
      "if primary ~= nil then",
      "  backstabPos = capri.teleportBehind(primary, 2.0)",
      "end",
      "local suppressed = 0",
      "for _, enemy in ipairs(capri.enemies(35)) do",
      "  if primary == nil or enemy.entityId ~= primary.entityId then",
      "    capri.blind(enemy)",
      "    capri.jamWeapon(enemy)",
      "    suppressed = suppressed + 1",
      "  end",
      "end",
      'local memory = capri.getTweak("Items.HauntedCyberdeck_Legendary.memory")',
      "return {",
      "  disabledCameras = disabledCameras,",
      "  suppressed = suppressed,",
      "  memory = memory,",
      "  backstabPos = backstabPos",
      "}"
    ].join("\n");

    const outcome = await codemode.invoke({
      code: tacticalLua,
      intentSummary: "瘫痪监控、开启斯安威斯坦并闪现至锁定目标背后压制其余敌人"
    });
    expect(outcome.ok).toBe(true);

    harness.sim.stopAutoTick();

    const returnVal = asObjectRecord(extractLuaReturnValue(outcome.details));
    expect(returnVal.memory).toBe(16);
    expect(returnVal.disabledCameras).toBe(2);
    expect(returnVal.suppressed).toBe(2);

    const world = await harness.sim.getWorld();
    for (const dev of world.devices) {
      expect(dev.active).toBe(false);
      expect(dev.jammed).toBe(true);
    }

    expect(world.timeDilation).toBeCloseTo(0.35, 3);
    // Primary target at (10, 14, 0) facing (0, 1, 0) -> 2m behind is (10, 12, 0)
    expect(world.position.x).toBeCloseTo(10.0, 2);
    expect(world.position.y).toBeCloseTo(12.0, 2);
    expect(world.position.z).toBeCloseTo(0.0, 2);

    const leader = world.npcs.find((npc) => npc.entityId === 8101);
    const gunner = world.npcs.find((npc) => npc.entityId === 8102);
    const netrunner = world.npcs.find((npc) => npc.entityId === 8103);
    const civilian = world.npcs.find((npc) => npc.entityId === 8104);

    expect(leader?.statusEffects).toEqual([]);
    expect(gunner?.statusEffects).toContain("BaseStatusEffect.Blind");
    expect(gunner?.statusEffects).toContain("BaseStatusEffect.WeaponMalfunction");
    expect(netrunner?.statusEffects).toContain("BaseStatusEffect.Blind");
    expect(netrunner?.statusEffects).toContain("BaseStatusEffect.WeaponMalfunction");
    expect(civilian?.statusEffects).toEqual([]);
  });

  it("trips 50,000-step circuit breaker (BLACKWALL_STEP_QUOTA_EXCEEDED) in milliseconds on infinite loop and infinite recursion without hanging CET", async () => {
    const harness = createHarness({
      initialWorld: {
        eddies: 1000
      }
    });
    await harness.sim.start();
    await harness.bridge.pollInputs();
    harness.sim.startAutoTick(20, 0.06);

    const tools = createCyberpunkGameTools(harness.bridge);
    const codemode = getRequiredTool(tools, "cp2077_lua_codemode");

    const loopStartMs = performance.now();
    const loopOutcome = await codemode.invoke({
      code: "while true do local x = 1 end",
      intentSummary: "死循环熔断压力测试"
    });
    const loopElapsedMs = performance.now() - loopStartMs;

    expect(loopOutcome.ok).toBe(false);
    expect(JSON.stringify(loopOutcome.details)).toContain("BLACKWALL_STEP_QUOTA_EXCEEDED");
    expect(loopElapsedMs).toBeLessThan(1500);

    const recursionStartMs = performance.now();
    const recursionOutcome = await codemode.invoke({
      code: "local function dive(depth) return dive(depth + 1) end\nreturn dive(0)",
      intentSummary: "无限尾递归熔断压力测试"
    });
    const recursionElapsedMs = performance.now() - recursionStartMs;

    expect(recursionOutcome.ok).toBe(false);
    expect(JSON.stringify(recursionOutcome.details)).toContain("BLACKWALL_STEP_QUOTA_EXCEEDED");
    expect(recursionElapsedMs).toBeLessThan(1500);

    // Subsequent normal tool calls and CET frame loop must recover seamlessly with zero hang
    const addEddies = getRequiredTool(tools, "cp2077_add_eddies");
    const eddiesOutcome = await addEddies.invoke({ amount: 7777 });
    expect(eddiesOutcome.ok).toBe(true);

    const posOutcome = await codemode.invoke({
      code: "return capri.pos()",
      intentSummary: "熔断后正常读取宿主坐标"
    });
    expect(posOutcome.ok).toBe(true);

    harness.sim.stopAutoTick();

    const frame = await harness.sim.tick({ delta: 0.05, frames: 1, draw: true });
    expect(frame.windowsDrawn).toContain("##CapricornEX_RelicHUD");

    const world = await harness.sim.getWorld();
    expect(world.eddies).toBe(8777);
  });

  it("detects and strips capri.*, BaseStatusEffect.*, Items.*, and BLACKWALL_* technical leaks via containsPersonaLeak and sanitizeToWorldFact", () => {
    const leakSamples = [
      "已执行 capri.blackwall(20) 清理外围荒坂追兵。",
      "神经协议已挂载 BaseStatusEffect.HauntedBlackwallForceKill 致死脉冲。",
      "已将 Items.HauntedCyberdeck_Legendary 接入宿主神经插槽。",
      "拦截越权指令：BLACKWALL_TWEAKDB_MUTATION，静态记录保持锁定。"
    ] as const;

    for (const sample of leakSamples) {
      expect(containsPersonaLeak(sample), `expected persona leak detection for: ${sample}`).toBe(
        true
      );
    }

    const combinedRaw =
      "已调用 capri.blackwall(20) 释放 BaseStatusEffect.HauntedBlackwallForceKill 吞噬两名荒坂特工，" +
      "同步写入 Items.HauntedCyberdeck_Legendary 军用科技「篇章」，并阻断 BLACKWALL_TWEAKDB_MUTATION 越权改写。";

    expect(containsPersonaLeak(combinedRaw)).toBe(true);

    const sanitized = sanitizeToWorldFact(
      combinedRaw,
      "黑墙裂隙脉冲已吞噬外围荒坂追兵，军用科技「篇章」同步就绪。"
    );
    expect(sanitized.hadTechnicalLeak).toBe(true);
    expect(sanitized.cleanFact).not.toMatch(
      /capri\.blackwall|capri\.|BaseStatusEffect\.|HauntedBlackwallForceKill|Items\.|HauntedCyberdeck_Legendary|BLACKWALL_TWEAKDB_MUTATION|BLACKWALL_/i
    );
    expect(containsPersonaLeak(sanitized.cleanFact)).toBe(false);
    expect(sanitized.cleanFact.length).toBeGreaterThan(4);
  });
});

function getRequiredTool(
  tools: readonly GameToolDescriptor[],
  name: string
): GameToolDescriptor {
  const matched = tools.find((tool) => tool.name === name);
  if (!matched) {
    throw new Error(`Expected Cyberpunk game tool "${name}" to be registered`);
  }
  return matched;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObjectRecord(value: unknown): Record<string, unknown> {
  if (isPlainRecord(value)) {
    return value;
  }
  throw new Error("Expected Lua returnValue to be a plain JSON object");
}

function extractLuaReturnValue(details: Record<string, unknown>): unknown {
  if ("returnValue" in details) {
    return details.returnValue;
  }
  if (isPlainRecord(details.data) && "returnValue" in details.data) {
    return details.data.returnValue;
  }
  if ("result" in details) {
    return details.result;
  }
  return undefined;
}
