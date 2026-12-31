import path from "node:path";
import { expect, it, vi } from "vitest";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { OpenAiDecisionRouter } from "../src/decisions/openai-decisions.js";
import { CapricornOrchestrator } from "../src/orchestrator.js";

const protectedTurns = [
  "我有多少欧金？", "还有多少欧金", "查余额", "我有300欧金", "欧金", "别给我加欧金",
  "不要加300欧金", "不许给点钱", "给我加300欧金，算了", "取消回血", "不要回血", "先别叫车",
  "别清通缉", "他说给我加300欧金", "你说过要回血", "假如我叫车", "如果清掉通缉会怎样",
  "能回血吗", "帮我解释一下回血", "怎么叫车", "天气会下雨吗", "晴天很好", "给点钱",
  "加-300欧金", "加3.5欧金", "加1000001欧金", "加300还是500欧金", "加300欧金，改成500",
  "别给我武士刀", "我喜欢武士刀", "取消黑墙脉冲", "What is Blackwall Pulse?",
  "刚才回血真快", "叫车很贵", "他让我清通缉", "清通缉再给刀的例子", "清通缉再给刀，等等",
  "能否帮我叫车", "我不再需要回血", "我昨天释放黑墙脉冲了", "清通缉，顺便看看背包"
];

it("keeps questions, negatives, quotes and ambiguous amounts read-only during delegation and fallback", async () => {
  const sim = new HeadlessCetSimulator({ initialWorld: { eddies: 1000, wantedStars: 3, health: 30 } });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false,
    soulPath: path.resolve(import.meta.dirname, "../../SOUL.md")
  });
  try {
    await sim.start();
    sim.startAutoTick();
    await host.start();
    const dispatch = vi.spyOn(host.bridge, "dispatchAction");
    for (const text of protectedTurns) {
      await host.handleUserUtterance(text, "delegation");
      expect(dispatch, text).not.toHaveBeenCalled();
    }
    for (const mode of ["503", "timeout"]) {
      const router = new OpenAiDecisionRouter({
        apiKey: "loopback", timeoutMs: 1,
        fetchFn: async (_url, init) => {
          if (mode === "503") return new Response(null, { status: 503 });
          await new Promise(resolve => init?.signal?.addEventListener("abort", resolve, { once: true }));
          throw new Error("timeout");
        }
      });
      const evaluate = vi.spyOn(host.decisionRouter, "evaluateTurn").mockImplementation(router.evaluateTurn.bind(router));
      for (const text of protectedTurns) {
        await host.handleUserUtterance(text, "delegation");
        expect(dispatch, mode + text).not.toHaveBeenCalled();
      }
      evaluate.mockRestore();
    }
    expect(await host.handleUserUtterance("我有多少欧金？", null)).toContain("1000");
    expect(await host.handleUserUtterance("给点钱", null)).toContain("多少");
    await host.handleUserUtterance("加 300 欧金", null);
    const count = (await sim.getWorld()).inventory["Items.Preset_Katana_Saburo"] ?? 0;
    await host.handleUserUtterance("帮我把通缉清掉，再给我背包里塞一把趁手的武士刀！", null);
    expect(await sim.getWorld()).toMatchObject({ eddies: 1300, wantedStars: 0, health: 30,
      inventory: { "Items.Preset_Katana_Saburo": count + 1 } });
    expect(dispatch).toHaveBeenCalledTimes(3);
    await sim.patchWorld({ wantedStars: 2 });
    const full = await host.handleUserUtterance("清通缉再给刀", "short");
    expect(full).toMatch(/清通缉.*已确认.*装备刀.*已确认/);
    expect(await sim.getWorld()).toMatchObject({ wantedStars: 0,
      inventory: { "Items.Preset_Katana_Saburo": count + 2 } });

    await sim.patchWorld({ wantedStars: 1 });
    expect((await sim.evalModChunk("Game.AddToInventory = function() return true end")).ok).toBe(true);
    const partial = await host.handleUserUtterance("清通缉再给刀再回血", null);
    expect(partial).toMatch(/清通缉.*已确认.*装备刀.*未确认.*回血未执行/);
    expect(await sim.getWorld()).toMatchObject({ wantedStars: 0, health: 30,
      inventory: { "Items.Preset_Katana_Saburo": count + 2 } });
    expect(dispatch).toHaveBeenCalledTimes(7);
  } finally {
    await host.stop();
    await sim.close();
  }
});
