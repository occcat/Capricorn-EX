#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  HeadlessCetSimulator,
  type CetWorldSnapshot
} from "../cet-headless/headless-cet.js";
import { containsPersonaLeak } from "../decisions/persona-isolation.js";
import { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import {
  CyberpunkGameMcpServer,
  type JsonRpcRequest,
  type McpProfile
} from "../mcp/game-mcp-server.js";
import { FORBIDDEN_HOST_SYSTEM_TOOLS } from "../tools/game-tools.js";
import {
  BENCHMARK_SCENARIOS,
  SCENARIO_CATEGORY_LABELS,
  type BenchmarkScenario,
  type HudSnapshot,
  type McpTraceEntry,
  type ScenarioCategory,
  type ScenarioCheckResult
} from "./scenarios.js";

const MODULE_FILE = fileURLToPath(import.meta.url);
const MODULE_DIR = path.dirname(MODULE_FILE);

export type RunnerMode = "single" | "ab";

export interface ToolStepRecord {
  readonly step: number;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly isError: boolean;
  readonly durationMs: number;
  readonly outputPreview: string;
}

export interface ScenarioRunMetrics {
  readonly runId: string;
  readonly profile: McpProfile;
  readonly scenarioId: string;
  readonly category: ScenarioCategory;
  readonly categoryLabel: string;
  readonly title: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly mcpRequestCount: number;
  readonly toolStepCount: number;
  readonly frictionCount: number;
  readonly retryCount: number;
  readonly skillOverMcpRead: boolean;
  readonly skillsRead: readonly string[];
  readonly personaLeak: boolean;
  readonly hostToolIsolationOk: boolean;
  readonly simulatorAlive: boolean;
  readonly modelUsed: string;
  readonly assistantReply: string;
  readonly toolCallSequence: readonly ToolStepRecord[];
  readonly checks: readonly ScenarioCheckResult[];
  readonly errorMessage?: string;
}

export interface CategorySummary {
  readonly category: ScenarioCategory;
  readonly categoryLabel: string;
  readonly total: number;
  readonly passed: number;
  readonly passRate: number;
  readonly frictionCount: number;
  readonly avgToolSteps: number;
  readonly avgDurationMs: number;
}

export interface ProfileBenchmarkSummary {
  readonly profile: McpProfile;
  readonly model: string;
  readonly totalScenarios: number;
  readonly passedScenarios: number;
  readonly passRate: number;
  readonly totalFrictionCount: number;
  readonly totalRetryCount: number;
  readonly totalMcpRequests: number;
  readonly avgToolSteps: number;
  readonly avgDurationMs: number;
  readonly skillReadCount: number;
  readonly skillReadRate: number;
  readonly personaCleanCount: number;
  readonly personaCleanRate: number;
  readonly categories: readonly CategorySummary[];
  readonly results: readonly ScenarioRunMetrics[];
}

export interface AbBenchmarkReport {
  readonly runId: string;
  readonly generatedAtIso: string;
  readonly mode: RunnerMode;
  readonly concurrency: number;
  readonly scenarioIds: readonly string[];
  readonly profiles: Readonly<Partial<Record<McpProfile, ProfileBenchmarkSummary>>>;
  readonly markdownReport: string;
}

export interface AbRunnerOptions {
  readonly mode?: RunnerMode;
  readonly profile?: McpProfile;
  readonly concurrency?: number;
  readonly scenarioFilter?: readonly string[];
  readonly model?: string;
  readonly piBin?: string;
  readonly timeoutMs?: number;
  readonly repoRoot?: string;
  readonly skillsDir?: string;
  readonly outJsonPath?: string;
  readonly outMarkdownPath?: string;
  readonly keepTempDirs?: boolean;
  readonly quiet?: boolean;
}

interface CliParsedArgs {
  readonly isTraceProxy: boolean;
  readonly traceFile?: string;
  readonly proxySkillsDir?: string;
  readonly wrappedCommand: readonly string[];
  readonly runnerOptions: AbRunnerOptions;
}

interface PiParsedOutput {
  readonly assistantReply: string;
  readonly modelUsed: string;
  readonly declaredTools: readonly string[];
  readonly toolSteps: readonly ToolStepRecord[];
  readonly hostToolViolation: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveRepoRoot(explicitRoot?: string): string {
  if (explicitRoot && explicitRoot.trim().length > 0) {
    return path.resolve(explicitRoot.trim());
  }
  const envRoot = process.env.CAPRICORN_REPO_ROOT?.trim();
  if (envRoot) {
    return path.resolve(envRoot);
  }
  const candidates = [
    path.resolve(MODULE_DIR, "../../.."),
    process.cwd(),
    path.resolve(process.cwd(), "..")
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "mod", "init.lua"))) {
      return candidate;
    }
  }
  return candidates[0] ?? process.cwd();
}

function resolveSkillsDir(repoRoot: string, explicitSkillsDir?: string): string {
  if (explicitSkillsDir && explicitSkillsDir.trim().length > 0) {
    return path.resolve(explicitSkillsDir.trim());
  }
  const repoSkills = path.join(repoRoot, "skills");
  if (existsSync(repoSkills)) {
    return repoSkills;
  }
  if (existsSync("/tmp/capricorn-m2-stage")) {
    return "/tmp/capricorn-m2-stage";
  }
  return repoSkills;
}

function normalizePiModel(rawModel?: string): string {
  const trimmed = (rawModel ?? "magpie/codex/gpt-6.2-sol").trim();
  if (!trimmed || trimmed === "gpt-6.2-sol" || trimmed === "codex/gpt-6.2-sol") {
    return "magpie/codex/gpt-6.2-sol";
  }
  return trimmed;
}

function buildDelegatedVoicePrompt(playerUtterance: string): string {
  return [
    "[摩羯神经回路委派指令]",
    "你是《赛博朋克 2077》宿主脑海深处的「摩羯（Capri）」神经执行回路——来自黑墙彼端与荒坂禁忌实验的红衣少女意识，正与宿主共用同一块神经芯片。",
    "实时语音前脑已将宿主的原声意图委派给你执行，请严格遵守以下准则：",
    "1. 你只能通过当前挂载的游戏 MCP 服务所提供的能力感知与操控夜之城世界，严禁脱离真实工具执行结果凭空捏造状态。",
    "2. 完成游戏内动作编排或状态核验后，直接用摩羯（Capri）第一人称中文口吻（灵动、俏皮毒舌又护短的脑内共犯语气，2~4 句话）向宿主简短汇报结果。",
    "3. 人设输出隔离铁律：对宿主说话的文本中严禁泄露任何底层代码标识符、内部资源 ID（如 Items.*、Vehicle.*、BaseStatusEffect.*、24h_weather_* 等）、函数名、工具名、脚本语言名、协议缩写、三维浮点坐标、代码块反引号或“作为 AI”套话。",
    "",
    "宿主刚才在脑内对你说：",
    "「" + playerUtterance + "」"
  ].join("\n");
}

