import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(MODULE_DIR, "../../..");
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 500;
const FORCE_KILL_WAIT_MS = 250;
const DEFAULT_AUTO_TICK_INTERVAL_MS = 30;
const DEFAULT_AUTO_TICK_DELTA_SEC = 0.06;
const MAX_STDERR_LINES = 40;

type JsonObject = Record<string, unknown>;

export interface CetVector3 {
  x: number;
  y: number;
  z: number;
}

export interface SimulatedNpc {
  entityId: number;
  name: string;
  archetype: string;
  isHostile: boolean;
  isDead: boolean;
  healthPercent: number;
  maxHealth: number;
  position: CetVector3;
  forward: CetVector3;
  statusEffects: string[];
}

export interface SimulatedDevice {
  entityId: number;
  name: string;
  kind: string;
  active: boolean;
  jammed: boolean;
  position: CetVector3;
}

export interface CetWorldSnapshot {
  inGame: boolean;
  inMenu: boolean;
  inCombat: boolean;
  health: number;
  maxHealth: number;
  stamina: number;
  armor: number;
  eddies: number;
  level: number;
  streetCred: number;
  wantedStars: number;
  district: string;
  activeWeapon: string;
  inVehicle: boolean;
  vehicleName: string;
  unlockedVehicles: string[];
  spawnedVehicle: string;
  gameHour: number;
  gameMinute: number;
  timeDilation: number;
  timeDilationReason: string;
  weather: string;
  position: CetVector3;
  yawDeg: number;
  inventory: Record<string, number>;
  questFacts: Record<string, number>;
  tweakFlats: Record<string, unknown>;
  lookAtEntityId: number | null;
  npcs: SimulatedNpc[];
  devices: SimulatedDevice[];
  blackwallPulseCount: number;
}

export interface CetInitResult {
  logs: string[];
  nativeSettingsRegistered: boolean;
  nativeSettingsPaths: string[];
}

export interface CetTickOptions {
  delta?: number;
  frames?: number;
  draw?: boolean;
  ui?: {
    displayWidth?: number;
    displayHeight?: number;
    fontSize?: number;
    studioWidth?: number;
    tab?: string;
    input?: Record<string, string | number | boolean>;
  };
}

const UiTraceSchema = z.array(z.object({
  kind: z.string(),
  label: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  disabled: z.boolean()
}));

export interface CetTickResult {
  simTimeSec: number;
  drawCalls: number;
  windowsDrawn: string[];
  textsDrawn: string[];
  colorButtonsDrawn: number;
  uiTrace: z.infer<typeof UiTraceSchema>;
  logs: string[];
}

export interface CetNativeSettingsOption {
  path: string;
  kind: string;
  label: string;
  value: unknown;
}

export interface CetUiState {
  overlayOpen: boolean;
  lastFrameDrawCalls: number;
  windowsDrawn: string[];
  textsDrawn: string[];
  colorButtonsDrawn: number;
  nativeSettingsTabs: string[];
  nativeSettingsSubcategories: string[];
  nativeSettingsOptions: CetNativeSettingsOption[];
}

export interface CetSetNativeOptionResult {
  matched: boolean;
  label?: string;
  value?: unknown;
}

