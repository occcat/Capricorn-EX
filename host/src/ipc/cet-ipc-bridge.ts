import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  HostToModEnvelopeSchema,
  HudDirectiveSchema,
  ModAckEnvelopeSchema,
  ModSettingsSchema,
  PlayerTelemetrySchema,
  StudioStatusSchema,
  type GameActionName,
  type GameCommand,
  type GameEvent,
  type HudDirective,
  type ModActionResult,
  type ModSettings,
  type PlayerTelemetry,
  type StudioStatus
} from "../schema/contracts.js";

export interface CetIpcBridgeOptions {
  ipcDir: string;
  commandTimeoutMs?: number;
  offlineSimulate?: boolean;
  onGameCommand?: (action: GameActionName, stage: "telemetry-retry" | "invalid-world" | "queued" | "ack-ok" | "ack-failed" | "unconfirmed") => void;
}

export class CetIpcBridge {
  readonly ipcDir: string;
  private readonly commandTimeoutMs: number;
  private readonly offlineSimulate: boolean;
  private readonly onGameCommand: CetIpcBridgeOptions["onGameCommand"];
  private readonly hostSession = randomUUID();
  private nextSeq = Date.now();
  private lastAckSeq = 0;
  private writeCounter = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;
  private pendingCommands: GameCommand[] = [];
  private readonly seenEventIds = new Set<string>();
  private hud = HudDirectiveSchema.parse({});
  private studio = StudioStatusSchema.parse({});
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private proxySummary = "DIRECT";
  private latestTelemetry: PlayerTelemetry = PlayerTelemetrySchema.parse({});
  private latestSettings: ModSettings = ModSettingsSchema.parse({});

  constructor(options: CetIpcBridgeOptions) {
    this.ipcDir = options.ipcDir;
    this.onGameCommand = options.onGameCommand;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 3500;
    this.offlineSimulate = options.offlineSimulate ?? false;
  }

  get telemetry(): PlayerTelemetry {
    return this.latestTelemetry;
  }

  get settings(): ModSettings {
    return this.latestSettings;
  }

  get currentHud(): HudDirective {
    return this.hud;
  }

  async ensureDir(): Promise<void> {
    await mkdir(this.ipcDir, { recursive: true });
  }

  startHeartbeat(): void {
    if (this.heartbeat || this.closed) return;
    this.heartbeat = setInterval(() => {
      void this.flushHostEnvelope().catch(() => {
        // A transient sharing violation is retried on the next heartbeat.
      });
    }, 1500);
    this.heartbeat.unref();
  }

  async pollSettings(): Promise<ModSettings> {
    const raw = await readJsonSafe(path.join(this.ipcDir, "mod-settings.json"));
    const parsed = ModSettingsSchema.safeParse(raw);
    if (parsed.success) {
      this.latestSettings = parsed.data;
      if (!parsed.data.enabled && this.pendingCommands.length) {
        this.pendingCommands = [];
        await this.flushHostEnvelope();
      }
    }
    return this.latestSettings;
  }

  async pollInputs(consumeEvents = true): Promise<{
    telemetry: PlayerTelemetry;
    settings: ModSettings;
    newEvents: GameEvent[];
  }> {
    await this.ensureDir();

    const telemetryRaw = await readJsonSafe(path.join(this.ipcDir, "telemetry.json"));
    const parsedTelemetry = PlayerTelemetrySchema.safeParse(telemetryRaw);
    if (parsedTelemetry.success) {
      this.latestTelemetry = parsedTelemetry.data;
    }

    await this.pollSettings();

    const ackRaw = await readJsonSafe(path.join(this.ipcDir, "mod-ack.json"));
    const parsedAck = ModAckEnvelopeSchema.safeParse(ackRaw);
    if (parsedAck.success && parsedAck.data.ackSeq > this.lastAckSeq) {
      this.lastAckSeq = parsedAck.data.ackSeq;
      this.nextSeq = Math.max(this.nextSeq, this.lastAckSeq + 1);
    }

    const newEvents = !consumeEvents ? [] : this.latestTelemetry.events.filter((evt) => {
      if (this.seenEventIds.has(evt.id)) return false;
      this.seenEventIds.add(evt.id);
      if (this.seenEventIds.size > 256) {
        const oldest = this.seenEventIds.values().next().value;
        if (oldest) this.seenEventIds.delete(oldest);
      }
      return true;
    });

    return {
      telemetry: this.latestTelemetry,
      settings: this.latestSettings,
      newEvents
    };
  }

  async updateHud(patch: Partial<HudDirective>, proxySummary?: string): Promise<void> {
    this.hud = { ...this.hud, ...patch };
    if (proxySummary !== undefined) {
      this.proxySummary = proxySummary;
    }
    await this.flushHostEnvelope();
  }

  async updateStudio(patch: Partial<StudioStatus>): Promise<void> {
    const keys = Object.keys(patch) as (keyof StudioStatus)[];
    if (keys.every((key) => patch[key] === this.studio[key])) return;
    this.studio = { ...this.studio, ...patch };
    await this.flushHostEnvelope();
  }

