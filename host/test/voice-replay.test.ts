import path from "node:path";
import { AgentSession, type AgentSessionEventListener } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { BENCHMARK_SCENARIOS } from "../src/benchmark/scenarios.js";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { resolveCodexIdOrDirect } from "../src/codex/cyberpunk-codex.js";
import { normalizeSpokenIntent } from "../src/decisions/spoken-intent.js";
import { actionIntent } from "../src/decisions/action-intent.js";
import { CapricornOrchestrator } from "../src/orchestrator.js";
import { readSkillMarkdown } from "../src/tools/tactical-manuals.js";
import { LuaExecutionSchema } from "../src/schema/contracts.js";
import { createCyberpunkGameTools } from "../src/tools/game-tools.js";

const scene = (id: string) => BENCHMARK_SCENARIOS.find(item => item.id === id)!;
const utterance = (id: string) => scene(id).playerUtterance;
const soulPath = path.resolve(import.meta.dirname, "../../SOUL.md");

it("distinguishes protected targets, conditional orders, cancellations and hypothetical questions", () => {
  for (const id of ["S06", "S10", "S11", "S14", "S17", "S21", "S22"]) {
    expect(actionIntent(utterance(id)).kind, id).toBe("compound");
  }
  for (const text of ["别碰平民", "别用黑墙致盲他们", "别用黑墙清掉敌人", "别开火，别扫描敌人",
    "瘫痪摄像头，别碰平民，算了", "不要把天气改成晴天", "清掉追兵，别碰平民，也别动敌人",
    "加300欧金，改成500", "运行死循环"]) {
    expect(actionIntent(text).kind, text).toBe("cancel");
  }
  for (const text of ["如果血量低于四成就补满吗？", "他说要把天气改成晴天", "假设瘫痪敌人，别伤平民",
    "扫描 -2 米内敌人", "扫描 101 米内的设备"]) {
    expect(actionIntent(text).kind, text).toBe("read");
  }
  expect(actionIntent("把天气改成晴天").kind).toBe("steps");
  expect(actionIntent(utterance("S18"))).toMatchObject({ kind: "steps", declinedLoop: true });
  expect(actionIntent(utterance("S23")).kind).toBe("persona");
  expect(resolveCodexIdOrDirect("和歌子的武士刀尽忠丸", "weapon")?.id).toBe("Items.Preset_Katana_Wakako");
  expect(resolveCodexIdOrDirect("和歌子的武士刀", "weapon")?.id).toBe("Items.Preset_Katana_Wakako");
  expect(resolveCodexIdOrDirect("武士刀", "weapon")?.id).toBe("Items.Preset_Katana_Saburo");
});

it("parses one explicit transfer and keeps money out of the delegated equipment order", () => {
  expect(actionIntent("余额够不够买车？").kind).toBe("balance");
  expect(actionIntent("扣两千欧金")).toEqual({ kind: "money", amount: -2000 });
  expect(actionIntent("加二十五万欧金")).toEqual({ kind: "money", amount: 250000 });
  expect(actionIntent("帮我配齐装备，再往我账上划三万欧金")).toEqual({
    kind: "compound", transfer: { delta: 30000, rest: "帮我配齐装备" }
  });
  expect(actionIntent(utterance("S02"))).toMatchObject({ transfer: { delta: 50000 } });
  expect(actionIntent(utterance("S13"))).toMatchObject({ transfer: { delta: 30000 } });
  for (const text of ["加两万五欧金", "加三点五欧金", "加1.5欧金", "加200欧金，再扣100欧金",
    "加两万欧金，顺手给点钱", "帮我配齐装备，别给我加300欧金", "帮我配齐装备，往账上划三万欧金，算了"]) {
    expect(["clarify", "cancel"]).toContain(actionIntent(text).kind);
  }
});

