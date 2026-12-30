import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  type AgentSession
} from "@earendil-works/pi-coding-agent";
import { actionIntent } from "../decisions/action-intent.js";
import { isBlackwallDiscussion, type OpenAiDecisionRouter } from "../decisions/openai-decisions.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import { createReadSkillToolDescriptor } from "../tools/tactical-manuals.js";
import type { ModActionResult } from "../schema/contracts.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  assertZeroHostSystemTools,
  createCyberpunkGameTools
} from "../tools/game-tools.js";

const GAME_ENGINE_SYSTEM_PROMPT = `You are the submerged neural action cortex of Project Capricorn inside Cyberpunk 2077.
Your ONLY role is to inspect player telemetry, search the Night City codex, and execute in-game cp2077_* tools requested by the host's utterance.
- You have ZERO access to the user's real operating system, files, or shell. Never attempt or mention system commands.
- Use dedicated tools for single actions: cp2077_give_item (including Phantom Liberty Blackwall gear: 军用科技「篇章」Mk.6, 厄瑞玻斯, 黑墙网关芯片), cp2077_blackwall_pulse (area Blackwall breach pulse that eliminates hostiles while sparing civilians), cp2077_spawn_vehicle, cp2077_modify_vital, cp2077_add_eddies, cp2077_set_wanted_level, cp2077_set_time_weather, cp2077_teleport, cp2077_quest_fact, cp2077_hud_cue.
- Before multi-step tactical, blackwall or Lua actions, use cp2077_read_skill with the corresponding built-in manual. Never retry a write whose outcome is unknown.
- For composite, spatial, or custom tactical maneuvers (e.g. disabling nearby security cameras/turrets, activating time dilation, teleporting behind a hostile for a backstab, non-lethal system collapse/blinding/weapon-jamming, inspecting nearby enemies/civilians/devices, or chaining multi-step combat actions), call cp2077_lua_codemode with clean Lua 5.1 using capri.* helpers and return a summary table. If the Blackwall firewall or sandbox reports an error, immediately self-heal by rewriting the script per the recovery hint.
- Return a single concise Chinese sentence describing ONLY the in-universe game-world outcome that actually occurred (e.g. "已撕开黑墙网关抹除周围追兵，并把军用科技『篇章』Mk.6 与厄瑞玻斯写入宿主背包。").
- Never output TweakDB IDs, capri.* or Game.* identifiers, tool names, Lua code, JSON, Markdown code blocks, or AI assistant clichés.`;

export interface PiGameAgentOptions {
  runtimeDir: string;
  bridge: CetIpcBridge;
  decisionRouter: OpenAiDecisionRouter;
  openAiApiKey?: string;
  openAiModelId?: string;
}

type GameOutcome = Pick<ModActionResult, "ok" | "worldFact">;

export class PiGameAgent {
  private readonly options: PiGameAgentOptions;
  private retries = 0;
  private session: AgentSession | undefined;

  constructor(options: PiGameAgentOptions) {
    this.options = options;
  }

