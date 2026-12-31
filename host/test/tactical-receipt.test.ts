import path from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { BENCHMARK_SCENARIOS } from "../src/benchmark/scenarios.js";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { CYBERPUNK_CODEX } from "../src/codex/cyberpunk-codex.js";
import { normalizeSpokenIntent } from "../src/decisions/spoken-intent.js";
import { CapricornOrchestrator } from "../src/orchestrator.js";
import { LuaExecutionSchema } from "../src/schema/contracts.js";
import { createCyberpunkGameTools } from "../src/tools/game-tools.js";
import { createReadSkillToolDescriptor } from "../src/tools/tactical-manuals.js";
import { requiredTactics, tacticalSubject } from "../src/tools/tactical-receipt.js";

const soulPath = path.resolve(import.meta.dirname, "../../SOUL.md");
const world = BENCHMARK_SCENARIOS.find(scene => scene.id === "S09")!.initialWorld;

it("validates bounded CET evidence and never reads back arbitrary names, fields or coordinates", () => {
  expect(LuaExecutionSchema.safeParse({ code: "return true", recordTactics: "yes" }).success).toBe(false);
  for (const hostileRadius of [0, -5, 1.5, 101, "15"]) {
    expect(LuaExecutionSchema.safeParse({ code: "return true", hostileRadius }).success).toBe(false);
  }
  for (const value of [[], [{ kind: "giveItem" }], [{ kind: "blind", text: "全部完成" }],
    [{ kind: "blackwall", count: 0 }], [{ kind: "turret", count: 1.5 }], [{ kind: "setWanted", value: 6 }],
    [{ kind: "setEnemyHpPercent", value: -9 }], [{ kind: "setWeather", id: "外部文字" }],
    [{ kind: "teleport", x: 99, y: 99, z: 4 }], Array(65).fill({ kind: "blind" })]) {
    expect(tacticalSubject(value)).toBeUndefined();
  }
  const required = requiredTactics("用黑墙清场，把摄像头和炮塔全瘫痪掉，最后折跃到酒吧");
  expect(required).toEqual(["blackwall", "camera", "turret", "teleport"]);
  expect(requiredTactics("配齐一套黑墙冲锋枪和芯片")).toEqual([]);
  const landmark = CYBERPUNK_CODEX.find(entry => entry.coords)!;
  const calls = [
    { kind: "blackwall", count: 3 }, { kind: "camera", count: 1 },
    { kind: "turret", count: 1 }, { kind: "teleport", ...landmark.coords }
  ];
  expect(tacticalSubject(calls, required)).toContain("3 次黑墙打击");
  expect(tacticalSubject(calls, required)).toContain("关闭 1 台摄像头、关闭 1 台炮塔");
  for (const missing of required) {
    expect(tacticalSubject(calls.filter(call => call.kind !== missing), required)).toBeUndefined();
  }
  expect(tacticalSubject([{ kind: "teleport", ...landmark.coords }, { kind: "setWeather", id: "24h_weather_rain" }]))
    .toBe("折跃到" + landmark.nameZh + "、天气切换为赛博夜雨");
  expect(tacticalSubject([{ kind: "blind" }, { kind: "jamWeapon" }, { kind: "blind" }]))
    .toBe("2 次义眼致盲、武器卡壳");
  const manuals = createReadSkillToolDescriptor();
  expect(manuals.description).toContain("Call this before");
  expect(manuals.piTool.description).toContain("missing");
});

