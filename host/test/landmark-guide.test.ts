import { expect, it } from "vitest";
import { LandmarkGuide } from "../src/live/landmark-guide.js";
import { PlayerTelemetrySchema, type PlayerTelemetry } from "../src/schema/contracts.js";

const bar = { x: -1425.2, y: 1034.6, z: 16.9 };
const clinic = { x: -1547.8, y: 1227.3, z: 19.1 };
const enabled = { enabled: true, muted: [] };
const state = PlayerTelemetrySchema.parse({ modSession: "world", inGame: true, position: bar });

it("requires a continuous dwell and a real exit, ignoring pass-throughs, jitter and missing samples", () => {
  const guide = new LandmarkGuide();
  const sample = (second: number, patch: Partial<PlayerTelemetry> = {}) => {
    const now = 10000 + second * 1000;
    return guide.select({ ...state, timestampMs: now, ...patch }, "A", enabled, false, now);
  };
  expect(sample(0)).toBeUndefined();
  expect(sample(1, { position: { ...bar, x: 0 } })).toBeUndefined();
  for (const s of [2, 3, 4, 5, 6]) expect(sample(s)).toBeUndefined();
  expect(sample(7)).toBe("来生酒吧到了，小唐人街的佣兵们常在这儿碰头。");
  expect(sample(8, { position: { ...bar, x: bar.x + 19 } })).toBeUndefined();
  expect(sample(9, { timestampMs: 1 })).toBeUndefined();
  for (const s of [10, 12, 14, 16]) expect(sample(s)).toBeUndefined();
  expect(sample(17, { position: { ...bar, y: bar.y + 31 } })).toBeUndefined();
  for (const s of [18, 19, 23, 25, 27]) expect(sample(s)).toBeUndefined();
  expect(sample(28)).toContain("来生酒吧");
  for (const s of [29, 30, 32]) expect(sample(s, { position: clinic })).toBeUndefined();
  expect(sample(34, { position: clinic })).toBe("老维的义体诊所就在附近，入口在米丝蒂通灵屋后巷。");
});

it("keeps stale coordinates, dialogue, combat, low health, vehicles, disabled and muted visits silent", () => {
  for (const patch of [
    { inCombat: true }, { inGame: false }, { inMenu: true }, { inDialogue: true },
    { modSession: "" }, { position: { ...bar, z: bar.z + 15 } }, { health: 20 },
    { wantedStars: 1 }, { inVehicle: true }, { timestampMs: 1000 }
  ]) {
    const guide = new LandmarkGuide();
    for (let now = 20000; now <= 27000; now += 1000) {
      expect(guide.select({ ...state, timestampMs: now, ...patch }, "A", enabled, false, now)).toBeUndefined();
    }
  }
  const guide = new LandmarkGuide();
  for (let now = 20000; now <= 27000; now += 1000) {
    const current = { ...state, timestampMs: now };
    expect(guide.select(current, "A", enabled, true, now)).toBeUndefined();
    expect(guide.select(current, "A", { enabled: false, muted: [] }, false, now)).toBeUndefined();
    expect(guide.select(current, "A", { enabled: true, muted: ["landmark.afterlife"] }, false, now)).toBeUndefined();
  }
});

it("restarts the dwell after a profile or world change and after combat", () => {
  const guide = new LandmarkGuide();
  for (let second = 0; second <= 17; second++) {
    const now = 10000 + 1000 * second;
    const message = guide.select({
      ...state, timestampMs: now, modSession: second < 4 ? "old" : "new", inCombat: second === 11
    }, second < 8 ? "A" : "B", enabled, false, now);
    if (second === 17) expect(message).toContain("来生酒吧");
    else expect(message).toBeUndefined();
  }
});
