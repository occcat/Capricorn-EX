import { readFile } from "node:fs/promises";
import path from "node:path";
import { PiGameAgent } from "./agent/pi-game-agent.js";
import { OpenAiDecisionRouter } from "./decisions/openai-decisions.js";
import { CetIpcBridge } from "./ipc/cet-ipc-bridge.js";
import { GptLiveSessionClient } from "./live/gpt-live-client.js";
import {
  LocalVoiceCloner,
  float32ToPcm16Buffer,
  type OnnxVoiceBackend
} from "./live/local-voice-cloner.js";
import { RelicVoiceDsp } from "./live/relic-dsp.js";
import { WinMmDuplexAudioBridge, computePcm16AudioLevel } from "./live/winmm-audio.js";
import { ConversationMemoryStore } from "./memory/memory-store.js";
import { ProxyController, type SystemProxyProbeDeps } from "./proxy/system-proxy.js";
import type { AnimationState, ChatterLevel, GameEvent } from "./schema/contracts.js";

export interface CapricornOrchestratorOptions {
  repoRoot?: string;
  soulPath: string;
  runtimeDir: string;
  ipcDir: string;
  openAiApiKey?: string;
  openAiHttpBaseUrl?: string;
  openAiLiveWsUrl?: string;
  liveModel?: string;
  decisionModel?: string;
  agentModel?: string;
  enableNativeAudio?: boolean;
  offlineSimulateIpc?: boolean;
  proxyProbeDeps?: SystemProxyProbeDeps;
  voiceBackend?: OnnxVoiceBackend;
}

const CHATTER_COOLDOWN_MS: Record<ChatterLevel, number> = {
  off: Number.POSITIVE_INFINITY,
  low: 90_000,
  normal: 35_000,
  chatty: 12_000
};

export class CapricornOrchestrator {
  readonly proxyController: ProxyController;
  readonly bridge: CetIpcBridge;
  readonly memoryStore: ConversationMemoryStore;
  readonly decisionRouter: OpenAiDecisionRouter;
  readonly piAgent: PiGameAgent;
  readonly voiceCloner: LocalVoiceCloner;
  readonly relicDsp: RelicVoiceDsp;

  private readonly options: CapricornOrchestratorOptions;
  private liveClient: GptLiveSessionClient | undefined;
  private audioBridge: WinMmDuplexAudioBridge | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private activeTick: Promise<void> | undefined;
  private speakingHoldTimer: ReturnType<typeof setTimeout> | undefined;
  private soulMarkdown = "";
  private lastTextPromptNonce = 0;
  private lastChatterAtMs = 0;
  private lastConfiguredVoice = "";
  private lastEnabledState = true;
  private activeVoiceMood: AnimationState = "speaking";
  private activeGlitchLevel = 0;
  private running = false;

  constructor(options: CapricornOrchestratorOptions) {
    this.options = options;
    const repoRoot = options.repoRoot ?? path.resolve(import.meta.dirname, "../..");
    this.proxyController = new ProxyController(options.proxyProbeDeps);
    this.bridge = new CetIpcBridge({
      ipcDir: options.ipcDir,
      offlineSimulate: options.offlineSimulateIpc ?? false
    });
    this.memoryStore = new ConversationMemoryStore(path.join(options.runtimeDir, "memories.json"));
    this.decisionRouter = new OpenAiDecisionRouter({
      apiKey: options.openAiApiKey,
      baseUrl: options.openAiHttpBaseUrl,
      model: options.decisionModel ?? "gpt-6-luna",
      fetchFn: (url, init) => this.proxyController.fetch(url, init),
      allowSwarmEyes: () => this.bridge.settings.allowSwarmEyes,
      allowBlackwall: () => this.bridge.settings.allowBlackwall
    });
    this.piAgent = new PiGameAgent({
      runtimeDir: options.runtimeDir,
      bridge: this.bridge,
      decisionRouter: this.decisionRouter,
      openAiApiKey: options.openAiApiKey,
      openAiModelId: options.agentModel ?? "gpt-6.2-sol"
    });
    this.relicDsp = new RelicVoiceDsp(24000);
    this.voiceCloner = new LocalVoiceCloner({
      repoRoot,
      ...(options.voiceBackend !== undefined ? { backend: options.voiceBackend } : {}),
      onConvertedChunk: (samples24k, rawLevelHint) => {
        this.emitProcessedVoiceSamples(samples24k, rawLevelHint);
      }
    });
  }

