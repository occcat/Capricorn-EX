import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HeadlessCetSimulator,
  type HeadlessCetOptions
} from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { ConversationMemoryStore } from "../src/memory/memory-store.js";
import {
  createCyberpunkGameTools,
  type GameToolDescriptor
} from "../src/tools/game-tools.js";

const EXPECTED_SUBCATEGORIES = [
  "/capricorn_ex/core",
  "/capricorn_ex/proxy",
  "/capricorn_ex/hud",
  "/capricorn_ex/memory"
] as const;

const EXPECTED_SETTING_LABELS = [
  "启用摩羯神经芯片同步",
  "界面语言 / Language",
  "语音拾音方式",
  "摩羯主动吐槽频率",
  "启用语音 CET Lua Code Mode 沙箱",
  "一键跟随系统代理",
  "代理模式",
  "显示摩羯全息 HUD 浮层",
  "HUD 停靠角落",
  "HUD 缩放比例",
  "HUD 背景不透明度",
  "允许「多眼真身」故障闪现",
  "允许黑墙协议与侵蚀投影",
  "循环预览摩羯全息动画",
  "摩羯本机声纹克隆 (DirectML ONNX)",
  "启用芯片脑内共鸣与九态黑墙音效",
  "底层气口语调音源 (GPT-Live)",
  "显示实时语音字幕",
  "清空摩羯长期对话记忆"
] as const;

