import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import {
  SAFE_QUEST_FACTS,
  resolveCodexIdOrDirect,
  searchCyberpunkCodex,
  type CodexCategory
} from "../codex/cyberpunk-codex.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import { ANIMATION_STATES, type AnimationState } from "../schema/contracts.js";

export const FORBIDDEN_HOST_SYSTEM_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "powershell",
  "sh",
  "exec",
  "grep",
  "find",
  "ls",
  "codemode",
  "tool_search",
  "web_search",
  "fetch"
]);

export class SecurityIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecurityIsolationError";
  }
}

export function assertZeroHostSystemTools(activeToolNames: readonly string[]): void {
  for (const name of activeToolNames) {
    const normalized = name.trim().toLowerCase();
    if (FORBIDDEN_HOST_SYSTEM_TOOLS.has(normalized) || !normalized.startsWith("cp2077_")) {
      throw new SecurityIsolationError(
        `Security barrier tripped: non-game or host system tool "${name}" detected in active tool loadout.`
      );
    }
  }
}

export interface GameToolDescriptor {
  name: string;
  description: string;
  inputSchema: TSchema;
  invoke: (args: Record<string, unknown>) => Promise<{ ok: boolean; worldFact: string; details: Record<string, unknown> }>;
  piTool: ToolDefinition;
}