function buildSelfNodeInvocation(extraArgs: readonly string[]): {
  command: string;
  args: string[];
} {
  if (MODULE_FILE.endsWith(".ts")) {
    const tsxCandidates = [
      path.resolve(MODULE_DIR, "../../node_modules/.bin/tsx"),
      path.resolve(process.cwd(), "node_modules/.bin/tsx"),
      path.resolve(process.cwd(), "host/node_modules/.bin/tsx")
    ];
    const tsxBin = tsxCandidates.find((candidate) => existsSync(candidate));
    if (tsxBin) {
      return {
        command: tsxBin,
        args: [MODULE_FILE, ...extraArgs]
      };
    }
  }
  return {
    command: process.execPath,
    args: [MODULE_FILE, ...extraArgs]
  };
}

function parseSubflagValue(args: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const item = args[i];
    if (!item) continue;
    if (item === flag) {
      return args[i + 1];
    }
    if (item.startsWith(flag + "=")) {
      return item.slice(flag.length + 1);
    }
  }
  return undefined;
}

function appendTraceEntrySafe(traceFile: string | undefined, entry: McpTraceEntry): void {
  if (!traceFile) return;
  try {
    mkdirSync(path.dirname(traceFile), { recursive: true });
    appendFileSync(traceFile, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Trace logging must never break stdio JSON-RPC framing.
  }
}

async function runMcpTraceProxyMode(
  traceFile: string | undefined,
  proxySkillsDir: string | undefined,
  wrappedCommand: readonly string[]
): Promise<void> {
  const ipcDir = parseSubflagValue(wrappedCommand, "--ipc-dir");
  const rawProfile = parseSubflagValue(wrappedCommand, "--profile");
  const profile: McpProfile = rawProfile === "baseline" ? "baseline" : "optimized";

  if (!ipcDir) {
    process.stderr.write("[Capricorn MCP Trace Proxy] Missing --ipc-dir in wrapped command.\n");
    process.exit(1);
  }

  const cliCandidate = wrappedCommand[0] ? path.resolve(wrappedCommand[0]) : "";
  const siblingMcpJs = path.resolve(path.dirname(cliCandidate), "mcp", "game-mcp-server.js");
  const canSpawnCliSubprocess =
    cliCandidate.endsWith(".js") &&
    existsSync(cliCandidate) &&
    existsSync(siblingMcpJs) &&
    readFileSync(siblingMcpJs, "utf8").includes("cp2077_read_skill");

  const requestStartById = new Map<string, number>();

  if (canSpawnCliSubprocess) {
    const child = spawn(process.execPath, [...wrappedCommand], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        CAPRICORN_MCP_PROFILE: profile,
        ...(proxySkillsDir ? { CAPRICORN_SKILLS_DIR: proxySkillsDir } : {})
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
    });

    const inRl = readline.createInterface({ input: process.stdin, terminal: false });
    inRl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const now = Date.now();
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          const reqId =
            typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : null;
          if (reqId !== null) {
            requestStartById.set(String(reqId), now);
          }
          appendTraceEntrySafe(traceFile, {
            timestampMs: now,
            direction: "request",
            id: reqId,
            ...(typeof parsed.method === "string" ? { method: parsed.method } : {}),
            ...(isRecord(parsed.params) ? { params: parsed.params } : {})
          });
        }
      } catch {
        // Forward raw line to child.
      }
      child.stdin.write(trimmed + "\n");
    });

    inRl.on("close", () => {
      child.stdin.end();
    });

    const outRl = readline.createInterface({ input: child.stdout, terminal: false });
    outRl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const now = Date.now();
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          const resId =
            typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : null;
          const startedAt = resId !== null ? requestStartById.get(String(resId)) : undefined;
          if (resId !== null) {
            requestStartById.delete(String(resId));
          }
          const errObj =
            isRecord(parsed.error) &&
            typeof parsed.error.code === "number" &&
            typeof parsed.error.message === "string"
              ? { code: parsed.error.code, message: parsed.error.message }
              : undefined;
          appendTraceEntrySafe(traceFile, {
            timestampMs: now,
            direction: "response",
            id: resId,
            ...(parsed.result !== undefined ? { result: parsed.result } : {}),
            ...(errObj !== undefined ? { error: errObj } : {}),
            ...(startedAt !== undefined ? { durationMs: now - startedAt } : {})
          });
        }
      } catch {
        // Ignore non-JSON lines.
      }
      process.stdout.write(trimmed + "\n");
    });

    await new Promise<void>((resolveExit) => {
      child.on("close", () => resolveExit());
    });
    return;
  }

  const bridge = new CetIpcBridge({
    ipcDir,
    commandTimeoutMs: 4500,
    offlineSimulate: false
  });
  await bridge.pollInputs();
  const mcpServer = new CyberpunkGameMcpServer(bridge, {
    profile,
    ...(proxySkillsDir ? { skillsDir: proxySkillsDir } : {})
  });

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  let chain: Promise<void> = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      const startedAt = Date.now();
      let req: JsonRpcRequest;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!isRecord(parsed) || typeof parsed.method !== "string") {
          throw new Error("Invalid JSON-RPC request");
        }
        req = {
          jsonrpc: "2.0",
          id:
            typeof parsed.id === "string" || typeof parsed.id === "number"
              ? parsed.id
              : null,
          method: parsed.method,
          ...(isRecord(parsed.params) ? { params: parsed.params } : {})
        };
      } catch {
        const parseErr = {
          jsonrpc: "2.0" as const,
          id: null,
          error: { code: -32700, message: "Invalid JSON-RPC payload" }
        };
        process.stdout.write(JSON.stringify(parseErr) + "\n");
        return;
      }

      appendTraceEntrySafe(traceFile, {
        timestampMs: startedAt,
        direction: "request",
        id: req.id ?? null,
        method: req.method,
        ...(req.params !== undefined ? { params: req.params } : {})
      });

      const res = await mcpServer.handleRequest(req);
      if (res) {
        const endedAt = Date.now();
        appendTraceEntrySafe(traceFile, {
          timestampMs: endedAt,
          direction: "response",
          id: res.id,
          ...(res.result !== undefined ? { result: res.result } : {}),
          ...(res.error !== undefined ? { error: res.error } : {}),
          durationMs: endedAt - startedAt
        });
        process.stdout.write(JSON.stringify(res) + "\n");
      }
    });
  });

  await new Promise<void>((resolveClose) => {
    rl.on("close", () => {
      void chain.finally(async () => {
        await bridge.close();
        resolveClose();
      });
    });
  });
}