describe("HeadlessCetSimulator End-to-End CET Runtime & RED4 World Verification", () => {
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
      commandTimeoutMs: 3000,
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

  it("loads real mod/init.lua headlessly, registers all NativeSettings entries, and renders dual ImGui windows on overlay open", async () => {
    const harness = createHarness();
    await harness.sim.start();

    expect(harness.sim.luaVersion).toContain("LuaJIT");

    const initialUi = await harness.sim.getUiState();
    expect(initialUi.overlayOpen).toBe(false);
    expect(initialUi.nativeSettingsTabs).toContain("/capricorn_ex");
    expect(initialUi.nativeSettingsSubcategories).toEqual([...EXPECTED_SUBCATEGORIES]);
    expect(initialUi.nativeSettingsOptions).toHaveLength(EXPECTED_SETTING_LABELS.length);
    expect(initialUi.nativeSettingsOptions.map((opt) => opt.label)).toEqual([
      ...EXPECTED_SETTING_LABELS
    ]);
    expect(initialUi.windowsDrawn).toContain("##CapricornEX_RelicHUD");
    expect(initialUi.windowsDrawn.some((name) => name.includes("Studio"))).toBe(false);

    const overlayResult = await harness.sim.setOverlay(true);
    expect(overlayResult.overlayOpen).toBe(true);

    const frame = await harness.sim.tick({ delta: 0.05, frames: 1, draw: true, ui: {} });
    expect(frame.windowsDrawn).toContain("##CapricornEX_RelicHUD");
    expect(frame.windowsDrawn).toContain("Capricorn-EX Studio  ·  摩羯控制台###CapricornEXStudio");
    expect(frame.logs).toEqual([]);
    expect(frame.uiTrace.some((item) => item.kind === "image" && item.label === "assets/capri.png")).toBe(true);
    expect(frame.colorButtonsDrawn).toBe(0);
    expect(frame.textsDrawn).toContain("CAPRI  //  待机");
  });

  it("enforces official CET LuaSandbox.cpp global allowlist, bytecode rejection, and relative filesystem jail", async () => {
    const harness = createHarness();
    await harness.sim.start();

    const evalResult = await harness.sim.evalModChunk(`
      local bcFn, bcErr = loadstring("\\27LuaQ\\000\\001\\004\\008")

      local parentEscape = io.open("../README.md", "r")
      if parentEscape then
        parentEscape:close()
      end

      local absoluteEscape = io.open("/etc/passwd", "r")
      if absoluteEscape then
        absoluteEscape:close()
      end

      local srcFile = io.open("data/rename_src.txt", "w")
      assert(srcFile ~= nil, "failed to create data/rename_src.txt inside sandbox")
      srcFile:write("source-payload")
      srcFile:close()

      local dstFile = io.open("data/rename_existing_dst.txt", "w")
      assert(dstFile ~= nil, "failed to create data/rename_existing_dst.txt inside sandbox")
      dstFile:write("existing-target")
      dstFile:close()

      local renameOk, renameErr = os.rename("data/rename_src.txt", "data/rename_existing_dst.txt")

      return {
        setfenvType = type(setfenv),
        getfenvType = type(getfenv),
        loadType = type(load),
        debugType = type(debug),
        packageType = type(package),
        ffiType = type(ffi),
        bit32Available = type(bit32) == "table"
          and type(bit32.band) == "function"
          and bit32.band(0xff, 0x0f) == 0x0f,
        rawlenAvailable = type(rawlen) == "function"
          and rawlen({ "capri", "cet", "luajit" }) == 3,
        bytecodeRejected = (bcFn == nil),
        bytecodeError = tostring(bcErr or ""),
        parentEscapeNil = (parentEscape == nil),
        absoluteEscapeNil = (absoluteEscape == nil),
        renameToExistingNil = (renameOk == nil),
        renameToExistingError = tostring(renameErr or "")
      }
    `);

    expect(evalResult.ok).toBe(true);
    const report = asObjectRecord(evalResult.result);
    expect(report.setfenvType).toBe("nil");
    expect(report.getfenvType).toBe("nil");
    expect(report.loadType).toBe("nil");
    expect(report.debugType).toBe("nil");
    expect(report.packageType).toBe("nil");
    expect(report.ffiType).toBe("nil");
    expect(report.bit32Available).toBe(true);
    expect(report.rawlenAvailable).toBe(true);
    expect(report.bytecodeRejected).toBe(true);
    expect(report.bytecodeError).toBe("Bytecode prohibited!");
    expect(report.parentEscapeNil).toBe(true);
    expect(report.absoluteEscapeNil).toBe(true);
    expect(report.renameToExistingNil).toBe(true);
    expect(report.renameToExistingError).toBe("Argument newPath is invalid!");
  });

  it("aligns telemetry timestamps to epoch milliseconds and emits combat_enter, low_health, and wanted_change edge events", async () => {
    const harness = createHarness();
    await harness.sim.start();

    const baselinePoll = await harness.bridge.pollInputs();
    expect(baselinePoll.telemetry.inGame).toBe(true);
    expect(Math.abs(Date.now() - baselinePoll.telemetry.timestampMs)).toBeLessThan(10_000);

    await harness.sim.patchWorld({
      inCombat: true,
      health: 18,
      maxHealth: 100,
      wantedStars: 3
    });
    await harness.sim.tick({ delta: 0.55 });

    const combatPoll = await harness.bridge.pollInputs();
    expect(Math.abs(Date.now() - combatPoll.telemetry.timestampMs)).toBeLessThan(10_000);
    expect(combatPoll.telemetry.inCombat).toBe(true);
    expect(combatPoll.telemetry.health).toBe(18);
    expect(combatPoll.telemetry.maxHealth).toBe(100);
    expect(combatPoll.telemetry.wantedStars).toBe(3);

    const kinds = combatPoll.newEvents.map((event) => event.kind);
    expect(kinds).toContain("combat_enter");
    expect(kinds).toContain("low_health");
    expect(kinds).toContain("wanted_change");
    for (const event of combatPoll.newEvents) {
      expect(Math.abs(Date.now() - event.timestampMs)).toBeLessThan(10_000);
    }
  });

  it("executes host game tools end-to-end across JSON IPC into LuaJIT actions.lua and mutates RED4 world state", async () => {
    const harness = createHarness({
      initialWorld: {
        eddies: 0,
        health: 35,
        maxHealth: 100,
        stamina: 40,
        wantedStars: 4,
        inventory: {}
      }
    });
    await harness.sim.start();
    await harness.bridge.pollInputs();

    harness.sim.startAutoTick(25, 0.06);

    const tools = createCyberpunkGameTools(harness.bridge);
    const giveItemOutcome = await getRequiredTool(tools, "cp2077_give_item").invoke({
      item: "觉",
      quantity: 1
    });
    expect(giveItemOutcome.ok).toBe(true);

    const addEddiesOutcome = await getRequiredTool(tools, "cp2077_add_eddies").invoke({
      amount: 25000
    });
    expect(addEddiesOutcome.ok).toBe(true);

    const teleportOutcome = await getRequiredTool(tools, "cp2077_teleport").invoke({
      destination: "来生酒吧"
    });
    expect(teleportOutcome.ok).toBe(true);

    const modifyVitalOutcome = await getRequiredTool(tools, "cp2077_modify_vital").invoke({
      healthPercent: 95,
      restoreStamina: true
    });
    expect(modifyVitalOutcome.ok).toBe(true);

    const setWantedOutcome = await getRequiredTool(tools, "cp2077_set_wanted_level").invoke({
      stars: 0
    });
    expect(setWantedOutcome.ok).toBe(true);

    harness.sim.stopAutoTick();

    const world = await harness.sim.getWorld();
    expect(world.inventory["Items.Preset_Katana_Saburo"]).toBe(1);
    expect(world.eddies).toBe(25000);
    expect(world.position.x).toBeCloseTo(-1425.2, 1);
    expect(world.position.y).toBeCloseTo(1034.6, 1);
    expect(world.position.z).toBeCloseTo(16.9, 1);
    expect(world.health).toBeCloseTo(95, 1);
    expect(world.stamina).toBeCloseTo(100, 1);
    expect(world.wantedStars).toBe(0);
  });

  it("synchronizes one-click Follow System Proxy native option and Push-to-Talk input state over IPC", async () => {
    const harness = createHarness();
    await harness.sim.start();

    const initialPoll = await harness.bridge.pollInputs();
    expect(initialPoll.settings.proxyMode).toBe("direct");
    expect(initialPoll.settings.pttPressed).toBe(false);

    const memoryStore = new ConversationMemoryStore(
      path.join(harness.sim.dataDir, "conversation-memory.json")
    );
    await memoryStore.record({
      category: "preference",
      summary: "宿主偏爱荒坂三郎武士刀「觉」配斯安威斯坦近战流派",
      district: "Watson"
    });
    expect(memoryStore.count).toBe(1);
    expect(await memoryStore.clearIfNonceAdvanced(initialPoll.settings.clearMemoryNonce)).toBe(
      false
    );

    const optionUpdate = await harness.sim.setNativeOption("一键跟随系统代理", true);
    expect(optionUpdate.matched).toBe(true);

    const cloneUpdate = await harness.sim.setNativeOption("摩羯本机声纹克隆 (DirectML ONNX)", 2);
    expect(cloneUpdate.matched).toBe(true);

    const dspUpdate = await harness.sim.setNativeOption("启用芯片脑内共鸣与九态黑墙音效", false);
    expect(dspUpdate.matched).toBe(true);

    const pttHold = await harness.sim.triggerInput("capricorn_ptt_hold", true);
    expect(pttHold.triggered).toBe(true);

    const syncedPoll = await harness.bridge.pollInputs();
    expect(syncedPoll.settings.proxyMode).toBe("system");
    expect(syncedPoll.settings.voiceCloneProfile).toBe("capri_jp");
    expect(syncedPoll.settings.relicVoiceDsp).toBe(false);
    expect(syncedPoll.settings.pttPressed).toBe(true);
    expect(Math.abs(Date.now() - syncedPoll.settings.updatedAtMs)).toBeLessThan(10_000);
  });

  it("simulates tactical NPCs, HauntedBlackwallForceKill lethal status effect, civilian preservation, and security camera shutdown", async () => {
    const harness = createHarness();
    await harness.sim.start();

    await harness.sim.patchWorld({
      position: { x: 0, y: 0, z: 0 },
      yawDeg: 0,
      lookAtEntityId: 9001,
      blackwallPulseCount: 0,
      npcs: [
        {
          entityId: 9001,
          name: "漩涡帮突击手",
          archetype: "Maelstrom_Grunt",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 320,
          position: { x: 6.0, y: 8.0, z: 0 },
          forward: { x: 0, y: -1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 9002,
          name: "漩涡帮黑客",
          archetype: "Maelstrom_Netrunner",
          isHostile: true,
          isDead: false,
          healthPercent: 100,
          maxHealth: 260,
          position: { x: 7.2, y: 8.4, z: 0 },
          forward: { x: 0, y: -1, z: 0 },
          statusEffects: []
        },
        {
          entityId: 9003,
          name: "沃森区平民",
          archetype: "Civilian_Citizen",
          isHostile: false,
          isDead: false,
          healthPercent: 100,
          maxHealth: 100,
          position: { x: -14.0, y: -10.0, z: 0 },
          forward: { x: 1, y: 0, z: 0 },
          statusEffects: []
        }
      ],
      devices: [
        {
          entityId: 9101,
          name: "全食品工厂安防监控摄像头",
          kind: "SurveillanceCamera",
          active: true,
          jammed: false,
          position: { x: 8.0, y: 10.0, z: 3.2 }
        }
      ]
    });

    const chunkOutcome = await harness.sim.evalModChunk(`
      local player = Game.GetPlayer()
      assert(player ~= nil, "expected active player entity")

      local function makeEntityId(rawId)
        if type(entEntityID) == "table" and type(entEntityID.new) == "function" then
          return entEntityID.new({ hash = rawId })
        end
        if type(EntityID) == "table" and type(EntityID.new) == "function" then
          return EntityID.new({ hash = rawId })
        end
        return { hash = rawId }
      end

      local function findEntity(rawId)
        if type(Game.FindEntityByID) ~= "function" then
          return nil
        end
        local byStruct = Game.FindEntityByID(makeEntityId(rawId))
        if byStruct ~= nil then
          return byStruct
        end
        return Game.FindEntityByID(rawId)
      end

      local function isHostileNpc(npc)
        if type(npc.IsHostile) == "function" then
          return npc:IsHostile() == true
        end
        if type(npc.GetAttitudeTowards) == "function" and type(EAIAttitude) == "table" then
          return npc:GetAttitudeTowards(player) == EAIAttitude.AIA_Hostile
        end
        return npc.isHostile == true
      end

      local function isDeadNpc(npc)
        if type(npc.IsDead) == "function" then
          return npc:IsDead() == true
        end
        return npc.isDead == true
      end

      local effectId = (type(TweakDBID) == "table" and type(TweakDBID.new) == "function")
        and TweakDBID.new("BaseStatusEffect.HauntedBlackwallForceKill")
        or "BaseStatusEffect.HauntedBlackwallForceKill"
      local ses = (type(Game.GetStatusEffectSystem) == "function")
        and Game.GetStatusEffectSystem()
        or nil

      for _, rawNpcId in ipairs({ 9001, 9002, 9003 }) do
        local npc = findEntity(rawNpcId)
        if npc ~= nil and isHostileNpc(npc) and not isDeadNpc(npc) then
          local npcEntId = (type(npc.GetEntityID) == "function")
            and npc:GetEntityID()
            or makeEntityId(rawNpcId)
          if ses ~= nil and type(ses.ApplyStatusEffect) == "function" then
            local playerRecordId = (type(player.GetRecordID) == "function") and player:GetRecordID() or nil
            local playerEntId = (type(player.GetEntityID) == "function") and player:GetEntityID() or nil
            ses:ApplyStatusEffect(npcEntId, effectId, playerRecordId, playerEntId)
          elseif type(StatusEffectHelper) == "table" and type(StatusEffectHelper.ApplyStatusEffect) == "function" then
            StatusEffectHelper.ApplyStatusEffect(npc, effectId)
          end
        end
      end

      local camera = findEntity(9101)
      assert(camera ~= nil, "expected surveillance camera entity 9101")

      local function isCameraActive(dev)
        if type(dev.IsON) == "function" then
          return dev:IsON() == true
        end
        if type(dev.IsActive) == "function" then
          return dev:IsActive() == true
        end
        local ps = (type(dev.GetDevicePS) == "function") and dev:GetDevicePS() or nil
        if ps ~= nil and type(ps.IsON) == "function" then
          return ps:IsON() == true
        end
        if type(dev.active) == "boolean" then
          return dev.active
        end
        return true
      end

      if isCameraActive(camera) and type(camera.TurnOffDevice) == "function" then
        camera:TurnOffDevice()
      end
      if isCameraActive(camera) then
        local ps = (type(camera.GetDevicePS) == "function") and camera:GetDevicePS() or nil
        if ps ~= nil and type(ps.TurnOffDevice) == "function" then
          ps:TurnOffDevice()
        end
        if isCameraActive(camera) and ps ~= nil and type(ps.ActionToggleON) == "function" then
          local toggleAction = ps:ActionToggleON()
          if type(Game.GetPersistencySystem) == "function" then
            local persistSys = Game.GetPersistencySystem()
            if persistSys ~= nil and type(persistSys.QueuePSDeviceEvent) == "function" then
              persistSys:QueuePSDeviceEvent(toggleAction)
            end
          end
          if isCameraActive(camera) and type(camera.OnToggleON) == "function" then
            camera:OnToggleON(toggleAction)
          end
        end
      end
      if isCameraActive(camera) and type(camera.DeactivateDevice) == "function" then
        camera:DeactivateDevice()
      end
      if isCameraActive(camera) and type(camera.SetActive) == "function" then
        camera:SetActive(false)
      end

      return { executed = true }
    `);

    expect(chunkOutcome.ok).toBe(true);

    const world = await harness.sim.getWorld();
    const maelstromOne = world.npcs.find((npc) => npc.entityId === 9001);
    const maelstromTwo = world.npcs.find((npc) => npc.entityId === 9002);
    const civilian = world.npcs.find((npc) => npc.entityId === 9003);
    const camera = world.devices.find((device) => device.entityId === 9101);

    expect(maelstromOne?.isDead).toBe(true);
    expect(maelstromTwo?.isDead).toBe(true);
    expect(world.blackwallPulseCount).toBe(2);
    expect(civilian?.isDead).toBe(false);
    expect(civilian?.healthPercent).toBeGreaterThan(0);
    expect(camera?.active).toBe(false);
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

function asObjectRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new Error("Expected evalModChunk result to be a plain JSON object");
}