  private emitProcessedVoiceSamples(samples24k: Float32Array, rawLevelHint = 0): void {
    const settings = this.bridge.settings;
    const shaped = this.relicDsp.processFloat32(samples24k, {
      enabled: settings.relicVoiceDsp !== false,
      animation: this.activeVoiceMood,
      glitchLevel: this.activeGlitchLevel,
      allowSwarmEyes: settings.allowSwarmEyes,
      allowBlackwall: settings.allowBlackwall
    });
    const pcmBuf = float32ToPcm16Buffer(shaped);
    const shapedLevel = computePcm16AudioLevel(pcmBuf);
    const audioLevel = Math.max(shapedLevel, Number((rawLevelHint * 0.85).toFixed(3)));
    this.audioBridge?.playPcmBase64(pcmBuf.toString("base64"));

    const hudAnim: AnimationState =
      (this.activeVoiceMood === "swarm_eyes" && settings.allowSwarmEyes) ||
      (this.activeVoiceMood === "blackwall_breach" && settings.allowBlackwall)
        ? this.activeVoiceMood
        : "speaking";

    void this.bridge.updateHud({
      animation: hudAnim,
      audioLevel,
      speaker: "capri"
    });

    if (this.speakingHoldTimer) clearTimeout(this.speakingHoldTimer);
    this.speakingHoldTimer = setTimeout(() => {
      this.activeVoiceMood = "speaking";
      this.activeGlitchLevel = 0;
      void this.bridge.updateHud({ animation: "idle", audioLevel: 0, speaker: "none" });
    }, 700);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    this.soulMarkdown = await readFile(this.options.soulPath, "utf8");
    await this.memoryStore.load();
    await this.piAgent.start();

    if (this.options.enableNativeAudio !== false || this.options.voiceBackend !== undefined) {
      await this.voiceCloner.init().catch(() => false);
    }

    const initial = await this.bridge.pollInputs();
    this.lastTextPromptNonce = initial.settings.textPromptNonce;
    this.lastConfiguredVoice = initial.settings.voice;
    this.lastEnabledState = initial.settings.enabled;
    await this.proxyController.configure(initial.settings.proxyMode, initial.settings.customProxyUrl);

    await this.bridge.updateHud(
      {
        animation: "idle",
        statusBadge: "CAPRI // ONLINE"
      },
      this.proxyController.summaryBadge
    );

    if (this.options.openAiApiKey && initial.settings.enabled) {
      await this.connectLiveSession();
    }

    if (this.options.enableNativeAudio) {
      this.audioBridge = new WinMmDuplexAudioBridge((base64Pcm) => {
        const settings = this.bridge.settings;
        if (!settings.enabled || settings.pickupMode === "text") return;
        if (settings.pickupMode === "ptt" && !settings.pttPressed) return;
        this.liveClient?.appendInputAudioBase64(base64Pcm);
      });
      this.audioBridge.start();
    }

    this.pollTimer = setInterval(() => {
      void this.tick();
    }, 120);
  }

  async tick(): Promise<void> {
    if (!this.running) return;
    if (this.activeTick) return this.activeTick;
    const run = this.runTickOnce().finally(() => {
      this.activeTick = undefined;
    });
    this.activeTick = run;
    return run;
  }