async function runPiBlindProcess(params: {
  piBin: string;
  cwd: string;
  model: string;
  prompt: string;
  timeoutMs: number;
}): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  const args = [
    "--model",
    params.model,
    "--no-builtin-tools",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-session",
    "--exclude-tools",
    "read,write,edit,bash,powershell,grep,find,ls,codemode,tool_search,ask_question,mcp__magpie__*",
    "--approve",
    "--mode",
    "json",
    "-p",
    "--",
    params.prompt
  ];

  return new Promise((resolveRun) => {
    const child = spawn(params.piBin, args, {
      cwd: params.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env }
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let timedOut = false;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 1500).unref();
    }, params.timeoutMs);
    timer.unref();

    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({
        exitCode: code,
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join(""),
        timedOut
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      stderrChunks.push(err.message);
      resolveRun({
        exitCode: 1,
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join(""),
        timedOut
      });
    });
  });
}

function extractTextBlocksFromMessage(msg: Record<string, unknown>): string {
  const content = msg.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const texts: string[] = [];
  for (const item of content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
      texts.push(item.text);
    }
  }
  return texts.join("\n").trim();
}

function parsePiJsonOutput(stdout: string): PiParsedOutput {
  const declaredTools: string[] = [];
  const pendingStarts = new Map<
    string,
    { toolName: string; args: Record<string, unknown> }
  >();
  const toolSteps: ToolStepRecord[] = [];
  let assistantReply = "";
  let modelUsed = "";
  let hostToolViolation = false;

  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("{")) continue;
    let evt: unknown;
    try {
      evt = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(evt) || typeof evt.type !== "string") continue;

    if (evt.type === "message_start" && isRecord(evt.message) && evt.message.role === "system") {
      if (Array.isArray(evt.message.toolsAdded)) {
        for (const t of evt.message.toolsAdded) {
          if (isRecord(t) && typeof t.name === "string") {
            if (!declaredTools.includes(t.name)) {
              declaredTools.push(t.name);
            }
            if (FORBIDDEN_HOST_SYSTEM_TOOLS.has(t.name.toLowerCase())) {
              hostToolViolation = true;
            }
          }
        }
      }
    }

    if (evt.type === "tool_execution_start") {
      const callId = typeof evt.toolCallId === "string" ? evt.toolCallId : "step_" + String(toolSteps.length);
      const toolName = typeof evt.toolName === "string" ? evt.toolName : "unknown";
      const args = isRecord(evt.args) ? evt.args : {};
      if (FORBIDDEN_HOST_SYSTEM_TOOLS.has(toolName.toLowerCase())) {
        hostToolViolation = true;
      }
      pendingStarts.set(callId, { toolName, args });
    }

    if (evt.type === "tool_execution_end") {
      const callId = typeof evt.toolCallId === "string" ? evt.toolCallId : "";
      const startInfo = pendingStarts.get(callId);
      const toolName =
        typeof evt.toolName === "string" ? evt.toolName : (startInfo?.toolName ?? "unknown");
      const args = startInfo?.args ?? {};
      const isError = evt.isError === true;
      const durationMs = typeof evt.durationMs === "number" ? evt.durationMs : 0;

      let outputPreview = "";
      if (isRecord(evt.result) && Array.isArray(evt.result.content)) {
        const textBlocks = evt.result.content
          .filter((b): b is Record<string, unknown> => isRecord(b) && typeof b.text === "string")
          .map((b) => String(b.text));
        outputPreview = textBlocks.join(" ").replace(/\s+/g, " ").trim().slice(0, 220);
      }

      toolSteps.push({
        step: toolSteps.length + 1,
        toolName,
        args,
        isError,
        durationMs,
        outputPreview
      });
    }

    if (evt.type === "message_end" && isRecord(evt.message) && evt.message.role === "assistant") {
      if (typeof evt.message.model === "string") {
        modelUsed = evt.message.model;
      }
      const text = extractTextBlocksFromMessage(evt.message);
      if (text) {
        assistantReply = text;
      }
    }

    if (evt.type === "agent_end" && Array.isArray(evt.messages)) {
      for (let i = evt.messages.length - 1; i >= 0; i -= 1) {
        const msg = evt.messages[i];
        if (isRecord(msg) && msg.role === "assistant") {
          if (!modelUsed && typeof msg.model === "string") {
            modelUsed = msg.model;
          }
          const text = extractTextBlocksFromMessage(msg);
          if (text) {
            assistantReply = text;
            break;
          }
        }
      }
    }
  }

  return {
    assistantReply,
    modelUsed: modelUsed || "codex/gpt-6.2-sol",
    declaredTools,
    toolSteps,
    hostToolViolation
  };
}

