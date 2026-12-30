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
import { isBlackwallDiscussion, type OpenAiDecisionRouter } from "../decisions/openai-decisions.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  assertZeroHostSystemTools,
  createCyberpunkGameTools
} from "../tools/game-tools.js";

const GAME_ENGINE_SYSTEM_PROMPT = `You are the submerged neural action cortex of Project Capricorn inside Cyberpunk 2077.
Your ONLY role is to inspect player telemetry, search the Night City codex, and execute in-game cp2077_* tools requested by the host's utterance.
- You have ZERO access to the user's real operating system, files, or shell. Never attempt or mention system commands.
- Use dedicated tools for single actions: cp2077_give_item (including Phantom Liberty Blackwall gear: 军用科技「篇章」Mk.6, 厄瑞玻斯, 黑墙网关芯片), cp2077_blackwall_pulse (area Blackwall breach pulse that eliminates hostiles while sparing civilians), cp2077_spawn_vehicle, cp2077_modify_vital, cp2077_add_eddies, cp2077_set_wanted_level, cp2077_set_time_weather, cp2077_teleport, cp2077_quest_fact, cp2077_hud_cue.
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

export class PiGameAgent {
  private readonly options: PiGameAgentOptions;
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

    const gameTools = createCyberpunkGameTools(this.options.bridge);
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

  getActiveToolNames(): string[] {
    if (!this.session) return [];
    return this.session.getActiveToolNames();
  }

  async executePlayerIntent(utterance: string): Promise<string> {
    await this.start();
    if (!this.options.openAiApiKey || !this.session) {
      return this.executeDeterministicFastTrack(utterance);
    }

    await this.session.prompt(utterance);
    const rawAssistantText = this.session.getLastAssistantText() ?? "";
    return this.options.decisionRouter.isolateWorldOutcome(
      rawAssistantText,
      "摩羯已顺着神经回路同步改写了宿主的系统状态。"
    );
  }

  async executeDeterministicFastTrack(utterance: string): Promise<string> {
    if (isBlackwallDiscussion(utterance)) return "没有执行黑墙操作。";
    const tools = new Map(
      createCyberpunkGameTools(this.options.bridge).map((tool) => [tool.name, tool])
    );
    const text = utterance.trim().toLowerCase();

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

    if (matchedBlackwallGear.length > 0 && (!hasPulseIntent || /给我|来把|来一件|刷|背包|配一套|装备/.test(text))) {
      const giveTool = tools.get("cp2077_give_item")!;
      const facts: string[] = [];
      for (const gear of matchedBlackwallGear) {
        const res = await giveTool.invoke({ item: gear, quantity: 1 });
        facts.push(res.worldFact);
      }
      return facts.join(" ");
    }

    if (hasPulseIntent) {
      const radiusMatch = text.match(/(\d{1,2})\s*(?:米|m\b)/);
      const radiusMeters = radiusMatch ? Math.max(5, Math.min(50, Number(radiusMatch[1]))) : 20;
      const res = await tools.get("cp2077_blackwall_pulse")!.invoke({ radiusMeters });
      return res.worldFact;
    }

    if (/清.*通缉|通缉.*清|消星|消.*通缉|抹.*通缉/.test(text)) {
      const res = await tools.get("cp2077_set_wanted_level")!.invoke({ stars: 0 });
      return res.worldFact;
    }
    if (/回血|补血|加满血|治疗/.test(text)) {
      const res = await tools.get("cp2077_modify_vital")!.invoke({ healthPercent: 100, restoreStamina: true });
      return res.worldFact;
    }
    if (/加点钱|给点钱|刷.*钱|欧金/.test(text)) {
      const amountMatch = text.match(/(\d{2,7})/);
      const amount = amountMatch ? Number(amountMatch[1]) : 50000;
      const res = await tools.get("cp2077_add_eddies")!.invoke({ amount });
      return res.worldFact;
    }
    if (/叫车|召唤.*车|来辆车|石中剑|草薙|保时捷/.test(text)) {
      const res = await tools.get("cp2077_spawn_vehicle")!.invoke({ vehicle: utterance });
      return res.worldFact;
    }
    if (/下雨|晴天|酸雨|沙尘暴/.test(text)) {
      const res = await tools.get("cp2077_set_time_weather")!.invoke({ weather: utterance });
      return res.worldFact;
    }
    if (/武士刀|觉|尽忠丸|3516|远地点|斯安威斯坦/.test(text)) {
      const res = await tools.get("cp2077_give_item")!.invoke({ item: utterance, quantity: 1 });
      return res.worldFact;
    }
    const state = await tools.get("cp2077_get_player_state")!.invoke({});
    return state.worldFact;
  }

  dispose(): void {
    this.session?.dispose();
    this.session = undefined;
  }
}