  private async runTickOnce(): Promise<void> {
    const polled = await this.bridge.pollInputs();
    const settings = polled.settings;

    // 1. Hot-switch system/custom/direct proxy or base GPT-Live voice when toggled in Cyberpunk 2077
    const proxyUpdate = await this.proxyController.configure(settings.proxyMode, settings.customProxyUrl);
    const voiceChanged = settings.voice !== this.lastConfiguredVoice;
    const enabledChanged = settings.enabled !== this.lastEnabledState;
    this.lastConfiguredVoice = settings.voice;
    this.lastEnabledState = settings.enabled;

    if (proxyUpdate.changed) {
      await this.bridge.updateHud({}, this.proxyController.summaryBadge);
    }
    if (voiceChanged) {
      this.voiceCloner.resetStream(settings.voice);
    }
    if ((proxyUpdate.changed || voiceChanged || enabledChanged) && this.options.openAiApiKey) {
      if (settings.enabled) {
        await this.connectLiveSession();
      } else {
        await this.liveClient?.close();
        this.liveClient = undefined;
      }
    }

    // 2. Sync PTT mute gate & instant barge-in flush
    if (settings.pickupMode === "ptt") {
      this.liveClient?.setInputMuted(!settings.pttPressed);
      if (settings.pttPressed) {
        this.voiceCloner.resetStream();
        this.relicDsp.reset();
        this.audioBridge?.flushPlayback();
      }
    } else if (settings.pickupMode === "vad") {
      this.liveClient?.setInputMuted(false);
    }

    // 3. Handle one-click memory wipe from 2077 settings page
    await this.memoryStore.clearIfNonceAdvanced(settings.clearMemoryNonce);

    // 4. Handle in-game Studio text prompt
    if (settings.textPromptNonce > this.lastTextPromptNonce && settings.textPrompt.trim()) {
      this.lastTextPromptNonce = settings.textPromptNonce;
      await this.handleUserUtterance(settings.textPrompt.trim(), null);
    }

    // 5. Handle proactive game events (combat, low HP, wanted stars)
    if (polled.newEvents.length > 0) {
      await this.handleGameEvents(polled.newEvents, settings.proactiveChatter);
    }
  }

  async handleUserUtterance(utterance: string, delegationId: string | null): Promise<string> {
    const telemetry = this.bridge.telemetry;
    const decision = await this.decisionRouter.evaluateTurn(utterance, telemetry);
    this.activeVoiceMood = decision.animation;
    this.activeGlitchLevel = decision.glitchLevel;

    await this.bridge.updateHud(
      {
        animation: decision.animation,
        glitchLevel: decision.glitchLevel,
        speaker: "player",
        captionSecondary: `宿主：${utterance.slice(0, 140)}`
      },
      this.proxyController.summaryBadge
    );

    if (decision.memoryCategory !== "none") {
      await this.memoryStore.record({
        category: decision.memoryCategory,
        summary: utterance,
        district: telemetry.district
      });
    }

    if (decision.route === "chat_only" && delegationId === null) {
      this.liveClient?.appendThinking(
        `宿主刚刚在脑内对你说：「${utterance}」。请严格以摩羯（Capri）的口吻开口回应。`,
        null
      );
      return "";
    }

    const outcomeFact =
      decision.route === "fast_action"
        ? await this.piAgent.executeDeterministicFastTrack(utterance)
        : await this.piAgent.executePlayerIntent(utterance);

    const isolatedFact = await this.decisionRouter.isolateWorldOutcome(
      outcomeFact,
      "摩羯顺着共用的神经回路完成了系统改写。"
    );

    if (this.liveClient?.isReady) {
      this.liveClient.appendCommentary(isolatedFact, delegationId);
    } else {
      const replyAnimation =
        decision.animation === "blackwall_breach" && this.bridge.settings.allowBlackwall
          ? "blackwall_breach"
          : "playful";
      await this.bridge.updateHud({
        animation: replyAnimation,
        speaker: "capri",
        captionPrimary: isolatedFact
      });
    }

    return isolatedFact;
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    if (this.activeTick) {
      await this.activeTick.catch(() => undefined);
    }
    if (this.speakingHoldTimer) {
      clearTimeout(this.speakingHoldTimer);
      this.speakingHoldTimer = undefined;
    }
    this.voiceCloner.resetStream();
    this.relicDsp.reset();
    this.audioBridge?.stop();
    await this.liveClient?.close();
    this.piAgent.dispose();
    await this.bridge.close();
    await this.proxyController.close();
  }

