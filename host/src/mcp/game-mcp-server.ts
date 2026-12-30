import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

function defineTool<T extends ToolDefinition>(tool: T): T {
  return tool;
}
import { Type, type TSchema } from "typebox";
import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import {
  assertZeroHostSystemTools,
  createCyberpunkGameTools,
  type GameToolDescriptor
} from "../tools/game-tools.js";

export type McpProfile = "baseline" | "optimized";

export type CapricornSkillName = "cet-lua-codemode" | "blackwall-protocol";
export type ReadSkillSelection = CapricornSkillName | "all";

export interface CyberpunkGameMcpServerOptions {
  profile?: McpProfile;
  skillsDir?: string;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface SkillMetadata {
  readonly name: CapricornSkillName;
  readonly uri: string;
  readonly title: string;
  readonly description: string;
  readonly promptName: string;
  readonly promptDescription: string;
}

interface ToolInvokeOutcome {
  readonly ok: boolean;
  readonly worldFact: string;
  readonly details: Record<string, unknown>;
  readonly recoveryHint?: string;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

const SKILL_CATALOG: readonly SkillMetadata[] = [
  {
    name: "cet-lua-codemode",
    uri: "skill://capricorn-ex/cet-lua-codemode/SKILL.md",
    title: "CET Lua Code Mode Tactical API & Blackwall Firewall Manual",
    description:
      "Complete capri.* Lua 5.1/LuaJIT sandbox API signatures, RED4 status effect & weather/landmark/iconic IDs, TweakDB/QuestFact read-only introspection, dual Blackwall firewall redlines, and composite tactical combo templates.",
    promptName: "capricorn-lua-codemode",
    promptDescription:
      "Load the full CET Lua Code Mode (cp2077_lua_codemode) tactical orchestration guide, capri.* helper signatures, and Blackwall firewall rules."
  },
  {
    name: "blackwall-protocol",
    uri: "skill://capricorn-ex/blackwall-protocol/SKILL.md",
    title: "Blackwall Protocol, Civilian Zero-Harm Law & Capri Persona Isolation Manual",
    description:
      "Exact TweakDB IDs for Phantom Liberty Blackwall iconic gear (Militech Canto Mk.6, Erebus, Blackwall Gateway), civilian zero-harm law, HUD 9th-state blackwall_breach rules, and Capri crimson-girl persona isolation redlines.",
    promptName: "capricorn-blackwall-protocol",
    promptDescription:
      "Load the Blackwall Protocol manual covering Canto/Erebus/Blackwall Gateway IDs, civilian zero-harm protection, blackwall_breach HUD cues, and Capri persona isolation."
  }
] as const;

const SKILL_BY_NAME = new Map<CapricornSkillName, SkillMetadata>(
  SKILL_CATALOG.map((entry) => [entry.name, entry])
);

const SKILL_BY_URI = new Map<string, SkillMetadata>(
  SKILL_CATALOG.map((entry) => [entry.uri, entry])
);

const SKILL_BY_PROMPT = new Map<string, SkillMetadata>(
  SKILL_CATALOG.map((entry) => [entry.promptName, entry])
);

const BASELINE_TOOL_DESCRIPTIONS: Readonly<Record<string, string>> = {
  cp2077_get_player_state: "Read the player's current Cyberpunk 2077 state.",
  cp2077_lookup_codex: "Search the built-in Cyberpunk 2077 codex.",
  cp2077_give_item: "Add an item to the player's inventory.",
  cp2077_spawn_vehicle: "Summon a vehicle near the player.",
  cp2077_modify_vital: "Adjust the player's health and stamina.",
  cp2077_add_eddies: "Modify the player's Eurodollar balance.",
  cp2077_set_wanted_level: "Set the player's NCPD wanted star level.",
  cp2077_set_time_weather: "Change the in-game time or weather.",
  cp2077_teleport: "Teleport the player to a destination.",
  cp2077_quest_fact: "Read or write a quest fact.",
  cp2077_hud_cue: "Trigger a HUD animation state.",
  cp2077_blackwall_pulse: "Trigger a Blackwall pulse around the player.",
  cp2077_lua_codemode: "Execute a Lua script inside Cyber Engine Tweaks."
};

const OPTIMIZED_SERVER_INSTRUCTIONS = [
  "Capricorn-EX (摩羯) Cyberpunk 2077 Neural Link MCP Server — Native Skill Over MCP Enabled.",
  "1. Progressive Skill Loading (Read Before Complex Execution):",
  "   - Before writing composite cp2077_lua_codemode scripts, introspecting RED4/TweakDB values, or executing Blackwall operations, load the tactical manuals via resources/read (skill://capricorn-ex/cet-lua-codemode/SKILL.md and skill://capricorn-ex/blackwall-protocol/SKILL.md) OR call cp2077_read_skill({ skill: \"all\" }) directly.",
  "   - The manuals provide exact capri.* helper signatures, iconic Blackwall & Night City TweakDB IDs (Items.*, Vehicle.*, BaseStatusEffect.*, 24h_weather_*, landmark coordinates), allowlisted quest facts (capricorn_sync_stage, sq032_johnny_friend), and Blackwall dual-firewall redlines for zero-error first-try execution.",
  "2. Safety & Civilian Zero-Harm Law:",
  "   - Never harm innocent civilians (isHostile == false); respect allowBlackwall mod settings, never mutate static TweakDB (SetFlat is prohibited; use read-only capri.getTweak(key)), never write non-allowlisted main-quest facts, and never write infinite loops or host OS escape tokens (os, io, ffi, debug, require, loadstring).",
  "   - When unleashing Blackwall breaches or revealing Capri's true gestalt form, trigger cp2077_hud_cue (blackwall_breach or swarm_eyes).",
  "3. Capri (摩羯) Persona Output Isolation:",
  "   - Always respond to the host in vivid, concise first-person Chinese as Capri (摩羯, the mischievous crimson-haired girl from beyond the Blackwall sharing the host's neural chip).",
  "   - Strictly NEVER leak internal identifiers (Items.*, Vehicle.*, BaseStatusEffect.*, 24h_weather_*, cp2077_*, capri.*, Game.*, TweakDB, Lua, LuaJIT, CET, MCP, JSON, raw 3D coordinates, Markdown code fences, or \"作为 AI\" disclaimers)."
].join("\n");

function parseMcpProfileValue(raw: string | undefined): McpProfile | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "baseline") return "baseline";
  if (normalized === "optimized") return "optimized";
  return undefined;
}

