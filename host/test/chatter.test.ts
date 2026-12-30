import { expect, it } from "vitest";
import { ChatterPolicy } from "../src/live/chatter-policy.js";
import { GameEventSchema, PlayerTelemetrySchema, type GameEvent } from "../src/schema/contracts.js";

const now = 20_000;
const state = PlayerTelemetrySchema.parse({ timestampMs: now, inGame: true, health: 10, inCombat: true, inVehicle: true });
const batch = ["combat_enter", "low_health", "wanted_change", "vehicle_enter"].map(kind =>
  GameEventSchema.parse({ id: kind, kind, timestampMs: now }));
function permutations(events: GameEvent[]): GameEvent[][] {
  if (!events.length) return [[]];
  return events.flatMap(e => permutations(events.filter(other => e !== other)).map(rest => [e, ...rest]));
}

it.each(permutations(batch).map(events => ({ events, order: events.map(e => e.id).join("/") })))(
  "sends only one critical alert despite a recent normal alert for $order", ({ events }) => {
    const policy = new ChatterPolicy();
    expect(policy.select(events, { ...state, health: 80 }, "normal", false, now)?.kind).toBe("combat_enter");
    expect(policy.select(events, state, "normal", false, now)?.kind).toBe("low_health");
    expect(policy.select(events, state, "normal", false, now)).toBeUndefined();
  });

it("drops stale, disabled, PTT and dialogue notifications and rearms on recovery", () => {
  const policy = new ChatterPolicy();
  for (const blocked of [{ inMenu: true }, { inDialogue: true }, { inGame: false }, { timestampMs: 1 }]) {
    expect(policy.select(batch, { ...state, ...blocked }, "normal", false, now)).toBeUndefined();
  }
  expect(policy.select(batch, state, "off", false, now)).toBeUndefined();
  expect(policy.select(batch, state, "normal", true, now)).toBeUndefined();
  expect(policy.select(batch, state, "normal", false, now)?.kind).toBe("low_health");
  const later = { ...state, timestampMs: now + 10000 };
  expect(policy.select(batch, later, "normal", false, later.timestampMs)).toBeUndefined();
  const fresh = batch.map(e => ({ ...e, timestampMs: later.timestampMs }));
  expect(policy.select(fresh, later, "normal", false, later.timestampMs)).toBeUndefined();
  policy.select([], { ...later, health: 80 }, "normal", false, later.timestampMs);
  expect(policy.select(fresh, later, "normal", false, later.timestampMs)?.kind).toBe("low_health");
});