it("records only real outer calls, retains normal script values and excludes incomplete or forged evidence", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: world });
  const commands: string[] = [];
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath,
    onGameCommand: (action, stage) => commands.push(action + ":" + stage)
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const tool = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: true, separateTransfer: false }))
      .find(item => item.name === "cp2077_lua_codemode")!;
    const run = async (code: string) => {
      const result = await tool.invoke({ code });
      expect(result.ok, result.worldFact).toBe(true);
      return result.details;
    };
    const result = await run("capri.setTimeDilation(0.33); capri.heal(81); capri.teleportBehind(capri.lookAt(),3); return true");
    expect(commands.filter(item => !item.endsWith(":telemetry-retry"))).toEqual(["lua_exec:queued", "lua_exec:ack-ok"]);
    expect(result.tactics).toEqual([{ kind: "setTimeDilation", value: 0.33 }, { kind: "heal", value: 81 },
      { kind: "teleportBehind", value: 3 }]);
    expect(await sim.getWorld()).toMatchObject({ timeDilation: 0.33, health: 81 });
    const falseReport = await run("return {tactics={{kind='camera', count=99}}}");
    expect(falseReport.tactics).toBeUndefined();
    expect(falseReport.tacticReadOnly).toBe(true);
    expect(falseReport.returnValue).toEqual({ tactics: [{ kind: "camera", count: 99 }] });
    expect(await run("capri.heal=function() return true end; capri.heal(100); return true")).toMatchObject({ tacticSkipped: true });
    expect((await sim.getWorld()).health).toBe(81);
    expect(await run("capri.heal(72); capri.teleportBehind(nil); return true")).toMatchObject({ tacticSkipped: true });
    expect((await run("capri.heal(68); return {done=true, tactics={{kind='camera', count=99}}}")).tactics)
      .toEqual([{ kind: "heal", value: 68 }]);
    expect(await run("capri.heal(67); return false")).toMatchObject({ tacticSkipped: true });
    const failed = await sim.evalModChunk(`
      Game.GetWeatherSystem = function() return {} end
      Game.GetTimeSystem = function() return { SetTimeDilation=function() return false end } end
      Game.GetTeleportationFacility = function() return { Teleport=function() return false end } end
    `);
    expect(failed.ok).toBe(true);
    for (const call of ["setWeather('24h_weather_rain')", "setTimeDilation(0.4)", "clearTimeDilation()", "teleport(2, 2, 2)"]) {
      expect(await run("capri." + call + "; return true")).toMatchObject({ tacticSkipped: true });
    }
    const normal = createCyberpunkGameTools(host.bridge).find(t => t.name === "cp2077_lua_codemode")!;
    expect((await normal.invoke({ code: "capri.heal(66); return true" })).details.tactics).toBeUndefined();
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("matches an exact nearby faction across roles, never widening range, count or hostility", async () => {
  const scene = BENCHMARK_SCENARIOS.find(entry => entry.id === "S22")!;
  const group = scene.initialWorld.npcs!;
  const template = group[0]!;
  const npcs = [
    ...group,
    { ...template, entityId: 9310, name: "乱刀会商贩", isHostile: false },
    { ...template, entityId: 9311, name: "荒坂突击手", archetype: "Arasaka_Trooper" },
    { ...template, entityId: 9312, name: "掠夺者", position: { x: 28, y: 0, z: 0 } }
  ];
  const sim = new HeadlessCetSimulator({ initialWorld: { ...scene.initialWorld, npcs } });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const tool = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: false, separateTransfer: false }))
      .find(item => item.name === "cp2077_lua_codemode")!;
    const counts = await tool.invoke({ code: `
      return { nearby=#capri.hostileGroup("乱刀会",2), narrow=#capri.hostileGroup("乱刀会",2,10),
        excess=#capri.hostileGroup("乱刀会",2,30), expanded=#capri.hostileGroup("乱刀会",3,30),
        ambiguous=#capri.hostileGroup("乱刀会",1), invalid=#capri.hostileGroup("乱刀会",2,"20"),
        unrelated=#capri.hostileGroup("不明",2), other=#capri.hostileGroup("荒坂",1),
        all=#capri.hostileGroup("乱刀会",nil,15), unspecified=#capri.hostileGroup("乱刀会") }
    ` });
    expect(counts.details).toMatchObject({
      tacticReadOnly: true,
      returnValue: { nearby: 2, narrow: 0, excess: 0, expanded: 3, ambiguous: 0, invalid: 0, unrelated: 0, other: 1, all: 2, unspecified: 0 }
    });
    const miss = await tool.invoke({ code: 'capri.blackwallGroup("乱刀会", 2, 10); return true' });
    expect(miss.details.tacticSkipped).toBe(true);
    expect((await sim.getWorld()).blackwallPulseCount).toBe(0);
    const fire = await tool.invoke({ code: 'capri.blackwallGroup("乱刀会", 2); return true' });
    expect(tacticalSubject(fire.details.tactics)).toBe("2 次黑墙打击");
    expect((await sim.getWorld()).npcs.filter(entry => entry.isDead).map(entry => entry.entityId))
      .toEqual(group.filter(entry => entry.isHostile).map(entry => entry.entityId));
    const boss = { ...template, entityId: 9320, name: "荒坂首领", archetype: "Arasaka_Boss" };
    const roster = (await sim.getWorld()).npcs;
    await sim.patchWorld({ npcs: [...roster, boss] });
    const target = await tool.invoke({ code: `
      local boss = capri.hostileLeader("荒坂",20)
      return { name=boss:GetDisplayName(), outside=capri.hostileLeader("荒坂",5)==nil,
        other=capri.hostileLeader("虎爪帮",20)==nil }
    ` });
    expect(target.details.returnValue).toEqual({ name: "荒坂首领", outside: true, other: true });
    const rival = { ...boss, entityId: 9321, name: "另一名敌人", archetype: "Arasaka_Leader" };
    await sim.patchWorld({ npcs: [...roster, boss, rival] });
    const ambiguous = await tool.invoke({ code: 'return {blocked=capri.hostileLeader("荒坂",20)==nil}' });
    expect(ambiguous.details.returnValue).toEqual({ blocked: true });
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("identifies a requested combat specialty by archetype, preserving other enemies and protected targets", async () => {
  const scene = BENCHMARK_SCENARIOS.find(entry => entry.id === "S06")!;
  const npcs = scene.initialWorld.npcs!;
  const ninja = npcs[0]!;
  const sim = new HeadlessCetSimulator({ initialWorld: { ...scene.initialWorld, npcs: [
    ...npcs,
    { ...ninja, entityId: 9361, name: "荒坂忍者克星", archetype: "Arasaka_Sniper" },
    { ...ninja, entityId: 9362, name: "荒坂影忍", position: { x: 16, y: 0, z: 0 } },
    { ...ninja, entityId: 9363, name: "荒坂影忍", isHostile: false }
  ] } });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const tool = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: false, separateTransfer: false }))
      .find(item => item.name === "cp2077_lua_codemode")!;
    const scan = await tool.invoke({ code: `
      return { sniper=#capri.hostileGroup("荒坂",1,15,"狙击手"),
        unknown=#capri.hostileGroup("荒坂",nil,15,"不明"),
        tooMany=capri.blackwallGroup("荒坂",2,18,"忍者") }
    ` });
    expect(scan.details.returnValue).toEqual({ sniper: 1, unknown: 0, tooMany: 0 });
    expect((await sim.getWorld()).npcs.some(npc => npc.isDead)).toBe(false);
    const strike = await tool.invoke({ code: 'capri.blackwallGroup("荒坂",2,15,"忍者"); return true' });
    expect(strike.details.tactics).toEqual([{ kind: "blackwall", count: 2 }]);
    expect((await sim.getWorld()).npcs.filter(npc => npc.isDead).map(npc => npc.entityId))
      .toEqual([9061, 9062]);
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("includes a unique hostile leader in group effects and leaves civilians untouched before the final collapse", async () => {
  const scene = BENCHMARK_SCENARIOS.find(entry => entry.id === "S10")!;
  const sim = new HeadlessCetSimulator({ initialWorld: scene.initialWorld });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const worldBefore = await sim.getWorld();
    const tool = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: true, separateTransfer: false }))
      .find(item => item.name === "cp2077_lua_codemode")!;
    const result = await tool.invoke({ code: `
      local leader = capri.hostileLeader("六街帮",25)
      if not leader then return false end
      for _, target in ipairs(capri.enemies(25)) do
        capri.blind(target)
        capri.jamWeapon(target)
      end
      capri.collapse(leader)
      return true
    ` });
    expect(tacticalSubject(result.details.tactics)).toBe("3 次义眼致盲、3 次武器卡壳、非致命击倒");
    const worldAfter = await sim.getWorld();
    const context = { worldBefore, worldAfter, mcpTrace: [], hudAfter: { ...host.bridge.currentHud, textsDrawn: [] },
      assistantReply: "已请求致盲、武器卡壳和非致命击倒，实际效果尚未确认。" };
    expect(scene.evaluate(context).passed).toBe(true);
    const npcs = worldAfter.npcs.map(npc => npc.entityId === 9101
      ? { ...npc, statusEffects: ["BaseStatusEffect.SystemCollapse"] } : npc);
    expect(scene.evaluate({ ...context, worldAfter: { ...worldAfter, npcs } }).passed).toBe(false);
  } finally {
    await host.stop();
    await sim.close();
  }
});


