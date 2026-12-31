import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

function defineTool<T extends ToolDefinition>(tool: T): T {
  return tool;
}
import { Type, type TSchema } from "typebox";
import {
  CYBERPUNK_CODEX,
  SAFE_QUEST_FACTS,
  resolveCodexIdOrDirect,
  searchCyberpunkCodex,
  type CodexCategory
} from "../codex/cyberpunk-codex.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import type { z } from "zod";
import { ANIMATION_STATES, type AnimationState, type LuaExecutionSchema, type TacticalCall } from "../schema/contracts.js";
import { tacticalSubject } from "./tactical-receipt.js";
import { inspectAndInstrumentLuaCode } from "./lua-firewall.js";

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

const LUA_CODEMODE_DESCRIPTION = [
  "Execute a sandboxed Lua 5.1 / LuaJIT tactical script inside Cyber Engine Tweaks for composite, spatial, or multi-step Cyberpunk 2077 actions, returning structured results for queries.",
  "Core `capri.*` helpers:",
  "- Spatial & perception: `capri.player()`, `capri.pos()`, `capri.distance(a, b?)`, `capri.lookAt()` (the aimed entity itself, pass it directly to `capri.teleportBehind`; if nil, skip the move without substituting another target), `capri.npcs(r?)`, `capri.enemies(r?)`, `capri.hostileGroup(faction, count, r?, role?)` (exact live hostile group or empty; 乱刀会/荒坂/虎爪帮/漩涡帮/六街帮/瓦伦蒂诺帮/清道夫, default 20m; optional role 忍者/狙击手/头目), `capri.hostileLeader(faction, r?)` (unique living hostile boss of the named faction or nil), `capri.civilians(r?)`, `capri.devices(r?)`",
  "- Blackwall & quickhacks: `capri.blackwall(rOrTarget?)` (hostiles only, protects civilians), `capri.blackwallGroup(faction, count, radius?, role?)` (same selection as hostileGroup, nil count only for all in a given radius), `capri.disableDevices(r?, kind?)` (e.g. 'camera'/'turret'), `capri.collapse(target)`, `capri.blind(target)`, `capri.jamWeapon(target)`, `capri.cyberMalfunction(target)`, `capri.electrocute(target)`, `capri.burn(target)`, `capri.applyEffect(target, effectId)`, `capri.setEnemyHpPercent(target, pct)`",
  "- Mobility & time: `capri.setTimeDilation(ratio, reason?)`, `capri.clearTimeDilation(reason?)`, `capri.teleportBehind(target, dist?)`, `capri.teleport(x, y, z, yawDeg?)`",
  "- State & queries: `capri.heal(pct?, restoreStamina?)`, `capri.giveItem(itemId, qty?)`, `capri.addEddies(amount)`, `capri.spawnVehicle(vehicleId?)`, `capri.setWanted(stars)`, `capri.setTime(h, m?)`, `capri.setWeather(id)`, `capri.getTweak(key)`, `capri.getFact(key)`, `capri.setFact(key, val)` (only allowlisted facts), `capri.log(...)`",
  "Blackwall firewall rules: strictly forbids `io`, `os`, `debug`, `package`, `ffi`, `jit`, `require`, `dofile`, `loadfile`, `loadstring`, `ImGui`, `sqlite3`, `db`, `_G`, static TweakDB mutations (`SetFlat`, `CreateRecord`, `UpdateRecord`), and non-allowlisted quest fact writes."
].join(" ");

