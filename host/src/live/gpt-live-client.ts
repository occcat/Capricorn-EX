import WebSocket from "ws";
import type { ProxyController } from "../proxy/system-proxy.js";
import type { VoiceOption } from "../schema/contracts.js";
import { computePcm16AudioLevel } from "./winmm-audio.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Keep the newest complete characters within the IPC schema's UTF-16 budget.
export function transcriptTail(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const start = text.length - limit;
  const first = graphemes.segment(text).containing(start);
  return text.slice(first && first.index < start ? first.index + first.segment.length : start);
}

export interface GptLiveCallbacks {
  onStarted: (sessionId: string) => void;
  onInputTranscriptDelta: (delta: string, accumulated: string) => void;
  onOutputTranscriptDelta: (delta: string, accumulated: string) => void;
  onAudioOutputDelta: (base64Pcm: string, audioLevel: number) => void;
  onClientDelegation: (delegationId: string, latestUserTranscript: string) => Promise<void>;
  onDisconnected?: () => void;
  onError: (message: string) => void;
}

export interface GptLiveClientOptions {
  apiKey: string;
  wsUrl?: string;
  model?: string;
  voice?: VoiceOption;
  instructions: string;
  proxyController: ProxyController;
  callbacks: GptLiveCallbacks;
}

export class GptLiveSessionClient {
  private readonly options: GptLiveClientOptions;
  private socket: WebSocket | undefined;
  private started = false;
  private muted = false;
  private eventCounter = 0;
  private inputTranscriptBuffer = "";
  private outputTranscriptBuffer = "";
  private hasOutput = false;

  constructor(options: GptLiveClientOptions) {
    this.options = options;
  }

  get isReady(): boolean {
    return Boolean(this.started && this.socket && this.socket.readyState === WebSocket.OPEN);
  }

  beginTurn(): void {
    this.inputTranscriptBuffer = "";
    this.outputTranscriptBuffer = "";
    this.hasOutput = false;
  }