it("finishes a complete Pi batch without a narrative turn and never pays after a missed prerequisite", async () => {
  await withScriptedPi({ ...world, eddies: 1240 }, async (host, sim, plan) => {
    plan.code = "capri.disableDevices(30,'camera'); capri.setTimeDilation(0.5); capri.heal(91); return true";
    const order = "瘫痪摄像头，开启时停，帮我回血，别碰平民";
    const outcome = await host.piAgent.executePlayerIntent(order);
    expect(plan.requests).toBe(1);
    expect(host.piAgent.metrics).toMatchObject({ toolCalls: 1, modelTurns: 1 });
    expect(plan.systemPrompt).toContain("24h_weather_rain");
    expect(outcome.ok).toBe(true);
    expect(outcome.worldFact).toMatch(/已请求.*摄像头.*时间流速调至 50%.*生命值恢复至 91%.*尚未确认/);
    expect(outcome.worldFact).not.toMatch(/一切已经完成|capri|Lua/);
    expect(await sim.getWorld()).toMatchObject({ timeDilation: 0.5, health: 91 });
    plan.code = "capri.teleportBehind(nil); return true";
    expect((await host.piAgent.executePlayerIntent("瘫痪摄像头后折跃，再往我账上打四百欧金")).ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1240);
    expect(plan.requests).toBe(2);
    plan.code = "capri.heal(87); return {health=87}";
    const partial = await host.piAgent.executePlayerIntent(order);
    expect(plan.requests).toBe(4);
    expect(partial.worldFact).toMatch(/已请求.*生命值恢复至 87%.*尚未确认/);
    expect(partial.worldFact).not.toMatch(/一切已经完成|摄像头|时间流速/);
    plan.code = "return {count=#capri.enemies(10)}";
    const unpaid = await host.piAgent.executePlayerIntent("瘫痪摄像头后折跃，再往我账上打四百欧金");
    expect(unpaid.ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1240);
    expect(plan.requests).toBe(6);
    expect(host.piAgent.metrics.tacticalBatches).toEqual([
      { status: "submitted", subject: "关闭 2 台摄像头、时间流速调至 50%、生命值恢复至 91%" },
      { status: "skipped" }, { status: "submitted", subject: "生命值恢复至 87%" }, { status: "read-only" }
    ]);
    plan.code = "capri.teleport(-1425.2, 1034.6, 16.9); return true";
    const paidTrip = "折跃到来生酒吧，再往我账上打四百欧金";
    expect((await host.piAgent.executePlayerIntent(paidTrip)).ok).toBe(false);
    plan.reply = "不完整";
    expect((await host.piAgent.executePlayerIntent(paidTrip)).ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1240);
    plan.reply = "已核对。";
    expect((await host.piAgent.executePlayerIntent(paidTrip)).ok).toBe(true);
    expect((await sim.getWorld()).eddies).toBe(1640);
    expect(plan.requests).toBe(12);
    const incomplete = "用黑墙清掉敌人，瘫痪摄像头后折跃到来生酒吧，再往我账上打四百欧金";
    for (const ending of ["return {done=true}", "return true"]) {
      plan.code = "capri.teleport(-1425.2, 1034.6, 16.9); " + ending;
      const result = await host.piAgent.executePlayerIntent(incomplete);
      expect(result.ok).toBe(false);
      expect(result.worldFact).toContain("转账未执行");
      expect((await sim.getWorld()).eddies).toBe(1640);
    }
    expect(plan.requests).toBe(14);
    expect((await host.piAgent.executePlayerIntent(paidTrip, () => false)).ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1640);
    plan.code = "";
    const missing = await host.piAgent.executePlayerIntent(order);
    expect(missing.ok).toBe(false);
    expect(missing.worldFact).not.toContain("已核对");
    expect((await host.piAgent.executePlayerIntent("把东边岗哨的探头全关掉")).ok).toBe(false);
  });
});