  private async connectLiveSession(): Promise<void> {
    if (!this.options.openAiApiKey) return;
    const memoryBlock = await this.memoryStore.formatPromptBlock("夜之城 偏好 武器 约定", 6);
    const instructions = [this.soulMarkdown.trim(), memoryBlock].filter(Boolean).join("\n\n");

    const nextClient = new GptLiveSessionClient({
      apiKey: this.options.openAiApiKey,
      wsUrl: this.options.openAiLiveWsUrl,
      model: this.options.liveModel ?? "gpt-live-1.1",
      voice: this.bridge.settings.voice,
      instructions,
      proxyController: this.proxyController,
      callbacks: {
        onStarted: () => {
          void this.bridge.updateHud(
            { statusBadge: "CAPRI // LIVE SYNC" },
            this.proxyController.summaryBadge
          );
        },
        onInputTranscriptDelta: (_delta, accumulated) => {
          this.voiceCloner.resetStream();
          this.relicDsp.reset();
          this.audioBridge?.flushPlayback();
          void this.bridge.updateHud({
            animation: "listening",
            speaker: "player",
            captionSecondary: accumulated.slice(-180)
          });
        },
        onOutputTranscriptDelta: (_delta, accumulated) => {
          void this.bridge.updateHud({
            animation: "speaking",
            speaker: "capri",
            captionPrimary: accumulated.slice(-220)
          });
        },
        onAudioOutputDelta: (base64Pcm, audioLevel) => {
          const settings = this.bridge.settings;
          this.voiceCloner.pushStreamingPcmBase64(
            base64Pcm,
            settings.voiceCloneProfile ?? "capri_zh",
            settings.voice ?? "coral",
            audioLevel
          );
        },
        onClientDelegation: async (delegationId, latestUserTranscript) => {
          await this.handleUserUtterance(latestUserTranscript || "查看宿主当前状态", delegationId);
        },
        onError: (message) => {
          void this.bridge.updateHud({
            statusBadge: "RELIC LINK GLITCH",
            captionSecondary: message.slice(0, 120)
          });
        }
      }
    });

    const previous = this.liveClient;
    this.liveClient = nextClient;
    await previous?.close();
    await nextClient.connect();
  }

  private async handleGameEvents(events: readonly GameEvent[], chatterLevel: ChatterLevel): Promise<void> {
    const latest = events[events.length - 1];
    if (!latest) return;

    const summary = formatGameEventFact(latest);
    this.liveClient?.appendThinking(summary, null);

    const cooldown = CHATTER_COOLDOWN_MS[chatterLevel];
    const now = Date.now();
    if (now - this.lastChatterAtMs < cooldown) return;
    this.lastChatterAtMs = now;

    if (latest.kind === "low_health") {
      const mood: AnimationState = this.bridge.settings.allowSwarmEyes ? "swarm_eyes" : "combat_high";
      this.activeVoiceMood = mood;
      this.activeGlitchLevel = 2.4;
      await this.bridge.updateHud({
        animation: mood,
        glitchLevel: 2.4
      });
      this.liveClient?.appendCommentary("宿主生命体征濒危，芯片神经回路剧烈震荡。", null);
      return;
    }

    if (latest.kind === "combat_enter" || latest.kind === "wanted_change") {
      this.activeVoiceMood = "combat_high";
      this.activeGlitchLevel = 1.3;
      await this.bridge.updateHud({ animation: "combat_high", glitchLevel: 1.3 });
      this.liveClient?.appendCommentary(summary, null);
    }
  }
}

function formatGameEventFact(event: GameEvent): string {
  if (event.kind === "combat_enter") return "宿主刚刚拔枪进入了夜之城交火战斗。";
  if (event.kind === "combat_exit") return "战斗结束了，周围暂时安静下来。";
  if (event.kind === "low_health") return "宿主重伤濒死，生物监测仪正在疯狂报警。";
  if (event.kind === "wanted_change") return `NCPD 通缉热度变化：${event.detail}。`;
  if (event.kind === "vehicle_enter") return `宿主坐进了载具：${event.detail}。`;
  return `宿主状态变化：${event.detail}。`;
}
