import { z } from "zod";

export const ANIMATION_STATES = [
  "idle",
  "listening",
  "speaking",
  "thinking",
  "playful",
  "teasing",
  "combat_high",
  "swarm_eyes",
  "blackwall_breach"
] as const;

export type AnimationState = (typeof ANIMATION_STATES)[number];

export const PROXY_MODES = ["direct", "system", "custom"] as const;
export type ProxyMode = (typeof PROXY_MODES)[number];

export const PICKUP_MODES = ["ptt", "vad", "text"] as const;
export type PickupMode = (typeof PICKUP_MODES)[number];

export const CHATTER_LEVELS = ["off", "low", "normal", "chatty"] as const;
export type ChatterLevel = (typeof CHATTER_LEVELS)[number];

export const HUD_ANCHORS = ["top_right", "top_left", "bottom_right", "bottom_left"] as const;
export type HudAnchor = (typeof HUD_ANCHORS)[number];

export const VOICE_OPTIONS = ["coral", "marin", "quartz", "pearl", "sage", "ash"] as const;
export type VoiceOption = (typeof VOICE_OPTIONS)[number];

export const VOICE_CLONE_PROFILES = ["capri_zh", "capri_jp", "capri_en", "custom", "off"] as const;
export type VoiceCloneProfile = (typeof VOICE_CLONE_PROFILES)[number];

export const ModSettingsSchema = z.object({
  language: z.enum(["zh", "en"]).default("zh"),
  enabled: z.boolean().default(true),
  proxyMode: z.enum(PROXY_MODES).default("direct"),
  customProxyUrl: z.string().max(256).default(""),
  pickupMode: z.enum(PICKUP_MODES).default("ptt"),
  voice: z.enum(VOICE_OPTIONS).default("coral"),
  voiceCloneProfile: z.enum(VOICE_CLONE_PROFILES).default("capri_zh"),
  relicVoiceDsp: z.boolean().default(true),
  bilingualCaptions: z.boolean().default(true),
  hudVisible: z.boolean().default(true),
  hudAnchor: z.enum(HUD_ANCHORS).default("top_right"),
  hudScale: z.number().min(0.6).max(1.6).default(1.0),
  hudOpacity: z.number().min(0.25).max(1.0).default(0.88),
  allowSwarmEyes: z.boolean().default(true),
  allowBlackwall: z.boolean().default(true),
  enableLuaCodeMode: z.boolean().default(true),
  proactiveChatter: z.enum(CHATTER_LEVELS).default("normal"),
  clearMemoryNonce: z.number().int().nonnegative().default(0),
  previewAnimation: z.string().max(32).default(""),
  textPrompt: z.string().max(1000).default(""),
  textPromptNonce: z.number().int().nonnegative().default(0),
  pttPressed: z.boolean().default(false),
  updatedAtMs: z.number().nonnegative().default(0)
});

export type ModSettings = z.infer<typeof ModSettingsSchema>;

export const GameEventSchema = z.object({
  id: z.string().min(1),
  kind: z.enum([
    "combat_enter",
    "combat_exit",
    "low_health",
    "wanted_change",
    "vehicle_enter",
    "district_change",
    "player_death"
  ]),
  detail: z.string().max(240).default(""),
  timestampMs: z.number().nonnegative()
});

export type GameEvent = z.infer<typeof GameEventSchema>;

export const LandmarkIdSchema = z.enum(["landmark.afterlife", "landmark.viktor_clinic"]);
export type LandmarkId = z.infer<typeof LandmarkIdSchema>;

export const GuideSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  muted: z.array(LandmarkIdSchema).max(2).default([])
});
export type GuideSettings = z.infer<typeof GuideSettingsSchema>;

export const PlayerTelemetrySchema = z.object({
  modSession: z.string().max(96).default(""),
  timestampMs: z.number().nonnegative().default(0),
  inGame: z.boolean().default(false),
  inDialogue: z.boolean().default(false),
  inMenu: z.boolean().default(false),
  inCombat: z.boolean().default(false),
  health: z.number().default(100),
  maxHealth: z.number().default(100),
  stamina: z.number().default(100),
  armor: z.number().default(0),
  eddies: z.number().int().default(0),
  level: z.number().int().default(1),
  streetCred: z.number().int().default(1),
  wantedStars: z.number().int().min(0).max(5).default(0),
  district: z.string().default("Night City"),
  activeWeapon: z.string().default("Unarmed"),
  inVehicle: z.boolean().default(false),
  vehicleName: z.string().default(""),
  gameHour: z.number().min(0).max(24).default(12),
  weather: z.string().default("Sunny"),
  position: z.object({
    x: z.number().default(0),
    y: z.number().default(0),
    z: z.number().default(0)
  }).default({ x: 0, y: 0, z: 0 }),
  events: z.array(GameEventSchema).max(16).default([])
});

export type PlayerTelemetry = z.infer<typeof PlayerTelemetrySchema>;

export const GAME_ACTION_NAMES = [
  "give_item",
  "spawn_vehicle",
  "modify_vital",
  "add_eddies",
  "set_wanted_level",
  "set_time_weather",
  "teleport",
  "set_quest_fact",
  "get_quest_fact",
  "hud_effect",
  "blackwall_pulse",
  "lua_exec",
  "tactical_preset"
] as const;