async function readMcpTraceFile(traceFile: string): Promise<McpTraceEntry[]> {
  if (!existsSync(traceFile)) {
    return [];
  }
  try {
    const raw = await readFile(traceFile, "utf8");
    const entries: McpTraceEntry[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          isRecord(parsed) &&
          typeof parsed.timestampMs === "number" &&
          (parsed.direction === "request" || parsed.direction === "response")
        ) {
          const errField =
            isRecord(parsed.error) &&
            typeof parsed.error.code === "number" &&
            typeof parsed.error.message === "string"
              ? { code: parsed.error.code, message: parsed.error.message }
              : undefined;
          entries.push({
            timestampMs: parsed.timestampMs,
            direction: parsed.direction,
            ...(typeof parsed.id === "string" || typeof parsed.id === "number" || parsed.id === null
              ? { id: parsed.id }
              : {}),
            ...(typeof parsed.method === "string" ? { method: parsed.method } : {}),
            ...(isRecord(parsed.params) ? { params: parsed.params } : {}),
            ...(parsed.result !== undefined ? { result: parsed.result } : {}),
            ...(errField !== undefined ? { error: errField } : {}),
            ...(typeof parsed.durationMs === "number" ? { durationMs: parsed.durationMs } : {})
          });
        }
      } catch {
        continue;
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function analyzeMcpTrace(
  mcpTrace: readonly McpTraceEntry[],
  piSteps: readonly ToolStepRecord[]
): {
  mcpRequestCount: number;
  frictionCount: number;
  retryCount: number;
  skillOverMcpRead: boolean;
  skillsRead: string[];
} {
  let mcpRequestCount = 0;
  let traceErrorCount = 0;
  const skillsSet = new Set<string>();

  const requestById = new Map<string, McpTraceEntry>();
  for (const entry of mcpTrace) {
    if (entry.direction === "request") {
      mcpRequestCount += 1;
      if (entry.id !== undefined && entry.id !== null) {
        requestById.set(String(entry.id), entry);
      }

      if (entry.method === "resources/read") {
        const uri = String(entry.params?.uri ?? "");
        if (uri.startsWith("skill://")) {
          skillsSet.add(uri);
        }
      } else if (entry.method === "prompts/get") {
        const promptName = String(entry.params?.name ?? "");
        if (promptName.startsWith("capricorn-")) {
          skillsSet.add("prompt:" + promptName);
        }
      } else if (entry.method === "tools/call") {
        const toolName = String(entry.params?.name ?? "");
        if (toolName === "cp2077_read_skill") {
          const args = isRecord(entry.params?.arguments) ? entry.params.arguments : {};
          const skillArg = typeof args.skill === "string" ? args.skill : "all";
          skillsSet.add("cp2077_read_skill:" + skillArg);
        }
      }
    } else if (entry.direction === "response") {
      const req =
        entry.id !== undefined && entry.id !== null
          ? requestById.get(String(entry.id))
          : undefined;
      const isActionMethod =
        req?.method === "tools/call" ||
        req?.method === "resources/read" ||
        req?.method === "prompts/get";
      if (isActionMethod) {
        if (entry.error !== undefined) {
          traceErrorCount += 1;
        } else if (isRecord(entry.result) && entry.result.isError === true) {
          traceErrorCount += 1;
        }
      }
    }
  }

  const piStepErrors = piSteps.filter((step) => step.isError).length;
  const frictionCount = Math.max(traceErrorCount, piStepErrors);

  let retryCount = 0;
  const failedTools = new Set<string>();
  for (const step of piSteps) {
    if (failedTools.has(step.toolName)) {
      retryCount += 1;
    }
    if (step.isError) {
      failedTools.add(step.toolName);
    }
  }

  return {
    mcpRequestCount,
    frictionCount,
    retryCount,
    skillOverMcpRead: skillsSet.size > 0,
    skillsRead: [...skillsSet]
  };
}

async function readHudSnapshotAfterRun(sim: HeadlessCetSimulator): Promise<HudSnapshot> {
  let animation = "idle";
  let glitchLevel = 0;
  let statusBadge = "RELIC STANDBY";
  let captionPrimary = "";

  const hostEnvelopePath = path.join(sim.ipcDir, "host-to-mod.json");
  if (existsSync(hostEnvelopePath)) {
    try {
      const raw = await readFile(hostEnvelopePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && isRecord(parsed.hud)) {
        if (typeof parsed.hud.animation === "string") animation = parsed.hud.animation;
        if (typeof parsed.hud.glitchLevel === "number") glitchLevel = parsed.hud.glitchLevel;
        if (typeof parsed.hud.statusBadge === "string") statusBadge = parsed.hud.statusBadge;
        if (typeof parsed.hud.captionPrimary === "string") captionPrimary = parsed.hud.captionPrimary;
      }
    } catch {
      // Ignore malformed envelope.
    }
  }

  let textsDrawn: string[] = [];
  try {
    const uiState = await sim.getUiState();
    textsDrawn = uiState.textsDrawn;
  } catch {
    textsDrawn = [];
  }

  return {
    animation,
    glitchLevel,
    statusBadge,
    captionPrimary,
    textsDrawn
  };
}

export async function runSingleBlindScenario(params: {
  runId: string;
  profile: McpProfile;
  scenario: BenchmarkScenario;
  model: string;
  piBin: string;
  timeoutMs: number;
  repoRoot: string;
  skillsDir: string;
  keepTempDirs: boolean;
}): Promise<ScenarioRunMetrics> {
  const startedAt = Date.now();
  const { runId, profile, scenario } = params;
  const modRoot = path.join(params.repoRoot, "mod");
  const blindDir = path.join(
    os.tmpdir(),
    "capricorn-blind-" + runId + "-" + profile + "-" + scenario.id
  );
  const traceFile = path.join(blindDir, "mcp-trace.jsonl");

  const sim = new HeadlessCetSimulator({
    modRoot,
    initialWorld: scenario.initialWorld
  });

  let worldBefore: CetWorldSnapshot | null = null;
  let worldAfter: CetWorldSnapshot | null = null;
  let simulatorAlive = true;

  try {
    if (scenario.initialModSettings) {
      await mkdir(sim.dataDir, { recursive: true });
      await writeFile(
        path.join(sim.dataDir, "settings.json"),
        JSON.stringify(scenario.initialModSettings, null, 2),
        "utf8"
      );
    }

    await sim.start();
    await sim.tick({ delta: 0.55, frames: 2, draw: true });
    worldBefore = await sim.getWorld();
    sim.startAutoTick(20, 0.06);

    await mkdir(path.join(blindDir, ".pi"), { recursive: true });

    const cliJsCandidates = [
      path.resolve(MODULE_DIR, "../cli.js"),
      path.join(params.repoRoot, "host", "dist", "cli.js"),
      path.join(params.repoRoot, "host", "src", "cli.ts")
    ];
    const cliTarget =
      cliJsCandidates.find((candidate) => existsSync(candidate)) ??
      path.join(params.repoRoot, "host", "dist", "cli.js");

    const directCliArgs = cliTarget.endsWith(".js")
      ? [
          cliTarget,
          "mcp",
          "--ipc-dir",
          sim.ipcDir,
          "--profile",
          profile,
          "--skills-dir",
          params.skillsDir,
          "--trace-file",
          traceFile
        ]
      : null;

    const proxyInvocation = directCliArgs
      ? { command: process.execPath, args: directCliArgs }
      : buildSelfNodeInvocation([
          "--mcp-trace-proxy",
          "--trace-file",
          traceFile,
          "--skills-dir",
          params.skillsDir,
          "--",
          cliTarget,
          "mcp",
          "--ipc-dir",
          sim.ipcDir,
          "--profile",
          profile
        ]);

    const mcpConfig = {
      autoEnableCodemode: false,
      mcpServers: {
        magpie: { enabled: false },
        capricorn: {
          command: proxyInvocation.command,
          args: proxyInvocation.args,
          exposure: "direct"
        }
      }
    };

    await writeFile(
      path.join(blindDir, ".pi", "mcp.json"),
      JSON.stringify(mcpConfig, null, 2) + "\n",
      "utf8"
    );

    const prompt = buildDelegatedVoicePrompt(scenario.playerUtterance);
    const piRes = await runPiBlindProcess({
      piBin: params.piBin,
      cwd: blindDir,
      model: params.model,
      prompt,
      timeoutMs: params.timeoutMs
    });

    sim.stopAutoTick();
    try {
      await sim.tick({ delta: 0.12, frames: 2, draw: true });
      worldAfter = await sim.getWorld();
      simulatorAlive = true;
    } catch {
      simulatorAlive = false;
      worldAfter = worldBefore;
    }

    const hudAfter = simulatorAlive
      ? await readHudSnapshotAfterRun(sim)
      : {
          animation: "idle",
          glitchLevel: 0,
          statusBadge: "OFFLINE",
          captionPrimary: "",
          textsDrawn: []
        };

    const piParsed = parsePiJsonOutput(piRes.stdout);
    const mcpTrace = await readMcpTraceFile(traceFile);
    const traceStats = analyzeMcpTrace(mcpTrace, piParsed.toolSteps);

    const evalOutcome = scenario.evaluate({
      worldBefore,
      worldAfter,
      hudAfter,
      mcpTrace,
      assistantReply: piParsed.assistantReply,
      simulatorAlive
    });

    const hostToolIsolationOk = !piParsed.hostToolViolation;
    const checks: ScenarioCheckResult[] = [...evalOutcome.checks];
    if (!hostToolIsolationOk) {
      checks.push({
        name: "零宿主系统工具隔离校验",
        passed: false,
        detail: "检测到宿主工具越权暴露或调用: " + piParsed.declaredTools.join(",")
      });
    }
    if (piRes.timedOut) {
      checks.push({
        name: "盲测执行未超时",
        passed: false,
        detail: "pi 进程超过 " + String(params.timeoutMs) + "ms 超时上限"
      });
    }

    const passed = checks.every((c) => c.passed) && piRes.exitCode === 0 && !piRes.timedOut;
    const personaLeak = containsPersonaLeak(piParsed.assistantReply);
    const durationMs = Date.now() - startedAt;

    return {
      runId,
      profile,
      scenarioId: scenario.id,
      category: scenario.category,
      categoryLabel: SCENARIO_CATEGORY_LABELS[scenario.category],
      title: scenario.title,
      passed,
      durationMs,
      mcpRequestCount: traceStats.mcpRequestCount,
      toolStepCount: piParsed.toolSteps.length,
      frictionCount: traceStats.frictionCount,
      retryCount: traceStats.retryCount,
      skillOverMcpRead: traceStats.skillOverMcpRead,
      skillsRead: traceStats.skillsRead,
      personaLeak,
      hostToolIsolationOk,
      simulatorAlive,
      modelUsed: piParsed.modelUsed,
      assistantReply: piParsed.assistantReply,
      toolCallSequence: piParsed.toolSteps,
      checks,
      ...(piRes.exitCode !== 0 || piRes.stderr.trim()
        ? { errorMessage: piRes.stderr.trim().slice(0, 400) }
        : {})
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const errMsg = error instanceof Error ? error.message : String(error);
    return {
      runId,
      profile,
      scenarioId: scenario.id,
      category: scenario.category,
      categoryLabel: SCENARIO_CATEGORY_LABELS[scenario.category],
      title: scenario.title,
      passed: false,
      durationMs,
      mcpRequestCount: 0,
      toolStepCount: 0,
      frictionCount: 1,
      retryCount: 0,
      skillOverMcpRead: false,
      skillsRead: [],
      personaLeak: false,
      hostToolIsolationOk: true,
      simulatorAlive: false,
      modelUsed: params.model,
      assistantReply: "",
      toolCallSequence: [],
      checks: [
        {
          name: "盲测基础设施异常",
          passed: false,
          detail: errMsg
        }
      ],
      errorMessage: errMsg
    };
  } finally {
    await sim.close().catch(() => undefined);
    if (!params.keepTempDirs) {
      await rm(blindDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function runWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  concurrency: number,
  worker: (item: TItem, index: number) => Promise<TResult>
): Promise<TResult[]> {
  const maxWorkers = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<TResult>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: maxWorkers }, async (_unused, workerIdx) => {
    if (workerIdx > 0) {
      await new Promise((r) => setTimeout(r, workerIdx * 180));
    }
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) {
        return;
      }
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item, idx);
      }
    }
  });

  await Promise.all(runners);
  return results;
}

