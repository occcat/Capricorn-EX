import WebSocket from "ws";
import { z } from "zod";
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

const Delegation = z.object({ id: z.string().min(1), target: z.literal("client").optional() });
const LiveUsage = z.object({ seconds: z.number().nonnegative() });
const progressPhrases = ["我看看", "我查查", "稍等", "嗯", "好"];

export interface GptLiveCallbacks {
  onHandoff?: (id: string) => void;
  onHandoffPrompt?: () => void;
  onProgressCue?: (id: string) => void;
  onSuppressedOutput?: (text: string, pcmBytes: number) => void;
  onUsage?: (seconds: number) => void;
  onStarted: (sessionId: string) => void;
  onInputTranscriptDelta: (delta: string, accumulated: string, cueEcho?: boolean) => void;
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
  private discardedPress = false;
  private eventCounter = 0;
  private inputTranscriptBuffer = "";
  private outputTranscriptBuffer = "";
  private hasOutput = false;
  private ptt?: {
    releasedAt?: number; pending?: string; prompted?: boolean; cued?: boolean; sent: boolean;
    heard?: boolean; continued?: boolean; lastFragment?: number;
    interim?: { text: string; allowed: boolean; blocked?: boolean; resumeAt?: string };
  };
  private settleTimer?: NodeJS.Timeout;

  constructor(options: GptLiveClientOptions) {
    this.options = options;
  }

  get isReady(): boolean {
    return Boolean(this.started && this.socket && this.socket.readyState === WebSocket.OPEN);
  }

  beginTurn(pushToTalk = false): void {
    clearTimeout(this.settleTimer);
    this.discardedPress = false;
    this.ptt = pushToTalk ? { sent: false } : undefined;
    this.inputTranscriptBuffer = "";
    this.outputTranscriptBuffer = "";
    this.hasOutput = false;
  }

  cancelPushToTalk(): void {
    if (!this.ptt) return;
    this.beginTurn();
    // Delayed deltas and IDs still belong to the abandoned press, not VAD.
    this.discardedPress = true;
  }

