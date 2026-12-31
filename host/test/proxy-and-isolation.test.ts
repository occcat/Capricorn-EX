import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OpenAiDecisionRouter } from "../src/decisions/openai-decisions.js";
import { containsPersonaLeak, sanitizeToWorldFact } from "../src/decisions/persona-isolation.js";
import { ConversationMemoryStore } from "../src/memory/memory-store.js";
import {
  ProxyController,
  parseMacScutilProxy,
  parseWindowsInternetSettings,
  shouldBypassHost
} from "../src/proxy/system-proxy.js";
import { ModSettingsSchema, PlayerTelemetrySchema } from "../src/schema/contracts.js";

describe("ModSettingsSchema & default direct proxy", () => {
  it("defaults proxyMode strictly to direct with zero hardcoded ports", () => {
    const parsed = ModSettingsSchema.parse({});
    expect(parsed.proxyMode).toBe("direct");
    expect(parsed.customProxyUrl).toBe("");
    expect(parsed.allowSwarmEyes).toBe(true);
  });
});

describe("System proxy parsers & ProxyController hot switching", () => {
  it("parses Windows Internet Settings registry single and multi-scheme proxies", () => {
    const regSingle = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    127.0.0.1:7890",
      "    ProxyOverride  REG_SZ    localhost;127.*;<local>"
    ].join("\r\n");

    const single = parseWindowsInternetSettings(regSingle);
    expect(single.proxyUrl).toBe("http://127.0.0.1:7890");
    expect(single.noProxy).toEqual(["localhost", "127.*"]);

    const regDisabled = regSingle.replace("0x1", "0x0");
    expect(parseWindowsInternetSettings(regDisabled).proxyUrl).toBeUndefined();

    const regMulti = [
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:7890"
    ].join("\r\n");
    expect(parseWindowsInternetSettings(regMulti).proxyUrl).toBe("http://127.0.0.1:7890");
  });

  it("parses macOS scutil --proxy dictionary output", () => {
    const sample = `<dictionary> {
  ExceptionsList : <array> {
    0 : *zhihu.com
    1 : localhost
    2 : 127.*
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}`;
    const parsed = parseMacScutilProxy(sample);
    expect(parsed.proxyUrl).toBe("http://127.0.0.1:7890");
    expect(shouldBypassHost("www.zhihu.com", parsed.noProxy)).toBe(true);
    expect(shouldBypassHost("api.openai.com", parsed.noProxy)).toBe(false);
  });

  it("hot-switches between direct (default) and system proxy without restart", async () => {
    const controller = new ProxyController({
      platform: "win32",
      env: {},
      runCommand: async () =>
        "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n"
    });

    expect(controller.snapshot.mode).toBe("direct");
    expect(controller.wsAgentFor("wss://api.openai.com/v1/live/sessions")).toBeUndefined();

    const switched = await controller.configure("system");
    expect(switched.changed).toBe(true);
    expect(switched.resolved.proxyUrl).toBe("http://127.0.0.1:7890");
    expect(switched.resolved.source).toBe("windows-registry");
    expect(controller.wsAgentFor("wss://api.openai.com/v1/live/sessions")).toBeDefined();
    expect(controller.wsAgentFor("ws://127.0.0.1:9000/ws")).toBeUndefined();

    const backToDirect = await controller.configure("direct");
    expect(backToDirect.changed).toBe(true);
    expect(controller.wsAgentFor("wss://api.openai.com/v1/live/sessions")).toBeUndefined();
    await controller.close();
  });
});