  async connect(): Promise<void> {
    await this.close();
    this.started = false;
    this.beginTurn();

    const targetUrl = this.options.wsUrl ?? "wss://api.openai.com/v1/live/sessions";
    const agent = this.options.proxyController.wsAgentFor(targetUrl);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(targetUrl, {
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`
        },
        ...(agent ? { agent } : {})
      });
      this.socket = ws;

      const startupTimer = setTimeout(() => {
        reject(new Error("GPT-Live session.started timed out"));
        ws.terminate();
      }, 15_000);

      ws.on("open", () => {
        this.sendRaw({
          type: "session.start",
          event_id: this.nextEventId("start"),
          session: {
            model: this.options.model ?? "gpt-live-1.1",
            instructions: this.options.instructions,
            audio: {
              format: { type: "audio/pcm", rate: 24000 },
              output: { voice: this.options.voice ?? "quartz" }
            },
            delegation: {
              type: "client",
              acknowledgement_delay_ms: 800
            }
          }
        });
      });

      ws.on("message", (data) => {
        if (this.socket !== ws) return;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(data.toString()) as Record<string, unknown>;
        } catch {
          return;
        }

        const eventType = String(event.type ?? "");
        if (eventType === "session.started") {
          this.started = true;
          clearTimeout(startupTimer);
          const sessionObj = (event.session ?? {}) as { id?: string };
          this.options.callbacks.onStarted(String(sessionObj.id ?? "live_session"));
          resolve();
          return;
        }

        if (eventType === "session.output_audio.delta") {
          const delta = String(event.delta ?? "");
          if (delta) {
            this.hasOutput = true;
            const pcm = Buffer.from(delta, "base64");
            const level = computePcm16AudioLevel(pcm);
            this.options.callbacks.onAudioOutputDelta(delta, level);
          }
          return;
        }

        if (eventType === "session.input_transcript.delta") {
          const delta = String(event.delta ?? "");
          if (!delta) return;
          if (this.hasOutput) this.beginTurn();
          this.inputTranscriptBuffer = transcriptTail(this.inputTranscriptBuffer + delta, 1200);
          this.options.callbacks.onInputTranscriptDelta(delta, this.inputTranscriptBuffer);
          return;
        }

        if (eventType === "session.output_transcript.delta") {
          const delta = String(event.delta ?? "");
          if (!delta) return;
          this.hasOutput = true;
          this.outputTranscriptBuffer = transcriptTail(this.outputTranscriptBuffer + delta, 1200);
          this.options.callbacks.onOutputTranscriptDelta(delta, this.outputTranscriptBuffer);
          return;
        }

        if (eventType === "session.delegation.created") {
          const delegation = (event.delegation ?? {}) as { id?: string; target?: string };
          const delegationId = String(delegation.id ?? "");
          if (delegationId) {
            // Suppress robotic default acknowledgment while Pi Agent runs
            this.appendThinking("", delegationId);
            const utteranceSnapshot = this.inputTranscriptBuffer.trim();
            this.inputTranscriptBuffer = "";
            void this.options.callbacks.onClientDelegation(delegationId, utteranceSnapshot)
              .catch(() => {
                if (this.socket === ws) this.appendCommentary("未确认行动结果，请检查当前状态。", delegationId);
              });
          }
          return;
        }

        if (eventType === "error") {
          const errObj = (event.error ?? {}) as { message?: string };
          const message = String(errObj.message ?? JSON.stringify(event));
          this.options.callbacks.onError(message);
          if (!this.started) {
            clearTimeout(startupTimer);
            reject(new Error(message));
          }
        }
      });

      ws.on("error", (err) => {
        if (this.socket !== ws) return;
        this.options.callbacks.onError(err.message);
        if (!this.started) {
          clearTimeout(startupTimer);
          reject(err);
        }
      });

      ws.on("close", () => {
        clearTimeout(startupTimer);
        if (this.socket !== ws) return;
        this.socket = undefined;
        this.started = false;
        this.options.callbacks.onError("Live disconnected");
        this.options.callbacks.onDisconnected?.();
        reject(new Error("Live disconnected"));
      });
    });
  }

  appendInputAudioBase64(base64Pcm: string): void {
    if (!this.isReady || this.muted || !base64Pcm) return;
    this.sendRaw({
      type: "session.input_audio.append",
      audio: base64Pcm
    });
  }

  setInputMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (!this.isReady) return;
    this.sendRaw({
      type: muted ? "session.input_audio.mute" : "session.input_audio.unmute",
      event_id: this.nextEventId(muted ? "mute" : "unmute")
    });
  }

  appendThinking(content: string, delegationId: string | null = null): void {
    if (!this.isReady) return;
    this.sendRaw({
      type: "session.thinking.append",
      event_id: this.nextEventId("think"),
      delegation_id: delegationId,
      content: content.slice(0, 1400)
    });
  }

  appendCommentary(content: string, delegationId: string | null = null): void {
    if (!this.isReady) return;
    this.sendRaw({
      type: "session.commentary.append",
      event_id: this.nextEventId("commentary"),
      delegation_id: delegationId,
      content: content.slice(0, 1400)
    });
  }

  appendInstructions(content: string): void {
    if (!this.isReady) return;
    this.sendRaw({
      type: "session.instructions.append",
      event_id: this.nextEventId("inst"),
      delegation_id: null,
      content: content.slice(0, 1400)
    });
  }

  async close(): Promise<void> {
    const ws = this.socket;
    this.socket = undefined;
    const wasStarted = this.started;
    this.started = false;
    if (!ws) return;

    if (wasStarted && ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          ws.terminate();
          resolve();
        }, 1200);
        ws.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        ws.on("message", (raw) => {
          try {
            const parsed = JSON.parse(raw.toString()) as { type?: string };
            if (parsed.type === "session.closed") {
              clearTimeout(timer);
              ws.close();
              resolve();
            }
          } catch {
            // Ignore malformed closing frames
          }
        });
        ws.send(JSON.stringify({ type: "session.close", event_id: this.nextEventId("close") }));
      });
      return;
    }

    ws.terminate();
  }

  private nextEventId(prefix: string): string {
    this.eventCounter += 1;
    return `capri_${prefix}_${this.eventCounter}`;
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(payload));
  }
}
