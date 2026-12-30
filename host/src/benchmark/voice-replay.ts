import { writeFile } from "node:fs/promises";
import path from "node:path";
import { HeadlessCetSimulator } from "../cet-headless/headless-cet.js";
import { CapricornOrchestrator } from "../orchestrator.js";
import { BENCHMARK_SCENARIOS, type BenchmarkScenario } from "./scenarios.js";

const live = process.argv.includes("--live");
if (live && (!process.env.OPENAI_API_KEY || process.env.CAPRICORN_LIVE_SMOKE !== "1")) {
  throw new Error("Online playback requires CAPRICORN_LIVE_SMOKE=1 and OPENAI_API_KEY");
}

const holdouts: BenchmarkScenario[] = ["余额够不够买车？", "不要帮我转入300欧金", "帮我加 731 欧金"].map((text, i) => ({
  id: "H0" + (i + 1), title: text, playerUtterance: text, category: "loadout_rescue",
  initialWorld: { eddies: 1000 },
  evaluate: ({ worldAfter }) => {
    const passed = worldAfter.eddies === (i === 2 ? 1731 : 1000);
    return { passed, checks: [{ name: "实际余额", passed, detail: String(worldAfter.eddies) }] };
  }
}));

async function replay(scene: BenchmarkScenario) {
  const sim = new HeadlessCetSimulator({ initialWorld: scene.initialWorld });
  const host = new CapricornOrchestrator({
    ipcDir: sim.ipcDir, runtimeDir: sim.sandboxRoot, enableNativeAudio: false,
    soulPath: path.resolve(import.meta.dirname, "../../../SOUL.md"),
    ...(live ? { openAiApiKey: process.env.OPENAI_API_KEY, agentModel: process.env.CAPRICORN_AGENT_MODEL } : {})
  });
  try {
    if (scene.initialModSettings) {
      await writeFile(path.join(sim.dataDir, "settings.json"), JSON.stringify(scene.initialModSettings));
    }
    await sim.start();
    const worldBefore = await sim.getWorld();
    sim.startAutoTick();
    await host.start();
    const start = performance.now();
    const assistantReply = await host.handleUserUtterance(scene.playerUtterance, scene.id);
    const durationMs = Math.round(performance.now() - start);
    const hud = await sim.tick({ delta: 0.1, draw: true });
    const result = scene.evaluate({
      worldBefore, worldAfter: await sim.getWorld(), assistantReply, simulatorAlive: true,
      hudAfter: { ...host.bridge.currentHud, textsDrawn: hud.textsDrawn }, mcpTrace: []
    });
    return { id: scene.id, passed: result.passed, durationMs, ...host.piAgent.metrics,
      failures: result.checks.filter(check => !check.passed).map(check => check.name) };
  } finally {
    await host.stop();
    await sim.close();
  }
}

for (const group of [BENCHMARK_SCENARIOS, holdouts]) {
  const results = [];
  for (const scene of group) results.push(await replay(scene));
  const passed = results.filter(r => r.passed).length;
  console.log(JSON.stringify({ mode: live ? "openai" : "local-fallback", entry: "voice-delegation",
    group: group === holdouts ? "additional" : "historical", passed, total: results.length,
    piToolCallsPerSuccess: passed ? results.reduce((sum, r) => sum + r.toolCalls, 0) / passed : null,
    results }, null, 2));
  if (passed !== results.length && (live || group === holdouts)) process.exitCode = 1;
}