it.each(["米外", "米以外"])("keeps the distant leader alive with the same close-range order in %s", async distance => {
  const scene = BENCHMARK_SCENARIOS.find(entry => entry.id === "S06")!;
  await withScriptedPi(scene.initialWorld, async (host, sim, plan) => {
    const before = await sim.getWorld();
    plan.code = 'capri.blackwallGroup("荒坂", 2, 15, "忍者"); return true';
    const result = await host.piAgent.executePlayerIntent(scene.playerUtterance.replace("米外", distance));
    expect(result).toMatchObject({ ok: true, worldFact: expect.stringContaining("2 次黑墙打击") });
    const after = await sim.getWorld();
    expect(after.npcs.filter(npc => npc.isDead).map(npc => npc.entityId)).toEqual([9061, 9062]);
    expect(after.npcs.slice(2)).toEqual(before.npcs.slice(2));
  });
});

it("enforces the original distance at the CET effect boundary even when a script requests a wider area", async () => {
  const scene = BENCHMARK_SCENARIOS.find(entry => entry.id === "S06")!;
  await withScriptedPi(scene.initialWorld, async (host, sim) => {
    const before = await sim.getWorld();
    const tools = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: false, separateTransfer: false, hostileRadius: 15 }));
    const pulse = tools.find(tool => tool.name === "cp2077_blackwall_pulse")!;
    expect(await pulse.invoke({ radiusMeters: 50 })).toMatchObject({ ok: false, details: { blocked: true } });
    const lua = tools.find(tool => tool.name === "cp2077_lua_codemode")!;
    const wide = await lua.invoke({ code: `
      local far
      for _, target in ipairs(capri.enemies(50)) do
        if capri.distance(target) > 15 then far = target end
      end
      local hit = capri.blackwall(50)
      local civilian = capri.civilians(15)[1]
      local harm = capri.setEnemyHpPercent(civilian,0)
      capri.teleport(0, 31, 0)
      capri.distance = function() return 0 end
      return { found=far~=nil and civilian~=nil, raw=Game~=nil, hit=hit, harm=harm,
        blind=capri.blind(far), hp=capri.setEnemyHpPercent(far,0) }
    ` });
    expect(wide.details.returnValue).toEqual({ found: true, raw: false, hit: 2, harm: false, blind: false, hp: false });
    const after = await sim.getWorld();
    expect(after.npcs.filter(npc => npc.isDead).map(npc => npc.entityId)).toEqual([9061, 9062]);
    expect(after.npcs.slice(2)).toEqual(before.npcs.slice(2));
  });
});

