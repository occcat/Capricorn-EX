const N_FFT = 1024;
const HOP = 256;
const PAD = 384;
const FREQ_BINS = 513;

const HANN_WINDOW = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT; i += 1) {
  HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N_FFT));
}

const BIT_REV = new Int32Array(N_FFT);
for (let i = 0; i < N_FFT; i += 1) {
  let x = i;
  let y = 0;
  for (let b = 0; b < 10; b += 1) {
    y = (y << 1) | (x & 1);
    x >>= 1;
  }
  BIT_REV[i] = y;
}

export interface OpenVoiceSpectrogram {
  readonly frames: number;
  readonly timeFirst: Float32Array;
  readonly freqFirst: Float32Array;
}

export function fft1024InPlace(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < N_FFT; i += 1) {
    const j = BIT_REV[i] ?? 0;
    if (j > i) {
      const tr = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tr;
      const ti = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= N_FFT; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < N_FFT; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j += 1) {
        const idxA = i + j;
        const idxB = idxA + half;
        const uRe = re[idxA] ?? 0;
        const uIm = im[idxA] ?? 0;
        const bRe = re[idxB] ?? 0;
        const bIm = im[idxB] ?? 0;
        const vRe = bRe * wRe - bIm * wIm;
        const vIm = bRe * wIm + bIm * wRe;
        re[idxA] = uRe + vRe;
        im[idxA] = uIm + vIm;
        re[idxB] = uRe - vRe;
        im[idxB] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
}

export function computeOpenVoiceSpectrogram(pcm22k: Float32Array): OpenVoiceSpectrogram {
  if (pcm22k.length < 16) {
    return {
      frames: 1,
      timeFirst: new Float32Array(FREQ_BINS).fill(1e-3),
      freqFirst: new Float32Array(FREQ_BINS).fill(1e-3)
    };
  }

  const paddedLen = pcm22k.length + PAD * 2;
  const padded = new Float32Array(paddedLen);
  const lastIdx = pcm22k.length - 1;
  for (let i = 0; i < PAD; i += 1) {
    const idx = Math.max(0, Math.min(lastIdx, PAD - i));
    padded[i] = pcm22k[idx] ?? 0;
  }
  padded.set(pcm22k, PAD);
  for (let i = 0; i < PAD; i += 1) {
    const idx = Math.max(0, Math.min(lastIdx, pcm22k.length - 2 - i));
    padded[PAD + pcm22k.length + i] = pcm22k[idx] ?? 0;
  }

  const frames = Math.max(1, Math.floor((paddedLen - N_FFT) / HOP) + 1);
  const timeFirst = new Float32Array(frames * FREQ_BINS);
  const freqFirst = new Float32Array(FREQ_BINS * frames);
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);

  for (let f = 0; f < frames; f += 1) {
    const offset = f * HOP;
    for (let n = 0; n < N_FFT; n += 1) {
      re[n] = (padded[offset + n] ?? 0) * (HANN_WINDOW[n] ?? 0);
      im[n] = 0;
    }
    fft1024InPlace(re, im);
    for (let k = 0; k < FREQ_BINS; k += 1) {
      const rk = re[k] ?? 0;
      const ik = im[k] ?? 0;
      const mag = Math.sqrt(rk * rk + ik * ik + 1e-6);
      timeFirst[f * FREQ_BINS + k] = mag;
      freqFirst[k * frames + f] = mag;
    }
  }

  return { frames, timeFirst, freqFirst };
}

export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return Float32Array.from(input);
  }
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  const last = input.length - 1;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = i0 < last ? i0 + 1 : last;
    const frac = pos - i0;
    out[i] = (input[i0] ?? 0) * (1 - frac) + (input[i1] ?? 0) * frac;
  }
  return out;
}

export function pcm16BufferToFloat32(pcmBytes: Buffer): Float32Array {
  const sampleCount = Math.floor(pcmBytes.length / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = pcmBytes.readInt16LE(i * 2) / 32768;
  }
  return out;
}

export function float32ToPcm16Buffer(samples: Float32Array): Buffer {
  const buf = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(0.999969, Number.isFinite(raw) ? raw : 0));
    buf.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  return buf;
}

export function decodeWavToMonoFloat32(wavBytes: Buffer): { samples: Float32Array; sampleRate: number } {
  if (
    wavBytes.length < 44 ||
    wavBytes.toString("ascii", 0, 4) !== "RIFF" ||
    wavBytes.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Invalid RIFF/WAVE header");
  }
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= wavBytes.length) {
    const chunkId = wavBytes.toString("ascii", offset, offset + 4);
    const chunkSize = wavBytes.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "fmt " && chunkSize >= 16 && chunkStart + chunkSize <= wavBytes.length) {
      audioFormat = wavBytes.readUInt16LE(chunkStart);
      numChannels = Math.max(1, wavBytes.readUInt16LE(chunkStart + 2));
      sampleRate = wavBytes.readUInt32LE(chunkStart + 4);
      bitsPerSample = wavBytes.readUInt16LE(chunkStart + 14);
      if (audioFormat === 0xfffe && chunkSize >= 40) {
        audioFormat = wavBytes.readUInt16LE(chunkStart + 24);
      }
    } else if (chunkId === "data") {
      dataOffset = chunkStart;
      dataLength = Math.min(chunkSize, wavBytes.length - chunkStart);
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0) {
    throw new Error("WAV file missing data chunk");
  }

  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameStride = bytesPerSample * numChannels;
  const frameCount = Math.floor(dataLength / frameStride);
  const mono = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f += 1) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch += 1) {
      const pos = dataOffset + f * frameStride + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        val = wavBytes.readFloatLE(pos);
      } else if (bitsPerSample === 16) {
        val = wavBytes.readInt16LE(pos) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = wavBytes[pos] ?? 0;
        const b1 = wavBytes[pos + 1] ?? 0;
        const b2 = wavBytes[pos + 2] ?? 0;
        let int24 = b0 | (b1 << 8) | (b2 << 16);
        if (int24 & 0x800000) int24 |= ~0xffffff;
        val = int24 / 8388608;
      } else if (bitsPerSample === 32) {
        val = wavBytes.readInt32LE(pos) / 2147483648;
      } else if (bitsPerSample === 8) {
        val = ((wavBytes[pos] ?? 128) - 128) / 128;
      }
      sum += Number.isFinite(val) ? val : 0;
    }
    mono[f] = sum / numChannels;
  }

  return { samples: mono, sampleRate };
}

export function encodeMonoFloat32ToWav(samples: Float32Array, sampleRate = 24000): Buffer {
  const pcmBuf = float32ToPcm16Buffer(samples);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}
