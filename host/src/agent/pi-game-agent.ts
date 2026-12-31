import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  type AgentSession
} from "@earendil-works/pi-coding-agent";
import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";
import { actionIntent } from "../decisions/action-intent.js";
import { isBlackwallDiscussion, type OpenAiDecisionRouter } from "../decisions/openai-decisions.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import { requiredTactics } from "../tools/tactical-receipt.js";
import { createReadSkillToolDescriptor } from "../tools/tactical-manuals.js";
import type { ModActionResult } from "../schema/contracts.js";
import {
  FORBIDDEN_HOST_SYSTEM_TOOLS,
  assertZeroHostSystemTools,
  createCyberpunkGameTools,
  type TurnLimits
} from "../tools/game-tools.js";

// The Lua tool already carries the helper signatures. Keep the small lookup
// tables local to Pi so routine spatial actions need no separate manual turn.
const tacticalConstants = CYBERPUNK_CODEX.flatMap(entry => {
  if (entry.category === "landmark" && entry.coords) {
    return [entry.nameZh + "=(" + [entry.coords.x, entry.coords.y, entry.coords.z].join(",") + ")"];
  }
  return entry.category === "weather" ? [entry.nameZh + "=" + entry.id] : [];
}).join(", ");

const GAME_ENGINE_SYSTEM_PROMPT = `You are the submerged neural action cortex of Project Capricorn inside Cyberpunk 2077.
Your ONLY role is to inspect player telemetry, search the Night City codex, and execute in-game cp2077_* tools requested by the host's utterance.
- You have ZERO access to the user's real operating system, files, or shell. Never attempt or mention system commands.
- Use dedicated tools for single actions: cp2077_give_item (including Phantom Liberty Blackwall gear: 军用科技「篇章」Mk.6, 厄瑞玻斯, 黑墙网关芯片), cp2077_blackwall_pulse (area Blackwall breach pulse that eliminates hostiles while sparing civilians), cp2077_spawn_vehicle, cp2077_modify_vital, cp2077_add_eddies, cp2077_set_wanted_level, cp2077_set_time_weather, cp2077_teleport, cp2077_quest_fact, cp2077_hud_cue.
- Follow constraints literally. If a player protects civilians or forbids lethal force, honor that constraint throughout the other requested actions. Never use a lethal pulse for a nonlethal order. Read a condition before acting on it. Skip protected quest facts, but complete explicitly authorized independent steps. All money changes are handled separately by the host. Never add money via items or scripts. For nonlethal orders or a separate transfer, use capri.* helpers only.
- Group independent tool calls in a single turn. The host runs them in order. For conditional tasks, group the prerequisite reads first (get_player_state for health, quest_fact without value for quest flags). Wait for their results before requesting any dependent changes.
- For equipment use only cp2077_give_item with the exact Chinese name and requested quantity. A weapon's owner, class and name describe one item, even with a pause before its name. Do not grant an extra generic weapon. Do not invent item IDs. Use the codex to resolve ambiguous names. When multiple actions are requested ensure every step is accounted for.
- Never extend a requested radius or treat a count as a radius; if the unit is unclear, stop and ask for clarification. Resolve hostile groups by area, faction, count and explicit exclusions. For targets from a named faction, use capri.blackwallGroup(faction, count, radius, role) for a lethal Blackwall order or capri.hostileGroup(faction, count, radius, role) for inspection and nonlethal control. Pass the exact Chinese faction name. Count is nil for all members in an explicit radius. Omit radius when only a count was given. Zero matches means stop: never fall back to area attacks. Omit role for all combat roles, including generic 打手, 劫匪 and 喽啰. For a specific 忍者 or 狙击手, pass that exact Chinese word as the fourth argument. Role uses archetype, never require it in the display name. Do not expand the radius to include a protected person. For a gang leader use capri.hostileLeader(faction, radius) before effects. Pass that exact entity to the requested helper. Never guess by health or proximity. Check other specific roles by archetype. Never substitute an ambiguous or protected target.
- If a request was only submitted (such as calling a car), explicitly say it is unconfirmed. Never claim arrival or a completed change without verification.
- Use the built-in reference below and the tool signatures directly. Only call cp2077_read_skill for missing details (advanced RED4, unknown constants or errors). Never retry a write whose outcome is unknown.
- capri.enemies(r) returns living hostiles only, within r metres (default 50). For ALL hostiles, loop over this list with ipairs and include the leader. Civilians are already excluded. Entities are opaque: do not filter on guessed fields like npc.isHostile or compare wrapper identities. Use the group and leader helpers above to validate any narrower selection before effects. Pass the entity itself to helpers. blackwall(entity) returns a count, not a boolean. disableDevices returns a count; call it separately for each requested kind ("camera", "turret") so each has its own receipt. Do not assume zero means success.
- blind, jamWeapon, cyberMalfunction, electrocute, burn and collapse are nonlethal and return booleans; collapse knocks down and removes the target from later scans. Keep live targets at 1..100 with setEnemyHpPercent. Time dilation takes a fraction. Movement returns coordinates or nil. Landmark (x,y,z) and weather IDs: ${tacticalConstants}.
- For composite or spatial tactics call cp2077_lua_codemode once. Use compact Lua 5.1 with capri.* helpers. The game automatically records each tactical helper's outcome. When the script is the COMPLETE final action, end with return true to let the host speak its receipt immediately. If targets are ambiguous, any step is skipped, information is requested, or other tools are still needed, return a summary table instead. No repeat writes. Never infer effects from the request.
- When tools request a checklist review, compare the entire batch of recorded calls to the order, including each item and its quantity. Reply only 已核对 if all requested steps were submitted, otherwise 不完整. No further actions.
- Otherwise return a single concise Chinese sentence describing ONLY the in-universe game-world outcome that actually occurred (e.g. "已撕开黑墙网关抹除周围追兵，并把军用科技『篇章』Mk.6 与厄瑞玻斯写入宿主背包。").
- Never output TweakDB IDs, capri.* or Game.* identifiers, tool names, Lua code, JSON, Markdown code blocks, or AI assistant clichés.`;

