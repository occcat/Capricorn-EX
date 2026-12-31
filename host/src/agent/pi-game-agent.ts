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
    await mkdir(emptyWorkspaceDir, { recursive: true });
    await mkdir(isolatedAgentDir, { recursive: true });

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
      sessionManager: SessionManager.inMemory(emptyWorkspaceDir),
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

    const session = this.session;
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
    if (this.session !== session) return { ok: false, worldFact: "会话已切换。" };
    const rawAssistantText = session.getLastAssistantText() ?? "";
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

    if (intent.kind !== "steps") {
      return { ok: false, worldFact: "没能确认这条指令，没有执行动作。请分开说清楚。" };
    }
    const receipts: string[] = [];
    for (const step of intent.steps) {
      const outcome = await tools.get(step.tool)!.invoke(step.args);
      receipts.push(step.label + "，" + outcome.worldFact);
      if (!outcome.ok) {
        const skipped = intent.steps.slice(receipts.length).map(pending => pending.label);
        if (skipped.length) receipts.push(skipped.join("、") + "未执行。");
        return { ok: false, worldFact: receipts.join(" ") };
      }
    }
    return { ok: true, worldFact: receipts.join(" ") };
  }

  dispose(): void {
    this.session?.dispose();
    this.session = undefined;
  }
}