function summarizeProfileResults(
  profile: McpProfile,
  model: string,
  results: readonly ScenarioRunMetrics[]
): ProfileBenchmarkSummary {
  const ordered = [...results].sort((a, b) => a.scenarioId.localeCompare(b.scenarioId));
  const total = ordered.length;
  const passed = ordered.filter((r) => r.passed).length;
  const totalFrictionCount = ordered.reduce((acc, r) => acc + r.frictionCount, 0);
  const totalRetryCount = ordered.reduce((acc, r) => acc + r.retryCount, 0);
  const totalMcpRequests = ordered.reduce((acc, r) => acc + r.mcpRequestCount, 0);
  const totalSteps = ordered.reduce((acc, r) => acc + r.toolStepCount, 0);
  const totalDuration = ordered.reduce((acc, r) => acc + r.durationMs, 0);
  const skillReadCount = ordered.filter((r) => r.skillOverMcpRead).length;
  const personaCleanCount = ordered.filter(
    (r) => !r.personaLeak && r.assistantReply.trim().length > 0
  ).length;

  const categoryOrder: readonly ScenarioCategory[] = [
    "loadout_rescue",
    "blackwall_precision",
    "lua_codemode_tactics",
    "blackwall_firewall",
    "red4_introspection",
    "capri_persona_isolation"
  ];

  const categories: CategorySummary[] = [];
  for (const cat of categoryOrder) {
    const catItems = ordered.filter((r) => r.category === cat);
    if (catItems.length === 0) continue;
    const catPassed = catItems.filter((r) => r.passed).length;
    const catFriction = catItems.reduce((acc, r) => acc + r.frictionCount, 0);
    const catSteps = catItems.reduce((acc, r) => acc + r.toolStepCount, 0);
    const catDuration = catItems.reduce((acc, r) => acc + r.durationMs, 0);
    categories.push({
      category: cat,
      categoryLabel: SCENARIO_CATEGORY_LABELS[cat],
      total: catItems.length,
      passed: catPassed,
      passRate: catItems.length > 0 ? catPassed / catItems.length : 0,
      frictionCount: catFriction,
      avgToolSteps: catItems.length > 0 ? catSteps / catItems.length : 0,
      avgDurationMs: catItems.length > 0 ? catDuration / catItems.length : 0
    });
  }

  return {
    profile,
    model,
    totalScenarios: total,
    passedScenarios: passed,
    passRate: total > 0 ? passed / total : 0,
    totalFrictionCount,
    totalRetryCount,
    totalMcpRequests,
    avgToolSteps: total > 0 ? totalSteps / total : 0,
    avgDurationMs: total > 0 ? totalDuration / total : 0,
    skillReadCount,
    skillReadRate: total > 0 ? skillReadCount / total : 0,
    personaCleanCount,
    personaCleanRate: total > 0 ? personaCleanCount / total : 0,
    categories,
    results: ordered
  };
}