  async dispatchAction(
    action: GameActionName,
    args: Record<string, unknown>,
    fallbackWorldFact: string
  ): Promise<ModActionResult> {
    await this.ensureDir();
    const seq = this.nextSeq++;
    if (this.closed || !this.latestSettings.enabled) {
      return { seq, ok: false, action, worldFact: "芯片同步已关闭，指令未执行。", data: { disabled: true } };
    }
    const isGameActive =
      this.latestTelemetry.inGame &&
      Date.now() - this.latestTelemetry.timestampMs < 15_000;

    if (!isGameActive && this.offlineSimulate) {
      return {
        seq,
        ok: true,
        action,
        worldFact: `离线模拟，未发送到游戏。${fallbackWorldFact}`,
        status: "simulated", data: { simulated: true }
      };
    }

    // CET rewrites telemetry in place. A read may land between truncation
    // and the first complete JSON. Retry only the read, before queuing a write.
    const world = this.latestTelemetry.modSession;
    const file = path.join(this.ipcDir, "telemetry.json");
    const raw = await readJsonSafe(file);
    if (raw === undefined) {
      this.onGameCommand?.(action, "telemetry-retry");
      await sleep(20);
    }
    const telemetry = PlayerTelemetrySchema.safeParse(raw === undefined ? await readJsonSafe(file) : raw);
    if (!telemetry.success || !telemetry.data.modSession || !telemetry.data.inGame || telemetry.data.inMenu ||
        this.closed || !this.latestSettings.enabled || (world && telemetry.data.modSession !== world) ||
        Math.abs(Date.now() - telemetry.data.timestampMs) > 5000 ||
        (this.latestTelemetry.modSession && telemetry.data.modSession !== this.latestTelemetry.modSession)) {
      this.onGameCommand?.(action, "invalid-world");
      await this.flushHostEnvelope();
      return { seq, action, status: "failed", ok: false, worldFact: "未连接当前存档，请检查游戏及插件版本。", data: {} };
    }
    if (this.pendingCommands.length >= 24) {
      return { seq, action, status: "failed", ok: false, worldFact: "待确认的操作太多，请稍后再试。", data: {} };
    }
    const deadline = Date.now() + this.commandTimeoutMs;
    const command = { seq, action, args, hostSession: this.hostSession, commandId: randomUUID(),
      modSession: telemetry.data.modSession, expiresAtMs: deadline };
    this.pendingCommands.push(command);
    this.onGameCommand?.(action, "queued");
    try {
      await this.flushHostEnvelope();
    } catch (error) {
      // Later snapshots and heartbeats must not resend a failed submission.
      this.pendingCommands = this.pendingCommands.filter((item) => item.seq !== seq);
      throw error;
    }

    while (!this.closed && this.latestSettings.enabled && Date.now() < deadline) {
      const ackRaw = await readJsonSafe(path.join(this.ipcDir, "mod-ack.json"));
      const parsedAck = ModAckEnvelopeSchema.safeParse(ackRaw);
      if (parsedAck.success) {
        const matched = parsedAck.data.results.find((res) => res.seq === seq && res.action === action &&
          res.hostSession === command.hostSession && res.modSession === command.modSession && res.commandId === command.commandId);
        if (matched) {
          this.onGameCommand?.(action, matched.ok ? "ack-ok" : "ack-failed");
          this.lastAckSeq = Math.max(this.lastAckSeq, parsedAck.data.ackSeq);
          this.pendingCommands = this.pendingCommands.filter((item) => item.seq !== seq);
          await this.flushHostEnvelope();
          return matched;
        }
      }
      await sleep(35);
    }

    this.pendingCommands = this.pendingCommands.filter((item) => item.seq !== seq);
    this.onGameCommand?.(action, "unconfirmed");
    await this.flushHostEnvelope();
    return {
      seq, action, status: "unknown", ok: false,
      worldFact: "未收到游戏的执行回执，结果未知。请核对状态，勿重复提交。",
      data: { timeout: true }
    };
  }

  async close(): Promise<void> {
    if (this.closed) return this.writeChain;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.writeCounter === 0 && !this.heartbeat) return this.writeChain;
    await this.flushHostEnvelope(true);
  }

  private async flushHostEnvelope(offline = false): Promise<void> {
    const task = this.writeChain.then(async () => {
      if (this.closed && !offline) return;
      await this.ensureDir();
      const payload = HostToModEnvelopeSchema.parse({
        seq: this.nextSeq - 1,
        updatedAtMs: Date.now(),
        hostOnline: !offline,
        proxySummary: this.proxySummary,
        studio: offline ? {} : this.studio,
        hud: offline ? {} : this.hud,
        commands: offline ? [] : this.pendingCommands.filter(cmd => cmd.expiresAtMs > Date.now())
      });
      const filePath = path.join(this.ipcDir, "host-to-mod.json");
      const tempPath = `${filePath}.${process.pid}.${++this.writeCounter}.tmp`;
      try {
        await writeFile(tempPath, JSON.stringify(payload, null, 2), "utf8");
        await rename(tempPath, filePath);
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.writeChain = task.catch(() => undefined);
    await task;
  }
}

async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    const text = await readFile(filePath, "utf8");
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