export type GameActionName = (typeof GAME_ACTION_NAMES)[number];

const CommandIdentity = z.object({
  hostSession: z.string().uuid(),
  modSession: z.string().min(1).max(96),
  commandId: z.string().uuid()
});

export const TacticalPresetSchema = z.object({
  preset: z.enum(["scout", "escape"]),
  previewId: z.string().uuid().optional()
}).strict();

// Issued by CET outside the sandbox's returnValue. Only these helper results
// can be summarized without a further planning turn.
export const TacticalReceiptSchema = z.array(z.union([
  z.object({ kind: z.enum(["blind", "jamWeapon", "cyberMalfunction", "collapse", "electrocute", "burn", "clearTimeDilation"]) }).strict(),
  z.object({ kind: z.enum(["blackwall", "camera", "turret", "devices"]), count: z.number().int().positive().max(500) }).strict(),
  z.object({ kind: z.enum(["heal", "setEnemyHpPercent"]), value: z.number().min(1).max(100) }).strict(),
  z.object({ kind: z.literal("setTimeDilation"), value: z.number().min(0.01).max(5) }).strict(),
  z.object({ kind: z.literal("setWanted"), value: z.number().int().min(0).max(5) }).strict(),
  z.object({ kind: z.literal("setWeather"), id: z.string().max(64) }).strict(),
  z.object({ kind: z.literal("teleportBehind"), value: z.number().positive().max(100) }).strict(),
  z.object({ kind: z.literal("teleport"), x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict()
])).min(1).max(64);

export type TacticalCall = z.infer<typeof TacticalReceiptSchema>[number];

export const LuaExecutionSchema = z.object({
  code: z.string().min(1),
  intentSummary: z.string().optional(),
  nonlethal: z.boolean().optional(),
  hostileRadius: z.number().int().min(1).max(100).optional(),
  separateTransfer: z.boolean().optional(),
  dedicatedItems: z.boolean().optional(),
  recordTactics: z.boolean().optional(),
  maxSteps: z.number().int().positive().optional(),
  allowlistedQuestFacts: z.record(z.string(), z.boolean()).optional()
}).strict();

export const GameCommandSchema = CommandIdentity.extend({
  expiresAtMs: z.number().int().positive(),
  seq: z.number().int().positive(),
  action: z.enum(GAME_ACTION_NAMES),
  args: z.record(z.string(), z.unknown()).default({})
}).refine(command => command.action !== "tactical_preset" || TacticalPresetSchema.safeParse(command.args).success)
  .refine(command => command.action !== "lua_exec" || LuaExecutionSchema.safeParse(command.args).success);

export type GameCommand = z.infer<typeof GameCommandSchema>;

export const HudDirectiveSchema = z.object({
  animation: z.enum(ANIMATION_STATES).default("idle"),
  glitchLevel: z.number().min(0).max(3).default(0),
  audioLevel: z.number().min(0).max(1).default(0),
  speaker: z.enum(["none", "player", "capri"]).default("none"),
  captionPrimary: z.string().max(600).default(""),
  captionSecondary: z.string().max(600).default(""),
  statusBadge: z.string().max(64).default("RELIC STANDBY")
});

export type HudDirective = z.infer<typeof HudDirectiveSchema>;

export const StudioStatusSchema = z.object({
  live: z.enum(["unavailable", "connecting", "ready", "error"]).default("unavailable"),
  audioEnabled: z.boolean().default(false),
  proxyRejected: z.boolean().default(false),
  textPromptAck: z.number().int().nonnegative().default(0),
  textPromptResult: z.enum(["idle", "accepted", "unavailable", "failed"]).default("idle"),
  clearMemoryAck: z.number().int().nonnegative().default(0)
});

export type StudioStatus = z.infer<typeof StudioStatusSchema>;

export const HostToModEnvelopeSchema = z.object({
  seq: z.number().int().nonnegative(),
  updatedAtMs: z.number().nonnegative(),
  hostOnline: z.boolean(),
  proxySummary: z.string().max(128).default("DIRECT"),
  studio: StudioStatusSchema.default({}),
  hud: HudDirectiveSchema,
  commands: z.array(GameCommandSchema).max(32).default([])
});

export type HostToModEnvelope = z.infer<typeof HostToModEnvelopeSchema>;

export const ModActionResultSchema = CommandIdentity.partial().extend({
  status: z.enum(["submitted", "verified", "failed", "unknown", "simulated"]).optional(),
  seq: z.number().int().positive(),
  ok: z.boolean(),
  action: z.string(),
  worldFact: z.string().max(1600),
  data: z.record(z.string(), z.unknown()).default({})
});

export type ModActionResult = z.infer<typeof ModActionResultSchema>;

export const ModAckEnvelopeSchema = z.object({
  ackSeq: z.number().int().nonnegative().default(0),
  updatedAtMs: z.number().nonnegative().default(0),
  results: z.array(ModActionResultSchema).max(32).default([])
});

export type ModAckEnvelope = z.infer<typeof ModAckEnvelopeSchema>;
