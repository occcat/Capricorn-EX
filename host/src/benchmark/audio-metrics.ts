// GPT-Live and the WinMM bridge use mono s16le, 24 kHz (48 bytes/ms).
export const bytesPerMs = 48;
export const frameBytes = 20 * bytesPerMs;

export function audible(pcm: Buffer) {
  for (let start = 0; start < pcm.length; start += frameBytes) {
    const end = Math.min(start + frameBytes, pcm.length);
    let sum = 0;
    for (let i = start; i + 1 < end; i += 2) sum += pcm.readInt16LE(i) ** 2;
    if (sum > (end - start) / 2 * 131 ** 2) return true; // ~−48 dBFS
  }
  return false;
}

// Wall time measures delivery. Only received samples can establish a pause:
// a network stall in the middle of a word must not terminate the recording.
export class PlaybackActivity {
  readonly voice: number[] = [];
  readonly onsets: number[] = [];
  private silenceBytes = 0;

  observe(pcm: Buffer, at: number) {
    for (let offset = 0; offset < pcm.length; offset += frameBytes) {
      const frame = pcm.subarray(offset, offset + frameBytes);
      if (!audible(frame)) {
        this.silenceBytes += frame.length;
        continue;
      }
      if (!this.voice.length || this.silenceBytes >= bytesPerMs * 300) this.onsets.push(at);
      if (this.voice.at(-1) !== at) this.voice.push(at);
      this.silenceBytes = 0;
    }
  }

  settled(now: number, anchor: number, lastTranscript: number, fragment = "") {
    const last = this.voice.at(-1);
    // A quick filler may start just after a fast local receipt, then the
    // actual answer follows after a long pause.
    // An unfinished word after a complete clause can be followed by more
    // audio after >2s of silence. This affects capture only, never the score.
    const quietMs = /[\p{L}\p{N}，,、；;]$/u.test(fragment.trimEnd()) ? 5000 : 2000;
    return last !== undefined && last >= anchor && now - anchor >= 6000 &&
      now - Math.max(last, lastTranscript) >= quietMs && this.tailMs >= 1800;
  }

  get tailMs() {
    return Math.floor(this.silenceBytes / bytesPerMs);
  }
}

export function speechBounds(pcm: Buffer) {
  const frames = Math.ceil(pcm.length / frameBytes);
  const speech = Array.from({ length: frames }, (_, index) => index)
    .filter(index => audible(pcm.subarray(index * frameBytes, (index + 1) * frameBytes)));
  if (!speech.length) throw new Error("No audible samples in input");
  return { start: speech[0]! * frameBytes, end: Math.min(pcm.length, (speech.at(-1)! + 1) * frameBytes) };
}

export function pcmWav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24_000, 24);
  header.writeUInt32LE(48_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function characterErrors(reference: string, transcript: string) {
  const normalize = (value: string) => [...value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{Z}]/gu, "")];
  const target = normalize(reference);
  const heard = normalize(transcript);
  const costs = Array.from({ length: heard.length + 1 }, (_, i) => i);
  for (const [row, expected] of target.entries()) {
    let previous = costs[0]!;
    costs[0] = row + 1;
    for (const [col, actual] of heard.entries()) {
      const above = costs[col + 1]!;
      costs[col + 1] = Math.min(costs[col]! + 1, above + 1, previous + Number(expected !== actual));
      previous = above;
    }
  }
  return { edits: costs.at(-1)!, characters: target.length };
}

// Each sample includes the delay of the local timer and the periodic file
// read. Never use this admission check to discard an in-flight evaluation.
export function audioPacing(delays: number[], previous?: { stable: boolean }) {
  const stats = distribution(delays);
  // One good window can be a short lull in a sustained scheduling stall.
  // Both windows run locally, before any paid connection is opened.
  const stable = stats.count === 200 && stats.p95 !== null && stats.p95 <= 12 &&
    stats.max !== null && stats.max <= 110;
  return { ...stats, stable, ready: stable && previous?.stable === true };
}

export function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (quantile: number) => sorted[Math.ceil(quantile * sorted.length) - 1] ?? null;
  return { count: sorted.length, p50: rank(0.5), p95: rank(0.95), max: rank(1) };
}