export function createCyberpunkGameTools(bridge: CetIpcBridge): GameToolDescriptor[] {
  const specs: Array<{
    name: string;
    label: string;
    description: string;
    schema: TSchema;
    handler: (args: Record<string, unknown>) => Promise<{ ok: boolean; worldFact: string; details: Record<string, unknown> }>;
  }> = [
    {
      name: "cp2077_get_player_state",
      label: "Read Host Neural Telemetry",
      description: "Read the player's live Cyberpunk 2077 in-game telemetry: health, stamina, armor, eddies, district, wanted stars, combat status, active weapon, and current vehicle.",
      schema: Type.Object({}),
      handler: async () => {
        const polled = await bridge.pollInputs();
        const t = polled.telemetry;
        const fact = t.inGame
          ? `宿主当前位于${t.district}，生命值 ${Math.round(t.health)}/${Math.round(t.maxHealth)}，欧金 ${t.eddies}，通缉 ${t.wantedStars} 星，${t.inCombat ? "正处于交火战斗中" : "处于非战斗状态"}，手持${t.activeWeapon}${t.inVehicle ? `，正在驾驶${t.vehicleName || "载具"}` : ""}。`
          : "宿主尚未载入夜之城存档或正停留在主菜单。";
        return { ok: true, worldFact: fact, details: { telemetry: t } };
      }
    },
    {
      name: "cp2077_lookup_codex",
      label: "Search Night City Codex",
      description: "Search the built-in Cyberpunk 2077 database for iconic weapons, cyberware, vehicles, Night City teleport landmarks, weather presets, or quest facts by Chinese or English name.",
      schema: Type.Object({
        query: Type.String({ description: "Item, vehicle, landmark, or weather keyword in Chinese or English" }),
        category: Type.Optional(
          Type.Union([
            Type.Literal("weapon"),
            Type.Literal("cyberware"),
            Type.Literal("consumable"),
            Type.Literal("vehicle"),
            Type.Literal("landmark"),
            Type.Literal("weather"),
            Type.Literal("quest_fact")
          ])
        )
      }),
      handler: async (args) => {
        const query = String(args.query ?? "");
        const category = args.category as CodexCategory | undefined;
        const matches = searchCyberpunkCodex(query, category).slice(0, 6);
        const summary = matches.length > 0
          ? `在夜之城神经图鉴中找到 ${matches.length} 条匹配：${matches.map((m) => `${m.nameZh}(${m.category})`).join("、")}。`
          : `图鉴中未找到与「${query}」直接匹配的条目。`;
        return {
          ok: matches.length > 0,
          worldFact: summary,
          details: { matches }
        };
      }
    },
    {
      name: "cp2077_give_item",
      label: "Inject Inventory Item",
      description: "Grant an in-game weapon, cyberware, or consumable into the player's Cyberpunk 2077 inventory by Chinese/English name or item alias.",
      schema: Type.Object({
        item: Type.String({ description: "Weapon, cyberware, or consumable name (e.g. '觉', '尽忠丸', '3516', '远地点', '倾力治')" }),
        quantity: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, default: 1 }))
      }),
      handler: async (args) => {
        const itemQuery = String(args.item ?? "");
        const quantity = Math.max(1, Math.min(50, Number(args.quantity ?? 1)));
        const resolved =
          resolveCodexIdOrDirect(itemQuery, "weapon", "Items.") ??
          resolveCodexIdOrDirect(itemQuery, "cyberware", "Items.") ??
          resolveCodexIdOrDirect(itemQuery, "consumable", "Items.");
        if (!resolved) {
          return {
            ok: false,
            worldFact: `没能在夜之城军火子网里定位到名为「${itemQuery}」的装备型号。`,
            details: {}
          };
        }
        const res = await bridge.dispatchAction(
          "give_item",
          { itemId: resolved.id, label: resolved.nameZh, quantity },
          `已把 ${quantity} 件「${resolved.nameZh}」塞进宿主的背包储物格。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { label: resolved.nameZh, quantity } };
      }
    },
    {
      name: "cp2077_spawn_vehicle",
      label: "Summon Player Vehicle",
      description: "Unlock and summon a Cyberpunk 2077 vehicle near the player (e.g. '石中剑', '草薙', '保时捷 911', '古德拉').",
      schema: Type.Object({
        vehicle: Type.String({ description: "Vehicle name or alias in Chinese or English" })
      }),
      handler: async (args) => {
        const query = String(args.vehicle ?? "石中剑");
        const resolved =
          resolveCodexIdOrDirect(query, "vehicle", "Vehicle.") ??
          resolveCodexIdOrDirect("石中剑", "vehicle");
        if (!resolved) {
          return { ok: false, worldFact: "附近没有可劫持的自动驾驶载具信标。", details: {} };
        }
        const res = await bridge.dispatchAction(
          "spawn_vehicle",
          { vehicleId: resolved.id, label: resolved.nameZh },
          `已劫持自动驾驶信标，将「${resolved.nameZh}」召唤到宿主身旁。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { label: resolved.nameZh } };
      }
    },
    {
      name: "cp2077_modify_vital",
      label: "Regulate Host Biomonitor",
      description: "Restore or adjust the player's health and stamina inside Cyberpunk 2077 via neural biomonitor stimulation.",
      schema: Type.Object({
        healthPercent: Type.Optional(Type.Number({ minimum: 1, maximum: 100, default: 100 })),
        restoreStamina: Type.Optional(Type.Boolean({ default: true }))
      }),
      handler: async (args) => {
        const healthPercent = Math.max(1, Math.min(100, Number(args.healthPercent ?? 100)));
        const restoreStamina = args.restoreStamina !== false;
        const res = await bridge.dispatchAction(
          "modify_vital",
          { healthPercent, restoreStamina },
          `已激活生物监测仪肾上腺素脉冲，将宿主生命体征拉回 ${healthPercent}%。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { healthPercent, restoreStamina } };
      }
    },
    {
      name: "cp2077_add_eddies",
      label: "Siphon Eurodollars",
      description: "Transfer Eurodollars (eddies) into or out of the player's Cyberpunk 2077 account.",
      schema: Type.Object({
        amount: Type.Integer({ minimum: -1000000, maximum: 1000000, description: "Eurodollar delta" })
      }),
      handler: async (args) => {
        const amount = Math.trunc(Number(args.amount ?? 10000));
        const res = await bridge.dispatchAction(
          "add_eddies",
          { amount },
          amount >= 0
            ? `已从荒坂黑市暗账划拨 ${amount} 欧金到宿主的信用芯片。`
            : `已从宿主的信用芯片扣划 ${Math.abs(amount)} 欧金。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { amount } };
      }
    },
    {
      name: "cp2077_set_wanted_level",
      label: "Rewrite NCPD Dispatch Heat",
      description: "Clear or set the player's NCPD police wanted star level (0 to 5 stars).",
      schema: Type.Object({
        stars: Type.Integer({ minimum: 0, maximum: 5, description: "0 clears wanted heat; 1..5 sets NCPD stars" })
      }),
      handler: async (args) => {
        const stars = Math.max(0, Math.min(5, Math.trunc(Number(args.stars ?? 0))));
        const res = await bridge.dispatchAction(
          "set_wanted_level",
          { stars },
          stars === 0
            ? "已潜入 NCPD 调度子网，将宿主的通缉记录彻底抹除。"
            : `已在 NCPD 调度网伪造警情，把宿主的通缉等级拉到了 ${stars} 星。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { stars } };
      }
    },
    {
      name: "cp2077_set_time_weather",
      label: "Shift Time & Atmosphere",
      description: "Adjust in-game Night City time of day (0..23 hour) and/or weather atmosphere (sunny, rain, toxic_rain, sandstorm).",
      schema: Type.Object({
        hour: Type.Optional(Type.Number({ minimum: 0, maximum: 23.9 })),
        weather: Type.Optional(Type.String({ description: "Weather name e.g. '晴天', '夜雨', '酸雨', '沙尘暴'" }))
      }),
      handler: async (args) => {
        const hour = typeof args.hour === "number" ? Math.max(0, Math.min(23.9, args.hour)) : undefined;
        const weatherHit = typeof args.weather === "string" && args.weather.trim()
          ? searchCyberpunkCodex(args.weather, "weather")[0]
          : undefined;
        const res = await bridge.dispatchAction(
          "set_time_weather",
          {
            ...(hour !== undefined ? { hour } : {}),
            ...(weatherHit ? { weatherId: weatherHit.id, weatherLabel: weatherHit.nameZh } : {})
          },
          `已同步夜之城环境感知${hour !== undefined ? `，时间调至 ${Math.floor(hour)}:00` : ""}${weatherHit ? `，天象切换为「${weatherHit.nameZh}」` : ""}。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { hour, weather: weatherHit?.nameZh } };
      }
    },
    {
      name: "cp2077_teleport",
      label: "Relocate Host Position",
      description: "Teleport the player in Cyberpunk 2077 to a named Night City landmark (e.g. '来生酒吧', 'H10公寓', '老维诊所', '荒坂塔', '狗镇').",
      schema: Type.Object({
        destination: Type.String({ description: "Landmark name in Chinese or English" })
      }),
      handler: async (args) => {
        const dest = String(args.destination ?? "");
        const landmark = searchCyberpunkCodex(dest, "landmark")[0];
        if (!landmark || !landmark.coords) {
          return {
            ok: false,
            worldFact: `神经地图里还没有收录「${dest}」的稳定跃迁锚点。`,
            details: {}
          };
        }
        const res = await bridge.dispatchAction(
          "teleport",
          { label: landmark.nameZh, ...landmark.coords },
          `已触发空间折跃，把宿主送到了「${landmark.nameZh}」。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { destination: landmark.nameZh } };
      }
    },
    {
      name: "cp2077_quest_fact",
      label: "Inspect or Toggle Allowlisted Quest Fact",
      description: "Read or update an allowlisted Cyberpunk 2077 quest/sync fact without risking save corruption.",
      schema: Type.Object({
        factName: Type.String({ description: "Allowlisted quest fact key e.g. 'capricorn_sync_stage' or 'sq032_johnny_friend'" }),
        value: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 }))
      }),
      handler: async (args) => {
        const factName = String(args.factName ?? "").trim();
        if (!SAFE_QUEST_FACTS.has(factName)) {
          return {
            ok: false,
            worldFact: "为了保护宿主的存档时间线，该底层剧情节点被摩羯的安全锁拦截了。",
            details: {}
          };
        }
        if (typeof args.value === "number") {
          const val = Math.trunc(args.value);
          const res = await bridge.dispatchAction(
            "set_quest_fact",
            { factName, value: val },
            `已改写宿主记忆印记节点，同步层级更新为 ${val}。`
          );
          return { ok: res.ok, worldFact: res.worldFact, details: { factName, value: val } };
        }
        const res = await bridge.dispatchAction(
          "get_quest_fact",
          { factName },
          "已读取宿主当前记忆印记状态。"
        );
        return { ok: res.ok, worldFact: res.worldFact, details: res.data };
      }
    },
    {
      name: "cp2077_hud_cue",
      label: "Pulse Relic Holo-Avatar",
      description: "Trigger an immediate Capri holo-HUD animation and Relic glitch pulse inside Cyberpunk 2077.",
      schema: Type.Object({
        animation: Type.Union(ANIMATION_STATES.map((s) => Type.Literal(s))),
        glitchLevel: Type.Optional(Type.Number({ minimum: 0, maximum: 3, default: 1.0 }))
      }),
      handler: async (args) => {
        const rawAnim = String(args.animation ?? "playful");
        const animation: AnimationState = ANIMATION_STATES.includes(rawAnim as AnimationState)
          ? (rawAnim as AnimationState)
          : "playful";
        const clampedAnim = !bridge.settings.allowSwarmEyes && animation === "swarm_eyes" ? "teasing" : animation;
        const glitchLevel = Math.max(0, Math.min(3, Number(args.glitchLevel ?? 1.0)));
        await bridge.updateHud({ animation: clampedAnim, glitchLevel });
        return {
          ok: true,
          worldFact: "摩羯在宿主的义眼视网膜投影上闪过了一道全息脉冲。",
          details: { animation: clampedAnim, glitchLevel }
        };
      }
    }
  ];

  return specs.map((spec) => {
    const piTool = defineTool({
      name: spec.name,
      label: spec.label,
      description: spec.description,
      promptSnippet: `${spec.name}: ${spec.description}`,
      parameters: spec.schema,
      execute: async (_toolCallId, params) => {
        const outcome = await spec.handler((params ?? {}) as Record<string, unknown>);
        return {
          content: [{ type: "text", text: outcome.worldFact }],
          details: outcome.details
        };
      }
    });

    return {
      name: spec.name,
      description: spec.description,
      inputSchema: spec.schema,
      invoke: spec.handler,
      piTool
    };
  });
}