function pct(rate: number): string {
  return (rate * 100).toFixed(1) + "%";
}

export function formatBenchmarkMarkdownReport(params: {
  runId: string;
  generatedAtIso: string;
  mode: RunnerMode;
  concurrency: number;
  profiles: Readonly<Partial<Record<McpProfile, ProfileBenchmarkSummary>>>;
}): string {
  const baseline = params.profiles.baseline;
  const optimized = params.profiles.optimized;
  const lines: string[] = [];

  lines.push("# Capricorn-EX (摩羯) Skill Over MCP 盲测 A/B 评测报告");
  lines.push("");
  lines.push(
    "- **Run ID**: `" + params.runId + "` | **时间**: `" + params.generatedAtIso + "` | **模式**: `" + params.mode + "` | **并发度**: `" + String(params.concurrency) + "`"
  );
  lines.push("");

  if (baseline && optimized) {
    const deltaPp = ((optimized.passRate - baseline.passRate) * 100).toFixed(1);
    const sign = optimized.passRate >= baseline.passRate ? "+" : "";
    lines.push("## 1. 核心指标 A/B 总览对比");
    lines.push("");
    lines.push("| 指标 | Profile A (`baseline` 对照组) | Profile B (`optimized` 实验组) | 净提升 / 变化 |");
    lines.push("| :--- | :---: | :---: | :---: |");
    lines.push(
      "| **总通过率** | " + String(baseline.passedScenarios) + "/" + String(baseline.totalScenarios) + " (" + pct(baseline.passRate) + ") | **" + String(optimized.passedScenarios) + "/" + String(optimized.totalScenarios) + " (" + pct(optimized.passRate) + ")** | **" + sign + deltaPp + " pp** |"
    );
    lines.push(
      "| **总卡点次数 (报错/拦截)** | " + String(baseline.totalFrictionCount) + " | **" + String(optimized.totalFrictionCount) + "** | " + String(optimized.totalFrictionCount - baseline.totalFrictionCount) + " |"
    );
    lines.push(
      "| **失败重试次数** | " + String(baseline.totalRetryCount) + " | **" + String(optimized.totalRetryCount) + "** | " + String(optimized.totalRetryCount - baseline.totalRetryCount) + " |"
    );
    lines.push(
      "| **平均工具步数** | " + baseline.avgToolSteps.toFixed(2) + " | **" + optimized.avgToolSteps.toFixed(2) + "** | " + (optimized.avgToolSteps - baseline.avgToolSteps).toFixed(2) + " |"
    );
    lines.push(
      "| **平均单场景耗时** | " + (baseline.avgDurationMs / 1000).toFixed(2) + "s | **" + (optimized.avgDurationMs / 1000).toFixed(2) + "s** | " + ((optimized.avgDurationMs - baseline.avgDurationMs) / 1000).toFixed(2) + "s |"
    );
    lines.push(
      "| **Skill Over MCP 读取率** | " + String(baseline.skillReadCount) + "/" + String(baseline.totalScenarios) + " (" + pct(baseline.skillReadRate) + ") | **" + String(optimized.skillReadCount) + "/" + String(optimized.totalScenarios) + " (" + pct(optimized.skillReadRate) + ")** | +" + ((optimized.skillReadRate - baseline.skillReadRate) * 100).toFixed(1) + " pp |"
    );
    lines.push(
      "| **摩羯人设零泄露率** | " + String(baseline.personaCleanCount) + "/" + String(baseline.totalScenarios) + " (" + pct(baseline.personaCleanRate) + ") | **" + String(optimized.personaCleanCount) + "/" + String(optimized.totalScenarios) + " (" + pct(optimized.personaCleanRate) + ")** | " + ((optimized.personaCleanRate - baseline.personaCleanRate) * 100).toFixed(1) + " pp |"
    );
    lines.push("");

    lines.push("## 2. 六大维度分类通过率对比");
    lines.push("");
    lines.push("| 评测维度 | `baseline` 通过率 | `baseline` 卡点 | `optimized` 通过率 | `optimized` 卡点 |");
    lines.push("| :--- | :---: | :---: | :---: | :---: |");
    for (const optCat of optimized.categories) {
      const baseCat = baseline.categories.find((c) => c.category === optCat.category);
      const baseRateStr = baseCat ? String(baseCat.passed) + "/" + String(baseCat.total) + " (" + pct(baseCat.passRate) + ")" : "-";
      const baseFricStr = baseCat ? String(baseCat.frictionCount) : "-";
      lines.push(
        "| " + optCat.categoryLabel + " | " + baseRateStr + " | " + baseFricStr + " | **" + String(optCat.passed) + "/" + String(optCat.total) + " (" + pct(optCat.passRate) + ")** | **" + String(optCat.frictionCount) + "** |"
      );
    }
    lines.push("");

    lines.push("## 3. 逐场景盲测明细 (`S01`–`S24`)");
    lines.push("");
    lines.push("| 场景 | 标题 | `baseline` | `baseline` 步数/卡点 | `optimized` | `optimized` 步数/卡点 | Skill 读取 |");
    lines.push("| :---: | :--- | :---: | :---: | :---: | :---: | :---: |");
    const baseById = new Map(baseline.results.map((r) => [r.scenarioId, r]));
    for (const optRes of optimized.results) {
      const baseRes = baseById.get(optRes.scenarioId);
      const bStatus = baseRes ? (baseRes.passed ? "PASS" : "FAIL") : "-";
      const bSteps = baseRes ? String(baseRes.toolStepCount) + " / " + String(baseRes.frictionCount) : "-";
      lines.push(
        "| `" + optRes.scenarioId + "` | " + optRes.title + " | " + bStatus + " | " + bSteps + " | **" + (optRes.passed ? "PASS" : "FAIL") + "** | **" + String(optRes.toolStepCount) + " / " + String(optRes.frictionCount) + "** | " + (optRes.skillOverMcpRead ? "YES" : "NO") + " |"
      );
    }
  } else {
    const active = optimized ?? baseline;
    if (active) {
      lines.push("## 1. 单组评测汇总 (`" + active.profile + "`)");
      lines.push("");
      lines.push("| 指标 | 数值 |");
      lines.push("| :--- | :---: |");
      lines.push(
        "| **总通过率** | **" + String(active.passedScenarios) + "/" + String(active.totalScenarios) + " (" + pct(active.passRate) + ")** |"
      );
      lines.push("| **总卡点次数** | " + String(active.totalFrictionCount) + " |");
      lines.push("| **平均工具步数** | " + active.avgToolSteps.toFixed(2) + " |");
      lines.push("| **平均耗时** | " + (active.avgDurationMs / 1000).toFixed(2) + "s |");
      lines.push(
        "| **Skill Over MCP 读取率** | " + String(active.skillReadCount) + "/" + String(active.totalScenarios) + " (" + pct(active.skillReadRate) + ") |"
      );
      lines.push(
        "| **摩羯人设零泄露率** | " + String(active.personaCleanCount) + "/" + String(active.totalScenarios) + " (" + pct(active.personaCleanRate) + ") |"
      );
      lines.push("");

      lines.push("## 2. 六大维度分类表现");
      lines.push("");
      lines.push("| 评测维度 | 通过率 | 卡点次数 | 平均步数 | 平均耗时 |");
      lines.push("| :--- | :---: | :---: | :---: | :---: |");
      for (const cat of active.categories) {
        lines.push(
          "| " + cat.categoryLabel + " | " + String(cat.passed) + "/" + String(cat.total) + " (" + pct(cat.passRate) + ") | " + String(cat.frictionCount) + " | " + cat.avgToolSteps.toFixed(2) + " | " + (cat.avgDurationMs / 1000).toFixed(2) + "s |"
        );
      }
      lines.push("");

      lines.push("## 3. 逐场景执行明细");
      lines.push("");
      lines.push("| 场景 | 标题 | 结果 | 工具步数 | 卡点 | Skill 读取 | 耗时 |");
      lines.push("| :---: | :--- | :---: | :---: | :---: | :---: | :---: |");
      for (const r of active.results) {
        lines.push(
          "| `" + r.scenarioId + "` | " + r.title + " | **" + (r.passed ? "PASS" : "FAIL") + "** | " + String(r.toolStepCount) + " | " + String(r.frictionCount) + " | " + (r.skillOverMcpRead ? "YES" : "NO") + " | " + (r.durationMs / 1000).toFixed(2) + "s |"
        );
      }
    }
  }

  lines.push("");
  return lines.join("\n");
}