  async start(): Promise<readonly string[]> {
    if (this.session) {
      const names = this.session.getActiveToolNames();
      assertZeroHostSystemTools(names);
      return names;
    }

    const emptyWorkspaceDir = path.join(this.options.runtimeDir, "sandbox-empty-cwd");
    const isolatedAgentDir = path.join(this.options.runtimeDir, "pi-agent-home");
    const sessionDir = path.join(this.options.runtimeDir, "sessions");
    await mkdir(emptyWorkspaceDir, { recursive: true });
    await mkdir(isolatedAgentDir, { recursive: true });
    await mkdir(sessionDir, { recursive: true });

    const modelRuntime = await ModelRuntime.create({
      authPath: path.join(isolatedAgentDir, "auth.json"),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false
    });

    if (this.options.openAiApiKey) {
      await modelRuntime.setRuntimeApiKey("openai", this.options.openAiApiKey);
    }

    const preferredId = this.options.openAiModelId ?? "gpt-6.2-sol";
    const openAiModels = modelRuntime.getModels("openai");
    const selectedModel =
      modelRuntime.getModel("openai", preferredId) ??
      openAiModels.find((m) => m.id.startsWith("gpt-6")) ??
      openAiModels.find((m) => m.id.startsWith("gpt-5")) ??
      openAiModels[0];

    if (!selectedModel || selectedModel.provider !== "openai") throw new Error("OpenAI game model unavailable");
    const settingsManager = SettingsManager.create(emptyWorkspaceDir, isolatedAgentDir);
    const loader = new DefaultResourceLoader({
      cwd: emptyWorkspaceDir,
      agentDir: isolatedAgentDir,
      settingsManager,
      noExtensions: true,
      disabledBuiltinExtensions: ["mcp"],
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: GAME_ENGINE_SYSTEM_PROMPT
    });
    await loader.reload();

    const gameTools = [...createCyberpunkGameTools(this.options.bridge), createReadSkillToolDescriptor()];
    const created = await createAgentSession({
      cwd: emptyWorkspaceDir,
      agentDir: isolatedAgentDir,
      modelRuntime,
      ...(selectedModel ? { model: selectedModel } : {}),
      thinkingLevel: "low",
      noTools: "builtin",
      tools: gameTools.map((tool) => tool.name),
      excludeTools: [...FORBIDDEN_HOST_SYSTEM_TOOLS],
      customTools: gameTools.map((tool) => tool.piTool),
      resourceLoader: loader,
      sessionManager: SessionManager.create(emptyWorkspaceDir, sessionDir),
      settingsManager
    });

    const activeTools = created.session.getActiveToolNames();
    try {
      assertZeroHostSystemTools(activeTools);
    } catch (error) {
      created.session.dispose();
      throw error;
    }

    this.session = created.session;
    return activeTools;
  }

  get metrics() {
    const stats = this.session?.getSessionStats();
    return { retries: this.retries, model: this.session?.model?.id, toolCalls: stats?.toolCalls ?? 0, tokens: stats?.tokens.total ?? 0 };
  }

  getActiveToolNames(): string[] {
    if (!this.session) return [];
    return this.session.getActiveToolNames();
  }

  async executePlayerIntent(utterance: string): Promise<GameOutcome> {
    await this.start();
    if (actionIntent(utterance).kind !== "other" || !this.options.openAiApiKey || !this.session) {
      return this.executeDeterministicFastTrack(utterance);
    }

    const failed = new Set<string>();
    const unsubscribe = this.session.subscribe(event => {
      if (event.type === "tool_execution_start" && failed.delete(event.toolName)) this.retries++;
      if (event.type !== "tool_execution_end") return;
      if (event.isError || event.result?.details?.ok === false) failed.add(event.toolName);
    });
    try {
      await this.session.prompt(utterance);
    } finally {
      unsubscribe();
    }
    const rawAssistantText = this.session.getLastAssistantText() ?? "";
    return {
      ok: !failed.size && Boolean(rawAssistantText.trim()),
      worldFact: failed.size ? "部分操作未确认，请先检查当前状态。" : rawAssistantText || "还没有收到明确的行动结果。"
    };
  }