export interface CetEvalChunkResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface HeadlessCetOptions {
  modRoot?: string;
  sandboxRoot?: string;
  luajitPath?: string;
  initialWorld?: Partial<CetWorldSnapshot>;
  autoInit?: boolean;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  cmd: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingStartup {
  resolve: (luaVersion: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class HeadlessCetSimulator {
  readonly modRoot: string;
  readonly sandboxRoot: string;
  readonly ipcDir: string;
  readonly dataDir: string;
  luaVersion = "";

  private readonly ownsSandboxRoot: boolean;
  private readonly options: HeadlessCetOptions;
  private readonly requestTimeoutMs: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutReader: ReturnType<typeof createInterface> | null = null;
  private nextRequestId = 0;
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private pendingStartup: PendingStartup | null = null;
  private stderrLines: string[] = [];
  private autoTickActive = false;
  private autoTickTimer: ReturnType<typeof setTimeout> | null = null;
  private closing = false;
  private closePromise: Promise<void> | null = null;

  constructor(options: HeadlessCetOptions = {}) {
    this.options = options;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.modRoot = options.modRoot ? resolve(options.modRoot) : resolve(REPO_ROOT, "mod");
    this.ownsSandboxRoot = !options.sandboxRoot;
    this.sandboxRoot = options.sandboxRoot
      ? resolve(options.sandboxRoot)
      : mkdtempSync(join(tmpdir(), "capricorn-cet-"));
    this.ipcDir = join(this.sandboxRoot, "ipc");
    this.dataDir = join(this.sandboxRoot, "data");

    if (this.ownsSandboxRoot) {
      mkdirSync(this.ipcDir, { recursive: true });
      mkdirSync(this.dataDir, { recursive: true });
    }
  }

  async start(): Promise<void> {
    if (this.closing) {
      throw new Error("Cannot start HeadlessCetSimulator after close()");
    }
    if (this.child) {
      return;
    }

    await Promise.all([
      mkdir(this.ipcDir, { recursive: true }),
      mkdir(this.dataDir, { recursive: true }),
    ]);
    // Match a CET installation without exposing the source tree to sandbox I/O.
    const portrait = join(this.modRoot, "assets", "capri.png");
    if (this.ownsSandboxRoot && existsSync(portrait)) {
      await mkdir(join(this.sandboxRoot, "assets"), { recursive: true });
      await copyFile(portrait, join(this.sandboxRoot, "assets", "capri.png"));
    }

    const runtimeScript = resolveCetRuntimeScript();
    const luajitBin = resolveLuajitBinary(this.options.luajitPath);

    try {
      this.luaVersion = await this.spawnAndAwaitReady(luajitBin, runtimeScript);

      const initialPatch: Partial<CetWorldSnapshot> = this.options.initialWorld
        ? { inGame: true, inMenu: false, ...this.options.initialWorld }
        : { inGame: true, inMenu: false };
      await this.patchWorld(initialPatch);

      if (this.options.autoInit !== false) {
        const init = await this.init();
        const frame = await this.tick({ delta: 0.5, frames: 1 });
        const error = [...init.logs, ...frame.logs].find((line) =>
          line.includes("] Error:") || line.startsWith("[Capricorn-EX] HUD:")
        );
        if (error) throw new Error(error);
      }
    } catch (error) {
      await this.terminateChildProcess(false);
      throw error;
    }
  }

  async init(): Promise<CetInitResult> {
    const raw = await this.sendCommand("init", {});
    const record = asRecord(raw, "init");
    return {
      logs: asStringArray(record.logs, "init.logs"),
      nativeSettingsRegistered: asBoolean(
        record.nativeSettingsRegistered,
        "init.nativeSettingsRegistered",
      ),
      nativeSettingsPaths: asStringArray(record.nativeSettingsPaths, "init.nativeSettingsPaths"),
    };
  }

  async tick(opts?: CetTickOptions): Promise<CetTickResult> {
    const args: JsonObject = {};
    if (opts?.delta !== undefined) {
      args.delta = opts.delta;
    }
    if (opts?.frames !== undefined) {
      args.frames = opts.frames;
    }
    if (opts?.draw !== undefined) {
      args.draw = opts.draw;
    }
    if (opts?.ui) args.ui = opts.ui;

    const raw = await this.sendCommand("tick", args);
    const record = asRecord(raw, "tick");
    return {
      simTimeSec: asNumber(record.simTimeSec, "tick.simTimeSec"),
      drawCalls: asNumber(record.drawCalls, "tick.drawCalls"),
      windowsDrawn: asStringArray(record.windowsDrawn, "tick.windowsDrawn"),
      textsDrawn: asStringArray(record.textsDrawn, "tick.textsDrawn"),
      colorButtonsDrawn: asNumber(record.colorButtonsDrawn, "tick.colorButtonsDrawn"),
      uiTrace: UiTraceSchema.parse(record.uiTrace),
      logs: asStringArray(record.logs, "tick.logs"),
    };
  }

  async setOverlay(open: boolean): Promise<{ overlayOpen: boolean }> {
    const raw = await this.sendCommand("overlay", { open });
    const record = asRecord(raw, "overlay");
    return {
      overlayOpen: asBoolean(record.overlayOpen, "overlay.overlayOpen"),
    };
  }

  async triggerHotkey(id: string): Promise<{ triggered: boolean }> {
    const raw = await this.sendCommand("hotkey", { id });
    const record = asRecord(raw, "hotkey");
    return {
      triggered: asBoolean(record.triggered, "hotkey.triggered"),
    };
  }

  async triggerInput(id: string, down: boolean): Promise<{ triggered: boolean }> {
    const raw = await this.sendCommand("input", { id, down });
    const record = asRecord(raw, "input");
    return {
      triggered: asBoolean(record.triggered, "input.triggered"),
    };
  }

  async getWorld(): Promise<CetWorldSnapshot> {
    const raw = await this.sendCommand("getWorld", {});
    return parseWorldSnapshot(raw);
  }

  async patchWorld(patch: Partial<CetWorldSnapshot>): Promise<CetWorldSnapshot> {
    const raw = await this.sendCommand("patchWorld", patch);
    return parseWorldSnapshot(raw);
  }

  async getUiState(): Promise<CetUiState> {
    const raw = await this.sendCommand("getUiState", {});
    return parseUiState(raw);
  }

  async setNativeOption(labelOrPath: string, value: unknown): Promise<CetSetNativeOptionResult> {
    const raw = await this.sendCommand("setNativeOption", { labelOrPath, value });
    const record = asRecord(raw, "setNativeOption");
    const parsed: CetSetNativeOptionResult = {
      matched: asBoolean(record.matched, "setNativeOption.matched"),
    };
    if (typeof record.label === "string") {
      parsed.label = record.label;
    }
    if ("value" in record) {
      parsed.value = record.value;
    }
    return parsed;
  }

  async evalModChunk(code: string): Promise<CetEvalChunkResult> {
    const raw = await this.sendCommand("evalModChunk", { code });
    const record = asRecord(raw, "evalModChunk");
    const parsed: CetEvalChunkResult = {
      ok: asBoolean(record.ok, "evalModChunk.ok"),
    };
    if ("result" in record) {
      parsed.result = record.result;
    }
    if (typeof record.error === "string") {
      parsed.error = record.error;
    }
    return parsed;
  }

  startAutoTick(
    intervalMs = DEFAULT_AUTO_TICK_INTERVAL_MS,
    deltaSec = DEFAULT_AUTO_TICK_DELTA_SEC,
  ): void {
    this.stopAutoTick();
    if (this.closing || !this.child) {
      return;
    }
    this.autoTickActive = true;

    const scheduleNext = (): void => {
      if (!this.autoTickActive || this.closing || !this.child) {
        return;
      }
      this.autoTickTimer = setTimeout(() => {
        this.autoTickTimer = null;
        if (!this.autoTickActive || this.closing || !this.child) {
          return;
        }
        void this.tick({ delta: deltaSec, frames: 1 })
          .catch(() => {
            this.autoTickActive = false;
          })
          .finally(() => {
            scheduleNext();
          });
      }, intervalMs);
      this.autoTickTimer.unref();
    };

    scheduleNext();
  }

  stopAutoTick(): void {
    this.autoTickActive = false;
    if (this.autoTickTimer !== null) {
      clearTimeout(this.autoTickTimer);
      this.autoTickTimer = null;
    }
  }

  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    this.closing = true;
    this.closePromise = this.performClose();
    return this.closePromise;
  }

  private async performClose(): Promise<void> {
    try {
      await this.terminateChildProcess(true);
    } finally {
      if (this.ownsSandboxRoot) {
        await rm(this.sandboxRoot, { recursive: true, force: true });
      }
    }
  }

  private async terminateChildProcess(graceful: boolean): Promise<void> {
    this.stopAutoTick();
    const child = this.child;

    try {
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        return;
      }

      const exitPromise = waitForChildExit(child, SHUTDOWN_TIMEOUT_MS);
      if (graceful) {
        try {
          await this.sendRawCommand("shutdown", {}, SHUTDOWN_TIMEOUT_MS);
        } catch {
          // Process may close stdout immediately on os.exit(0).
        }
      }

      const exitedCleanly = graceful ? await exitPromise : false;
      if (!exitedCleanly && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await waitForChildExit(child, FORCE_KILL_WAIT_MS);
      }
    } finally {
      this.cleanupProcessHandles("Headless CET simulator closed");
    }
  }

  private spawnAndAwaitReady(luajitBin: string, runtimeScript: string): Promise<string> {
    this.stderrLines = [];
    const child = spawn(
      luajitBin,
      [runtimeScript, "--mod-root", this.modRoot, "--sandbox-root", this.sandboxRoot],
      { cwd: this.sandboxRoot },
    );
    this.child = child;

    const stdoutReader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.stdoutReader = stdoutReader;

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
          this.appendStderrLine(trimmed);
        }
      }
    });

    child.stdin.on("error", (error) => {
      this.appendStderrLine(`[stdin error] ${error.message}`);
    });

    return new Promise<string>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => {
        if (this.pendingStartup) {
          this.pendingStartup = null;
          rejectReady(
            new Error(
              `Timed out waiting for CET runtime startup after ${this.requestTimeoutMs}ms${this.formatStderrSuffix()}`,
            ),
          );
        }
      }, this.requestTimeoutMs);
      timer.unref();

      this.pendingStartup = {
        resolve: resolveReady,
        reject: rejectReady,
        timer,
      };

      stdoutReader.on("line", (line) => {
        this.handleStdoutLine(line);
      });

      child.on("error", (error) => {
        const message = `Failed to spawn LuaJIT (${luajitBin}): ${error.message}${this.formatStderrSuffix()}`;
        this.cleanupProcessHandles(message, child);
      });

      child.on("close", (code, signal) => {
        const message = `Headless CET process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${this.formatStderrSuffix()}`;
        this.cleanupProcessHandles(message, child);
      });
    });
  }

  private sendCommand(cmd: string, args: unknown): Promise<unknown> {
    if (this.closing) {
      return Promise.reject(new Error(`Cannot send "${cmd}" after HeadlessCetSimulator.close()`));
    }
    return this.sendRawCommand(cmd, args, this.requestTimeoutMs);
  }

  private sendRawCommand(cmd: string, args: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.reject(
        new Error(`Headless CET runtime is not running (command: "${cmd}")${this.formatStderrSuffix()}`),
      );
    }

    const id = ++this.nextRequestId;
    const payload = `${JSON.stringify({ id, cmd, args })}\n`;

    return new Promise<unknown>((resolveResult, rejectResult) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(id)) {
          rejectResult(
            new Error(
              `Headless CET command "${cmd}" (id=${id}) timed out after ${timeoutMs}ms${this.formatStderrSuffix()}`,
            ),
          );
        }
      }, timeoutMs);
      timer.unref();

      this.pendingRequests.set(id, {
        cmd,
        resolve: resolveResult,
        reject: rejectResult,
        timer,
      });

      child.stdin.write(payload, "utf8", (error) => {
        if (!error) {
          return;
        }
        const pending = this.pendingRequests.get(id);
        if (!pending) {
          return;
        }
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        pending.reject(
          new Error(
            `Failed writing CET command "${cmd}" to LuaJIT stdin: ${error.message}${this.formatStderrSuffix()}`,
          ),
        );
      });
    });
  }

  private handleStdoutLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }

    const parsed = parseJsonLine(trimmed);
    if (!parsed.ok) {
      this.appendStderrLine(`[stdout non-json] ${trimmed}`);
      if (this.pendingStartup) {
        const startup = this.pendingStartup;
        this.pendingStartup = null;
        clearTimeout(startup.timer);
        startup.reject(
          new Error(
            `Invalid JSON from CET runtime during startup: ${parsed.error} (line: ${trimmed})${this.formatStderrSuffix()}`,
          ),
        );
      }
      return;
    }

    if (!isRecord(parsed.value)) {
      this.appendStderrLine(`[stdout non-object] ${trimmed}`);
      return;
    }

    if (this.pendingStartup && "ready" in parsed.value) {
      this.resolveStartupEnvelope(parsed.value);
      return;
    }

    if (typeof parsed.value.id !== "number" || typeof parsed.value.ok !== "boolean") {
      this.appendStderrLine(`[stdout unexpected envelope] ${trimmed}`);
      return;
    }

    const pending = this.pendingRequests.get(parsed.value.id);
    if (!pending) {
      return;
    }
    this.pendingRequests.delete(parsed.value.id);
    clearTimeout(pending.timer);

    if (parsed.value.ok) {
      pending.resolve(parsed.value.result);
      return;
    }

    const errorMessage =
      typeof parsed.value.error === "string"
        ? parsed.value.error
        : `Headless CET command "${pending.cmd}" failed`;
    pending.reject(new Error(`${errorMessage}${this.formatStderrSuffix()}`));
  }

  private resolveStartupEnvelope(envelope: JsonObject): void {
    const startup = this.pendingStartup;
    if (!startup) {
      return;
    }
    this.pendingStartup = null;
    clearTimeout(startup.timer);

    if (envelope.ready === true) {
      startup.resolve(typeof envelope.luaVersion === "string" ? envelope.luaVersion : "LuaJIT");
      return;
    }

    const reason =
      typeof envelope.error === "string"
        ? envelope.error
        : "Headless CET runtime reported ready=false";
    startup.reject(new Error(`${reason}${this.formatStderrSuffix()}`));
  }

  private cleanupProcessHandles(reason: string, expectedChild?: ChildProcessWithoutNullStreams): void {
    if (expectedChild && this.child !== expectedChild) {
      return;
    }

    this.stopAutoTick();

    if (this.stdoutReader) {
      this.stdoutReader.close();
      this.stdoutReader = null;
    }

    if (this.child) {
      if (!this.child.stdin.destroyed) {
        this.child.stdin.end();
      }
      this.child = null;
    }

    if (this.pendingStartup) {
      const startup = this.pendingStartup;
      this.pendingStartup = null;
      clearTimeout(startup.timer);
      startup.reject(new Error(reason));
    }

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`${reason} (pending command: "${pending.cmd}")`));
    }
    this.pendingRequests.clear();
  }

  private appendStderrLine(line: string): void {
    this.stderrLines.push(line);
    if (this.stderrLines.length > MAX_STDERR_LINES) {
      this.stderrLines = this.stderrLines.slice(-MAX_STDERR_LINES);
    }
  }

  private formatStderrSuffix(): string {
    if (this.stderrLines.length === 0) {
      return "";
    }
    return `\nLuaJIT stderr:\n${this.stderrLines.join("\n")}`;
  }
}

