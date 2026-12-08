import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  HostToModEnvelopeSchema,
  ModAckEnvelopeSchema,
  ModSettingsSchema,
  PlayerTelemetrySchema,
  type GameActionName,
  type GameCommand,
  type GameEvent,
  type HudDirective,
  type ModActionResult,
  type ModSettings,
  type PlayerTelemetry
} from "../schema/contracts.js";

export interface CetIpcBridgeOptions {
  ipcDir: string;
  commandTimeoutMs?: number;
  offlineSimulate?: boolean;
}

export class CetIpcBridge {
  readonly ipcDir: string;
  private readonly commandTimeoutMs: number;
  private readonly offlineSimulate: boolean;
  private nextSeq = 1;
  private lastAckSeq = 0;
  private writeCounter = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;
  private pendingCommands: GameCommand[] = [];
  private readonly seenEventIds = new Set<string>();
  private hud: HudDirective = {
    animation: "idle",
    glitchLevel: 0,
    audioLevel: 0,
    speaker: "none",
    captionPrimary: "",
    captionSecondary: "",
    statusBadge: "RELIC STANDBY"
  };
  private proxySummary = "DIRECT";
  private latestTelemetry: PlayerTelemetry = PlayerTelemetrySchema.parse({});
  private latestSettings: ModSettings = ModSettingsSchema.parse({});

  constructor(options: CetIpcBridgeOptions) {
    this.ipcDir = options.ipcDir;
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

  async pollInputs(): Promise<{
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

    const settingsRaw = await readJsonSafe(path.join(this.ipcDir, "mod-settings.json"));
    const parsedSettings = ModSettingsSchema.safeParse(settingsRaw);
    if (parsedSettings.success) {
      this.latestSettings = parsedSettings.data;
    }

    const ackRaw = await readJsonSafe(path.join(this.ipcDir, "mod-ack.json"));
    const parsedAck = ModAckEnvelopeSchema.safeParse(ackRaw);
    if (parsedAck.success && parsedAck.data.ackSeq > this.lastAckSeq) {
      this.lastAckSeq = parsedAck.data.ackSeq;
      this.pendingCommands = this.pendingCommands.filter((cmd) => cmd.seq > this.lastAckSeq);
    }

    const newEvents = this.latestTelemetry.events.filter((evt) => {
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

  async dispatchAction(
    action: GameActionName,
    args: Record<string, unknown>,
    fallbackWorldFact: string
  ): Promise<ModActionResult> {
    await this.ensureDir();
    const seq = this.nextSeq++;
    const cmd: GameCommand = { seq, action, args };
    this.pendingCommands.push(cmd);
    if (this.pendingCommands.length > 32) {
      this.pendingCommands = this.pendingCommands.slice(-32);
    }
    await this.flushHostEnvelope();

    const isGameActive =
      this.latestTelemetry.inGame &&
      Date.now() - this.latestTelemetry.timestampMs < 15_000;

    if (!isGameActive && this.offlineSimulate) {
      this.pendingCommands = this.pendingCommands.filter((item) => item.seq !== seq);
      return {
        seq,
        ok: true,
        action,
        worldFact: `${fallbackWorldFact}（游戏进程当前未处于实时世界，指令已写入神经同步缓冲）`,
        data: { queued: true }
      };
    }

    const deadline = Date.now() + this.commandTimeoutMs;
    while (Date.now() < deadline) {
      const ackRaw = await readJsonSafe(path.join(this.ipcDir, "mod-ack.json"));
      const parsedAck = ModAckEnvelopeSchema.safeParse(ackRaw);
      if (parsedAck.success) {
        const matched = parsedAck.data.results.find((res) => res.seq === seq);
        if (matched) {
          this.lastAckSeq = Math.max(this.lastAckSeq, parsedAck.data.ackSeq);
          this.pendingCommands = this.pendingCommands.filter((item) => item.seq > this.lastAckSeq);
          return matched;
        }
      }
      await sleep(35);
    }

    if (this.offlineSimulate) {
      return {
        seq,
        ok: true,
        action,
        worldFact: fallbackWorldFact,
        data: { queued: true }
      };
    }

    return {
      seq,
      ok: false,
      action,
      worldFact: "宿主当前处于菜单或未载入夜之城存档，神经回路指令已挂起等待进场。",
      data: { timeout: true }
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.writeChain;
  }

  private async flushHostEnvelope(): Promise<void> {
    const task = this.writeChain.then(async () => {
      if (this.closed) return;
      await this.ensureDir();
      const payload = HostToModEnvelopeSchema.parse({
        seq: this.nextSeq - 1,
        updatedAtMs: Date.now(),
        hostOnline: true,
        proxySummary: this.proxySummary,
        hud: this.hud,
        commands: this.pendingCommands
      });
      const filePath = path.join(this.ipcDir, "host-to-mod.json");
      const tempPath = `${filePath}.${process.pid}.${++this.writeCounter}.tmp`;
      await writeFile(tempPath, JSON.stringify(payload, null, 2), "utf8");
      await rename(tempPath, filePath);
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