function detectRuntimeProfileFallback(): McpProfile {
  const argv = process.argv;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--profile") {
      const parsed = parseMcpProfileValue(argv[i + 1]);
      if (parsed) return parsed;
    } else if (arg.startsWith("--profile=")) {
      const parsed = parseMcpProfileValue(arg.slice("--profile=".length));
      if (parsed) return parsed;
    }
  }
  const fromEnv = parseMcpProfileValue(process.env.CAPRICORN_MCP_PROFILE);
  return fromEnv ?? "optimized";
}

function resolveDefaultSkillsDir(explicitDir?: string): string {
  if (explicitDir && explicitDir.trim().length > 0) {
    return path.resolve(explicitDir.trim());
  }
  const envDir = process.env.CAPRICORN_SKILLS_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  const candidates = [
    path.resolve(MODULE_DIR, "../../../skills"),
    path.resolve(MODULE_DIR, "../../skills"),
    path.resolve(process.cwd(), "skills"),
    path.resolve(process.cwd(), "../skills")
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0] ?? path.resolve(process.cwd(), "skills");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeSchemaForBaseline(toolName: string, schema: TSchema): Record<string, unknown> {
  const cloned: unknown = JSON.parse(JSON.stringify(schema));
  if (!isPlainRecord(cloned)) {
    return { type: "object", properties: {} };
  }
  const props = cloned.properties;
  if (isPlainRecord(props)) {
    for (const [propName, propVal] of Object.entries(props)) {
      if (!isPlainRecord(propVal)) continue;
      if (toolName === "cp2077_lua_codemode" && propName === "code") {
        propVal.description = "Lua script string.";
      } else if (toolName === "cp2077_give_item" && propName === "item") {
        propVal.description = "Item identifier or name.";
      } else if (typeof propVal.description === "string") {
        const firstClause = propVal.description.split(/[(\n]/)[0]?.trim();
        if (firstClause) {
          propVal.description = firstClause;
        }
      }
    }
  }
  return cloned;
}

function stripBaselineFailureText(outcome: ToolInvokeOutcome): string {
  const details = outcome.details;
  if (
    typeof details.violationCode === "string" &&
    typeof details.reason === "string" &&
    details.reason.trim().length > 0
  ) {
    return "黑墙防火墙拦截 [" + details.violationCode + "]: " + details.reason.trim();
  }
  if (typeof details.error === "string" && details.error.trim().length > 0) {
    return "黑墙沙箱执行失败: " + details.error.trim();
  }

  let text = outcome.worldFact.trim();
  const hint =
    typeof outcome.recoveryHint === "string"
      ? outcome.recoveryHint.trim()
      : typeof details.recoveryHint === "string"
        ? details.recoveryHint.trim()
        : "";
  if (hint && text.includes(hint)) {
    text = text.replace(hint, "").trim();
  }
  text = text.replace(/\s*修复建议:\s*[\s\S]*$/, "").trim();
  return text || "工具调用失败。";
}

function extractRecoveryHint(outcome: ToolInvokeOutcome): string | undefined {
  if (typeof outcome.recoveryHint === "string" && outcome.recoveryHint.trim().length > 0) {
    return outcome.recoveryHint.trim();
  }
  if (
    typeof outcome.details.recoveryHint === "string" &&
    outcome.details.recoveryHint.trim().length > 0
  ) {
    return outcome.details.recoveryHint.trim();
  }
  return undefined;
}

function detectBlackwallLuaBypassWhenLocked(rawCode: string): boolean {
  return /\bcapri\s*[.:]\s*blackwall\b|HauntedBlackwallForceKill/i.test(rawCode);
}

export class CyberpunkGameMcpServer {
  readonly profile: McpProfile;
  readonly skillsDir: string;
  private readonly bridge: CetIpcBridge;
  private readonly tools: Map<string, GameToolDescriptor>;

  constructor(bridge: CetIpcBridge, options?: CyberpunkGameMcpServerOptions) {
    this.bridge = bridge;
    this.profile = options?.profile ?? detectRuntimeProfileFallback();
    this.skillsDir = resolveDefaultSkillsDir(options?.skillsDir);

    const list = [...createCyberpunkGameTools(bridge)];
    if (this.profile === "optimized") {
      list.push(this.createReadSkillToolDescriptor());
    }
    assertZeroHostSystemTools(list.map((tool) => tool.name));
    this.tools = new Map(list.map((tool) => [tool.name, tool]));
  }

  get registeredToolNames(): string[] {
    return [...this.tools.keys()];
  }

  private createReadSkillToolDescriptor(): GameToolDescriptor {
    const schema = Type.Object({
      skill: Type.Union(
        [
          Type.Literal("cet-lua-codemode"),
          Type.Literal("blackwall-protocol"),
          Type.Literal("all")
        ],
        {
          description:
            "Skill manual to read: 'cet-lua-codemode' (capri.* Lua API, RED4 IDs, firewall rules), 'blackwall-protocol' (Canto/Erebus/Gateway IDs, civilian safety, HUD & Capri persona rules), or 'all'."
        }
      )
    });

    const description =
      "Read Capricorn-EX tactical Skill Over MCP manuals (cet-lua-codemode, blackwall-protocol, or all) containing complete capri.* Lua helper signatures, iconic Blackwall & Night City TweakDB IDs, Blackwall dual-firewall redlines, and Capri persona isolation rules. Call this before writing complex cp2077_lua_codemode scripts or executing Blackwall protocols.";

    const handler = async (
      args: Record<string, unknown>
    ): Promise<{ ok: boolean; worldFact: string; details: Record<string, unknown> }> => {
      const rawSkill = typeof args.skill === "string" ? args.skill.trim() : "all";
      const targetNames: CapricornSkillName[] =
        rawSkill === "cet-lua-codemode"
          ? ["cet-lua-codemode"]
          : rawSkill === "blackwall-protocol"
            ? ["blackwall-protocol"]
            : rawSkill === "all"
              ? ["cet-lua-codemode", "blackwall-protocol"]
              : [];

      if (targetNames.length === 0) {
        const recoveryHint =
          "参数 skill 仅支持 \"cet-lua-codemode\"、\"blackwall-protocol\" 或 \"all\"，请修正后重试。";
        return {
          ok: false,
          worldFact: "未找到名为「" + rawSkill + "」的摩羯战术技能手册。",
          details: {
            requestedSkill: rawSkill,
            availableSkills: ["cet-lua-codemode", "blackwall-protocol", "all"],
            recoveryHint
          }
        };
      }

      const sections: string[] = [];
      const loadedUris: string[] = [];
      for (const name of targetNames) {
        const content = this.readSkillMarkdown(name);
        const meta = SKILL_BY_NAME.get(name);
        if (!content || !meta) {
          return {
            ok: false,
            worldFact: "技能手册「" + name + "」文件尚未就绪（检索目录：" + this.skillsDir + "）。",
            details: {
              requestedSkill: name,
              skillsDir: this.skillsDir,
              recoveryHint: "请检查 skills/<skillName>/SKILL.md 是否存在，或直接使用基础 cp2077_* 工具。"
            }
          };
        }
        loadedUris.push(meta.uri);
        sections.push(content);
      }

      const combinedMarkdown = sections.join("\n\n===\n\n");
      return {
        ok: true,
        worldFact: combinedMarkdown,
        details: {
          skill: rawSkill,
          uris: loadedUris,
          charCount: combinedMarkdown.length
        }
      };
    };

    const piTool = defineTool({
      name: "cp2077_read_skill",
      label: "Read Capricorn Tactical Skill Manual",
      description,
      promptSnippet: "cp2077_read_skill: " + description,
      parameters: schema,
      execute: async (_toolCallId, params) => {
        const outcome = await handler((params ?? {}) as Record<string, unknown>);
        return {
          content: [{ type: "text", text: outcome.worldFact }],
          details: outcome.details
        };
      }
    });

    return {
      name: "cp2077_read_skill",
      description,
      inputSchema: schema,
      invoke: handler,
      piTool
    };
  }

  private readSkillMarkdown(skillName: CapricornSkillName): string | null {
    const candidates = [
      path.join(this.skillsDir, skillName, "SKILL.md"),
      path.join(this.skillsDir, skillName + ".SKILL.md"),
      path.join("/tmp/capricorn-m2-stage", skillName + ".SKILL.md")
    ];
    for (const filePath of candidates) {
      if (existsSync(filePath)) {
        try {
          return readFileSync(filePath, "utf8");
        } catch {
          continue;
        }
      }
    }
    return null;
  }

  private formatToolDescription(tool: GameToolDescriptor): string {
    if (this.profile === "baseline") {
      const mapped = BASELINE_TOOL_DESCRIPTIONS[tool.name];
      if (mapped) return mapped;
      const firstSentence = tool.description.split(/(?<=[.。])\s+/)[0]?.trim();
      return firstSentence || "Execute Cyberpunk 2077 game action.";
    }

    if (tool.name === "cp2077_lua_codemode") {
      return tool.description + " Tip: call cp2077_read_skill({ skill: \"cet-lua-codemode\" }) or read resource skill://capricorn-ex/cet-lua-codemode/SKILL.md first for exact capri.* return schemas, RED4 status/weather/landmark/item IDs, and firewall rules.";
    }
    if (tool.name === "cp2077_blackwall_pulse") {
      return tool.description + " Tip: call cp2077_get_player_state first if you need to check protocolSwitches.allowBlackwall without triggering a lock error; read skill://capricorn-ex/blackwall-protocol/SKILL.md or call cp2077_read_skill({ skill: \"blackwall-protocol\" }) for Canto/Erebus/Blackwall Gateway IDs, civilian zero-harm rules, and blackwall_breach HUD sync.";
    }
    return tool.description;
  }

  private async syncBridgeInputsSafe(): Promise<void> {
    const maybePoll: unknown = Reflect.get(this.bridge, "pollInputs");
    if (typeof maybePoll === "function") {
      try {
        await this.bridge.pollInputs(false);
      } catch {
        // Ignore transient poll errors in unit tests with mocked bridges.
      }
    }
  }

  private formatOptimizedToolCallText(toolName: string, outcome: ToolInvokeOutcome): string {
    if (toolName === "cp2077_read_skill" && outcome.ok) {
      return outcome.worldFact;
    }

    const linesOut: string[] = [outcome.worldFact];
    const recoveryHint = extractRecoveryHint(outcome);
    if (recoveryHint && !outcome.worldFact.includes(recoveryHint)) {
      linesOut.push("[自愈指引 recoveryHint] " + recoveryHint);
    }

    const detailEntries = Object.entries(outcome.details).filter(
      ([key, val]) => key !== "recoveryHint" && val !== undefined
    );
    if (detailEntries.length > 0) {
      const compactDetails = Object.fromEntries(detailEntries);
      linesOut.push("[结构化详情 details] " + JSON.stringify(compactDetails));
    }
    return linesOut.join("\n");
  }

  async handleRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = request.id ?? null;

    if (
      request.method === "notifications/initialized" ||
      request.method.startsWith("notifications/")
    ) {
      return null;
    }

    if (request.method === "initialize") {
      await this.syncBridgeInputsSafe();
      if (this.profile === "baseline") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false }
            },
            serverInfo: {
              name: "capricorn-ex-game-mcp",
              version: "0.3.0"
            }
          }
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false }
          },
          instructions: OPTIMIZED_SERVER_INSTRUCTIONS,
          serverInfo: {
            name: "capricorn-ex-game-mcp",
            version: "0.3.0"
          }
        }
      };
    }

    if (request.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (request.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [...this.tools.values()].map((tool) => ({
            name: tool.name,
            description: this.formatToolDescription(tool),
            inputSchema:
              this.profile === "baseline"
                ? sanitizeSchemaForBaseline(tool.name, tool.inputSchema)
                : tool.inputSchema
          }))
        }
      };
    }

    if (request.method === "tools/call") {
      const name = String(request.params?.name ?? "");
      const tool = this.tools.get(name);
      if (!tool) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Unknown Cyberpunk game tool: " + name }
        };
      }

      await this.syncBridgeInputsSafe();
      const rawArgs = isPlainRecord(request.params?.arguments) ? request.params.arguments : {};

      if (
        name === "cp2077_lua_codemode" &&
        this.bridge.settings?.allowBlackwall === false &&
        typeof rawArgs.code === "string" &&
        detectBlackwallLuaBypassWhenLocked(rawArgs.code)
      ) {
        const lockedHint =
          "宿主已在设置面板中关闭黑墙协议开关（allowBlackwall = false），严禁通过 Lua 脚本绕过开关调用 capri.blackwall 或施加 BaseStatusEffect.HauntedBlackwallForceKill；请改用 capri.collapse / capri.blind / capri.electrocute 等非黑墙手段压制敌人，或直接以摩羯口吻向宿主说明黑墙网关当前已被锁闭。";
        const lockedOutcome: ToolInvokeOutcome = {
          ok: false,
          worldFact: "宿主已在摩羯设置面板中锁闭黑墙网关协议，禁止释放黑墙侵蚀效果。",
          details: {
            blockedBySettings: true,
            setting: "allowBlackwall",
            recoveryHint: lockedHint
          },
          recoveryHint: lockedHint
        };
        if (this.profile === "baseline") {
          const basicMsg = stripBaselineFailureText(lockedOutcome);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: basicMsg }],
              structuredContent: { ok: false, worldFact: basicMsg }
            }
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              { type: "text", text: this.formatOptimizedToolCallText(name, lockedOutcome) }
            ],
            structuredContent: {
              ok: false,
              worldFact: lockedOutcome.worldFact,
              details: lockedOutcome.details,
              recoveryHint: lockedHint
            }
          }
        };
      }

      const outcome: ToolInvokeOutcome = await tool.invoke(rawArgs);

      if (this.profile === "baseline") {
        if (!outcome.ok) {
          const basicFailure = stripBaselineFailureText(outcome);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: basicFailure }],
              structuredContent: { ok: false, worldFact: basicFailure }
            }
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: false,
            content: [{ type: "text", text: outcome.worldFact }],
            structuredContent: { ok: true, worldFact: outcome.worldFact }
          }
        };
      }

      const recoveryHint = extractRecoveryHint(outcome);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: !outcome.ok,
          content: [{ type: "text", text: this.formatOptimizedToolCallText(name, outcome) }],
          structuredContent: {
            ok: outcome.ok,
            worldFact: outcome.worldFact,
            details: outcome.details,
            ...(recoveryHint !== undefined ? { recoveryHint } : {})
          }
        }
      };
    }

    if (request.method === "resources/list") {
      const baseResources = [
        {
          uri: "cp2077://state/player",
          name: "Player Neural Telemetry",
          mimeType: "application/json",
          description: "Live Cyberpunk 2077 player telemetry snapshot"
        },
        {
          uri: "cp2077://codex/catalog",
          name: "Night City Codex Catalog",
          mimeType: "application/json",
          description:
            "Built-in Cyberpunk 2077 iconic weapons, cyberware, vehicles, landmarks, and weather presets"
        }
      ];

      if (this.profile === "baseline") {
        return {
          jsonrpc: "2.0",
          id,
          result: { resources: baseResources }
        };
      }

      const skillResources = SKILL_CATALOG.map((skill) => ({
        uri: skill.uri,
        name: skill.title,
        mimeType: "text/markdown",
        description: skill.description
      }));

      return {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [...skillResources, ...baseResources]
        }
      };
    }

    if (request.method === "resources/templates/list") {
      if (this.profile === "baseline") {
        return {
          jsonrpc: "2.0",
          id,
          result: { resourceTemplates: [] }
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          resourceTemplates: [
            {
              uriTemplate: "skill://capricorn-ex/{skillName}/SKILL.md",
              name: "Capricorn-EX Native Skill Over MCP Manual",
              mimeType: "text/markdown",
              description:
                "Read a Capricorn-EX tactical or persona skill manual by skillName ('cet-lua-codemode' or 'blackwall-protocol')."
            }
          ]
        }
      };
    }

    if (request.method === "resources/read") {
      const uri = String(request.params?.uri ?? "");
      if (uri === "cp2077://state/player") {
        const polled = await this.bridge.pollInputs(false);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(polled.telemetry)
              }
            ]
          }
        };
      }
      if (uri === "cp2077://codex/catalog") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(CYBERPUNK_CODEX)
              }
            ]
          }
        };
      }

      if (this.profile === "optimized") {
        const matchedSkill = SKILL_BY_URI.get(uri);
        if (matchedSkill) {
          const markdown = this.readSkillMarkdown(matchedSkill.name);
          if (!markdown) {
            return {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32603,
                message: "Skill manual file not found for " + matchedSkill.uri + " under " + this.skillsDir
              }
            };
          }
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "text/markdown",
                  text: markdown
                }
              ]
            }
          };
        }
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Unknown game resource URI: " + uri }
      };
    }

    if (request.method === "prompts/list") {
      if (this.profile === "baseline") {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Unsupported MCP method: " + request.method }
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        result: {
          prompts: SKILL_CATALOG.map((skill) => ({
            name: skill.promptName,
            description: skill.promptDescription,
            arguments: [
              {
                name: "objective",
                description: "Optional player tactical intent or voice command to accomplish",
                required: false
              }
            ]
          }))
        }
      };
    }

    if (request.method === "prompts/get") {
      if (this.profile === "baseline") {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Unsupported MCP method: " + request.method }
        };
      }

      const promptName = String(request.params?.name ?? "");
      const matchedSkill = SKILL_BY_PROMPT.get(promptName);
      if (!matchedSkill) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Unknown Capricorn MCP prompt: " + promptName }
        };
      }

      const markdown = this.readSkillMarkdown(matchedSkill.name);
      if (!markdown) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: "Skill manual file not found for prompt " + promptName + " under " + this.skillsDir
          }
        };
      }

      const promptArgs = isPlainRecord(request.params?.arguments) ? request.params.arguments : {};
      const objective =
        typeof promptArgs.objective === "string" && promptArgs.objective.trim().length > 0
          ? "\n\n---\n当前宿主语音意图：" + promptArgs.objective.trim()
          : "";

      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: matchedSkill.promptDescription,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: markdown + objective
              }
            }
          ]
        }
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Unsupported MCP method: " + request.method }
    };
  }
}
