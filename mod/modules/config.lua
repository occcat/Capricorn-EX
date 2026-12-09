local jsonCodec = require("modules/json_codec")

local M = {
    path = "data/settings.json",
    ipcSettingsPath = "ipc/mod-settings.json",
    values = {
        language = "zh",
        enabled = true,
        proxyMode = "direct",
        customProxyUrl = "",
        pickupMode = "ptt",
        voice = "coral",
        voiceCloneProfile = "capri_zh",
        relicVoiceDsp = true,
        bilingualCaptions = true,
        hudVisible = true,
        hudAnchor = "top_right",
        hudScale = 1.0,
        hudOpacity = 0.88,
        allowSwarmEyes = true,
        allowBlackwall = true,
        enableLuaCodeMode = true,
        proactiveChatter = "normal",
        clearMemoryNonce = 0,
        previewAnimation = "",
        textPrompt = "",
        textPromptNonce = 0,
        pttPressed = false,
        updatedAtMs = 0
    }
}

local function writeFileSafe(path, content)
    local file = io.open(path, "w")
    if not file then
        return false
    end
    file:write(content)
    file:close()
    return true
end

function M.nowMs()
    return (os.time() * 1000) + (math.floor(os.clock() * 1000) % 1000)
end

function M.load()
    local file = io.open(M.path, "r")
    if file then
        local content = file:read("*a")
        file:close()
        local decoded = jsonCodec.decode(content)
        if type(decoded) == "table" then
            for k, v in pairs(decoded) do
                if M.values[k] ~= nil and type(M.values[k]) == type(v) then
                    M.values[k] = v
                end
            end
        end
    end
    M.values.pttPressed = false
    M.syncToIpc()
    return M.values
end

function M.save()
    M.values.updatedAtMs = M.nowMs()
    local encoded = jsonCodec.encode(M.values)
    writeFileSafe(M.path, encoded)
    writeFileSafe(M.ipcSettingsPath, encoded)
end

function M.syncToIpc()
    M.values.updatedAtMs = M.nowMs()
    writeFileSafe(M.ipcSettingsPath, jsonCodec.encode(M.values))
end

return M