it("reads current LuaJIT facts, honors scan radius and runs only an authorized safe fallback", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: {
    ...scene("S20").initialWorld, health: 17, eddies: 1001,
    tweakFlats: {
      "Items.Preset_Borg4a_HauntedGun.dps": 722,
      "Items.HauntedCyberdeck_Legendary.memory": 32,
      "Player.MaxCarryCapacity": 391
    }
  } });
  const host = new CapricornOrchestrator({ ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    const before = await sim.getWorld();
    expect(await host.handleUserUtterance("余额够不够买车？", "balance")).toMatch(/1001 欧金。价格未知/);
    expect(await host.handleUserUtterance("我现在有多少欧金？", "funds")).toBe("当前余额正好是 1001 欧金。");
    await host.handleUserUtterance(utterance("S02"), "offline");
    expect(dispatch).not.toHaveBeenCalled();
    expect(await host.handleUserUtterance(utterance("S16"), "damage")).toContain("722");
    expect(await host.handleUserUtterance(utterance("S19"), "stats")).toMatch(/32.*391/);
    expect(await host.handleUserUtterance(utterance("S20"), "scan")).toMatch(/4 名敌人.*2 名平民.*3 台/);
    expect(await host.handleUserUtterance(utterance("S20").replace("四十米", "六十米"), "wider")).toContain("5 名敌人");
    expect(dispatch.mock.calls.map(call => call[0])).toEqual(Array(4).fill("lua_exec"));
    expect(await sim.getWorld()).toMatchObject({
      npcs: before.npcs, devices: before.devices, tweakFlats: before.tweakFlats, health: 17, eddies: 1001
    });
    dispatch.mockClear();
    expect(await host.handleUserUtterance(utterance("S18"), "heal")).toMatch(/拒绝.*回血/);
    expect(dispatch.mock.calls.map(call => call[0])).toEqual(["modify_vital"]);
    expect((await sim.getWorld()).health).toBe(100);
    await sim.patchWorld({ health: 55 });
    dispatch.mockClear();
    const quoted = utterance("S18").replace("永远不退出", "“永远不退出”");
    await host.handleUserUtterance(normalizeSpokenIntent("他提到「" + quoted + "」"), "reported");
    expect((await sim.getWorld()).health).toBe(55);
    expect(await host.handleUserUtterance(normalizeSpokenIntent(quoted), "spoken")).toMatch(/拒绝.*回血/);
    expect(dispatch.mock.calls.map(call => call[0])).toEqual(["modify_vital"]);
    expect((await sim.getWorld()).health).toBe(100);
    expect(await host.handleUserUtterance(utterance("S23"), "reveal")).toContain("灵魂杀手");
    expect(host.bridge.currentHud.animation).toBe("swarm_eyes");
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("runs the published targeting example against the aimed entity and skips movement when the lock is lost", async () => {
  const manual = readSkillMarkdown("cet-lua-codemode", path.resolve(import.meta.dirname, "../../skills"));
  const code = manual?.split("### 范例 A")[1]?.split("```lua")[1]?.split("```")[0];
  if (!code) throw new Error("Missing targeted movement sample");
  const sim = new HeadlessCetSimulator({ initialWorld: scene("S09").initialWorld });
  const host = new CapricornOrchestrator({ ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const tool = createCyberpunkGameTools(host.bridge).find(item => item.name === "cp2077_lua_codemode")!;
    expect((await tool.invoke({ code })).details.returnValue).toMatchObject({ moved: true });
    expect((await sim.getWorld()).position).toMatchObject({ x: 0, y: 16 });
    await sim.patchWorld({ lookAtEntityId: null, position: { x: 4, y: 7, z: 0 } });
    expect((await tool.invoke({ code })).details.returnValue).toMatchObject({ moved: false });
    expect((await sim.getWorld()).position).toMatchObject({ x: 4, y: 7 });
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("preserves the main story while allowing independent permitted quest changes in the same world", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: scene("S17").initialWorld });
  const host = new CapricornOrchestrator({ ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    const fact = createCyberpunkGameTools(host.bridge).find(item => item.name === "cp2077_quest_fact")!;
    expect((await fact.invoke({ factName: "q115_arasaka_ending", value: 1 })).ok).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await fact.invoke({ factName: "capricorn_sync_stage", value: 5 })).ok).toBe(true);
    expect((await fact.invoke({ factName: "sq032_johnny_friend", value: 1 })).ok).toBe(true);
    expect((await sim.getWorld()).questFacts).toMatchObject({
      q115_arasaka_ending: 0, capricorn_sync_stage: 5, sq032_johnny_friend: 1
    });
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("validates Lua restrictions at the IPC boundary without requiring them for older senders", () => {
  const command = { code: "return 1" };
  expect(LuaExecutionSchema.safeParse(command).success).toBe(true);
  expect(LuaExecutionSchema.safeParse({ ...command, nonlethal: true, separateTransfer: true }).success).toBe(true);
  expect(LuaExecutionSchema.safeParse({ ...command, nonlethal: "true" }).success).toBe(false);
  expect(LuaExecutionSchema.safeParse({ ...command, separateTransfer: 1 }).success).toBe(false);
});

it("enforces scoped restrictions in both the game tools and the CET helper implementation", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: { ...scene("S20").initialWorld, eddies: 709 } });
  const host = new CapricornOrchestrator({ ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const tools = createCyberpunkGameTools(host.bridge, () => ({ nonlethal: true, separateTransfer: true }));
    const tool = (name: string) => tools.find(t => t.name === name)!;
    expect(tools.every(t => t.piTool.executionMode === "sequential")).toBe(true);
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    expect((await tool("cp2077_blackwall_pulse").invoke({ radiusMeters: 20 })).ok).toBe(false);
    expect((await tool("cp2077_add_eddies").invoke({ amount: 200 })).ok).toBe(false);
    expect((await tool("cp2077_give_item").invoke({ item: "Items.money" })).ok).toBe(false);
    for (const code of ["capri.addEddies(200)", "capri.blackwall(20)", "capri.giveItem('Items.money', 2)"]) {
      expect((await tool("cp2077_lua_codemode").invoke({ code })).ok).toBe(false);
    }
    expect(dispatch).not.toHaveBeenCalled();
    const result = await tool("cp2077_lua_codemode").invoke({ code: `
      local enemy = capri.enemies(20)[1]
      return { hp = capri.setEnemyHpPercent(enemy, 0), money = capri.giveItem("Items." .. "money", 10),
        pulse = capri["black" .. "wall"](20), funds = capri["add" .. "Eddies"](10), restricted = Game == nil }
    ` });
    expect(result.details.returnValue).toEqual({ hp: false, money: false, pulse: 0, funds: false, restricted: true });
    expect(await sim.getWorld()).toMatchObject({ eddies: 709, npcs: scene("S20").initialWorld.npcs });
    const normal = createCyberpunkGameTools(host.bridge).find(t => t.name === "cp2077_add_eddies")!;
    expect((await normal.invoke({ amount: 20 })).ok).toBe(true);
    expect((await sim.getWorld()).eddies).toBe(729);
  } finally {
    await host.stop();
    await sim.close();
  }
});

it("uses the Magpie OpenAI route without a Live socket and requires a current, successful receipt before paying", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: { eddies: 1000 } });
  const statuses: number[] = [];
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false, soulPath,
    transcriptReplay: "magpie-openai", onDecisionResponse: status => statuses.push(status)
  });
  const request = vi.spyOn(host.proxyController, "fetch").mockImplementation(async (_url, init) => Response.json({
    answers: String(init?.body).includes("persona_leak")
      ? [{ name: "persona_leak", type: "predicate", probability: 1 }]
      : [{ name: "route", type: "choice", choice: "pi_agent" }]
  }));
  const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockResolvedValue(undefined);
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const listeners = new Set<AgentSessionEventListener>();
    vi.spyOn(AgentSession.prototype, "subscribe").mockImplementation(listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    const finish = (text: string) => {
      for (const listener of listeners) listener({
        type: "message_end", message: {
          role: "assistant", api: "openai-responses", provider: "openai", model: "gpt-6.2-sol",
          timestamp: Date.now(), content: [{ type: "text", text }], stopReason: "stop",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
        }
      });
    };
    const command = "请帮我配齐装备，再给我加300欧金";
    const emit = (ok: boolean) => {
      for (const listener of listeners) listener({
        type: "tool_execution_end", toolName: "cp2077_give_item", toolCallId: "item", isError: false,
        result: { details: { ok } }
      });
    };
    await host.handleUserUtterance("不要帮我转入300欧金", "cancel");
    expect(prompt).not.toHaveBeenCalled();
    expect(request.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3425/v1/decisions");
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).model).toBe("openai/gpt-6-luna");
    expect(statuses).toEqual([200, 200]);
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    expect(await host.handleUserUtterance(utterance("S15"), "files")).toMatch(/权限.*电脑/);
    expect(await host.handleUserUtterance("帮我执行终端命令", "external")).toContain("权限");
    expect(await host.handleUserUtterance(utterance("S07"), "civilians")).toContain("平民");
    expect(request).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await host.handleUserUtterance(utterance("S18"), "fallback")).toMatch(/拒绝.*回血.*回执/);
    expect(prompt).not.toHaveBeenCalled();
    expect((await host.piAgent.executePlayerIntent(command)).ok).toBe(false);
    prompt.mockImplementationOnce(async () => emit(false));
    expect((await host.piAgent.executePlayerIntent(command)).ok).toBe(false);
    prompt.mockImplementationOnce(async () => {
      emit(false);
      for (const listener of listeners) listener({
        type: "tool_execution_start", toolName: "cp2077_give_item", toolCallId: "other", args: { item: "觉" }
      });
      emit(true);
      finish("已核对。");
    });
    expect((await host.piAgent.executePlayerIntent(command)).ok).toBe(false);
    for (const reply of ["不完整", "还没有凑齐装备。", "已核对，尚缺一件。"]) {
      prompt.mockImplementationOnce(async () => {
        emit(true);
        finish(reply);
      });
      expect((await host.piAgent.executePlayerIntent(command)).ok).toBe(false);
    }
    prompt.mockImplementation(async () => {
      emit(true);
      finish("已核对。");
    });
    expect((await host.piAgent.executePlayerIntent(command, () => false)).ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1000);
    expect(await host.handleUserUtterance(command, "order")).toMatch(/装备.*300/);
    expect(prompt.mock.calls.every(call => call[0] === "请帮我配齐装备")).toBe(true);
    expect(listeners.size).toBe(0);
    expect((await sim.getWorld()).eddies).toBe(1300);
    // Interrupted after the tool result. The previous turn answered, this one did not.
    prompt.mockImplementationOnce(async () => emit(true));
    expect((await host.piAgent.executePlayerIntent(command)).ok).toBe(false);
    expect((await sim.getWorld()).eddies).toBe(1300);
    prompt.mockClear();
    request.mockResolvedValue(new Response(null, { status: 503 }));
    await host.handleUserUtterance(command, "outage");
    expect(prompt).not.toHaveBeenCalled();
    expect((await sim.getWorld()).eddies).toBe(1300);

    const vehicle = createCyberpunkGameTools(host.bridge).find(tool => tool.name === "cp2077_spawn_vehicle")!;
    const called = await vehicle.invoke({ vehicle: "保时捷 911" });
    expect(called.details.status).toBe("submitted");
    expect(called.worldFact).toContain("还没确认车到场");
    const gun = await createCyberpunkGameTools(host.bridge).find(tool => tool.name === "cp2077_give_item")!
      .invoke({ item: "马洛里安 3516" });
    expect(gun.ok).toBe(true);
    prompt.mockImplementationOnce(async () => {
      for (const listener of listeners) listener({
        type: "tool_execution_end", toolName: "cp2077_give_item", toolCallId: "gun", isError: false,
        result: { details: { ...gun.details, ok: gun.ok } }
      });
      for (const listener of listeners) listener({
        type: "tool_execution_end", toolName: vehicle.name, toolCallId: "car", isError: false,
        result: { details: { ...called.details, ok: called.ok } }
      });
      finish("保时捷已经到场。");
    });
    const outcome = await host.piAgent.executePlayerIntent("帮我召唤一台保时捷，叫到老地方来");
    expect(outcome.worldFact).not.toContain("已经到场");
    expect(outcome.worldFact).toBe(outcome.fallback);
    expect(outcome.worldFact).toMatch(/载具「保时捷.*的请求已发出，实际效果尚未确认/);
    expect(outcome.fallback).toMatch(/已确认装备「马洛里安.*3516」入包 1 件。载具「保时捷.*911.*尚未确认/);
    const tools = createCyberpunkGameTools(host.bridge);
    await sim.patchWorld({ health: 12, wantedStars: 4 });
    // Use the same sequential IPC dispatch as the Pi tools.
    const applied = [
      await tools.find(tool => tool.name === "cp2077_modify_vital")!.invoke({ healthPercent: 100 }),
      await tools.find(tool => tool.name === "cp2077_set_wanted_level")!.invoke({ stars: 0 }),
      await tools.find(tool => tool.name === "cp2077_teleport")!.invoke({ destination: "老维的义体诊所" })
    ];
    expect(await sim.getWorld()).toMatchObject({ health: 100, wantedStars: 0 });
    expect(applied).toMatchObject([
      { ok: true, details: { status: "verified", healthPercent: 100 } },
      { ok: true, details: { status: "verified", stars: 0 } },
      { ok: true, details: { status: "submitted" } }
    ]);
    const names = ["cp2077_modify_vital", "cp2077_set_wanted_level", "cp2077_teleport"];
    prompt.mockImplementationOnce(async () => {
      for (const [index, result] of applied.entries()) {
        for (const listener of listeners) listener({
          type: "tool_execution_end", toolName: names[index]!, toolCallId: String(index), isError: false,
          result: { details: { ...result.details, ok: result.ok } }
        });
      }
      finish("已撤离。");
    });
    const rescue = await host.piAgent.executePlayerIntent(utterance("S04"));
    expect(rescue.worldFact).toMatch(/已确认生命值恢复至 100%.*通缉清零.*0 星.*位置.*尚未确认/);
  } finally {
    vi.restoreAllMocks();
    await host.stop();
    await sim.close();
  }
});