export interface PiGameAgentOptions {
  runtimeDir: string;
  bridge: CetIpcBridge;
  decisionRouter: OpenAiDecisionRouter;
  openAiApiKey?: string;
  openAiModelId?: string;
  magpieReplay?: boolean;
  traceTools?: boolean;
}

type GameOutcome = Pick<ModActionResult, "ok" | "worldFact"> & { fallback?: string };

// Pi plugin events cross an untyped boundary. Only use bounded game facts
// from successful actions in the independent, persona-safe receipt.
const ActionReceipt = z.object({
  ok: z.boolean(), status: z.string().optional(), label: z.string().optional(),
  tacticalSubject: z.string().min(1).max(100).optional(),
  tacticReadOnly: z.boolean().optional(), tacticSkipped: z.boolean().optional(),
  stars: z.number().int().min(0).max(5).optional(),
  healthPercent: z.number().min(1).max(100).optional(),
  quantity: z.number().int().min(1).max(50).optional()
});

const actionLabels = new Map([
  ["cp2077_modify_vital", "生命体征"], ["cp2077_set_time_weather", "时间和天气"],
  ["cp2077_give_item", "装备"], ["cp2077_spawn_vehicle", "载具"],
  ["cp2077_teleport", "位置"], ["cp2077_set_wanted_level", "通缉"],
  ["cp2077_blackwall_pulse", "黑墙脉冲"], ["cp2077_lua_codemode", "战术操作"],
  ["cp2077_quest_fact", "记忆印记"], ["cp2077_add_eddies", "欧金"]
]);

export class PiGameAgent {
  private readonly options: PiGameAgentOptions;
  private retries = 0;
  private readonly limits = new AsyncLocalStorage<TurnLimits>();
  private readonly trace: string[] = [];
  private readonly tacticalBatches: { status: "skipped" | "failed" | "read-only" | "submitted" | "unverified"; subject?: string }[] = [];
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