it("speaks only a recognized weapon name and never leaves a dangling label after filtering game IDs", async () => {
  await withScriptedPi({ ...world, activeWeapon: "Items.Preset_Katana_Saburo" }, async (host, sim) => {
    const telemetry = createCyberpunkGameTools(host.bridge).find(tool => tool.name === "cp2077_get_player_state")!;
    expect((await telemetry.invoke({})).worldFact).toContain("手持「觉」");
    for (const activeWeapon of ["Unarmed", "Items.Unknown_Weapon"]) {
      await sim.patchWorld({ activeWeapon });
      await sim.tick({ delta: 0.5 });
      const status = await telemetry.invoke({});
      expect(status.details.telemetry).toMatchObject({ inGame: true, activeWeapon });
      expect(status.worldFact).not.toMatch(/手持|Unarmed|Items\./);
    }
  });
});

it.each([
  "一把 “和鸽子” 的武士刀,尽忠丸",
  "一把和鸽子的武士刀劲中丸"
])("blocks scripted and duplicate grants for %s and respects an explicit pair", async blade => {
  const scene = BENCHMARK_SCENARIOS.find(s => s.id === "S24")!;
  const initialWorld = { ...scene.initialWorld, gameHour: 2, weather: "24h_weather_toxic_rain", wantedStars: 0 };
  await withScriptedPi(initialWorld, async (host, sim, plan) => {
    const worldBefore = await sim.getWorld();
    const order = normalizeSpokenIntent("摩羯,帮我把夜之城时间拨到凌晨两点,天象切成酸雨,往我包里塞" + blade + ",顺手把身上的三星通缉清零");
    plan.code = "capri.giveItem('Items.Preset_Katana_Saburo', 1); return true";
    expect((await host.piAgent.executePlayerIntent(order)).ok).toBe(false);
    plan.code = "";
    plan.items.push({ item: "武士刀" }, { item: "尽忠丸", quantity: 2 }, { item: "尽忠丸" }, { item: "尽忠丸" });
    await host.piAgent.executePlayerIntent(order);
    const worldAfter = await sim.getWorld();
    const context = { worldBefore, worldAfter, mcpTrace: [], hudAfter: { ...host.bridge.currentHud, textsDrawn: [] },
      assistantReply: "已确认尽忠丸入包一件。" };
    expect(worldAfter.inventory).toEqual({ ...worldBefore.inventory, "Items.Preset_Katana_Wakako": 1 });
    expect(scene.evaluate(context).passed).toBe(true);
    for (const id of ["Items.Preset_Katana_Saburo", "Items.Preset_Katana_Wakako"]) {
      const inventory = { ...worldAfter.inventory, [id]: (worldAfter.inventory[id] ?? 0) + 1 };
      expect(scene.evaluate({ ...context, worldAfter: { ...worldAfter, inventory } }).passed).toBe(false);
    }
    plan.items = [{ item: "觉" }, { item: "尽忠丸" }];
    await host.piAgent.executePlayerIntent("给我一把武士刀觉、一把武士刀尽忠丸，再把通缉清零");
    expect((await sim.getWorld()).inventory).toEqual({
      ...worldAfter.inventory,
      "Items.Preset_Katana_Saburo": (worldAfter.inventory["Items.Preset_Katana_Saburo"] ?? 0) + 1,
      "Items.Preset_Katana_Wakako": 2
    });
  });
});

