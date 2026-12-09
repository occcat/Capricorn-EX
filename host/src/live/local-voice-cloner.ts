import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { VoiceCloneProfile } from "../schema/contracts.js";
import { CAPRI_SPEAKER_EMBEDDINGS } from "./capri-embeddings.js";
import {
  computeOpenVoiceSpectrogram,
  decodeWavToMonoFloat32,
  encodeMonoFloat32ToWav,
  float32ToPcm16Buffer,
  pcm16BufferToFloat32,
  resampleLinear
} from "./stft.js";

const HOP_SAMPLES_24K = 7680; // 320ms streaming hop @ 24kHz
const LOOKBACK_SAMPLES_24K = 2400; // 100ms lookback context (discarded warmup)
const CROSSFADE_SAMPLES_24K = 480; // 20ms raised-cosine crossfade
const HISTORY_SAMPLES_24K = LOOKBACK_SAMPLES_24K + CROSSFADE_SAMPLES_24K; // 2880 (120ms)

export interface OnnxVoiceBackend {
  readonly provider: string;
  extractEmbedding(timeFirstSpec: Float32Array, frames: number): Promise<Float32Array>;
  convertSpectrogram(
    freqFirstSpec: Float32Array,
    frames: number,
    srcTone: Float32Array,
    destTone: Float32Array,
    tau: number
  ): Promise<Float32Array>;
}

export interface LocalVoiceClonerOptions {
  readonly repoRoot?: string;
  readonly modelDir?: string;
  readonly voicesDir?: string;
  readonly tau?: number;
  readonly flushDelayMs?: number;
  readonly backend?: OnnxVoiceBackend;
  readonly onConvertedChunk?: (samples24k: Float32Array, rawLevelHint: number) => void;
}

export interface EnrolledVoicePayload {
  readonly version: number;
  readonly sourceFile: string;
  readonly durationSec: number;
  readonly updatedAt: string;
  readonly embedding: number[];
}

export interface LocalVoiceStatus {
  readonly ready: boolean;
  readonly provider: string;
  readonly modelDir: string;
  readonly voicesDir: string;
  readonly builtinProfiles: readonly string[];
  readonly customWavPresent: boolean;
  readonly customEmbeddingLoaded: boolean;
  readonly error?: string;
}

interface OrtTensorLike {
  readonly data: Float32Array;
}

interface OrtSessionLike {
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>;
}

interface OrtModuleLike {
  readonly Tensor: new (
    type: "float32" | "int64",
    data: Float32Array | BigInt64Array,
    dims: readonly number[]
  ) => OrtTensorLike;
  readonly InferenceSession: {
    create(
      modelPath: string,
      options: { executionProviders: readonly string[]; logSeverityLevel?: number }
    ): Promise<OrtSessionLike>;
  };
}

