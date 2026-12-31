import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CAPRI_SPEAKER_EMBEDDINGS } from "../src/live/capri-embeddings.js";
import {
  LocalVoiceCloner,
  float32ToPcm16Buffer,
  type OnnxVoiceBackend
} from "../src/live/local-voice-cloner.js";
import { RelicVoiceDsp } from "../src/live/relic-dsp.js";
import {
  computeOpenVoiceSpectrogram,
  decodeWavToMonoFloat32,
  encodeMonoFloat32ToWav,
  resampleLinear
} from "../src/live/stft.js";

function makeSineWave(sampleRate: number, durationSec: number, freqHz: number, amp = 0.35): Float32Array {
  const count = Math.round(sampleRate * durationSec);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
  }
  return out;
}

function createDeterministicMockBackend(): {
  backend: OnnxVoiceBackend;
  calls: { extract: number; convert: number; lastDestFirstVal: number };
} {
  const calls = { extract: 0, convert: 0, lastDestFirstVal: 0 };
  const backend: OnnxVoiceBackend = {
    provider: "dml-mock",
    extractEmbedding: async (timeFirstSpec, frames) => {
      calls.extract += 1;
      const emb = new Float32Array(256);
      let energy = 0;
      for (let i = 0; i < Math.min(513, timeFirstSpec.length); i += 1) {
        energy += timeFirstSpec[i] ?? 0;
      }
      for (let k = 0; k < 256; k += 1) {
        emb[k] = Number(((energy / Math.max(1, frames)) * ((k % 7) - 3) * 0.01 + 0.123).toFixed(6));
      }
      return emb;
    },
    convertSpectrogram: async (_freqFirstSpec, frames, _srcTone, destTone, _tau) => {
      calls.convert += 1;
      calls.lastDestFirstVal = destTone[0] ?? 0;
      // OpenVoice V2 decoder outputs 256 samples per spectrogram frame at 22050 Hz
      const outLen = frames * 256;
      const wav = new Float32Array(outLen);
      for (let i = 0; i < outLen; i += 1) {
        wav[i] = Math.sin((2 * Math.PI * 330 * i) / 22050) * 0.28;
      }
      return wav;
    }
  };
  return { backend, calls };
}

