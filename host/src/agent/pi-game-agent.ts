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
import type { OpenAiDecisionRouter } from "../decisions/openai-decisions.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  assertZeroHostSystemTools,
  createCyberpunkGameTools
} from "../tools/game-tools.js";

const GAME_ENGINE_SYSTEM_PROMPT = `You are the submerged neural action cortex of Project Capricorn inside Cyberpunk 2077.
Your ONLY role is to inspect player telemetry, search the Night City codex, and execute in-game cp2077_* tools requested by the host's utterance.
- You have ZERO access to the user's real operating system, files, or shell. Never attempt or mention system commands.
- Return a single concise Chinese sentence describing ONLY the in-universe game-world outcome that actually occurred (e.g. "已把一把不朽武士刀『觉』塞进宿主背包，并抹除了 NCPD 通缉记录。").
- Never output TweakDB IDs, tool names, JSON, Markdown code blocks, or AI assistant clichés.`;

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

    const preferredId = this.options.openAiModelId ?? "gpt-5.4";
    const openAiModels = modelRuntime.getModels("openai");
    const selectedModel =
      modelRuntime.getModel("openai", preferredId) ??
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
    const tools = new Map(
      createCyberpunkGameTools(this.options.bridge).map((tool) => [tool.name, tool])
    );
    const text = utterance.toLowerCase();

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
