import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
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

  async function studio(tab: string, input: Record<string, string | number | boolean> = {}) {
    const frame = await sim.tick({ delta: 0.1, ui: { tab, input, studioWidth: 480 } });
    expect(frame.logs).toEqual([]);
    return frame;
  }

  it("stages the transparent front sprite and rejects mirrored or released texture draws", async () => {
    await sim.init();
    const png = await readFile(path.join(sim.sandboxRoot, "assets", "capri.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([1254, 1254, 6]);
    expect((await sim.evalModChunk(`
      local original = ImGui.Begin
      ImGui.Begin = function(...)
        ImGui.Begin = original
        local visible = original(...)
        local image = assert(ImGui.LoadTexture("assets/capri.png"))
        assert(image.size.x == 1254 and image.size.y == 1254)
        local size = ImVec2.new(57, 57)
        local start, finish = ImVec2.new(0, 0), ImVec2.new(1, 1)
        assert(not pcall(ImGui.Image, image, size, finish, start))
        ImGui.SetCursorScreenPos(43, 55)
        ImGui.Image(image, size, start, finish, ImVec4.new(1, 1, 1, 1))
        image:Release()
        assert(not pcall(ImGui.Image, image, size, start, finish))
        return visible
      end
    `)).ok).toBe(true);
    const frame = await sim.tick({ ui: {} });
    expect(frame.logs).toEqual([]);
    expect(frame.uiTrace).toContainEqual(expect.objectContaining({
      kind: "image", label: "assets/capri.png", x: 43, y: 55, width: 57, height: 57
    }));
  });

  it("fits all nine preview buttons at narrow widths and uses a page selector with oversized fonts", async () => {
    await sim.init();
    await sim.setOverlay(true);
    for (const language of [1, 2]) {
      await sim.setNativeOption("界面语言 / Language", language);
      for (const studioWidth of [320, 380, 480]) {
        for (const fontSize of [16, 24]) {
          const frame = await sim.tick({ ui: {
            studioWidth, fontSize, tab: "hud", input: { studioPage: 2, preview_speaking: true }
          } });
          expect(frame.logs).toEqual([]);
          const panel = frame.uiTrace.find((entry) => entry.label.endsWith("###CapricornEXStudio"))!;
          const buttons = frame.uiTrace.filter((entry) => entry.label.includes("###preview_"));
          expect(buttons).toHaveLength(9);
          for (const [index, button] of buttons.entries()) {
            expect(button.x + button.width).toBeLessThanOrEqual(panel.x + studioWidth - 16);
            expect(button.height).toBeGreaterThan(fontSize);
            expect(button.x).toBeGreaterThanOrEqual(panel.x + 16);
            const previous = buttons[index - 1];
            if (!previous) continue;
            if (previous.y === button.y) expect(button.x).toBeGreaterThan(previous.x + previous.width);
            else expect(button.y).toBeGreaterThan(previous.y + previous.height);
          }
          expect((await sim.tick({ delta: 0.1 })).textsDrawn[0]).toContain(language === 1 ? "说话" : "Speaking");
        }
      }
    }
  });

  it("keeps a covered preview visible without moving the Studio or changing the saved anchor", async () => {
    await sim.init();
    await sim.setOverlay(true);
    const ui = { displayWidth: 1280, displayHeight: 720, studioWidth: 300, fontSize: 24, tab: "hud" };
    await sim.tick({ ui });
    await sim.setNativeOption("HUD 停靠角落", 2);
    const selected = await sim.tick({ ui: { ...ui, input: { studioPage: 2, preview_thinking: true } } });
    const panel = selected.uiTrace.find((item) => item.label.endsWith("###CapricornEXStudio"))!;
    expect(panel.label).toBe("摩羯控制台###CapricornEXStudio");
    expect(selected.uiTrace[0]?.x).toBe(36);
    const preview = await sim.tick({ delta: 0.1, ui });
    expect(preview.logs).toEqual([]);
    expect(preview.uiTrace[0]!.x).toBeGreaterThan(panel.x + panel.width);
    expect(preview.uiTrace.find((item) => item.label === panel.label)).toEqual(panel);
    expect((await bridge.pollSettings()).hudAnchor).toBe("top_left");
    expect((await sim.tick({ delta: 4.1, ui })).uiTrace[0]?.x).toBe(36);
  });

  it("fits a 1.6× preview beside a tall Studio at 720p and restores its full scale", async () => {
    await sim.init();
    await sim.setNativeOption("HUD 缩放比例", 1.6);
    await sim.setOverlay(true);
    for (const studioWidth of [624, 960]) {
      const ui = { displayWidth: 1280, displayHeight: 720, studioWidth, fontSize: 24, tab: "hud" };
      const selected = await sim.tick({ ui: { ...ui, input: { preview_playful: true } } });
      const studio = selected.uiTrace.find((item) => item.label.endsWith("###CapricornEXStudio"))!;
      const preview = await sim.tick({ delta: 0.32, ui });
      expect(preview.logs).toEqual([]);
      const tiles = preview.uiTrace.filter((item) => item.kind === "image");
      expect(tiles.length).toBeGreaterThan(3);
      for (const tile of tiles) {
        expect(tile.x).toBeGreaterThan(studio.x + studio.width);
        expect(tile.x + tile.width).toBeLessThanOrEqual(ui.displayWidth);
      }
      if (studioWidth === 624) expect(preview.textsDrawn).toContain("动画预览");
      const restored = await sim.tick({ delta: 4.1, ui });
      expect(restored.uiTrace[0]).toEqual(selected.uiTrace[0]);
      expect((await bridge.pollSettings()).hudScale).toBe(1.6);
    }
  });

  it("supports cancelling, expiring and confirming the wipe from both entry points", async () => {
    await sim.init();
    await sim.setOverlay(true);
    await studio("chat", { clearMemory: true });
    await studio("chat", { cancelClear: true });
    expect((await bridge.pollInputs()).settings.clearMemoryNonce).toBe(0);
    const action = "清空摩羯长期对话记忆";
    await sim.setNativeOption(action, null);
    await sim.evalModChunk("local time = os.time() + 6; os.time = function() return time end");
    await studio("chat");
    await sim.setNativeOption(action, null);
    expect((await bridge.pollInputs()).settings.clearMemoryNonce).toBe(0);
    await sim.setNativeOption(action, null);
    const nonce = (await bridge.pollInputs()).settings.clearMemoryNonce;
    expect(nonce).toBeGreaterThan(0);
    expect((await studio("chat")).textsDrawn.join(" ")).toContain("等待 Host 确认");
    await sim.evalModChunk("local time = os.time() - 6; os.time = function() return time end");
    await bridge.updateStudio({ clearMemoryAck: nonce });
    expect((await studio("chat")).textsDrawn).toContain("长期记忆已清空。");
    expect((await sim.getUiState()).nativeSettingsOptions).toHaveLength(19);
  });

  it("normalizes invalid stored values, preserves a failed draft, and handles an incomplete native dependency", async () => {
    await writeFile(path.join(sim.dataDir, "settings.json"), JSON.stringify({
      language: "bad", voice: "missing", proxyMode: "bogus", hudScale: 12, hudOpacity: -4,
      textPrompt: "never replay", textPromptNonce: 42, pttPressed: true
    }));
    await sim.evalModChunk("GetMod = function() return {} end");
    expect((await sim.init()).nativeSettingsRegistered).toBe(false);
    await sim.setOverlay(true);
    await bridge.updateStudio({ live: "ready" });
    const settings = (await bridge.pollInputs()).settings;
    expect(settings).toMatchObject({
      language: "zh", voice: "coral", proxyMode: "direct", hudScale: 1.6,
      hudOpacity: 0.25, textPrompt: "", textPromptNonce: 42, pttPressed: false
    });
    await sim.evalModChunk('require("modules/config").ipcSettingsPath = "missing/subdir/unsaved.json"');
    const failure = await studio("chat", { textPrompt: "不要清空我", send: true });
    expect(failure.textsDrawn.join(" ")).toContain("草稿已保留");
    expect((await sim.evalModChunk('return require("modules/settings_ui").draftPrompt')).result).toBe("不要清空我");
    expect((await bridge.pollInputs()).settings.textPrompt).toBe("");
    expect((await studio("chat")).textsDrawn.join(" ")).toContain("无法写入 IPC");
  });

  it("edits a custom proxy transactionally, masks it and preserves the draft across language changes", async () => {
    await sim.init();
    await sim.setOverlay(true);
    await sim.setNativeOption("一键跟随系统代理", true);
    await sim.setNativeOption("代理模式", 3);
    expect((await bridge.pollInputs()).settings.proxyMode).toBe("system");
    const invalid = await studio("proxy", { customProxyUrl: "socks5://127.0.0.1:1234", applyProxy: true });
    expect(invalid.textsDrawn.join(" ")).toContain("请输入有效");
    const escaped = await studio("proxy", { customProxyUrl: "http://tester:private%@proxy.test:7890", applyProxy: true });
    expect(escaped.textsDrawn.join(" ")).toContain("%25");
    expect(JSON.stringify(escaped)).not.toContain("private");
    expect((await bridge.pollInputs()).settings.proxyMode).toBe("system");
    const address = "https://example:private%25@proxy.test:7890";
    await studio("proxy", { customProxyUrl: address });
    await studio("chat", { language: 1 });
    const edited = await studio("proxy", { applyProxy: true });
    expect(edited.windowsDrawn).toContain("Capricorn-EX Studio###CapricornEXStudio");
    expect(JSON.stringify(edited)).not.toContain("private");
    expect((await bridge.pollInputs()).settings).toMatchObject({
      language: "en", proxyMode: "custom", customProxyUrl: address
    });
    const native = await sim.getUiState();
    expect(native.nativeSettingsOptions).toHaveLength(19);
    expect(native.nativeSettingsOptions.find((option) => option.label === "Proxy Mode")?.value).toBe(3);
    expect(native.nativeSettingsOptions.find((option) => option.label.startsWith("Follow System"))?.value).toBe(false);
    await sim.setNativeOption("Proxy Mode", 2);
    await sim.setNativeOption("Proxy Mode", 3);
    expect((await bridge.pollInputs()).settings.proxyMode).toBe("custom");
    await sim.setNativeOption("UI Language / 界面语言", 1);
    expect((await sim.getUiState()).nativeSettingsOptions).toHaveLength(19);
  });

  it("holds a single pending prompt and never clears a later draft or persists the message in user settings", async () => {
    await sim.init();
    await sim.setOverlay(true);
    const draft = async () => (await sim.evalModChunk('return require("modules/settings_ui").draftPrompt')).result;
    await studio("chat", { textPrompt: "  留在草稿中  ", send: true });
    expect(await draft()).toBe("  留在草稿中  ");
    expect((await bridge.pollInputs()).settings.textPromptNonce).toBe(0);
    await bridge.updateStudio({ live: "ready" });
    await studio("chat", { enabled: false, send: true });
    expect((await bridge.pollInputs()).settings.textPromptNonce).toBe(0);
    await studio("chat", { enabled: true, textPrompt: "  ", enter: true });
    expect((await bridge.pollInputs()).settings.textPromptNonce).toBe(0);
    await studio("chat", { textPrompt: "  第一条  ", enter: true });
    const first = (await bridge.pollInputs()).settings;
    expect(first.textPrompt).toBe("第一条");
    expect(first.textPromptNonce).toBeGreaterThan(0);
    await studio("chat", { textPrompt: "下一条", send: true, proactiveChatter: 1 });
    expect((await bridge.pollInputs()).settings.textPromptNonce).toBe(first.textPromptNonce);
    expect(await readFile(path.join(sim.dataDir, "settings.json"), "utf8")).not.toContain("第一条");
    await bridge.updateStudio({ textPromptAck: first.textPromptNonce, textPromptResult: "accepted" });
    await studio("chat");
    expect(await draft()).toBe("下一条");
    await studio("chat", { send: true });
    const second = (await bridge.pollInputs()).settings;
    expect(second.textPromptNonce).toBeGreaterThan(first.textPromptNonce);
    await bridge.updateStudio({ textPromptAck: second.textPromptNonce, textPromptResult: "accepted" });
    await studio("chat");
    expect(await draft()).toBe("");
    expect((await bridge.pollInputs()).settings.textPrompt).toBe("");
  });

  it("provides all settings without Native Settings and never indicates PTT in text mode", async () => {
    expect((await sim.evalModChunk("GetMod = function() return nil end")).ok).toBe(true);
    expect((await sim.init()).nativeSettingsRegistered).toBe(false);
    await sim.setOverlay(true);
    await bridge.updateStudio({ live: "ready", audioEnabled: true });
    await studio("chat", { language: 1, proactiveChatter: 0, enableLuaCodeMode: false });
    await studio("audio", { pickupMode: 2, voice: 1, voiceCloneProfile: 4, relicVoiceDsp: false });
    await studio("proxy", { followSystemProxy: true });
    const hud = await studio("hud", {
      hudAnchor: 3, hudScale: 1.28, hudOpacity: 0.73, allowSwarmEyes: false,
      allowBlackwall: false, bilingualCaptions: false, preview_swarm_eyes: true
    });
    expect(hud.uiTrace.find((entry) => entry.label.includes("###preview_swarm_eyes"))?.disabled).toBe(true);
    await sim.triggerInput("capricorn_ptt_hold", true);
    expect((await bridge.pollInputs()).settings).toMatchObject({
      language: "en", proactiveChatter: "off", enableLuaCodeMode: false, pickupMode: "text",
      voice: "marin", voiceCloneProfile: "off", relicVoiceDsp: false, proxyMode: "system",
      hudAnchor: "bottom_left", hudScale: 1.3, hudOpacity: 0.73, allowSwarmEyes: false,
      allowBlackwall: false, bilingualCaptions: false, pttPressed: false
    });
    expect((await studio("hud")).textsDrawn[0]).toBe("CAPRI  //  Idle");
    await studio("audio", { pickupMode: 0 });
    await sim.triggerInput("capricorn_ptt_hold", true);
    expect((await studio("hud")).textsDrawn[0]).toBe("CAPRI  //  Listening");
    await studio("audio", { pickupMode: 1 });
    expect((await bridge.pollInputs()).settings.pttPressed).toBe(false);
    await sim.triggerHotkey("capricorn_toggle_hud");
    expect((await studio("hud")).windowsDrawn).toEqual(["Capricorn-EX Studio###CapricornEXStudio"]);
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
          const tiles = frame.uiTrace.filter((item) => item.kind === "image");
          expect(tiles.length).toBeGreaterThan(3);
          const rightEdge = Math.max(...tiles.map((tile) => tile.x + tile.width));
          for (const tile of tiles) {
            expect(tile.label).toBe("assets/capri.png");
            expect(tile.x).toBeGreaterThanOrEqual(card.x);
            expect(tile.y).toBeGreaterThanOrEqual(card.y);
            expect(tile.y + tile.height).toBeLessThanOrEqual(card.y + card.height);
          }
          const texts = frame.uiTrace.filter((item) => item.kind === "text");
          expect(texts).toHaveLength(4);
          expect(texts[2]?.label).toMatch(/新台词😀$/u);
          expect(texts[3]?.label).toMatch(/我的话$/);
          for (const [i, text] of texts.entries()) {
            expect(text.x).toBeGreaterThan(rightEdge);
            expect(text.x + text.width).toBeLessThanOrEqual(card.x + card.width);
            expect(text.y + text.height).toBeLessThanOrEqual(card.y + card.height);
            if (i > 0) expect(text.y).toBeGreaterThanOrEqual(texts[i - 1]!.y + texts[i - 1]!.height);
          }
        }
      }
    }
  });

  it("carries a Chinese clause with a stranded stop and removes idle chatter", async () => {
    await sim.init();
    await bridge.updateHud({ animation: "speaking", captionPrimary: "沿左侧巷子一直走到尽头，然后右转。" });
    const speech = await sim.tick({ delta: 0.1, ui: { fontSize: 16 } });
    expect(speech.textsDrawn).toContain("沿左侧巷子一直走到尽头，\n然后右转。");
    await bridge.updateHud({ animation: "idle", captionPrimary: "", captionSecondary: "" });
    const idle = await sim.tick({ delta: 0.1, ui: { fontSize: 16 } });
    expect(idle.textsDrawn).toHaveLength(2);
    expect(idle.uiTrace.some((item) => item.kind === "image")).toBe(true);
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
        expect(frame.uiTrace.some((item) => item.kind === "image")).toBe(true);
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
