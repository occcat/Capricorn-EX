-- Capricorn-EX (摩羯 / Project Capricorn) Cyber Engine Tweaks Mod
-- OpenAI GPT-Live Voice Companion + Front-facing 2D HUD + Native Settings UI

local config = require("modules/config")
local ipc = require("modules/ipc")
local telemetry = require("modules/telemetry")
local actions = require("modules/actions")
local hud = require("modules/hud")
local settingsUi = require("modules/settings_ui")

local CapricornEX = {
    version = "0.4.0",
    overlayOpen = false,
    ipcTimer = 0.0,
    telemetryTimer = 0.0
}

registerInput("capricorn_ptt_hold", "Capricorn-EX: 按住与摩羯说话 / Push-to-Talk", function(isDown)
    config.values.pttPressed = isDown == true and config.values.enabled and config.values.pickupMode == "ptt"
    config.syncToIpc()
end)

registerHotkey("capricorn_quiet", "Capricorn-EX: 暂停或恢复主动发言 / Toggle quiet mode", function()
    telemetry.quiet = not telemetry.quiet
    print(telemetry.quiet and "[Capricorn-EX] Quiet mode on" or "[Capricorn-EX] Quiet mode off")
    ipc.writeTelemetry(telemetry.collect())
end)

registerHotkey("capricorn_toggle_hud", "Capricorn-EX: 切换摩羯全息 HUD / Toggle HUD", function()
    config.values.hudVisible = not config.values.hudVisible
    config.save()
    settingsUi.syncOptionToNative("hudVisible", config.values.hudVisible)
end)

registerForEvent("onInit", function()
    config.load()
    settingsUi.setupNativeSettings(config, hud)
    print(string.format("[Capricorn-EX] v%s initialized (proxyMode=%s)", CapricornEX.version, tostring(config.values.proxyMode)))
end)

registerForEvent("onOverlayOpen", function()
    CapricornEX.overlayOpen = true
end)

registerForEvent("onOverlayClose", function()
    CapricornEX.overlayOpen = false
    settingsUi.showProxy = false
end)

registerForEvent("onUpdate", function(delta)
    CapricornEX.ipcTimer = CapricornEX.ipcTimer + delta
    if CapricornEX.ipcTimer >= 0.05 then
        CapricornEX.ipcTimer = 0.0
        ipc.pollAndExecute(actions.execute, config.values.enabled)
        settingsUi.update(config, ipc.hostState)
    end

    if not config.values.enabled then return end
    CapricornEX.telemetryTimer = CapricornEX.telemetryTimer + delta
    if CapricornEX.telemetryTimer >= 0.50 then
        CapricornEX.telemetryTimer = 0.0
        if config.values.pttPressed then config.syncToIpc() end
        local snap = telemetry.collect()
        ipc.writeTelemetry(snap)
    end
end)

registerForEvent("onShutdown", function()
    config.values.pttPressed = false
    config.syncToIpc()
    hud.release()
end)

registerForEvent("onDraw", function()
    hud.draw(config.values, ipc.hostState, CapricornEX.overlayOpen, settingsUi.bounds)
    if CapricornEX.overlayOpen then
        settingsUi.drawStudioWindow(config, hud, ipc.hostState)
    end
end)

return CapricornEX
