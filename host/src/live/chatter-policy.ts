import type { ChatterLevel, GameEvent, PlayerTelemetry } from "../schema/contracts.js";

const cooldown = { off: Infinity, low: 90_000, normal: 35_000, chatty: 12_000 };

export class ChatterPolicy {
  private lastNormal = -Infinity;
  private lastEmergency = -Infinity;
  private criticalEpisode = false;
  private world = "";

  canSpeak(level: ChatterLevel, now = Date.now()) {
    return level !== "off" && now - this.lastNormal >= cooldown[level] && now - this.lastEmergency >= 8000;
  }

  recordNormal(now = Date.now()) {
    this.lastNormal = now;
  }

  select(events: readonly GameEvent[], state: PlayerTelemetry, level: ChatterLevel, quiet: boolean, now = Date.now()) {
    if (state.modSession !== this.world) {
      this.world = state.modSession;
      this.lastNormal = this.lastEmergency = -Infinity;
      this.criticalEpisode = false;
    }
    const critical = state.health > 0 && state.health / Math.max(1, state.maxHealth) < 0.25;
    if (!critical) this.criticalEpisode = false;
    if (!state.inGame || state.inMenu || state.inDialogue || quiet || level === "off" ||
        Math.abs(now - state.timestampMs) > 2500) return;
    const fresh = events.filter(event => Math.abs(event.timestampMs - now) <= 2500);
    if (critical) {
      const alarm = fresh.find(event => event.kind === "low_health");
      if (!alarm || this.criticalEpisode || now - this.lastEmergency < 8000) return;
      this.criticalEpisode = true;
      this.lastEmergency = now;
      return alarm;
    }
    if (!this.canSpeak(level, now)) return;
    const normal = fresh.find(event => event.kind === "combat_enter" && state.inCombat) ??
      fresh.find(event => event.kind === "wanted_change");
    if (normal) this.recordNormal(now);
    return normal ?? fresh.find(event => event.kind === "vehicle_enter" && state.inVehicle);
  }
}