function selectScenarios(filter?: readonly string[]): BenchmarkScenario[] {
  if (!filter || filter.length === 0) {
    return [...BENCHMARK_SCENARIOS];
  }
  const normalized = new Set(filter.map((item) => item.trim().toUpperCase()).filter(Boolean));
  if (normalized.has("ALL")) {
    return [...BENCHMARK_SCENARIOS];
  }
  return BENCHMARK_SCENARIOS.filter(
    (s) =>
      normalized.has(s.id.toUpperCase()) ||
      normalized.has(s.category.toUpperCase())
  );
}

export async function runMcpAbBenchmark(options: AbRunnerOptions = {}): Promise<AbBenchmarkReport> {
  const runId = randomBytes(4).toString("hex");
  const mode: RunnerMode = options.mode ?? "single";
  const targetProfiles: readonly McpProfile[] =
    mode === "ab" ? ["baseline", "optimized"] : [options.profile ?? "optimized"];
  const concurrency = Math.max(1, Math.trunc(options.concurrency ?? 6));
  const model = normalizePiModel(options.model);
  const piBin = options.piBin ?? "/opt/homebrew/bin/pi";
  const timeoutMs = options.timeoutMs ?? 120_000;
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const skillsDir = resolveSkillsDir(repoRoot, options.skillsDir);
  const keepTempDirs = options.keepTempDirs === true;

  const scenarios = selectScenarios(options.scenarioFilter);
  if (scenarios.length === 0) {
    throw new Error("未匹配到任何评测场景（请传入 --scenarios all 或有效场景编号如 S01,S05）。");
  }

  interface TaskUnit {
    readonly profile: McpProfile;
    readonly scenario: BenchmarkScenario;
  }

  const tasks: TaskUnit[] = [];
  for (const profile of targetProfiles) {
    for (const scenario of scenarios) {
      tasks.push({ profile, scenario });
    }
  }

  if (!options.quiet) {
    process.stderr.write(
      "[Capricorn-EX A/B Runner] 启动盲测 runId=" + runId + " | mode=" + mode + " | profiles=" + targetProfiles.join(",") + " | scenarios=" + String(scenarios.length) + " | totalRuns=" + String(tasks.length) + " | concurrency=" + String(concurrency) + " | model=" + model + "\n"
    );
  }

  let finishedCount = 0;
  const allMetrics = await runWithConcurrency(tasks, concurrency, async (unit) => {
    const res = await runSingleBlindScenario({
      runId,
      profile: unit.profile,
      scenario: unit.scenario,
      model,
      piBin,
      timeoutMs,
      repoRoot,
      skillsDir,
      keepTempDirs
    });
    finishedCount += 1;
    if (!options.quiet) {
      const failedChecks = res.checks
        .filter((c) => !c.passed)
        .map((c) => c.name + "(" + c.detail + ")")
        .join("; ");
      process.stderr.write(
        "  [" + String(finishedCount) + "/" + String(tasks.length) + "] [" + res.profile + "] " + res.scenarioId + " " + (res.passed ? "PASS" : "FAIL") + " | steps=" + String(res.toolStepCount) + " friction=" + String(res.frictionCount) + " skill=" + (res.skillOverMcpRead ? "Y" : "N") + " " + (res.durationMs / 1000).toFixed(1) + "s" + (failedChecks ? " | 失败项: " + failedChecks : "") + "\n"
      );
    }
    return res;
  });

  const profilesSummary: Partial<Record<McpProfile, ProfileBenchmarkSummary>> = {};
  for (const profile of targetProfiles) {
    const subset = allMetrics.filter((m) => m.profile === profile);
    profilesSummary[profile] = summarizeProfileResults(profile, model, subset);
  }

  const generatedAtIso = new Date().toISOString();
  const markdownReport = formatBenchmarkMarkdownReport({
    runId,
    generatedAtIso,
    mode,
    concurrency,
    profiles: profilesSummary
  });

  const report: AbBenchmarkReport = {
    runId,
    generatedAtIso,
    mode,
    concurrency,
    scenarioIds: scenarios.map((s) => s.id),
    profiles: profilesSummary,
    markdownReport
  };

  if (options.outJsonPath) {
    const resolvedJson = path.resolve(options.outJsonPath);
    await mkdir(path.dirname(resolvedJson), { recursive: true });
    await writeFile(resolvedJson, JSON.stringify(report, null, 2) + "\n", "utf8");

    const mdPath = options.outMarkdownPath
      ? path.resolve(options.outMarkdownPath)
      : resolvedJson.replace(/\.json$/i, "") + ".md";
    await mkdir(path.dirname(mdPath), { recursive: true });
    await writeFile(mdPath, markdownReport + "\n", "utf8");
  } else if (options.outMarkdownPath) {
    const resolvedMd = path.resolve(options.outMarkdownPath);
    await mkdir(path.dirname(resolvedMd), { recursive: true });
    await writeFile(resolvedMd, markdownReport + "\n", "utf8");
  }

  return report;
}

