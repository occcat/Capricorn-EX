import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HeadlessCetSimulator } from "../src/cet-headless/headless-cet.js";
import { CetIpcBridge } from "../src/ipc/cet-ipc-bridge.js";
import { ANIMATION_STATES, HUD_ANCHORS } from "../src/schema/contracts.js";

describe("CET overlay layout and controls", () => {
  let sim: HeadlessCetSimulator;
  let bridge: CetIpcBridge;

  beforeEach(async () => {
    sim = new HeadlessCetSimulator({ autoInit: false });
    bridge = new CetIpcBridge({ ipcDir: sim.ipcDir });
    await sim.start();
  });

  afterEach(async () => {
    await bridge.close();
    await sim.close();
  });

  it("keeps both transcript tails to the right of the avatar through 60 live layout changes", async () => {
    await sim.init();
    await sim.setOverlay(true);
    await bridge.updateHud({
      animation: "blackwall_breach",
      captionPrimary: "过街后右转。\n".repeat(28) + "新台词😀",
      captionSecondary: "unbroken".repeat(20) + "我的话"
    }, "SYSTEM (DIRECT)");
    for (const [displayWidth, displayHeight, fontSize] of [
      [1280, 720, 16], [1920, 1080, 18], [2560, 1440, 22], [3440, 1440, 20], [3840, 2160, 30]
    ] as const) {
      for (const [index, anchor] of HUD_ANCHORS.entries()) {
        await sim.setNativeOption("HUD 停靠角落", index + 1);
        for (const scale of [0.6, 1, 1.6]) {
          await sim.setNativeOption("HUD 缩放比例", scale);
          const frame = await sim.tick({ delta: 0.06, ui: { displayWidth, displayHeight, fontSize } });
          expect(frame.logs).toEqual([]);
          const card = frame.uiTrace[0]!;
          expect(card.kind).toBe("window");
          expect(card.x).toBe(anchor.endsWith("right") ? displayWidth - 36 - card.width : 36);
          expect(card.y).toBe(anchor.startsWith("bottom") ? displayHeight - 36 - card.height : 36);
          const avatar = frame.uiTrace[1]!;
          expect(avatar.kind).toBe("rect");
          expect(avatar.width).toBe(Math.floor(96 * scale));
          const texts = frame.uiTrace.filter((item) => item.kind === "text");
          expect(texts).toHaveLength(4);
          expect(texts[2]?.label).toMatch(/新台词😀$/u);
          expect(texts[3]?.label).toMatch(/我的话$/);
          for (const [i, text] of texts.entries()) {
            expect(text.x).toBeGreaterThan(avatar.x + avatar.width);
            expect(text.x + text.width).toBeLessThanOrEqual(card.x + card.width);
            expect(text.y + text.height).toBeLessThanOrEqual(card.y + card.height);
            if (i > 0) expect(text.y).toBeGreaterThanOrEqual(texts[i - 1]!.y + texts[i - 1]!.height);
          }
        }
      }
    }
  });

  it("renders every state in both languages and respects effect and caption switches", async () => {
    await sim.init();
    for (const language of [1, 2]) {
      await sim.setNativeOption("界面语言 / Language", language);
      const titles = new Set<string>();
      for (const animation of ANIMATION_STATES) {
        await bridge.updateHud({ animation, captionPrimary: "Live text" });
        const frame = await sim.tick({ delta: 0.06, ui: {} });
        expect(frame.logs).toEqual([]);
        expect(frame.textsDrawn[0]).toMatch(language === 1 ? /^CAPRI  \/\/  [\u4e00-\u9fff]+$/ : /^CAPRI  \/\/  [A-Za-z ]+$/);
        if (animation === "listening") {
          expect(frame.textsDrawn).toContain(language === 1 ? "我在听…" : "I'm listening…");
          expect(frame.textsDrawn).not.toContain("Live text");
        } else {
          expect(frame.textsDrawn).toContain("Live text");
        }
        expect(frame.uiTrace.filter((item) => item.kind === "rect").length).toBeGreaterThan(8);
        titles.add(frame.textsDrawn[0]!);
      }
      expect(titles.size).toBe(ANIMATION_STATES.length);
    }
    await sim.setNativeOption("Show Live Captions", false);
    await sim.setNativeOption("Allow Blackwall Protocol & Erosion Projection", false);
    await bridge.updateStudio({ live: "error" });
    const limited = await sim.tick({ delta: 0.1 });
    expect(limited.textsDrawn).toEqual(["CAPRI  //  Combat", "Live disconnected"]);
    await sim.setNativeOption("Allow 'Swarm Eyes' True-Form Glitch", false);
    await bridge.updateHud({ animation: "swarm_eyes" });
    expect((await sim.tick({ delta: 0.1 })).textsDrawn[0]).toBe("CAPRI  //  Teasing");
  });

  it("starts four-second native previews on draw, skips restricted states, and restores hidden HUD", async () => {
    await sim.init();
    await sim.setNativeOption("显示摩羯全息 HUD 浮层", false);
    await sim.setNativeOption("允许「多眼真身」故障闪现", false);
    expect((await sim.evalModChunk("os.clock = function() return 100000 end")).ok).toBe(true);
    for (const label of ["待机", "聆听", "说话", "思考", "俏皮", "调侃", "战斗", "黑墙侵蚀"]) {
      await sim.setNativeOption("循环预览摩羯全息动画", null);
      const preview = await sim.tick({ delta: 0.06 });
      expect(preview.logs).toEqual([]);
      expect(preview.textsDrawn[0]).toBe(`CAPRI  //  ${label}`);
      expect(preview.textsDrawn[1]).toBe("动画预览");
    }
    expect((await sim.tick({ delta: 3.99 })).windowsDrawn).toContain("##CapricornEX_RelicHUD");
    expect((await sim.tick({ delta: 0.02 })).windowsDrawn).toEqual([]);
    expect((await bridge.pollInputs()).settings.hudVisible).toBe(false);
  });

  it("keeps Studio accessible and the ImGui stacks balanced after a draw-list error", async () => {
    await sim.init();
    await sim.setOverlay(true);
    expect((await sim.evalModChunk(`
      local original = ImGui.ImDrawListAddRectFilled
      ImGui.ImDrawListAddRectFilled = function()
        ImGui.ImDrawListAddRectFilled = original
        error("injected draw error")
      end
    `)).ok).toBe(true);
    const fault = await sim.tick({ ui: {} });
    expect(fault.logs.join(" ")).toContain("injected draw error");
    expect(fault.windowsDrawn.some((name) => name.includes("Studio"))).toBe(true);
    const recovered = await sim.tick({ ui: {} });
    expect(recovered.logs).toEqual([]);
    expect(recovered.textsDrawn).toContain("CAPRI  //  待机");
  });
});
