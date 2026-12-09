import type { AnimationState } from "../schema/contracts.js";

export interface RelicDspProcessState {
  readonly enabled?: boolean;
  readonly animation?: AnimationState;
  readonly glitchLevel?: number;
  readonly allowSwarmEyes?: boolean;
  readonly allowBlackwall?: boolean;
}

class BiquadFilter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private z1 = 0;
  private z2 = 0;

  constructor(b0: number, b1: number, b2: number, a1: number, a2: number) {
    this.b0 = b0;
    this.b1 = b1;
    this.b2 = b2;
    this.a1 = a1;
    this.a2 = a2;
  }

  static highPass(sampleRate: number, freqHz: number, q = 0.7071): BiquadFilter {
    const w0 = (2 * Math.PI * freqHz) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    return new BiquadFilter(
      (1 + cosW) / 2 / a0,
      -(1 + cosW) / a0,
      (1 + cosW) / 2 / a0,
      (-2 * cosW) / a0,
      (1 - alpha) / a0
    );
  }

  static peakingEq(sampleRate: number, freqHz: number, gainDb: number, q = 1.1): BiquadFilter {
    const amp = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * freqHz) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha / amp;
    return new BiquadFilter(
      (1 + alpha * amp) / a0,
      (-2 * cosW) / a0,
      (1 - alpha * amp) / a0,
      (-2 * cosW) / a0,
      (1 - alpha / amp) / a0
    );
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

class GranularPitchTap {
  private readonly ratio: number;
  private readonly grainSize: number;
  private readonly baseDelay: number;
  private phase = 0;

  constructor(sampleRate: number, cents: number, baseDelayMs: number) {
    this.ratio = Math.pow(2, cents / 1200);
    this.grainSize = Math.round(sampleRate * 0.032);
    this.baseDelay = Math.round((sampleRate * baseDelayMs) / 1000);
  }

  read(ring: Float32Array, writeIdx: number, ringMask: number): number {
    const rateDelta = 1 - this.ratio;
    this.phase += rateDelta;
    while (this.phase >= this.grainSize) this.phase -= this.grainSize;
    while (this.phase < 0) this.phase += this.grainSize;

    const pA = this.phase;
    const pB = (pA + this.grainSize * 0.5) % this.grainSize;
    const wA = 0.5 * (1 - Math.cos((2 * Math.PI * pA) / this.grainSize));
    const wB = 1 - wA;

    const sampleAt = (delaySamples: number): number => {
      const pos = writeIdx - this.baseDelay - delaySamples;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = ring[i0 & ringMask] ?? 0;
      const s1 = ring[(i0 + 1) & ringMask] ?? 0;
      return s0 * (1 - frac) + s1 * frac;
    };

    return sampleAt(pA) * wA + sampleAt(pB) * wB;
  }

  reset(): void {
    this.phase = 0;
  }
}

export class RelicVoiceDsp {
  private readonly sampleRate: number;
  private readonly hpFilter: BiquadFilter;
  private readonly presenceEq: BiquadFilter;
  private readonly ringMask = 4095;
  private readonly delayRing = new Float32Array(4096);
  private readonly swarmTapUp: GranularPitchTap;
  private readonly swarmTapDown: GranularPitchTap;
  private writeIdx = 0;
  private sampleClock = 0;
  private heldSample = 0;
  private holdCounter = 0;

  constructor(sampleRate = 24000) {
    this.sampleRate = sampleRate;
    this.hpFilter = BiquadFilter.highPass(sampleRate, 135, 0.72);
    this.presenceEq = BiquadFilter.peakingEq(sampleRate, 3400, 2.8, 1.15);
    this.swarmTapUp = new GranularPitchTap(sampleRate, 38, 19);
    this.swarmTapDown = new GranularPitchTap(sampleRate, -45, 33);
  }

  reset(): void {
    this.hpFilter.reset();
    this.presenceEq.reset();
    this.delayRing.fill(0);
    this.writeIdx = 0;
    this.swarmTapUp.reset();
    this.swarmTapDown.reset();
    this.heldSample = 0;
    this.holdCounter = 0;
  }

  processFloat32(input: Float32Array, state: RelicDspProcessState = {}): Float32Array {
    const enabled = state.enabled !== false;
    if (!enabled || input.length === 0) {
      return Float32Array.from(input);
    }

    const animation = state.animation ?? "speaking";
    const glitch = Math.max(0, Math.min(3, Number(state.glitchLevel ?? 0)));
    const allowSwarm = state.allowSwarmEyes !== false;
    const allowBlackwall = state.allowBlackwall !== false;

    const isSwarm = animation === "swarm_eyes" && allowSwarm;
    const isBlackwall = animation === "blackwall_breach" && allowBlackwall;
    const isCombatOrTease = animation === "combat_high" || animation === "teasing";

    const out = new Float32Array(input.length);
    const baseDoublerDelay = this.sampleRate * 0.0115;
    const doublerDepth = this.sampleRate * 0.0008;
    const lfoOmega = (2 * Math.PI * 1.7) / this.sampleRate;
    const ringOmega = (2 * Math.PI * 78) / this.sampleRate;
    const doublerMix = isCombatOrTease ? 0.19 : 0.13;

    for (let i = 0; i < input.length; i += 1) {
      this.sampleClock += 1;

      const dry = this.presenceEq.process(this.hpFilter.process(input[i] ?? 0));
      this.delayRing[this.writeIdx] = dry;

      const modDelay = baseDoublerDelay + Math.sin(this.sampleClock * lfoOmega) * doublerDepth;
      const readPos = this.writeIdx - modDelay;
      const r0 = Math.floor(readPos);
      const frac = readPos - r0;
      const delayed =
        (this.delayRing[r0 & this.ringMask] ?? 0) * (1 - frac) +
        (this.delayRing[(r0 + 1) & this.ringMask] ?? 0) * frac;

      let mixed = dry * (1 - doublerMix * 0.45) + delayed * doublerMix;

      if (isSwarm) {
        const ghostUp = this.swarmTapUp.read(this.delayRing, this.writeIdx, this.ringMask);
        const ghostDown = this.swarmTapDown.read(this.delayRing, this.writeIdx, this.ringMask);
        mixed = mixed * 0.76 + (ghostUp * 0.18 + ghostDown * 0.17);
      }

      if (isBlackwall) {
        const ringCarrier = Math.sin(this.sampleClock * ringOmega);
        const env = Math.min(1, Math.abs(dry) * 3.0);
        mixed = mixed * 0.86 + mixed * ringCarrier * (0.16 * env);

        const burstWindow = this.sampleClock % 9600 < 720 + glitch * 280;
        if (burstWindow) {
          if (this.holdCounter <= 0) {
            this.heldSample = Math.round(mixed * 24) / 24;
            this.holdCounter = 3;
          }
          this.holdCounter -= 1;
          mixed = mixed * 0.55 + this.heldSample * 0.45;
        }
      } else if (glitch >= 1.8) {
        const flutter = 1 - 0.08 * Math.sin(this.sampleClock * ((2 * Math.PI * 29) / this.sampleRate));
        mixed *= flutter;
      }

      out[i] = Math.tanh(mixed * 1.08) * 0.94;
      this.writeIdx = (this.writeIdx + 1) & this.ringMask;
    }

    return out;
  }
}