describe("Local Capri Voice Cloning (OpenVoice V2 ONNX) & 9-State Relic/Blackwall DSP", () => {
  it("computes accurate 1024-bin STFT spectrograms, resamples cleanly, and round-trips RIFF/WAVE PCM16", () => {
    expect(CAPRI_SPEAKER_EMBEDDINGS.capri_zh).toHaveLength(256);
    expect(CAPRI_SPEAKER_EMBEDDINGS.capri_jp).toHaveLength(256);
    expect(CAPRI_SPEAKER_EMBEDDINGS.capri_en).toHaveLength(256);

    const tone24k = makeSineWave(24000, 0.5, 440, 0.4);
    const wavBuf = encodeMonoFloat32ToWav(tone24k, 24000);
    const decoded = decodeWavToMonoFloat32(wavBuf);
    expect(decoded.sampleRate).toBe(24000);
    expect(decoded.samples.length).toBe(tone24k.length);

    const tone22k = resampleLinear(decoded.samples, 24000, 22050);
    expect(tone22k.length).toBe(11025);

    const spec = computeOpenVoiceSpectrogram(tone22k);
    expect(spec.frames).toBeGreaterThan(40);
    expect(spec.timeFirst.length).toBe(spec.frames * 513);
    expect(spec.freqFirst.length).toBe(513 * spec.frames);

    // 440Hz @ 22050Hz with N_FFT=1024 peaks around bin round(440 * 1024 / 22050) = bin 20
    const midFrame = Math.floor(spec.frames / 2);
    let peakBin = 0;
    let peakMag = -1;
    for (let k = 0; k < 513; k += 1) {
      const mag = spec.timeFirst[midFrame * 513 + k] ?? 0;
      if (mag > peakMag) {
        peakMag = mag;
        peakBin = k;
      }
    }
    expect(peakBin).toBeGreaterThanOrEqual(19);
    expect(peakBin).toBeLessThanOrEqual(21);
  });

  it("shapes 24kHz voice audio across Relic bone-conduction, Ep.4 swarm_eyes gestalt chorus, and blackwall_breach", () => {
    const dsp = new RelicVoiceDsp(24000);
    const speechLike = makeSineWave(24000, 0.6, 520, 0.45);
    const lowBoom = makeSineWave(24000, 0.6, 55, 0.45);

    // 135Hz High-Pass attenuates 55Hz chest boom relative to 520Hz voice band
    const shapedBoom = dsp.processFloat32(lowBoom, { enabled: true, animation: "speaking" });
    dsp.reset();
    const shapedVoice = dsp.processFloat32(speechLike, { enabled: true, animation: "speaking" });

    const rms = (arr: Float32Array): number => {
      let s = 0;
      for (let i = 2000; i < arr.length; i += 1) s += (arr[i] ?? 0) * (arr[i] ?? 0);
      return Math.sqrt(s / (arr.length - 2000));
    };
    expect(rms(shapedVoice)).toBeGreaterThan(rms(shapedBoom) * 2.2);

    // Swarm Eyes & Blackwall Breach produce distinct, soft-limited non-NaN waveforms
    dsp.reset();
    const swarmOut = dsp.processFloat32(speechLike, {
      enabled: true,
      animation: "swarm_eyes",
      glitchLevel: 2.4,
      allowSwarmEyes: true
    });
    dsp.reset();
    const bwOut = dsp.processFloat32(speechLike, {
      enabled: true,
      animation: "blackwall_breach",
      glitchLevel: 2.2,
      allowBlackwall: true
    });

    let swarmDiff = 0;
    let bwDiff = 0;
    for (let i = 2000; i < speechLike.length; i += 1) {
      expect(Number.isFinite(swarmOut[i])).toBe(true);
      expect(Math.abs(swarmOut[i] ?? 0)).toBeLessThanOrEqual(0.95);
      expect(Math.abs(bwOut[i] ?? 0)).toBeLessThanOrEqual(0.95);
      swarmDiff += Math.abs((swarmOut[i] ?? 0) - (shapedVoice[i] ?? 0));
      bwDiff += Math.abs((bwOut[i] ?? 0) - (shapedVoice[i] ?? 0));
    }
    expect(swarmDiff).toBeGreaterThan(10);
    expect(bwDiff).toBeGreaterThan(10);
  });

  it("enrolls custom reference WAVs, maintains sample-exact overlap-add streaming, and drops 100% of audio on PTT barge-in", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "capri-voice-test-"));
    const voicesDir = path.join(tmpRoot, "voices");
    const { backend, calls } = createDeterministicMockBackend();

    try {
      const emittedChunks: Float32Array[] = [];
      const cloner = new LocalVoiceCloner({
        repoRoot: tmpRoot,
        voicesDir,
        flushDelayMs: 45,
        backend,
        onConvertedChunk: (samples) => {
          emittedChunks.push(samples);
        }
      });

      // 1. Enroll custom Capri reference WAV
      const refSamples = makeSineWave(24000, 1.5, 380, 0.3);
      const customSrcPath = path.join(tmpRoot, "edgerunners2-capri-clip.wav");
      const { writeFile } = await import("node:fs/promises");
      await writeFile(customSrcPath, encodeMonoFloat32ToWav(refSamples, 24000));

      const enrolled = await cloner.enrollReferenceAudioFile(customSrcPath);
      expect(enrolled.durationSec).toBeCloseTo(1.5, 1);
      expect(enrolled.embedding).toHaveLength(256);
      const savedJson = JSON.parse(await readFile(cloner.customSeJsonPath, "utf8")) as {
        embedding: number[];
      };
      expect(savedJson.embedding).toHaveLength(256);

      // 2. Stream 1.2s (28,800 samples) in 80ms (1,920 samples) PCM16 chunks and verify sample-exact OLA
      const fullInput = makeSineWave(24000, 1.2, 260, 0.35);
      const pcmBuf = float32ToPcm16Buffer(fullInput);
      const stepBytes = 1920 * 2;
      for (let off = 0; off < pcmBuf.length; off += stepBytes) {
        const slice = pcmBuf.subarray(off, Math.min(pcmBuf.length, off + stepBytes));
        cloner.pushStreamingPcmBase64(slice.toString("base64"), "custom", "coral", 0.5);
        await new Promise((r) => setTimeout(r, 5));
      }
      // The flush timer schedules work behind pending asynchronous conversions.
      // A timer firing alone does not mean the trailing samples were delivered.
      await vi.waitFor(() => {
        expect(emittedChunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(fullInput.length);
      }, { timeout: 5000 });
      expect(calls.convert).toBeGreaterThanOrEqual(3);
      expect(calls.lastDestFirstVal).toBeCloseTo(enrolled.embedding[0] ?? 0, 5);

      // 3. PTT Barge-in reset drops pending audio immediately with zero leaked samples
      let leaked = 0;
      const bargeCloner = new LocalVoiceCloner({
        repoRoot: tmpRoot,
        voicesDir,
        flushDelayMs: 40,
        backend,
        onConvertedChunk: (s) => {
          leaked += s.length;
        }
      });
      bargeCloner.pushStreamingPcmBase64(pcmBuf.subarray(0, 4000).toString("base64"), "capri_zh", "coral", 0.4);
      bargeCloner.resetStream();
      await new Promise((r) => setTimeout(r, 100));
      expect(leaked).toBe(0);
      expect(emittedChunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(fullInput.length);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