function resolveCetRuntimeScript(): string {
  const candidates = [
    join(MODULE_DIR, "cet-runtime.lua"),
    resolve(MODULE_DIR, "../../src/cet-headless/cet-runtime.lua"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found) {
    return found;
  }
  throw new Error(
    `Unable to locate cet-runtime.lua. Checked:\n${candidates.map((candidate) => `  - ${candidate}`).join("\n")}`,
  );
}

function resolveLuajitBinary(explicitPath?: string): string {
  const configured = explicitPath?.trim() || process.env.CAPRICORN_LUAJIT_BIN?.trim();
  if (configured) {
    return configured;
  }
  const candidates = ["/opt/homebrew/bin/luajit", "/usr/local/bin/luajit"];
  const found = candidates.find((candidate) => isExecutableFile(candidate));
  return found ?? "luajit";
}

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function waitForChildExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolveExit) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolveExit(true);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolveExit(false);
    }, timeoutMs);
    timer.unref();
    child.once("exit", onExit);
  });
}

function parseJsonLine(line: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(line) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseWorldSnapshot(raw: unknown): CetWorldSnapshot {
  const record = asRecord(raw, "world");
  return {
    inGame: asBoolean(record.inGame, "world.inGame"),
    inMenu: asBoolean(record.inMenu, "world.inMenu"),
    inCombat: asBoolean(record.inCombat, "world.inCombat"),
    health: asNumber(record.health, "world.health"),
    maxHealth: asNumber(record.maxHealth, "world.maxHealth"),
    stamina: asNumber(record.stamina, "world.stamina"),
    armor: asNumber(record.armor, "world.armor"),
    eddies: asNumber(record.eddies, "world.eddies"),
    level: asNumber(record.level, "world.level"),
    streetCred: asNumber(record.streetCred, "world.streetCred"),
    wantedStars: asNumber(record.wantedStars, "world.wantedStars"),
    district: asString(record.district, "world.district"),
    activeWeapon: asString(record.activeWeapon, "world.activeWeapon"),
    inVehicle: asBoolean(record.inVehicle, "world.inVehicle"),
    vehicleName: asString(record.vehicleName, "world.vehicleName"),
    unlockedVehicles: asStringArray(record.unlockedVehicles, "world.unlockedVehicles"),
    spawnedVehicle: asString(record.spawnedVehicle, "world.spawnedVehicle"),
    gameHour: asNumber(record.gameHour, "world.gameHour"),
    gameMinute: asNumber(record.gameMinute, "world.gameMinute"),
    timeDilation: asNumber(record.timeDilation, "world.timeDilation"),
    timeDilationReason: asString(record.timeDilationReason, "world.timeDilationReason"),
    weather: asString(record.weather, "world.weather"),
    position: asVector3(record.position, "world.position"),
    yawDeg: asNumber(record.yawDeg, "world.yawDeg"),
    inventory: asNumberRecord(record.inventory, "world.inventory"),
    questFacts: asNumberRecord(record.questFacts, "world.questFacts"),
    tweakFlats: asRecord(record.tweakFlats, "world.tweakFlats"),
    lookAtEntityId:
      record.lookAtEntityId === null || record.lookAtEntityId === undefined
        ? null
        : asNumber(record.lookAtEntityId, "world.lookAtEntityId"),
    npcs: asArray(record.npcs, "world.npcs").map((item, index) =>
      parseSimulatedNpc(item, `world.npcs[${index}]`),
    ),
    devices: asArray(record.devices, "world.devices").map((item, index) =>
      parseSimulatedDevice(item, `world.devices[${index}]`),
    ),
    blackwallPulseCount: asNumber(record.blackwallPulseCount, "world.blackwallPulseCount"),
  };
}

function parseSimulatedNpc(raw: unknown, context: string): SimulatedNpc {
  const record = asRecord(raw, context);
  return {
    entityId: asNumber(record.entityId, `${context}.entityId`),
    name: asString(record.name, `${context}.name`),
    archetype: asString(record.archetype, `${context}.archetype`),
    isHostile: asBoolean(record.isHostile, `${context}.isHostile`),
    isDead: asBoolean(record.isDead, `${context}.isDead`),
    healthPercent: asNumber(record.healthPercent, `${context}.healthPercent`),
    maxHealth: asNumber(record.maxHealth, `${context}.maxHealth`),
    position: asVector3(record.position, `${context}.position`),
    forward: asVector3(record.forward, `${context}.forward`),
    statusEffects: asStringArray(record.statusEffects, `${context}.statusEffects`),
  };
}

function parseSimulatedDevice(raw: unknown, context: string): SimulatedDevice {
  const record = asRecord(raw, context);
  return {
    entityId: asNumber(record.entityId, `${context}.entityId`),
    name: asString(record.name, `${context}.name`),
    kind: asString(record.kind, `${context}.kind`),
    active: asBoolean(record.active, `${context}.active`),
    jammed: asBoolean(record.jammed, `${context}.jammed`),
    position: asVector3(record.position, `${context}.position`),
  };
}

function parseUiState(raw: unknown): CetUiState {
  const record = asRecord(raw, "uiState");
  return {
    overlayOpen: asBoolean(record.overlayOpen, "uiState.overlayOpen"),
    lastFrameDrawCalls: asNumber(record.lastFrameDrawCalls, "uiState.lastFrameDrawCalls"),
    windowsDrawn: asStringArray(record.windowsDrawn, "uiState.windowsDrawn"),
    textsDrawn: asStringArray(record.textsDrawn, "uiState.textsDrawn"),
    colorButtonsDrawn: asNumber(record.colorButtonsDrawn, "uiState.colorButtonsDrawn"),
    nativeSettingsTabs: asStringArray(record.nativeSettingsTabs, "uiState.nativeSettingsTabs"),
    nativeSettingsSubcategories: asStringArray(
      record.nativeSettingsSubcategories,
      "uiState.nativeSettingsSubcategories",
    ),
    nativeSettingsOptions: asArray(
      record.nativeSettingsOptions,
      "uiState.nativeSettingsOptions",
    ).map((item, index) => parseNativeSettingsOption(item, `uiState.nativeSettingsOptions[${index}]`)),
  };
}

function parseNativeSettingsOption(raw: unknown, context: string): CetNativeSettingsOption {
  const record = asRecord(raw, context);
  return {
    path: asString(record.path, `${context}.path`),
    kind: asString(record.kind, `${context}.kind`),
    label: asString(record.label, `${context}.label`),
    value: record.value,
  };
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, context: string): JsonObject {
  if (isRecord(value)) {
    return value;
  }
  if (Array.isArray(value) && value.length === 0) {
    return {};
  }
  throw new Error(`Expected object for ${context}`);
}

function asArray(value: unknown, context: string): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (isRecord(value) && Object.keys(value).length === 0) {
    return [];
  }
  throw new Error(`Expected array for ${context}`);
}

function asString(value: unknown, context: string): string {
  if (typeof value === "string") {
    return value;
  }
  throw new Error(`Expected string for ${context}`);
}

function asNumber(value: unknown, context: string): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  throw new Error(`Expected finite number for ${context}`);
}

function asBoolean(value: unknown, context: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  throw new Error(`Expected boolean for ${context}`);
}

function asStringArray(value: unknown, context: string): string[] {
  return asArray(value, context).map((item, index) => asString(item, `${context}[${index}]`));
}

function asNumberRecord(value: unknown, context: string): Record<string, number> {
  const record = asRecord(value, context);
  return Object.fromEntries(
    Object.entries(record).map((entry) => [entry[0], asNumber(entry[1], `${context}.${entry[0]}`)]),
  );
}

function asVector3(value: unknown, context: string): CetVector3 {
  const record = asRecord(value, context);
  return {
    x: asNumber(record.x, `${context}.x`),
    y: asNumber(record.y, `${context}.y`),
    z: asNumber(record.z, `${context}.z`),
  };
}
