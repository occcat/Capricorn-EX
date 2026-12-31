import { copyFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { ANIMATION_STATES, HUD_ANCHORS } from "../src/schema/contracts.js";

describe("Capri screen-space animation in real LuaJIT frames", () => {
  let sim: HeadlessCetSimulator;
  let bridge: CetIpcBridge;

  beforeEach(async () => {
    sim = new HeadlessCetSimulator({ autoInit: false });
    bridge = new CetIpcBridge({ ipcDir: sim.ipcDir });
    await sim.start();
    await sim.init();
  });

  afterEach(async () => {
    await bridge.close();
    await sim.close();
  });

  it("keeps the face opaque, upright and isotropic through every state, corner and player heading", async () => {
    // Observe the real UVs at the ImGui boundary. A tinted echo must never
    // be the only image containing the eyes or mouth.
    expect(await sim.evalModChunk(`
      local image = ImGui.Image
      local seen = 0
      ImGui.Image = function(tex, size, a, b, tint)
        local w, h = size.x/(b.x-a.x), size.y/(b.y-a.y)
        assert(w > 0 and h > 0 and math.abs(w-h) < 0.001, "distorted sprite")
        if a.x < 650/1254 and b.x > 738/1254 and a.y < 510/1254 and b.y > 574/1254 then
          assert(not tint or tint.w == 1, "ghost over face")
          seen = seen + 1
        end
        return image(tex, size, a, b, tint)
      end
      function faceCount() return seen end
    `)).toMatchObject({ ok: true });
    let frames = 0;
    for (const [index, anchor] of HUD_ANCHORS.entries()) {
      await sim.setNativeOption("HUD 停靠角落", index + 1);
      await sim.setNativeOption("HUD 缩放比例", anchor.startsWith("top") ? 0.6 : 1.6);
      for (const animation of ANIMATION_STATES) {
        await bridge.updateHud({ animation, audioLevel: 1, glitchLevel: 3 });
        await sim.tick({ delta: 0.06 });
        const front = await sim.tick({ delta: 0.45, ui: {} });
        expect(front.logs).toEqual([]);
        const tiles = front.uiTrace.filter((entry) => entry.kind === "image");
        expect(tiles.length).toBeGreaterThan(3);
        const card = front.uiTrace[0]!;
        for (const tile of tiles) {
          expect(tile.x).toBeGreaterThanOrEqual(card.x);
          expect(tile.x + tile.width).toBeLessThanOrEqual(card.x + card.width);
          expect(tile.y).toBeGreaterThanOrEqual(card.y);
          expect(tile.y + tile.height).toBeLessThanOrEqual(card.y + card.height);
        }
        frames += 2;
        for (const yawDeg of [90, 180, 270, 0]) {
          await sim.patchWorld({ yawDeg, inVehicle: yawDeg === 180, position: { x: yawDeg, y: 1, z: 8 } });
          const turned = await sim.tick({ delta: 0, ui: {} });
          expect(turned.logs).toEqual([]);
          expect(turned.uiTrace.filter((entry) => entry.kind === "image")).toEqual(tiles);
          frames++;
        }
      }
    }
    expect((await sim.evalModChunk("faceCount()")).result).toBe(frames);
  });

  it("loads exactly once while visible, moves fragments independently, and releases the handle once", async () => {
    expect(await sim.evalModChunk(`
      local load, loads, releases = ImGui.LoadTexture, 0, 0
      ImGui.LoadTexture = function(path)
        loads = loads + 1
        local texture = assert(load(path))
        local release = texture.Release
        texture.Release = function(self)
          releases = releases + 1
          release(self)
        end
        return texture
      end
      function counters() return { loads, releases } end
    `)).toMatchObject({ ok: true });
    await sim.triggerHotkey("capricorn_toggle_hud");
    await sim.tick({ frames: 10 });
    await sim.triggerHotkey("capricorn_toggle_hud");
    await sim.tick({ frames: 10, draw: false });
    expect((await sim.evalModChunk("counters()")).result).toEqual([0, 0]);
    const first = await sim.tick({ ui: {} });
    const second = await sim.tick({ frames: 30, ui: {} });
    const a = first.uiTrace.filter((entry) => entry.kind === "image");
    const b = second.uiTrace.filter((entry) => entry.kind === "image");
    expect(a.length).toBeGreaterThan(3);
    expect(a.map((tile) => [tile.width, tile.height])).toEqual(b.map((tile) => [tile.width, tile.height]));
    const displacements = b.map((tile, index) => (tile.y - a[index]!.y).toFixed(2));
    expect(new Set(displacements).size).toBeGreaterThanOrEqual(4);
    expect((await sim.evalModChunk("counters()")).result).toEqual([1, 0]);
    expect(await sim.evalModChunk(`
      local hud = require("modules/hud")
      hud.release()
      hud.release()
      return counters()
    `)).toMatchObject({ ok: true, result: [1, 1] });
  });

  it.each(["missing", "corrupt", "gpu"] as const)("keeps captions and Studio usable after a %s texture failure", async (fault) => {
    const asset = join(sim.sandboxRoot, "assets", "capri.png");
    if (fault === "missing") await unlink(asset);
    if (fault === "corrupt") await writeFile(asset, "invalid");
    if (fault === "gpu") {
      await sim.evalModChunk(`
        local load = ImGui.LoadTexture
        ImGui.LoadTexture = function()
          ImGui.LoadTexture = load
          error("texture load failed")
        end
      `);
    }
    await sim.setOverlay(true);
    await bridge.updateHud({ animation: "speaking", captionPrimary: "字幕仍在" });
    const first = await sim.tick({ delta: 0.06, ui: { tab: "hud" } });
    expect(first.logs.join(" ")).toContain("assets/capri.png");
    const frame = await sim.tick({ frames: 4, ui: { tab: "hud" } });
    expect(frame.logs).toEqual([]);
    expect(frame.textsDrawn).toContain("字幕仍在");
    expect(frame.uiTrace.some((entry) => entry.kind === "image")).toBe(false);
    expect(frame.uiTrace.some((entry) => entry.label.endsWith("###preview_speaking"))).toBe(true);
    expect(frame.uiTrace.some((entry) => entry.label === "重新加载立绘###retryPortrait")).toBe(true);
    await copyFile(join(sim.modRoot, "assets", "capri.png"), asset);
    await sim.tick({ ui: { tab: "hud", input: { retryPortrait: true } } });
    const restored = await sim.tick({ ui: { tab: "hud" } });
    expect(restored.logs).toEqual([]);
    expect(restored.uiTrace.some((entry) => entry.kind === "image")).toBe(true);
    expect(restored.uiTrace.some((entry) => entry.label.endsWith("###retryPortrait"))).toBe(false);
  });

  it("smooths actual audio at 30, 60 and 144 Hz and resets the preview clock on replay", async () => {
    const result = await sim.evalModChunk(`
      local rig = require("modules/portrait")
      local levels = {}
      for _, fps in ipairs({ 30, 60, 144 }) do
        local start = fps * 2
        rig.advance(start, "idle", 1, 0, true)
        for n = 1, fps / 6 do
          rig.advance(start + n/fps, "speaking", 1, 0)
        end
        local peak = rig.advance(start + 1/6, "speaking", 1, 0).voice
        local release = rig.advance(start + 2/6, "speaking", 0, 0).voice
        assert(peak > 0.95 and release > 0.2 and release < 0.5)
        local replay = rig.advance(start + 1, "speaking", 0, 0, true)
        assert(replay.age == 0 and replay.voice < 0.01)
        levels[#levels + 1] = math.floor(release * 10000)
      end
      return levels[1] == levels[2] and levels[2] == levels[3]
    `);
    expect(result.ok, result.error).toBe(true);
    expect(result.result).toBe(true);
  });

  it("blinks, opens its mouth with the audio envelope and suppresses disabled visual effects", async () => {
    await bridge.updateHud({ animation: "idle" });
    const open = await sim.tick({ delta: 0.1, ui: {} });
    const blink = await sim.tick({ delta: 2.82, ui: {} });
    expect(blink.uiTrace.filter((item) => item.kind === "circle").length)
      .toBeLessThan(open.uiTrace.filter((item) => item.kind === "circle").length);
    await bridge.updateHud({ animation: "speaking", audioLevel: 1, speaker: "capri" });
    const speaking = await sim.tick({ delta: 0.3, ui: {} });
    const mouth = (trace: typeof open.uiTrace) => trace.filter((item) => item.kind === "triangle").at(-1)!.height;
    expect(mouth(speaking.uiTrace)).toBeGreaterThan(mouth(open.uiTrace));
    for (const [animation, label, kind] of [
      ["swarm_eyes", "允许「多眼真身」故障闪现", "quad"],
      ["blackwall_breach", "允许黑墙协议与侵蚀投影", "line"]
    ] as const) {
      await bridge.updateHud({ animation, glitchLevel: 3 });
      const enabled = await sim.tick({ delta: 0.1, frames: 8, ui: {} });
      await sim.setNativeOption(label, false);
      const disabled = await sim.tick({ delta: 0.1, ui: {} });
      expect(enabled.logs).toEqual([]);
      expect(disabled.logs).toEqual([]);
      expect(enabled.uiTrace.filter((item) => item.kind === kind).length)
        .toBeGreaterThan(disabled.uiTrace.filter((item) => item.kind === kind).length);
      expect(disabled.uiTrace.some((item) => item.kind === "image")).toBe(true);
    }
  });
});
