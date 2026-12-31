import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";
import { LandmarkIdSchema, type GuideSettings, type LandmarkId, type PlayerTelemetry } from "../schema/contracts.js";

const facts = {
  "landmark.afterlife": "来生酒吧到了，小唐人街的佣兵们常在这儿碰头。",
  "landmark.viktor_clinic": "老维的义体诊所就在附近，入口在米丝蒂通灵屋后巷。"
} satisfies Record<LandmarkId, string>;

const stops = LandmarkIdSchema.options.map(id => ({
  id, coords: CYBERPUNK_CODEX.find(entry => entry.id === id)!.coords!
}));

function fresh(state: PlayerTelemetry, now: number) {
  return state.inGame && state.modSession !== "" && state.timestampMs > 0 && Math.abs(now - state.timestampMs) <= 2500;
}

export class LandmarkGuide {
  private identity = "";
  private visit?: LandmarkId;
  private since?: number;
  private lastSample = 0;
  private spoken = false;

  location(state: PlayerTelemetry, now = Date.now(), radius = 28) {
    if (!fresh(state, now)) return;
    const pos = state.position;
    return stops.find(stop => Math.abs(pos.z - stop.coords.z) <= 7 &&
      Math.hypot(pos.x - stop.coords.x, pos.y - stop.coords.y) <= radius)?.id;
  }

  select(state: PlayerTelemetry, profile: string, settings: GuideSettings, quiet: boolean, now = Date.now()) {
    const identity = profile + "/" + state.modSession;
    // A missed sample restarts the dwell timer. Only a confirmed exit resets the visit.
    const outer = this.location(state, now);
    if (this.identity !== identity || (fresh(state, now) && this.visit !== outer)) {
      this.identity = identity;
      this.visit = outer;
      this.since = undefined;
      this.spoken = false;
    }
    if (now - this.lastSample > 2500 || now < this.lastSample) this.since = undefined;
    this.lastSample = now;
    const stop = this.location(state, now, 16);
    if (!settings.enabled || !stop || this.spoken || settings.muted.includes(stop) ||
        quiet || state.inMenu || state.inDialogue || state.inCombat || state.inVehicle ||
        state.wantedStars > 0 || state.health <= 0 || state.health < state.maxHealth * 0.25) {
      this.since = undefined;
      return;
    }
    this.since ??= now;
    if (now - this.since < 5000) return;
    this.spoken = true;
    return facts[stop];
  }
}