  async connect(): Promise<void> {
    await this.close();
    this.muted = false;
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
        if (eventType === "session.usage.updated") {
          const usage = LiveUsage.safeParse(event.usage);
          if (usage.success) this.options.callbacks.onUsage?.(usage.data.seconds);
          return;
        }
        if (eventType === "session.started") {
          this.started = true;
          clearTimeout(startupTimer);
          const sessionObj = (event.session ?? {}) as { id?: string };
          this.options.callbacks.onStarted(String(sessionObj.id ?? "live_session"));
          resolve();
          return;
        }

        // A cut-off PTT turn has no trustworthy response. Suppress stale
        // playback and captions until a fresh turn, but still acknowledge IDs.
        if (this.discardedPress && (eventType === "session.output_audio.delta" ||
            eventType === "session.output_transcript.delta")) return;
        if (eventType === "session.output_audio.delta") {
          const delta = String(event.delta ?? "");
          if (delta) {
            // Live continuously sends audio frames, including silence during user speech.
            const pcm = Buffer.from(delta, "base64");
            const level = computePcm16AudioLevel(pcm);
            if (level > 0.01 && this.ptt?.releasedAt !== undefined) this.ptt.heard = true;
            // The model can speak independently even after a silent thinking
            // update. Until the matching receipt, allow just one short cue.
            // Preserve the playback clock without playing unverified words.
            if (this.ptt?.interim && !this.ptt.interim.allowed && level > 0) {
              this.options.callbacks.onSuppressedOutput?.("", pcm.length);
              this.options.callbacks.onAudioOutputDelta(pcm.fill(0).toString("base64"), 0);
              return;
            }
            this.options.callbacks.onAudioOutputDelta(delta, level);
          }
          return;
        }

        if (eventType === "session.input_transcript.delta") {
          if (this.discardedPress) return;
          const delta = String(event.delta ?? "");
          if (!delta) return;
          if (this.hasOutput && !this.ptt) this.beginTurn();
          this.inputTranscriptBuffer = transcriptTail(this.inputTranscriptBuffer + delta, 1200);
          // Live can echo the progress cue into the muted input transcript.
          // Keep the raw evidence. Never suppress a different suffix or a
          // correction, including a cancellation after the cue.
          const cueEcho = this.muted && this.ptt?.sent && this.ptt.cued &&
            /^我看看[\s\p{P}]*$/u.test(this.inputTranscriptBuffer.trim()) &&
            /我看看[\s\p{P}]*$/u.test(this.outputTranscriptBuffer);
          this.options.callbacks.onInputTranscriptDelta(delta, this.inputTranscriptBuffer, cueEcho);
          if (this.ptt) {
            if (this.ptt.pending) this.ptt.continued = true;
            this.ptt.lastFragment = performance.now();
            this.scheduleHandoff();
          }
          return;
        }

        if (eventType === "session.output_transcript.delta") {
          const raw = String(event.delta ?? "");
          if (!raw) return;
          // Text may precede its PCM by a few hundred milliseconds. It already
          // represents a reply in flight, except for trailing punctuation.
          if (this.ptt?.releasedAt !== undefined && /[\p{L}\p{N}]/u.test(raw)) this.ptt.heard = true;
          const delta = this.playableTranscript(raw);
          if (!delta) return;
          this.hasOutput = true;
          this.outputTranscriptBuffer = transcriptTail(this.outputTranscriptBuffer + delta, 1200);
          this.options.callbacks.onOutputTranscriptDelta(delta, this.outputTranscriptBuffer);
          return;
        }

        if (eventType === "session.delegation.created") {
          const delegation = Delegation.safeParse(event.delegation);
          if (!delegation.success) return;
          const id = delegation.data.id;
          this.options.callbacks.onHandoff?.(id);
          if (this.discardedPress || this.ptt?.sent || this.ptt?.pending) {
            this.appendThinking("", id);
            return;
          }
          this.appendThinking("等待本轮回执。", id);
          if (this.ptt) {
            this.ptt.pending = id;
            this.ptt.interim = { text: "", allowed: false };
            this.scheduleHandoff();
            return;
          }
          this.deliver(id);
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
        this.beginTurn();
        this.socket = undefined;
        this.started = false;
        this.options.callbacks.onError("Live disconnected");
        this.options.callbacks.onDisconnected?.();
        reject(new Error("Live disconnected"));
      });
    });
  }

  // A delegation can precede the final transcript fragments. Use one handoff per
  // physical press, after both release and a short quiet interval on the text stream.
  private scheduleHandoff(): void {
    const turn = this.ptt;
    if (!turn || turn.sent || turn.releasedAt === undefined || !this.inputTranscriptBuffer.trim()) return;
    clearTimeout(this.settleTimer);
    if (!turn.pending) {
      if (turn.prompted) return;
      // A bare acknowledgment sometimes arrives without a client delegation.
      // Ask Live once, never manufacture an ID or execute the transcript locally.
      const due = Math.max(turn.releasedAt + 1900, (turn.lastFragment ?? 0) + 500);
      this.settleTimer = setTimeout(() => {
        if (turn !== this.ptt || turn.pending || !this.isReady) return;
        if (!/^(?:我看看|我查查|稍等|嗯|好|[\s\p{P}])*$/u.test(this.outputTranscriptBuffer)) return;
        turn.prompted = true;
        this.options.callbacks.onHandoffPrompt?.();
        this.appendInstructions("For the last turn only: if this request needs backend information or action and you have not delegated it, delegate it once now. Otherwise stay silent.");
      }, Math.max(0, due - performance.now()));
      return;
    }
    // A mid-sentence handoff followed by more speech needs extra room for
    // the final verb or cancellation. Don't penalize normal end-of-turn IDs.
    const due = turn.continued
      ? Math.max(turn.releasedAt + 1350, (turn.lastFragment ?? 0) + 750)
      : Math.max(turn.releasedAt + 1100, (turn.lastFragment ?? 0) + 240);
    this.settleTimer = setTimeout(() => {
      if (turn !== this.ptt || !turn.pending || !this.isReady) return;
      turn.sent = true;
      this.deliver(turn.pending);
    }, Math.max(0, due - performance.now()));
  }

  private playableTranscript(raw: string): string {
    if (!this.ptt?.interim) return raw;
    const interim = this.ptt.interim;
    const text = interim.text + raw;
    // A sentence that started before the receipt can continue for seconds
    // afterwards. Reopen a blocked stream only at the start of the script.
    if (interim.resumeAt) {
      const start = text.indexOf(interim.resumeAt);
      const split = start < 0 ? Math.max(0, text.length - interim.resumeAt.length + 1) : start;
      if (split) this.options.callbacks.onSuppressedOutput?.(text.slice(0, split), 0);
      if (start < 0) {
        interim.text = text.slice(split);
        return "";
      }
      this.ptt.interim = undefined;
      return text.slice(start);
    }
    const delta = interim.allowed || interim.blocked ? raw : text;
    const phrase = text.replace(/[\s\p{P}]/gu, "");
    if (interim.blocked || text.length > 24 || !progressPhrases.some(cue => cue.startsWith(phrase))) {
      interim.allowed = false;
      interim.blocked = true;
      this.options.callbacks.onSuppressedOutput?.(delta, 0);
      return "";
    }
    interim.text = text;
    interim.allowed = progressPhrases.includes(phrase);
    return interim.allowed ? delta : "";
  }

  private deliver(id: string): void {
    const ws = this.socket;
    const text = this.inputTranscriptBuffer.trim();
    this.inputTranscriptBuffer = "";
    // Acknowledgments generated while PTT was held were not played. Give one
    // progress cue only when a real delegation is still waiting in silence.
    // Let the built-in acknowledgement finish generating before prompting.
    const turn = this.ptt;
    const progress = turn && setTimeout(() => {
      if (this.ptt === turn && !turn.heard && this.socket === ws && !this.inputTranscriptBuffer) {
        turn.cued = true;
        this.options.callbacks.onProgressCue?.(id);
        this.readAloud("我看看。", id);
      }
    }, 2200);
    void this.options.callbacks.onClientDelegation(id, text).catch(() => {
      if (this.socket === ws && turn === this.ptt) this.appendReceipt("未确认行动结果，请检查当前状态。", id);
    }).finally(() => clearTimeout(progress));
  }

  appendInputAudioBase64(base64Pcm: string): boolean {
    if (!this.isReady || this.muted || !base64Pcm) return false;
    this.sendRaw({
      type: "session.input_audio.append",
      audio: base64Pcm
    });
    return true;
  }

  setInputMuted(muted: boolean): void {
    if (!muted) this.discardedPress = false;
    if (this.muted === muted) return;
    this.muted = muted;
    if (!this.isReady) return;
    if (muted && this.ptt) {
      this.ptt.releasedAt = performance.now();
      this.scheduleHandoff();
    }
    this.sendRaw({
      type: muted ? "session.input_audio.mute" : "session.input_audio.unmute",
      event_id: this.nextEventId(muted ? "mute" : "unmute")
    });
  }

  appendThinking(content: string, delegationId: string | null = null): void {
    if (!this.isReady) return;
    // A delegated chat can be handed back to Live with conversational
    // context. Empty acknowledgments for duplicate IDs never open playback.
    if (content && this.ptt?.sent && this.ptt.pending === delegationId) this.ptt.interim = undefined;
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

  // Only for the backend's short, persona-filtered result, never raw player input.
  // A clipped script can lose a final negation or the closing tag.
  appendReceipt(fact: string, delegationId: string | null): void {
    const turn = this.ptt;
    if (delegationId && turn?.pending && turn.pending !== delegationId) return;
    const script = this.readAloud(fact, delegationId);
    if (!script || !turn?.sent || turn.pending !== delegationId || !turn.interim) return;
    if (turn.interim.blocked) {
      turn.interim.text = "";
      turn.interim.resumeAt = script.match(/[\p{L}\p{N}]{1,2}/u)?.[0];
      return;
    }
    if (turn.interim.text && !turn.interim.allowed) this.options.callbacks.onSuppressedOutput?.(turn.interim.text, 0);
    turn.interim = undefined;
  }

  private readAloud(fact: string, delegationId: string | null) {
    if (!this.isReady) return;
    const line = fact.replace(/\s+/g, " ").trim();
    const script = line && !/[<>&＜＞\p{Cc}\p{Cf}]/u.test(line) && Buffer.byteLength(line) <= 420
      ? line : "这次的结果没法完整复述。";
    this.appendInstructions("For this response only, read exactly the text below once in Mandarin. No introduction or additional words. Then stop and wait. <say>" + script + "</say>", delegationId);
    return script;
  }

  appendInstructions(content: string, delegationId: string | null = null): void {
    if (!this.isReady) return;
    this.sendRaw({
      type: "session.instructions.append",
      event_id: this.nextEventId("inst"),
      delegation_id: delegationId,
      content: content.slice(0, 1400)
    });
  }

  async close(): Promise<void> {
    this.beginTurn();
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
            const parsed = JSON.parse(raw.toString()) as { type?: string; usage?: unknown };
            if (parsed.type === "session.closed") {
              const usage = LiveUsage.safeParse(parsed.usage);
              if (usage.success) this.options.callbacks.onUsage?.(usage.data.seconds);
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
