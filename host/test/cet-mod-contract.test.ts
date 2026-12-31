import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ANIMATION_STATES, GAME_ACTION_NAMES } from "../src/schema/contracts.js";

const MOD_ROOT = path.resolve(import.meta.dirname, "../../mod");

const LUA_FILES = [
  "init.lua",
  "modules/json_codec.lua",
  "modules/i18n.lua",
  "modules/config.lua",
  "modules/ipc.lua",
  "modules/telemetry.lua",
  "modules/lua_sandbox.lua",
  "modules/actions.lua",
  "modules/hud.lua",
  "modules/portrait.lua",
  "modules/settings_ui.lua"
] as const;

describe("CET Lua Mod Sandbox Safety & Protocol Contract", () => {
  it("contains zero forbidden OS calls, zero hardcoded ports in default config, and only relative sandbox paths", async () => {
    for (const rel of LUA_FILES) {
      const content = await readFile(path.join(MOD_ROOT, rel), "utf8");
      expect(content).not.toMatch(/\bos\.execute\b|\bio\.popen\b|\bloadfile\b|\bdofile\b/);
      // No Windows drive letters or parent traversal inside io.open calls
      expect(content).not.toMatch(/io\.open\s*\(\s*["'][A-Za-z]:/);
      expect(content).not.toMatch(/io\.open\s*\(\s*["']\.\./);
    }

    const configLua = await readFile(path.join(MOD_ROOT, "modules/config.lua"), "utf8");
    expect(configLua).toContain('proxyMode = "direct"');
    expect(configLua).toContain('customProxyUrl = ""');
  });

  // Aligns all 9 Capri animation states (including blackwall_breach) and GAME_ACTION_NAMES (including blackwall_pulse & lua_exec)
  it("supports all 9 Capri animation states and all game action contracts, and keeps ImGui strictly out of onUpdate", async () => {
    const hudLua = await readFile(path.join(MOD_ROOT, "modules/hud.lua"), "utf8");
    const portraitLua = await readFile(path.join(MOD_ROOT, "modules/portrait.lua"), "utf8");
    const settingsLua = await readFile(path.join(MOD_ROOT, "modules/settings_ui.lua"), "utf8");
    const actionsLua = await readFile(path.join(MOD_ROOT, "modules/actions.lua"), "utf8");
    const initLua = await readFile(path.join(MOD_ROOT, "init.lua"), "utf8");

    const animationStates: readonly string[] = ANIMATION_STATES;
    expect(animationStates).toHaveLength(9);
    expect(animationStates).toContain("blackwall_breach");

    for (const anim of ANIMATION_STATES) {
      expect(hudLua).toContain(`"${anim}"`);
    }
    expect(settingsLua).toContain("hud.states");
    expect(portraitLua).toContain("ImGui.LoadTexture");
    expect(portraitLua).toContain("ImGui.Image");
    expect(portraitLua).not.toMatch(/\b(?:Game|WorldToScreen|GetCameraComponent)\b/);

    const gameActions: readonly string[] = GAME_ACTION_NAMES;
    expect(gameActions).toContain("blackwall_pulse");
    expect(gameActions).toContain("lua_exec");

    for (const action of GAME_ACTION_NAMES) {
      if (action === "hud_effect") continue;
      expect(actionsLua).toContain(`action == "${action}"`);
    }

    // Native Settings UI integration & one-click Follow System Proxy switch
    expect(settingsLua).toContain('GetMod("nativeSettings")');
    expect(settingsLua).toContain('"/capricorn_ex/proxy"');
    expect(settingsLua).toContain("followSystemProxy");

    // ImGui must only appear inside onDraw, never inside onUpdate
    const onUpdateSection = initLua.split('registerForEvent("onUpdate"')[1]?.split('registerForEvent("onDraw"')[0] ?? "";
    expect(onUpdateSection).not.toContain("ImGui.");
  });
});