describe("PersonaIsolationGate & OpenAiDecisionRouter", () => {
  it("strips TweakDB IDs, Lua/MCP jargon, JSON and AI clichés from tool outcomes", () => {
    const raw =
      '作为一个 AI 语言模型，已为您调用工具 cp2077_give_item 执行 Game.AddToInventory("Items.Preset_Katana_Saburo", 1) {"ok":true}，把武士刀「觉」塞进背包 (-1241.55, 893.12, 42.10)。';
    expect(containsPersonaLeak(raw)).toBe(true);
    const cleaned = sanitizeToWorldFact(raw, "神经回路同步完成：装备已写入宿主背包。");
    expect(cleaned.hadTechnicalLeak).toBe(true);
    expect(cleaned.cleanFact).not.toMatch(/Items\.|cp2077_|作为一个 AI|AddToInventory|\{"ok"/);
    expect(cleaned.cleanFact).toContain("武士刀「觉」");
  });

  it("evaluates structured OpenAI /v1/decisions responses and respects swarm_eyes toggle", async () => {
    const calls: unknown[] = [];
    const router = new OpenAiDecisionRouter({
      apiKey: "sk-test",
      baseUrl: "http://127.0.0.1:19999",
      allowSwarmEyes: () => false,
      fetchFn: async (_url, init) => {
        calls.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            answers: [
              { name: "route", type: "choice", choice: "pi_agent", confidence: 0.9,
                probabilities: [{ value: "pi_agent", probability: 0.95 }, { value: "chat_only", probability: 0.05 }] },
              { name: "animation", type: "choice", choice: "swarm_eyes" },
              { name: "glitch_level", type: "score", score: 2.1, probabilities: [{ label: "unstable", value: 2, probability: 0.9 }] },
              { name: "memory_category", type: "choice", choice: "preference" }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
    });

    const telemetry = PlayerTelemetrySchema.parse({ inGame: true, inCombat: true, health: 120, maxHealth: 200 });
    const decision = await router.evaluateTurn("我最喜欢用武士刀砍荒坂特工，给我配一把", telemetry);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: "gpt-6-luna",
      input: [{ role: "user", content: [
        { type: "input_text", text: expect.any(String) },
        { type: "input_text", text: expect.stringContaining('"healthRatio":0.6') }
      ] }],
      questions: [
        { choices: [{ value: "chat_only" }, { value: "fast_action" }, { value: "pi_agent" }] },
        { choices: expect.arrayContaining([{ value: "thinking" }]) },
        { levels: [{ label: "calm" }, { label: "subtle" }, { label: "unstable" }, { label: "overload" }] },
        { choices: expect.arrayContaining([{ value: "preference" }]) }
      ]
    });
    expect(decision.source).toBe("openai-decisions");
    expect(decision.route).toBe("pi_agent");
    // swarm_eyes was disallowed by setting, so router must clamp to safe combat fallback!
    expect(decision.animation).not.toBe("swarm_eyes");
    expect(decision.memoryCategory).toBe("preference");
    await router.evaluateTurn("更新两个白名单节点，跳过锁住的主线。", telemetry, true);
    expect(calls[1]).toMatchObject({
      input: [{ content: [expect.anything(), { text: expect.stringContaining('"compoundRequest":true') }] }],
      questions: expect.arrayContaining([expect.objectContaining({
        name: "route", instructions: expect.stringContaining("protected quest nodes")
      })])
    });
  });
});

it("allows cold route startup without extending the persona gate or replaying an aborted request", async () => {
  const deadlines = vi.spyOn(AbortSignal, "timeout");
  try {
    const fetchFn = vi.fn(async () => {
      throw new DOMException("deadline", "TimeoutError");
    });
    for (const timeoutMs of [undefined, 17]) {
      const failures: string[] = [];
      const router = new OpenAiDecisionRouter({
        apiKey: "unit", timeoutMs, fetchFn,
        onFallback: failure => failures.push(failure.stage + " " + failure.reason)
      });
      expect((await router.evaluateTurn("配齐装备并转账")).source).toBe("local-fallback");
      expect(await router.isolateWorldOutcome("请求已发出。", "结果未知。")).toBe("请求已发出。");
      expect(failures).toEqual(["route timeout", "persona timeout"]);
    }
    expect(deadlines.mock.calls.map(call => call[0])).toEqual([4000, 2500, 17, 17]);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  } finally {
    deadlines.mockRestore();
  }
});

it("distinguishes an explicit refusal from a malformed response or transport outage without exposing raw errors", async () => {
  const failures: string[] = [];
  const responses = [
    Response.json({ answers: [{ name: "route", type: "refusal" }] }),
    Response.json({ answers: [] }),
    Response.json({ answers: "invalid" }),
    new Response("broken"),
    new Response(null, { status: 502 })
  ];
  const router = new OpenAiDecisionRouter({
    apiKey: "unit",
    onFallback: event => failures.push(event.stage + " " + event.reason),
    fetchFn: async () => {
      const response = responses.shift();
      if (!response) throw new Error("sensitive network detail");
      return response;
    }
  });
  await router.evaluateTurn("权限");
  await router.isolateWorldOutcome("已收到请求。", "状态未知。");
  for (let i = 0; i < 4; i++) await router.evaluateTurn("天气");
  expect(failures).toEqual(["route refused", "persona missing-answer", "route schema", "route invalid-json", "route http", "route network"]);
});

it("does not count missing, refused or invalid route choices as an online classification", async () => {
  for (const answers of [[], [{ name: "route", type: "refusal" }], [{ name: "route", type: "choice", choice: "other" }]]) {
    const router = new OpenAiDecisionRouter({
      apiKey: "unit", fetchFn: async () => Response.json({ answers })
    });
    expect((await router.evaluateTurn("补血")).source).toBe("local-fallback");
  }
});

describe("ConversationMemoryStore", () => {
  it("persists, recalls by relevance, and clears idempotently by nonce", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "capricorn-mem-"));
    try {
      const store = new ConversationMemoryStore(path.join(tempDir, "memories.json"));
      await store.record({ category: "preference", summary: "宿主偏爱用武士刀『觉』配合斯安威斯坦近战突袭", district: "Watson" });
      await store.record({ category: "promise", summary: "答应摩羯今晚去来生酒吧天台看霓虹雨", district: "Little China" });

      const recalled = await store.recall("给我配一把趁手的近战武士刀");
      expect(recalled[0]?.summary).toContain("武士刀");

      expect(await store.clearIfNonceAdvanced(0)).toBe(false);
      expect(store.count).toBe(2);
      expect(await store.clearIfNonceAdvanced(1)).toBe(true);
      expect(store.count).toBe(0);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