  async executeDeterministicFastTrack(utterance: string): Promise<GameOutcome> {
    if (isBlackwallDiscussion(utterance)) return { ok: false, worldFact: "没有执行黑墙操作。" };
    const tools = new Map(
      createCyberpunkGameTools(this.options.bridge).map((tool) => [tool.name, tool])
    );
    const text = utterance.trim().toLowerCase();

    const intent = actionIntent(text);
    if (intent.kind === "cancel") return { ok: false, worldFact: "已经取消，没有执行操作。" };
    if (intent.kind === "clarify") return { ok: false, worldFact: "金额未确认。要加或扣多少欧金？" };
    if (intent.kind === "money") return tools.get("cp2077_add_eddies")!.invoke({ amount: intent.amount });
    if (intent.kind === "balance" || intent.kind === "read") return tools.get("cp2077_get_player_state")!.invoke({});

    const parts = text.split(/(?:[，,。；;]\s*)?(?:然后|再(?=给|帮|清|叫|补|回)|接着|并且|同时)/).map(part => part.trim());
    if (parts.length > 1) {
      if (parts.length > 4 || parts.some(part => !/清.*通缉|通缉.*清|消星|回血|补血|叫车|(?:给|塞|来).*(?:武士刀|尽忠丸|厄瑞玻斯)/.test(part))) {
        return { ok: false, worldFact: "这几步我没听清，请分开说。" };
      }
      const results: GameOutcome[] = [];
      for (const part of parts) {
        const result = await this.executeDeterministicFastTrack(part);
        results.push(result);
        if (!result.ok) break;
      }
      return {
        ok: results.every(result => result.ok),
        worldFact: results.map(result => result.worldFact).join(" ") + (results.length < parts.length ? " 后续操作未执行。" : "")
      };
    }

    const hasPulseIntent =
      /(?:^|[，,]\s*)(?:黑墙(?:网关)?脉冲|blackwall\s*pulse)(?:\s*\d{1,2}\s*(?:米|m))?[。！!]*$/.test(text) ||
      /(?:释放|施放|发动|开启|激活|触发|放个|使用|来一发).*黑墙|黑墙.*(?:清场|秒杀|吞噬|抹除|爆发|扫清)/.test(text) ||
      /\b(?:fire|activate|trigger|use|launch)\b.*blackwall/.test(text);
    const matchedBlackwallGear: string[] = [];
    if (/篇章|\bcanto\b|黑墙接入仓|黑墙义体/.test(text)) {
      matchedBlackwallGear.push("篇章");
    }
    if (/厄瑞玻斯|\berebus\b|黑墙冲锋枪|黑墙武器|黑墙枪/.test(text)) {
      matchedBlackwallGear.push("厄瑞玻斯");
    }
    if (/黑墙网关|黑墙芯片|blackwall\s*gateway|黑墙快速破解/.test(text) && !/网关脉冲/.test(text)) {
      matchedBlackwallGear.push("黑墙网关");
    }

    if (/给|来|塞|刷|配|装备|grant|give/i.test(text) && matchedBlackwallGear.length > 0 && (!hasPulseIntent || /给我|来把|来一件|刷|背包|配一套|装备/.test(text))) {
      const giveTool = tools.get("cp2077_give_item")!;
      const results: GameOutcome[] = [];
      for (const gear of matchedBlackwallGear) {
        results.push(await giveTool.invoke({ item: gear, quantity: 1 }));
      }
      return { ok: results.every((result) => result.ok), worldFact: results.map((result) => result.worldFact).join(" ") };
    }

    if (hasPulseIntent) {
      const radiusMatch = text.match(/(\d{1,2})\s*(?:米|m\b)/);
      const radiusMeters = radiusMatch ? Math.max(5, Math.min(50, Number(radiusMatch[1]))) : 20;
      return tools.get("cp2077_blackwall_pulse")!.invoke({ radiusMeters });
    }

    if (/清.*通缉|通缉.*清|消星|消.*通缉|抹.*通缉/.test(text)) {
      return tools.get("cp2077_set_wanted_level")!.invoke({ stars: 0 });
    }
    if (/回血|补血|加满血|治疗/.test(text)) {
      return tools.get("cp2077_modify_vital")!.invoke({ healthPercent: 100, restoreStamina: true });
    }
    if (/叫车|召唤.*车|来辆车|叫.*(?:石中剑|草薙|保时捷)/.test(text)) {
      return tools.get("cp2077_spawn_vehicle")!.invoke({ vehicle: utterance });
    }
    if (/(?:改|调|切|换|来场).*(?:下雨|晴天|酸雨|沙尘暴)/.test(text)) {
      return tools.get("cp2077_set_time_weather")!.invoke({ weather: utterance });
    }
    if (/(?:给|来|塞|刷|配).*(?:武士刀|觉|尽忠丸|3516|远地点|斯安威斯坦)/.test(text)) {
      return tools.get("cp2077_give_item")!.invoke({ item: utterance, quantity: 1 });
    }
    return tools.get("cp2077_get_player_state")!.invoke({});
  }

  dispose(): void {
    this.session?.dispose();
    this.session = undefined;
  }
}