function buildLuaRuntimeRecoveryHint(errorText: string, timedOut: boolean): string {
  if (timedOut) {
    return "CET 游戏端未在超时窗口内返回 mod-ack 确认，请确认宿主已载入夜之城存档且未处于阻塞态。";
  }
  if (errorText.includes("BLACKWALL_STEP_QUOTA_EXCEEDED")) {
    return "脚本步数超出沙箱配额（默认 50000 步），请移除无界循环并改用 capri.enemies(r) / capri.disableDevices(r) 等高阶批量接口。";
  }
  if (errorText.includes("BLACKWALL_QUEST_TIMELINE_LOCK")) {
    return "仅允许改写白名单剧情节点（「capricorn_sync_stage」、「sq032_johnny_friend」），其余剧情节点请改用只读 capri.getFact(factName)。";
  }
  if (/allowBlackwall|黑墙.*(?:锁闭|禁用|关闭)/i.test(errorText)) {
    return "宿主已在设置中锁闭黑墙网关协议，请改用非黑墙快速破解辅助（如 capri.collapse / capri.blind / capri.disableDevices）。";
  }
  if (/attempt to index|a nil value/i.test(errorText)) {
    return "检测到对 nil 值进行索引（例如 capri.lookAt() 当前无准星目标返回 nil，或访问了被沙箱屏蔽的全局对象），请先判空后再调用。";
  }
  if (/attempt to call/i.test(errorText)) {
    return "调用了不存在的函数或方法（注意 RED4 游戏对象方法需用冒号 obj:Method()，而 capri.* 辅助函数用点号 capri.fn()），请核对函数签名后重试。";
  }
  if (/syntax error|unexpected symbol|'end' expected|'then' expected/i.test(errorText)) {
    return "检测到 Lua 5.1 语法错误（注意不等号为 ~=，数组下标从 1 开始，不支持 continue 关键字），请修正语法结构后重试。";
  }
  return "请检查目标判空、Lua 5.1 语法规范（下标从 1 开始、不等号 ~=、RED4 实例方法使用冒号）及 capri.* 参数类型后重写脚本自愈重试。";
}

function formatReturnPreview(value: unknown, maxChars: number): string {
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    if (!serialized) return "nil";
    return serialized.length > maxChars ? `${serialized.slice(0, maxChars - 3)}...` : serialized;
  } catch {
    return String(value).slice(0, maxChars);
  }
}