function concatFloat32(a: Float32Array, b: Float32Array): Float32Array {
  if (a.length === 0) return Float32Array.from(b);
  if (b.length === 0) return Float32Array.from(a);
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

export class LocalVoiceCloner {
  readonly repoRoot: string;
  readonly modelDir: string;
  readonly voicesDir: string;
  readonly tau: number;
  private readonly flushDelayMs: number;
  private readonly onConvertedChunk:
    | ((samples24k: Float32Array, rawLevelHint: number) => void)
    | undefined;

  private backend: OnnxVoiceBackend | undefined;
  private ready = false;
  private initError: string | undefined;

  private srcTone: Float32Array | null = null;
  private srcObservedSamples = 0;
  private lastBaseVoice = "";

  private customEmbedding: Float32Array | null = null;
  private customWavMtimeMs = 0;
  private customSeMtimeMs = 0;

  private pendingInput24k: Float32Array = new Float32Array(0);
  private rawHistory24k: Float32Array = new Float32Array(0);
  private prevConvertedTail24k: Float32Array | null = null;
  private lastRawLevelHint = 0;
  private processingChain: Promise<void> = Promise.resolve();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private generationEpoch = 0;

  constructor(options: LocalVoiceClonerOptions = {}) {
    this.repoRoot = options.repoRoot ?? path.resolve(import.meta.dirname, "../../..");
    this.modelDir = options.modelDir ?? path.join(this.repoRoot, "models", "openvoice-v2");
    this.voicesDir = options.voicesDir ?? path.join(this.repoRoot, "voices");
    this.tau = options.tau ?? 0.3;
    this.flushDelayMs = options.flushDelayMs ?? 135;
    this.onConvertedChunk = options.onConvertedChunk;
    if (options.backend) {
      this.backend = options.backend;
      this.ready = true;
    }
  }

  get activeProvider(): string {
    return this.backend?.provider ?? "uninitialized";
  }

  get toneExtractPath(): string {
    return path.join(this.modelDir, "tone_extract.onnx");
  }

  get toneColorPath(): string {
    return path.join(this.modelDir, "tone_color.onnx");
  }

  get customWavPath(): string {
    return path.join(this.voicesDir, "capri-reference.wav");
  }

  get customSeJsonPath(): string {
    return path.join(this.voicesDir, "capri-custom.se.json");
  }

  hasModelFiles(): boolean {
    return Boolean(this.backend) || (existsSync(this.toneExtractPath) && existsSync(this.toneColorPath));
  }

  async init(): Promise<boolean> {
    if (this.ready && this.backend) {
      await this.reloadCustomEmbeddingIfNeeded();
      return true;
    }
    await mkdir(this.voicesDir, { recursive: true }).catch(() => undefined);

    if (!existsSync(this.toneExtractPath) || !existsSync(this.toneColorPath)) {
      this.initError = `Missing OpenVoice V2 ONNX models in ${this.modelDir}`;
      return false;
    }

    let ort: OrtModuleLike;
    try {
      const req = createRequire(path.join(this.repoRoot, "host", "package.json"));
      ort = req("onnxruntime-node") as OrtModuleLike;
    } catch (err: unknown) {
      this.initError = `onnxruntime-node unavailable: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    }

    const candidates = process.platform === "win32" ? (["dml", "cpu"] as const) : (["cpu"] as const);
    for (const ep of candidates) {
      try {
        const opts = { executionProviders: [ep], logSeverityLevel: 3 };
        const extractSession = await ort.InferenceSession.create(this.toneExtractPath, opts);
        const colorSession = await ort.InferenceSession.create(this.toneColorPath, opts);
        this.backend = {
          provider: ep,
          extractEmbedding: async (timeFirstSpec, frames) => {
            const inputTensor = new ort.Tensor("float32", timeFirstSpec, [1, frames, 513]);
            const out = await extractSession.run({ input: inputTensor });
            const emb = out.tone_embedding;
            if (!emb) throw new Error("Missing tone_embedding output");
            return Float32Array.from(emb.data);
          },
          convertSpectrogram: async (freqFirstSpec, frames, srcTone, destTone, tau) => {
            const out = await colorSession.run({
              audio: new ort.Tensor("float32", freqFirstSpec, [1, 513, frames]),
              audio_length: new ort.Tensor("int64", new BigInt64Array([BigInt(frames)]), [1]),
              src_tone: new ort.Tensor("float32", srcTone, [1, 256, 1]),
              dest_tone: new ort.Tensor("float32", destTone, [1, 256, 1]),
              tau: new ort.Tensor("float32", new Float32Array([tau]), [1])
            });
            const wav = out.converted_audio;
            if (!wav) throw new Error("Missing converted_audio output");
            return Float32Array.from(wav.data);
          }
        };
        this.ready = true;
        this.initError = undefined;
        await this.reloadCustomEmbeddingIfNeeded();
        return true;
      } catch (err: unknown) {
        this.initError = err instanceof Error ? err.message : String(err);
      }
    }

    this.ready = false;
    return false;
  }

  async getStatus(): Promise<LocalVoiceStatus> {
    const initialized = await this.init();
    return {
      ready: initialized,
      provider: this.activeProvider,
      modelDir: this.modelDir,
      voicesDir: this.voicesDir,
      builtinProfiles: Object.keys(CAPRI_SPEAKER_EMBEDDINGS),
      customWavPresent: existsSync(this.customWavPath),
      customEmbeddingLoaded: Boolean(this.customEmbedding),
      ...(this.initError !== undefined ? { error: this.initError } : {})
    };
  }

  resetStream(nextBaseVoice?: string): void {
    this.generationEpoch += 1;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    this.pendingInput24k = new Float32Array(0);
    this.rawHistory24k = new Float32Array(0);
    this.prevConvertedTail24k = null;
    this.lastRawLevelHint = 0;
    if (nextBaseVoice && nextBaseVoice !== this.lastBaseVoice) {
      this.lastBaseVoice = nextBaseVoice;
      this.srcTone = null;
      this.srcObservedSamples = 0;
    }
  }

  async extractEmbeddingFrom22kFloat(pcm22k: Float32Array): Promise<Float32Array> {
    if (!this.ready || !this.backend) {
      const ok = await this.init();
      if (!ok || !this.backend) {
        throw new Error(this.initError ?? "Voice cloner not initialized");
      }
    }
    const spec = computeOpenVoiceSpectrogram(pcm22k);
    return this.backend.extractEmbedding(spec.timeFirst, spec.frames);
  }

  async enrollReferenceAudioFile(audioFilePath: string): Promise<EnrolledVoicePayload> {
    const resolved = path.resolve(audioFilePath);
    if (!existsSync(resolved)) {
      throw new Error(`Audio file not found: ${resolved}`);
    }
    await mkdir(this.voicesDir, { recursive: true });

    let samples22k: Float32Array;
    let samples24k: Float32Array;
    const ext = path.extname(resolved).toLowerCase();
    if (ext === ".wav") {
      const raw = await readFile(resolved);
      const decoded = decodeWavToMonoFloat32(raw);
      samples22k = resampleLinear(decoded.samples, decoded.sampleRate, 22050);
      samples24k = resampleLinear(decoded.samples, decoded.sampleRate, 24000);
    } else {
      const tmpPcm = path.join(this.voicesDir, ".enroll_tmp.pcm24k");
      const py = spawnSync(
        "python",
        [
          "-c",
          `import miniaudio, numpy as np; d = miniaudio.decode_file(r'''${resolved}''', output_format=miniaudio.SampleFormat.SIGNED16, nchannels=1, sample_rate=24000); np.frombuffer(d.samples, dtype=np.int16).tofile(r'''${tmpPcm}''')`
        ],
        { encoding: "utf8" }
      );
      if (py.status !== 0 || !existsSync(tmpPcm)) {
        throw new Error(
          "Non-WAV format requires WAV input or Python miniaudio: " + (py.stderr || "decode failed")
        );
      }
      const pcmBuf = await readFile(tmpPcm);
      await writeFile(tmpPcm, Buffer.alloc(0)).catch(() => undefined);
      samples24k = pcm16BufferToFloat32(pcmBuf);
      samples22k = resampleLinear(samples24k, 24000, 22050);
    }

    if (samples22k.length < 22050) {
      throw new Error("Reference voice sample must be at least 1.0 second long (10-30s recommended).");
    }

    const emb = await this.extractEmbeddingFrom22kFloat(samples22k);
    const wavOut = encodeMonoFloat32ToWav(samples24k, 24000);
    if (path.resolve(this.customWavPath) !== resolved) {
      await writeFile(this.customWavPath, wavOut);
    }
    const payload: EnrolledVoicePayload = {
      version: 1,
      sourceFile: path.basename(resolved),
      durationSec: Number((samples24k.length / 24000).toFixed(2)),
      updatedAt: new Date().toISOString(),
      embedding: Array.from(emb).map((v) => Number(v.toFixed(6)))
    };
    await writeFile(this.customSeJsonPath, JSON.stringify(payload, null, 2), "utf8");
    this.customEmbedding = emb;
    const stSe = await stat(this.customSeJsonPath);
    this.customSeMtimeMs = stSe.mtimeMs;
    if (existsSync(this.customWavPath)) {
      this.customWavMtimeMs = (await stat(this.customWavPath)).mtimeMs;
    }
    return payload;
  }

  private async reloadCustomEmbeddingIfNeeded(): Promise<void> {
    try {
      if (existsSync(this.customSeJsonPath)) {
        const st = await stat(this.customSeJsonPath);
        if (st.mtimeMs > this.customSeMtimeMs) {
          const parsed = JSON.parse(await readFile(this.customSeJsonPath, "utf8")) as {
            embedding?: unknown;
          };
          if (Array.isArray(parsed.embedding) && parsed.embedding.length === 256) {
            this.customEmbedding = new Float32Array(parsed.embedding.map((x) => Number(x)));
            this.customSeMtimeMs = st.mtimeMs;
          }
        }
      }
      if (existsSync(this.customWavPath)) {
        const stWav = await stat(this.customWavPath);
        if (stWav.mtimeMs > this.customWavMtimeMs && stWav.mtimeMs > this.customSeMtimeMs) {
          this.customWavMtimeMs = stWav.mtimeMs;
          await this.enrollReferenceAudioFile(this.customWavPath);
        }
      }
    } catch {
      // Preserve last valid customEmbedding if file is mid-write
    }
  }

  async resolveTargetEmbedding(profile: VoiceCloneProfile): Promise<Float32Array | null> {
    if (profile === "off") return null;
    if (profile === "custom") {
      await this.reloadCustomEmbeddingIfNeeded();
      return this.customEmbedding ?? CAPRI_SPEAKER_EMBEDDINGS.capri_zh;
    }
    return CAPRI_SPEAKER_EMBEDDINGS[profile] ?? CAPRI_SPEAKER_EMBEDDINGS.capri_zh;
  }

  async convertBuffer24k(
    samples24k: Float32Array,
    profile: VoiceCloneProfile = "capri_zh",
    explicitSrcTone: Float32Array | null = null
  ): Promise<Float32Array> {
    if (profile === "off" || samples24k.length === 0) {
      return Float32Array.from(samples24k);
    }
    const ok = await this.init();
    if (!ok || !this.backend) {
      return Float32Array.from(samples24k);
    }
    const destTone = await this.resolveTargetEmbedding(profile);
    if (!destTone) return Float32Array.from(samples24k);

    const samples22k = resampleLinear(samples24k, 24000, 22050);
    const spec = computeOpenVoiceSpectrogram(samples22k);

    let srcEmb = explicitSrcTone ?? this.srcTone;
    if (!srcEmb || (this.srcObservedSamples < 24000 * 2.5 && computeRms(samples24k) > 0.012)) {
      const freshSrc = await this.extractEmbeddingFrom22kFloat(samples22k);
      if (!srcEmb) {
        srcEmb = freshSrc;
      } else {
        const blended = new Float32Array(256);
        for (let i = 0; i < 256; i += 1) {
          blended[i] = (srcEmb[i] ?? 0) * 0.72 + (freshSrc[i] ?? 0) * 0.28;
        }
        srcEmb = blended;
      }
      if (!explicitSrcTone) {
        this.srcTone = srcEmb;
        this.srcObservedSamples += samples24k.length;
      }
    }

    const converted22k = await this.backend.convertSpectrogram(
      spec.freqFirst,
      spec.frames,
      srcEmb,
      destTone,
      this.tau
    );
    const resampled = resampleLinear(converted22k, 22050, 24000);
    if (resampled.length === samples24k.length) return resampled;
    const exact = new Float32Array(samples24k.length);
    exact.set(resampled.subarray(0, Math.min(resampled.length, exact.length)));
    return exact;
  }

  pushStreamingPcmBase64(
    base64Pcm: string,
    profile: VoiceCloneProfile = "capri_zh",
    baseVoice = "coral",
    rawLevelHint = 0
  ): void {
    if (baseVoice !== this.lastBaseVoice) {
      this.lastBaseVoice = baseVoice;
      this.srcTone = null;
      this.srcObservedSamples = 0;
    }

    const chunkFloat = pcm16BufferToFloat32(Buffer.from(base64Pcm, "base64"));
    if (chunkFloat.length === 0) return;
    this.lastRawLevelHint = Math.max(this.lastRawLevelHint * 0.6, rawLevelHint);

    if (profile === "off" || (!this.ready && !this.hasModelFiles())) {
      this.onConvertedChunk?.(chunkFloat, rawLevelHint);
      return;
    }

    const epoch = this.generationEpoch;
    this.pendingInput24k = concatFloat32(this.pendingInput24k, chunkFloat);

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    this.flushTimer = setTimeout(() => {
      this.scheduleFlush(epoch, profile);
    }, this.flushDelayMs);

    if (this.pendingInput24k.length >= HOP_SAMPLES_24K) {
      this.scheduleAvailableHops(epoch, profile);
    }
  }

  private scheduleAvailableHops(epoch: number, profile: VoiceCloneProfile): void {
    this.processingChain = this.processingChain
      .then(async () => {
        while (this.generationEpoch === epoch && this.pendingInput24k.length >= HOP_SAMPLES_24K) {
          const hop = this.pendingInput24k.slice(0, HOP_SAMPLES_24K);
          this.pendingInput24k = this.pendingInput24k.slice(HOP_SAMPLES_24K);
          const emitted = await this.processOneHop(hop, profile, false);
          if (this.generationEpoch === epoch && emitted.length > 0) {
            this.onConvertedChunk?.(emitted, this.lastRawLevelHint);
          }
        }
      })
      .catch(() => undefined);
  }

  private scheduleFlush(epoch: number, profile: VoiceCloneProfile): void {
    this.processingChain = this.processingChain
      .then(async () => {
        if (this.generationEpoch !== epoch) return;
        const remainder = this.pendingInput24k;
        this.pendingInput24k = new Float32Array(0);
        if (remainder.length > 0) {
          const emitted = await this.processOneHop(remainder, profile, true);
          if (this.generationEpoch === epoch && emitted.length > 0) {
            this.onConvertedChunk?.(emitted, this.lastRawLevelHint);
          }
        } else if (this.prevConvertedTail24k && this.prevConvertedTail24k.length > 0) {
          const tail = this.prevConvertedTail24k;
          this.prevConvertedTail24k = null;
          this.rawHistory24k = new Float32Array(0);
          if (this.generationEpoch === epoch) {
            this.onConvertedChunk?.(tail, this.lastRawLevelHint);
          }
        }
      })
      .catch(() => undefined);
  }

  private async processOneHop(
    hop24k: Float32Array,
    profile: VoiceCloneProfile,
    isFinalFlush: boolean
  ): Promise<Float32Array> {
    if (!this.prevConvertedTail24k || this.rawHistory24k.length < HISTORY_SAMPLES_24K) {
      const conv = await this.convertBuffer24k(hop24k, profile);
      if (isFinalFlush || conv.length <= CROSSFADE_SAMPLES_24K * 2) {
        this.prevConvertedTail24k = null;
        this.rawHistory24k = new Float32Array(0);
        return conv;
      }
      this.prevConvertedTail24k = conv.slice(conv.length - CROSSFADE_SAMPLES_24K);
      this.rawHistory24k =
        hop24k.length >= HISTORY_SAMPLES_24K
          ? hop24k.slice(hop24k.length - HISTORY_SAMPLES_24K)
          : Float32Array.from(hop24k);
      return conv.slice(0, conv.length - CROSSFADE_SAMPLES_24K);
    }

    const windowInput = concatFloat32(this.rawHistory24k, hop24k);
    const convWindow = await this.convertBuffer24k(windowInput, profile);

    const crossfaded = new Float32Array(CROSSFADE_SAMPLES_24K);
    for (let i = 0; i < CROSSFADE_SAMPLES_24K; i += 1) {
      const fadeOut = 0.5 * (1 + Math.cos((Math.PI * i) / CROSSFADE_SAMPLES_24K));
      const fadeIn = 1 - fadeOut;
      crossfaded[i] =
        (this.prevConvertedTail24k[i] ?? 0) * fadeOut +
        (convWindow[LOOKBACK_SAMPLES_24K + i] ?? 0) * fadeIn;
    }

    const newZone = convWindow.subarray(HISTORY_SAMPLES_24K);
    if (isFinalFlush || newZone.length <= CROSSFADE_SAMPLES_24K) {
      this.prevConvertedTail24k = null;
      this.rawHistory24k = new Float32Array(0);
      return concatFloat32(crossfaded, newZone);
    }

    this.prevConvertedTail24k = newZone.slice(newZone.length - CROSSFADE_SAMPLES_24K);
    this.rawHistory24k = windowInput.slice(windowInput.length - HISTORY_SAMPLES_24K);
    return concatFloat32(crossfaded, newZone.subarray(0, newZone.length - CROSSFADE_SAMPLES_24K));
  }
}

export { float32ToPcm16Buffer, pcm16BufferToFloat32 };