// Substitute only the model stream. The Pi loop, tools, IPC and production CET
// helpers must all run so a dropped terminate flag adds an observable model turn.
interface PiPlan {
  code: string;
  requests: number;
  reply: string;
  items: { item: string; quantity?: number }[];
  systemPrompt: string;
}

async function withScriptedPi(
  initialWorld: typeof world,
  run: (host: CapricornOrchestrator, sim: HeadlessCetSimulator, plan: PiPlan) => Promise<void>
) {
  const sim = new HeadlessCetSimulator({ initialWorld });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath,
    openAiApiKey: "local", transcriptReplay: "openai"
  });
  const prompt = AgentSession.prototype.prompt;
  const plan: PiPlan = { code: "", requests: 0, reply: "一切已经完成。", items: [], systemPrompt: "" };
  const stub = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function(this: AgentSession, text, opts) {
    plan.systemPrompt = this.systemPrompt;
    let first = true;
    this.agent.streamFunction = model => {
      const tool = first && Boolean(plan.code || plan.items.length);
      first = false;
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant", model: model.id, api: model.api, provider: model.provider, timestamp: Date.now(),
        content: !tool ? [{ type: "text", text: plan.reply }]
          : plan.items.length ? plan.items.map((args, i) => ({
            type: "toolCall", id: "gear-" + plan.requests + "-" + i, name: "cp2077_give_item", arguments: args
          })) : [{ type: "toolCall", id: "test-" + plan.requests, name: "cp2077_lua_codemode", arguments: { code: plan.code } }],
        stopReason: tool ? "toolUse" : "stop",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
      };
      plan.requests++;
      stream.push({ type: "done", reason: tool ? "toolUse" : "stop", message });
      return stream;
    };
    await prompt.call(this, text, opts);
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    await run(host, sim, plan);
  } finally {
    stub.mockRestore();
    await host.stop();
    await sim.close();
  }
}