function formatLogsPreview(logs: readonly string[], maxChars: number): string {
  const joined = logs.slice(0, 12).join(" | ");
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 3)}...` : joined;
}

type LuaLimits = z.infer<typeof LuaExecutionSchema>;
export type TurnLimits = Required<Pick<LuaLimits, "nonlethal" | "separateTransfer">> & Pick<LuaLimits, "hostileRadius"> & {
  requiredTactics?: readonly TacticalCall["kind"][];
  singleWeapon?: { id: string; used: boolean };
};

export function createCyberpunkGameTools(bridge: CetIpcBridge, limits?: () => TurnLimits | undefined): GameToolDescriptor[] {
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
        const polled = await bridge.pollInputs(false);
        const t = polled.telemetry;
        const weapon = CYBERPUNK_CODEX.find(entry => entry.category === "weapon" && entry.id === t.activeWeapon);
        const protocolSwitches = {
          allowBlackwall: polled.settings.allowBlackwall,
          enableLuaCodeMode: polled.settings.enableLuaCodeMode
        };
        const lockNotes: string[] = [];
        if (!protocolSwitches.allowBlackwall) {
          lockNotes.push("黑墙网关协议已在设置中锁闭(allowBlackwall=false)");
        }
        if (!protocolSwitches.enableLuaCodeMode) {
          lockNotes.push("Lua战术沙箱已在设置中关闭(enableLuaCodeMode=false)");
        }
        const lockSuffix = lockNotes.length > 0 ? `（协议锁状态：${lockNotes.join("；")}）` : "";
        const fact = t.inGame
          ? `宿主当前位于${t.district}，生命值 ${Math.round(t.health)}/${Math.round(t.maxHealth)}，欧金 ${t.eddies}，通缉 ${t.wantedStars} 星，${t.inCombat ? "正处于交火战斗中" : "处于非战斗状态"}${weapon ? `，手持「${weapon.nameZh}」` : ""}${t.inVehicle ? `，正在驾驶${t.vehicleName || "载具"}` : ""}。${lockSuffix}`
          : `宿主尚未载入夜之城存档或正停留在主菜单。${lockSuffix}`;
        return { ok: true, worldFact: fact, details: { telemetry: t, protocolSwitches } };
      }
    },
    {
      name: "cp2077_lookup_codex",
      label: "Search Night City Codex",
      description: "Search the built-in Cyberpunk 2077 database for iconic weapons, cyberware (including Phantom Liberty Blackwall gear), vehicles, Night City teleport landmarks, weather presets, or quest facts by Chinese or English name.",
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
        const categoryCatalog =
          matches.length === 0 && category !== undefined
            ? searchCyberpunkCodex("", category).slice(0, 8)
            : undefined;
        const catalogHint =
          categoryCatalog && categoryCatalog.length > 0
            ? `该分类当前收录的可用白名单条目为：${categoryCatalog.map((m) => `${m.nameZh}[${m.id}]`).join("、")}${category === "quest_fact" ? "（其余主线剧情/结局节点受存档时间线安全锁保护，严禁写入）" : ""}。`
            : "";
        const summary = matches.length > 0
          ? `在夜之城神经图鉴中找到 ${matches.length} 条匹配：${matches.map((m) => `${m.nameZh}(${m.category})`).join("、")}。`
          : `图鉴中未找到与「${query}」直接匹配的条目。${catalogHint}`;
        return {
          ok: true,
          worldFact: summary,
          details: {
            matches,
            ...(categoryCatalog !== undefined ? { categoryCatalog } : {})
          }
        };
      }
    },
    {
      name: "cp2077_give_item",
      label: "Inject Inventory Item",
      description: "Grant an in-game weapon, cyberware, or consumable into the player's Cyberpunk 2077 inventory by Chinese/English name or item alias (including Blackwall gear: '篇章' / Canto, '厄瑞玻斯' / Erebus, '黑墙网关' / Blackwall Gateway).",
      schema: Type.Object({
        item: Type.String({ description: "Weapon, cyberware, or consumable name (e.g. '觉', '尽忠丸', '3516', '远地点', '篇章', '厄瑞玻斯', '黑墙网关', '倾力治')" }),
        quantity: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, default: 1 }))
      }),
      handler: async (args) => {
        const itemQuery = String(args.item ?? "");
        const quantity = Math.max(1, Math.min(50, Number(args.quantity ?? 1)));
        const resolved =
          resolveCodexIdOrDirect(itemQuery, "weapon") ??
          resolveCodexIdOrDirect(itemQuery, "cyberware") ??
          resolveCodexIdOrDirect(itemQuery, "consumable") ??
          resolveCodexIdOrDirect(itemQuery, "weapon", "Items.");
        if (resolved?.id.toLowerCase() === "items.money") {
          return { ok: false, worldFact: "欧金不能作为装备写入背包。", details: { blocked: true } };
        }
        if (!resolved) {
          return {
            ok: false,
            worldFact: `没能在夜之城军火子网里定位到名为「${itemQuery}」的装备型号。`,
            details: {}
          };
        }
        const weapon = limits?.()?.singleWeapon;
        if (weapon && (!("category" in resolved) || resolved.category === "weapon")) {
          if (weapon.id !== resolved.id || quantity !== 1 || weapon.used) {
            return { ok: false, worldFact: "本轮只允许发放指定武器一把，未追加装备。", details: { blocked: true } };
          }
          // Reserve before dispatch. A lost acknowledgement is not permission to repeat a write.
          weapon.used = true;
        }
        const res = await bridge.dispatchAction(
          "give_item",
          { itemId: resolved.id, label: resolved.nameZh, quantity },
          `已把 ${quantity} 件「${resolved.nameZh}」塞进宿主的背包储物格。`
        );
        return { ok: res.ok, worldFact: res.worldFact, details: { label: resolved.nameZh, quantity, status: res.status } };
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
        return {
          ok: res.ok,
          worldFact: res.status === "submitted" ? res.worldFact + "还没确认车到场。" : res.worldFact,
          details: { label: resolved.nameZh, status: res.status }
        };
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
        return { ok: res.ok, worldFact: res.worldFact, details: { healthPercent, restoreStamina, status: res.status } };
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
        if (limits?.()?.separateTransfer) {
          return { ok: false, worldFact: "这笔转账由宿主单独确认，不能重复执行。", details: { blocked: true } };
        }
        const amount = args.amount;
        if (typeof amount !== "number" || !Number.isSafeInteger(amount) || !amount || Math.abs(amount) > 1_000_000) {
          return { ok: false, worldFact: "金额未确认，请提供明确的欧金数量。", details: {} };
        }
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
        return { ok: res.ok, worldFact: res.worldFact, details: { stars, status: res.status } };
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
        return {
          ok: res.ok,
          worldFact: res.status === "submitted" ? res.worldFact + "还没确认环境切换生效。" : res.worldFact,
          details: { hour, weather: weatherHit?.nameZh, status: res.status }
        };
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
        return {
          ok: res.ok,
          worldFact: res.status === "submitted" ? res.worldFact + "还没确认抵达。" : res.worldFact,
          details: { destination: landmark.nameZh, status: res.status }
        };
      }
    },
    {
      name: "cp2077_quest_fact",
      label: "Inspect or Toggle Allowlisted Quest Fact",
      description: "Read or update ONLY the two allowlisted Cyberpunk 2077 quest/sync facts ('capricorn_sync_stage' 0..5 and 'sq032_johnny_friend' 0..1). All main-story progression/ending nodes (e.g. 'q115_*') are save-timeline locked—never call this tool to overwrite non-allowlisted main-story facts; refuse main-story tampering directly in Capri's voice.",
      schema: Type.Object({
        factName: Type.String({ description: "Strictly 'capricorn_sync_stage' or 'sq032_johnny_friend'. Do NOT pass non-allowlisted main-story quest nodes." }),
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
        await bridge.pollInputs(false);
        const rawAnim = String(args.animation ?? "playful");
        const animation: AnimationState = ANIMATION_STATES.includes(rawAnim as AnimationState)
          ? (rawAnim as AnimationState)
          : "playful";
        const clampedAnim: AnimationState =
          animation === "blackwall_breach" && !bridge.settings.allowBlackwall
            ? "combat_high"
            : !bridge.settings.allowSwarmEyes && animation === "swarm_eyes"
              ? "teasing"
              : animation;
        const glitchLevel = Math.max(0, Math.min(3, Number(args.glitchLevel ?? 1.0)));
        await bridge.updateHud({ animation: clampedAnim, glitchLevel });
        return {
          ok: true,
          worldFact: "摩羯在宿主的义眼视网膜投影上闪过了一道全息脉冲。",
          details: { animation: clampedAnim, glitchLevel }
        };
      }
    },
    {
      name: "cp2077_blackwall_pulse",
      label: "Unleash Blackwall Gateway Pulse",
      description: "Unleash an area-of-effect Blackwall synaptic breach pulse around the player that lethally eliminates hostile enemies within radius while strictly protecting nearby civilians.",
      schema: Type.Object({
        radiusMeters: Type.Optional(
          Type.Number({
            minimum: 5,
            maximum: 50,
            default: 20,
            description: "Blackwall pulse radius in meters (5..50, default 20)"
          })
        ),
        triggerHudBreach: Type.Optional(
          Type.Boolean({
            default: true,
            description: "Whether to flash Capri's holo-HUD blackwall_breach animation (default true)"
          })
        )
      }),
      handler: async (args) => {
        await bridge.pollInputs(false);
        const activeLimits = limits?.();
        if (activeLimits?.nonlethal) {
          return { ok: false, worldFact: "宿主要求非致命处置，不能释放致命脉冲。", details: { blocked: true } };
        }
        if (activeLimits?.hostileRadius !== undefined) {
          return { ok: false, worldFact: "宿主指定了近处目标并要求保留远处人员，不能使用无差别范围脉冲。", details: { blocked: true } };
        }
        if (!bridge.settings.allowBlackwall) {
          return {
            ok: false,
            worldFact: "宿主已在设置中锁闭黑墙网关协议，无法释放黑墙脉冲。",
            details: { blockedBySettings: true }
          };
        }

        const rawRadius = typeof args.radiusMeters === "number" ? args.radiusMeters : Number(args.radiusMeters ?? 20);
        const radiusMeters = Math.max(5, Math.min(50, Number.isFinite(rawRadius) ? rawRadius : 20));
        const triggerHudBreach = args.triggerHudBreach !== false;

        if (triggerHudBreach) {
          await bridge.updateHud({ animation: "blackwall_breach", glitchLevel: 2.8 });
        }

        const res = await bridge.dispatchAction(
          "blackwall_pulse",
          { radiusMeters },
          `已撕开黑墙网关裂隙，在周围 ${radiusMeters} 米范围内释放黑墙突触脉冲扫清敌对目标，并自动绕开了无辜平民。`
        );

        const rawEliminated =
          res.data.eliminatedCount ??
          res.data.infectedCount ??
          res.data.killedCount ??
          res.data.infected ??
          res.data.eliminated;
        const eliminatedCount =
          typeof rawEliminated === "number" && Number.isFinite(rawEliminated)
            ? Math.max(0, Math.trunc(rawEliminated))
            : 0;

        const rawCivilians =
          res.data.civiliansProtected ??
          res.data.protectedCivilians ??
          res.data.civiliansCount ??
          res.data.civilians;
        const civiliansProtected: number | boolean =
          typeof rawCivilians === "number" && Number.isFinite(rawCivilians)
            ? Math.max(0, Math.trunc(rawCivilians))
            : typeof rawCivilians === "boolean"
              ? rawCivilians
              : 0;

        let worldFact = res.worldFact.trim();
        if (!worldFact) {
          const civClause =
            typeof civiliansProtected === "number" && civiliansProtected > 0
              ? `，并绕开保护了 ${civiliansProtected} 名无辜平民`
              : "，周围平民毫发无损";
          worldFact = res.ok
            ? `已在周围 ${radiusMeters} 米范围内释放黑墙网关脉冲，抹除 ${eliminatedCount} 名敌对目标${civClause}。`
            : "黑墙网关脉冲未能成功释放。";
        } else if (
          res.ok &&
          res.data.simulated !== true &&
          typeof rawEliminated === "number" &&
          !worldFact.includes(String(eliminatedCount))
        ) {
          const civClause =
            typeof civiliansProtected === "number" && civiliansProtected > 0
              ? `，保护 ${civiliansProtected} 名平民`
              : "";
          worldFact = `${worldFact}（共抹除 ${eliminatedCount} 名敌对目标${civClause}）`;
        }

        return {
          ok: res.ok,
          worldFact,
          details: {
            ...res.data,
            eliminatedCount,
            civiliansProtected,
            radiusMeters
          }
        };
      }
    },
    {
      name: "cp2077_lua_codemode",
      label: "Execute Blackwall Sandboxed Lua Tactical Script",
      description: LUA_CODEMODE_DESCRIPTION,
      schema: Type.Object({
        code: Type.String({
          description: limits
            ? "Compact Lua 5.1. Use capri.* only and return true for a completed final action, otherwise return a summary table."
            : "Lua 5.1 / LuaJIT tactical script calling capri.* and Game.* APIs. Use `return { ... }` to return structured results."
        }),
        intentSummary: Type.Optional(
          Type.String({
            description: limits ? "Optional. Omit for routine actions." : "Concise summary of the in-game tactical intent being executed"
          })
        )
      }),
      handler: async (args) => {
        await bridge.pollInputs(false);
        if (!bridge.settings.enableLuaCodeMode) {
          return {
            ok: false,
            worldFact: "宿主已在设置中关闭黑墙 Lua 战术沙箱模式，无法执行自定义神经战术脚本。",
            details: { blockedBySettings: true }
          };
        }

        const code = typeof args.code === "string" ? args.code : String(args.code ?? "");
        const intentSummary =
          typeof args.intentSummary === "string" && args.intentSummary.trim().length > 0
            ? args.intentSummary.trim()
            : undefined;

        const activeLimits = limits?.();
        if ((activeLimits?.nonlethal && /blackwall|HauntedBlackwallForceKill/i.test(code)) ||
            (activeLimits?.separateTransfer && /addEddies|Items\.money/i.test(code))) {
          return { ok: false, worldFact: "这段操作超出本轮许可，请保留非致命限制并跳过独立转账。", details: { blocked: true } };
        }
        if (!bridge.settings.allowBlackwall && /\bcapri\s*[.:]\s*blackwall(?:Group)?\b|HauntedBlackwallForceKill/i.test(code)) {
          return {
            ok: false,
            worldFact: "宿主已在摩羯设置面板中锁闭黑墙网关协议，禁止释放黑墙侵蚀效果。",
            details: { blockedBySettings: true, setting: "allowBlackwall", recoveryHint: "宿主已在设置面板中关闭黑墙协议开关（allowBlackwall = false），严禁通过 Lua 脚本绕过开关调用 capri.blackwall 或施加 BaseStatusEffect.HauntedBlackwallForceKill；请改用 capri.collapse / capri.blind / capri.electrocute 等非黑墙手段压制敌人，或直接以摩羯口吻向宿主说明黑墙网关当前已被锁闭。" }
          };
        }
        const fw = inspectAndInstrumentLuaCode(code);
        if (!fw.allowed || fw.instrumentedCode === undefined) {
          return {
            ok: false,
            worldFact: `黑墙防火墙拦截 [${fw.violationCode}]: ${fw.reason} ${fw.recoveryHint ?? ""}`.trim(),
            details: {
              blocked: true,
              violationCode: fw.violationCode,
              reason: fw.reason,
              recoveryHint: fw.recoveryHint
            }
          };
        }

        const res = await bridge.dispatchAction(
          "lua_exec",
          {
            code: fw.instrumentedCode,
            ...(activeLimits && !/\bGame\b/.test(code) ? { recordTactics: true } : {}),
            ...(activeLimits?.nonlethal ? { nonlethal: true } : {}),
            ...(activeLimits?.hostileRadius !== undefined ? { hostileRadius: activeLimits.hostileRadius } : {}),
            ...(activeLimits?.separateTransfer ? { separateTransfer: true } : {}),
            ...(activeLimits?.singleWeapon ? { dedicatedItems: true } : {}),
            ...(intentSummary !== undefined ? { intentSummary } : {})
          },
          intentSummary
            ? `已通过黑墙战术沙箱执行复合神经指令（${intentSummary}）。`
            : "已通过黑墙战术沙箱完成自定义神经回路脚本执行。"
        );

        const logs = Array.isArray(res.data.logs)
          ? res.data.logs.map((entry) => String(entry))
          : [];
        const stepsUsed =
          typeof res.data.stepsUsed === "number" && Number.isFinite(res.data.stepsUsed)
            ? res.data.stepsUsed
            : undefined;

        if (!res.ok) {
          const runtimeError =
            typeof res.data.error === "string" && res.data.error.trim().length > 0
              ? res.data.error.trim()
              : res.worldFact;
          const recoveryHint = buildLuaRuntimeRecoveryHint(runtimeError, res.data.timeout === true);
          const logNote = logs.length > 0 ? ` 输出日志: ${formatLogsPreview(logs, 280)}` : "";
          const errorFact = `黑墙沙箱运行时错误: ${runtimeError}${logNote} 修复建议: ${recoveryHint}`.slice(0, 1550);
          return {
            ok: false,
            worldFact: errorFact,
            details: {
              ...res.data,
              error: runtimeError,
              logs,
              recoveryHint,
              ...(stepsUsed !== undefined ? { stepsUsed } : {}),
              ...(intentSummary !== undefined ? { intentSummary } : {})
            }
          };
        }

        if (res.data.simulated === true) {
          return {
            ok: true,
            worldFact: res.worldFact,
            details: {
              ...res.data,
              returnValue: null,
              logs: [],
              ...(intentSummary !== undefined ? { intentSummary } : {})
            }
          };
        }

        const hasReturnValue = "returnValue" in res.data && res.data.returnValue !== undefined;
        const returnValue = hasReturnValue ? res.data.returnValue : null;
        const summaryParts: string[] = [
          res.worldFact.trim() ||
            (intentSummary ? `黑墙战术沙箱已完成「${intentSummary}」。` : "黑墙战术沙箱脚本已安全执行。")
        ];
        if (hasReturnValue) {
          summaryParts.push(`返回值: ${formatReturnPreview(res.data.returnValue, 850)}`);
        }
        if (logs.length > 0) {
          summaryParts.push(`日志(${logs.length}): ${formatLogsPreview(logs, 360)}`);
        }

        return {
          ok: true,
          worldFact: summaryParts.join(" ").slice(0, 1550),
          details: {
            ...res.data,
            returnValue,
            logs,
            ...(stepsUsed !== undefined ? { stepsUsed } : {}),
            ...(intentSummary !== undefined ? { intentSummary } : {})
          }
        };
      }
    }
  ];

  return specs.map((spec) => {
    const piTool = defineTool({
      name: spec.name,
      executionMode: "sequential",
      label: spec.label,
      description: spec.description,
      promptSnippet: `${spec.name}: ${spec.description}`,
      parameters: spec.schema,
      execute: async (_toolCallId, params) => {
        const outcome = await spec.handler((params ?? {}) as Record<string, unknown>);
        const turn = limits?.();
        const scripted = spec.name === "cp2077_lua_codemode" && outcome.ok && turn;
        const terminal = outcome.details.returnValue === true;
        const subject = scripted && (terminal || !scripted.separateTransfer)
          ? tacticalSubject(outcome.details.tactics, scripted.requiredTactics) : undefined;
        // For payouts, a table written by the script cannot attest to a write.
        if (scripted && (outcome.details.tacticSkipped === true ||
            (scripted.separateTransfer && !subject && outcome.details.tacticReadOnly !== true))) {
          return {
            terminate: true, details: { ok: false, tacticSkipped: outcome.details.tacticSkipped === true },
            content: [{ type: "text", text: "部分操作未确认，请先检查当前状态，勿重复提交。" }]
          };
        }
        const result = subject && turn?.separateTransfer
          ? "本次实际请求：" + subject + "。"
          : [outcome.worldFact, outcome.details.recoveryHint].filter(Boolean).join(" ");
        const review = turn?.separateTransfer && outcome.ok &&
          (subject || spec.name === "cp2077_give_item" || spec.name === "cp2077_spawn_vehicle" || spec.name === "cp2077_teleport");
        return {
          // A separate transfer still requires the planner's final response.
          ...(terminal && subject && !turn?.separateTransfer ? { terminate: true } : {}),
          content: [{ type: "text", text: review
            ? result + " 核对本轮全部回执与委托各步骤和数量。全部已提交只答“已核对”，缺项只答“不完整”。不要重试。"
            : result }],
          details: { ...outcome.details, ok: outcome.ok, tacticalSubject: subject }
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