    const gameTools = [...createCyberpunkGameTools(this.options.bridge, () => this.limits.getStore()), createReadSkillToolDescriptor()];
    const created = await createAgentSession({
      cwd: emptyWorkspaceDir,
      agentDir: isolatedAgentDir,
      modelRuntime,
      model: this.options.magpieReplay
        ? { ...selectedModel, baseUrl: "http://127.0.0.1:3425/v1/magpie/native/openai/v1" }
        : selectedModel,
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
    return {
      trace: this.trace, tacticalBatches: this.tacticalBatches, modelTurns: stats?.assistantMessages ?? 0,
      retries: this.retries, model: this.session?.model?.id, toolCalls: stats?.toolCalls ?? 0, tokens: stats?.tokens.total ?? 0
    };
  }

  getActiveToolNames(): string[] {
    if (!this.session) return [];
    return this.session.getActiveToolNames();
  }

  async executePlayerIntent(utterance: string, isCurrent = () => true): Promise<GameOutcome> {
    await this.start();
    const intent = actionIntent(utterance);
    if ((intent.kind !== "other" && intent.kind !== "compound") || !this.options.openAiApiKey || !this.session) {
      return this.executeDeterministicFastTrack(utterance);
    }

    const transfer = intent.kind === "compound" ? intent.transfer : undefined;
    const required = transfer ? requiredTactics(transfer.rest) : [];
    // A single explicitly named weapon must not expand into a generic
    // weapon plus the named one. Keep multi-weapon orders independent.
    const quantities = [...utterance.matchAll(/([零一二两三四五六七八九十百\d]+)把/g)];
    const named = quantities.length === 1 && /^(?:一|1)$/.test(quantities[0]![1]!)
      ? CYBERPUNK_CODEX.filter(entry => entry.category === "weapon" && utterance.includes(entry.nameZh)) : [];
    const single = named.length === 1 && /[一1]把[^，,。！？、]+/.exec(utterance)?.[0].endsWith(named[0]!.nameZh)
      ? named[0] : undefined;
    const session = this.session;
    const world = this.options.bridge.telemetry.modSession;
    const receipts = new Set<string>();
    const failed = new Set<string>();
    const submitted = new Set<string>();
    const tactics = new Set<string>();
    let observed = false;
    let rawAssistantText = "";
    const unsubscribe = this.session.subscribe(event => {
      // A terminal tool batch (or an interrupted stream) has no final answer.
      // A session-wide lookup could pick up the previous turn's confirmation.
      if (event.type === "message_end" && event.message.role === "assistant") {
        rawAssistantText = event.message.stopReason === "stop"
          ? event.message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("").trim()
          : "";
      }
      if (event.type === "tool_execution_start" && failed.has(event.toolName)) {
        this.retries++;
        // Another call with the same tool name can refer to a different item.
        // It cannot erase a failed prerequisite for a separate payment.
        if (!transfer) failed.delete(event.toolName);
      }
      if (event.type !== "tool_execution_end") return;
      const details = ActionReceipt.safeParse(event.result?.details).data;
      const rejected = event.isError || details?.ok === false || (actionLabels.has(event.toolName) && !details);
      if (this.options.traceTools) {
        this.trace.push(event.toolName + (rejected ? ":failed" : ""));
        // A successful lua_exec ack alone can be an inspection with no write.
        // Keep the typed result for replays, never the script or its return value.
        if (event.toolName === "cp2077_lua_codemode" && this.tacticalBatches.length < 64) {
          this.tacticalBatches.push({
            status: details?.tacticSkipped ? "skipped" : rejected ? "failed" : details?.tacticReadOnly ? "read-only"
              : details?.tacticalSubject ? "submitted" : "unverified",
            subject: details?.tacticalSubject
          });
        }
      }
      if (rejected) {
        failed.add(event.toolName);
        return;
      }
      if (event.toolName === "cp2077_get_player_state" || event.toolName === "cp2077_lookup_codex" ||
          (event.toolName === "cp2077_lua_codemode" && details?.tacticReadOnly)) {
        observed = true;
        return;
      }
      const label = actionLabels.get(event.toolName);
      if (label && details?.ok) {
        if (event.toolName === "cp2077_lua_codemode" && details.tacticalSubject) {
          tactics.add(details.tacticalSubject);
          return;
        }
        // Retain the confirmed catalogue name even when the persona filter
        // discards free text. A spoken model number can contain ASR errors.
        const name = event.toolName === "cp2077_give_item" || event.toolName === "cp2077_spawn_vehicle"
          ? CYBERPUNK_CODEX.find(entry => entry.nameZh === details.label)?.nameZh
          : undefined;
        const subject = name ? label + "「" + name + "」" : label;
        if (details.status === "submitted") {
          submitted.add(subject);
          return;
        }
        if (details.status !== "verified") {
          receipts.add("已收到" + subject + "回执");
          return;
        }
        if (event.toolName === "cp2077_modify_vital" && details.healthPercent !== undefined) {
          receipts.add("已确认生命值恢复至 " + Math.floor(details.healthPercent) + "%");
          return;
        }
        if (event.toolName === "cp2077_set_wanted_level" && details.stars !== undefined) {
          receipts.add(details.stars === 0 ? "已确认通缉清零，当前 0 星" : "已确认通缉调整为 " + details.stars + " 星");
          return;
        }
        receipts.add("已确认" + subject + (details.quantity ? "入包 " + details.quantity + " 件" : ""));
      }
    });
    try {
      await this.limits.run({
        nonlethal: /非致命|别用(?:致死)?黑墙|别把(?:人|他们|敌人)弄死/.test(utterance) ||
          (/留活口/.test(utterance) && !/米外[^。！!]*留活口/.test(utterance)),
        separateTransfer: Boolean(transfer),
        singleWeapon: single && { id: single.id, used: false },
        requiredTactics: required
      }, () => session.prompt(transfer ? transfer.rest : utterance));
    } finally {
      unsubscribe();
    }
    if (this.session !== session) return { ok: false, worldFact: "会话已切换。" };
    if ((intent.kind === "compound" || !observed) && !receipts.size && !submitted.size && !tactics.size) {
      return { ok: false, worldFact: transfer ? "委托尚未确认，转账未执行。" : "没有收到行动回执，请先检查当前状态。" };
    }
    const pending = [
      ...(submitted.size ? [[...submitted].join("、") + "的请求已发出"] : []),
      ...(tactics.size ? ["已请求" + [...tactics].join("、")] : [])
    ].join("。");
    const fallback = [...receipts].map(text => text + "。").join("") +
      (pending ? pending + "，实际效果尚未确认。" : "") || undefined;
    // A confident paraphrase must never upgrade a submitted operation to verified.
    const summary = (pending || transfer) && fallback ? fallback : rawAssistantText;
    const answered = Boolean((!transfer && tactics.size) || rawAssistantText);
    // A normal stop can also mean "不完整". Require a positive checklist
    // response even for equipment, and never speak the planner's control word.
    const reviewed = (!required.length || tactics.size > 0) && /^已核对[。.]?$/.test(rawAssistantText);
    if (transfer && !failed.size && reviewed && fallback && isCurrent() &&
        world && world === this.options.bridge.telemetry.modSession) {
      const result = await createCyberpunkGameTools(this.options.bridge)
        .find(tool => tool.name === "cp2077_add_eddies")!.invoke({ amount: transfer.delta });
      return { ok: result.ok, worldFact: summary + " " + result.worldFact,
        fallback: fallback + (result.ok
          ? `已${transfer.delta > 0 ? "转入" : "扣除"} ${Math.abs(transfer.delta)} 欧金。`
          : "转账未确认，请核对余额。") };
    }
    return {
      ok: !failed.size && answered && !transfer,
      fallback: failed.size || transfer ? undefined : fallback,
      worldFact: transfer ? "委托尚未确认，转账未执行。" : failed.size ? "部分操作未确认，请先检查当前状态。" : summary || "还没有收到明确的行动结果。"
    };
  }

  async executeDeterministicFastTrack(utterance: string): Promise<GameOutcome> {
    const tools = new Map(
      createCyberpunkGameTools(this.options.bridge).map((tool) => [tool.name, tool])
    );
    const text = utterance.trim().toLowerCase();

    const intent = actionIntent(text);
    if (intent.kind === "refuse") return { ok: false, worldFact: intent.reply, fallback: intent.reply };
    if (intent.kind === "inspect" || intent.kind === "scan") {
      const code = intent.kind === "scan" ? `
        local radius = ${intent.radius}
        local active = 0
        for _, device in ipairs(capri.devices(radius)) do
          if device:IsActive() then active = active + 1 end
        end
        return { hostiles = #capri.enemies(radius), civilians = #capri.civilians(radius), active = active }
      ` : `return {
        damage = capri.getTweak("Items.Preset_Borg4a_HauntedGun.dps"),
        memory = capri.getTweak("Items.HauntedCyberdeck_Legendary.memory"),
        capacity = capri.getTweak("Player.MaxCarryCapacity")
      }`;
      const result = await tools.get("cp2077_lua_codemode")!.invoke({ code, intentSummary: "只读扫描" });
      if (!result.ok) return { ok: false, worldFact: "这次没能读到数据，没有执行改动。" };
      const data = result.details.returnValue;
      if (intent.kind === "scan") {
        const scan = z.object({ hostiles: z.number(), civilians: z.number(), active: z.number() }).safeParse(data);
        if (!scan.success) return { ok: false, worldFact: "附近目标的数量还没确认。" };
        return { ok: true, worldFact: `${intent.radius} 米内有 ${scan.data.hostiles} 名敌人、${scan.data.civilians} 名平民、${scan.data.active} 台运作中的设备。` };
      }
      const stats = z.object({ damage: z.number().optional(), capacity: z.number().optional(), memory: z.number().optional() }).safeParse(data);
      const readings = [
        ...(intent.damage ? [["厄瑞玻斯每秒伤害", stats.data?.damage]] : []),
        ...(intent.memory ? [["篇章内存", stats.data?.memory]] : []),
        ...(intent.capacity ? [["负重上限", stats.data?.capacity]] : [])
      ];
      return {
        ok: readings.every(([, value]) => value !== undefined),
        worldFact: "只读检查，未更改数据。" + readings.map(([label, value]) => label + " " + (value ?? "未知")).join("，") + "。"
      };
    }
    if (isBlackwallDiscussion(utterance)) return { ok: false, worldFact: "没有执行黑墙操作。" };
    if (intent.kind === "cancel") return { ok: false, worldFact: "已经取消，没有执行操作。" };
    if (intent.kind === "clarify") return { ok: false, worldFact: "金额未确认。要加或扣多少欧金？" };
    if (intent.kind === "money") return tools.get("cp2077_add_eddies")!.invoke({ amount: intent.amount });
    if (intent.kind === "balance") {
      const state = await this.options.bridge.pollInputs(false);
      if (!state.telemetry.inGame) return { ok: false, worldFact: "没进夜之城，暂时查不到余额。" };
      const price = /够不够|能买|买得起/.test(text) ? "价格未知，还不能判断够不够。" : "";
      return { ok: true, worldFact: `当前余额正好是 ${state.telemetry.eddies} 欧金。${price}` };
    }
    if (intent.kind === "read") return tools.get("cp2077_get_player_state")!.invoke({});

    if (intent.kind !== "steps") {
      return { ok: false, worldFact: "没能确认这条指令，没有执行动作。请分开说清楚。" };
    }
    const refusal = intent.declinedLoop ? "想把自己的脑子卡死？我拒绝。" : "";
    const receipts: string[] = [];
    for (const step of intent.steps) {
      const outcome = await tools.get(step.tool)!.invoke(step.args);
      receipts.push(step.label + "，" + outcome.worldFact);
      if (!outcome.ok) {
        const skipped = intent.steps.slice(intent.steps.indexOf(step) + 1).map(pending => pending.label);
        if (skipped.length) receipts.push(skipped.join("、") + "未执行。");
        return { ok: false, worldFact: refusal + receipts.join(" "), fallback: refusal + step.label + "未确认，请检查现场。" };
      }
    }
    return {
      ok: true, worldFact: refusal + receipts.join(" "),
      fallback: refusal + "已收到" + intent.steps.map(step => step.label).join("、") + "的回执。"
    };
  }

  dispose(): void {
    this.session?.dispose();
    this.session = undefined;
  }
}