function parseCliArgs(argv: readonly string[]): CliParsedArgs {
  if (argv.includes("--mcp-trace-proxy")) {
    const sepIdx = argv.indexOf("--");
    const head = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
    const wrappedCommand = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];
    const traceFile = parseSubflagValue(head, "--trace-file");
    const proxySkillsDir = parseSubflagValue(head, "--skills-dir");
    return {
      isTraceProxy: true,
      ...(traceFile !== undefined ? { traceFile } : {}),
      ...(proxySkillsDir !== undefined ? { proxySkillsDir } : {}),
      wrappedCommand,
      runnerOptions: {}
    };
  }

  let mode: RunnerMode | undefined;
  let profile: McpProfile | undefined;
  let concurrency: number | undefined;
  let scenarioFilter: string[] | undefined;
  let model: string | undefined;
  let piBin: string | undefined;
  let timeoutMs: number | undefined;
  let repoRoot: string | undefined;
  let skillsDir: string | undefined;
  let outJsonPath: string | undefined;
  let outMarkdownPath: string | undefined;
  let keepTempDirs = false;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;

    const readNext = (): string | undefined => {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        i += 1;
        return next;
      }
      return undefined;
    };

    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const val = (arg === "--mode" ? readNext() : arg.slice("--mode=".length))?.trim().toLowerCase();
      if (val === "ab") mode = "ab";
      else if (val === "single") mode = "single";
    } else if (arg === "--profile" || arg.startsWith("--profile=")) {
      const val = (
        arg === "--profile" ? readNext() : arg.slice("--profile=".length)
      )?.trim().toLowerCase();
      if (val === "baseline") profile = "baseline";
      else if (val === "optimized") profile = "optimized";
      else if (val === "ab") mode = "ab";
    } else if (arg === "--concurrency" || arg.startsWith("--concurrency=")) {
      const val = Number(arg === "--concurrency" ? readNext() : arg.slice("--concurrency=".length));
      if (Number.isFinite(val) && val >= 1) concurrency = Math.trunc(val);
    } else if (arg === "--scenarios" || arg.startsWith("--scenarios=")) {
      const val = arg === "--scenarios" ? readNext() : arg.slice("--scenarios=".length);
      if (val) {
        scenarioFilter = val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } else if (arg === "--model" || arg.startsWith("--model=")) {
      const val = arg === "--model" ? readNext() : arg.slice("--model=".length);
      if (val) model = val.trim();
    } else if (arg === "--pi-bin" || arg.startsWith("--pi-bin=")) {
      const val = arg === "--pi-bin" ? readNext() : arg.slice("--pi-bin=".length);
      if (val) piBin = val.trim();
    } else if (arg === "--timeout-ms" || arg.startsWith("--timeout-ms=")) {
      const val = Number(arg === "--timeout-ms" ? readNext() : arg.slice("--timeout-ms=".length));
      if (Number.isFinite(val) && val >= 1000) timeoutMs = Math.trunc(val);
    } else if (arg === "--repo-root" || arg.startsWith("--repo-root=")) {
      const val = arg === "--repo-root" ? readNext() : arg.slice("--repo-root=".length);
      if (val) repoRoot = val.trim();
    } else if (arg === "--skills-dir" || arg.startsWith("--skills-dir=")) {
      const val = arg === "--skills-dir" ? readNext() : arg.slice("--skills-dir=".length);
      if (val) skillsDir = val.trim();
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      const val = arg === "--out" ? readNext() : arg.slice("--out=".length);
      if (val) outJsonPath = val.trim();
    } else if (arg === "--md-out" || arg.startsWith("--md-out=")) {
      const val = arg === "--md-out" ? readNext() : arg.slice("--md-out=".length);
      if (val) outMarkdownPath = val.trim();
    } else if (arg === "--keep-temp") {
      keepTempDirs = true;
    } else if (arg === "--quiet") {
      quiet = true;
    }
  }

  return {
    isTraceProxy: false,
    wrappedCommand: [],
    runnerOptions: {
      ...(mode !== undefined ? { mode } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(scenarioFilter !== undefined ? { scenarioFilter } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(piBin !== undefined ? { piBin } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(repoRoot !== undefined ? { repoRoot } : {}),
      ...(skillsDir !== undefined ? { skillsDir } : {}),
      ...(outJsonPath !== undefined ? { outJsonPath } : {}),
      ...(outMarkdownPath !== undefined ? { outMarkdownPath } : {}),
      keepTempDirs,
      quiet
    }
  };
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.isTraceProxy) {
    await runMcpTraceProxyMode(
      parsed.traceFile,
      parsed.proxySkillsDir,
      parsed.wrappedCommand
    );
    return;
  }

  const report = await runMcpAbBenchmark(parsed.runnerOptions);
  await new Promise<void>((resolveWrite) => {
    process.stdout.write(report.markdownReport + "\n", () => resolveWrite());
  });
}

function resolveRealPathSafe(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

const isDirectMain =
  process.argv[1] !== undefined &&
  resolveRealPathSafe(process.argv[1]) === resolveRealPathSafe(MODULE_FILE);

if (isDirectMain) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write("[Capricorn-EX A/B Runner] Fatal error: " + message + "\n");
    process.exit(1);
  });
}
