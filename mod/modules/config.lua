local jsonCodec = require("modules/json_codec")

local M = {
    path = "data/settings.json",
    ipcSettingsPath = "ipc/mod-settings.json",
    choices = {
        language = { "zh", "en" },
        pickupMode = { "ptt", "vad", "text" },
        proactiveChatter = { "off", "low", "normal", "chatty" },
        proxyMode = { "direct", "system", "custom" },
        hudAnchor = { "top_right", "top_left", "bottom_right", "bottom_left" },
        voice = { "coral", "marin", "quartz", "pearl", "sage", "ash" },
        voiceCloneProfile = { "capri_zh", "capri_jp", "capri_en", "custom", "off" }
    },
    ranges = {
        hudScale = { min = 0.6, max = 1.6, step = 0.05 },
        hudOpacity = { min = 0.25, max = 1, step = 0.01 }
    },
    defaults = {},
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

for key, value in pairs(M.values) do M.defaults[key] = value end

local function writeFileSafe(path, content)
    if not content then return false end
    local file = io.open(path, "w")
    if not file then
        return false
    end
    local written = file:write(content)
    local closed = file:close()
    return written ~= nil and closed ~= nil
end

function M.validProxy(url)
    if #url > 256 or url:find("[%s\\?#]") then return false end
    local authority = url:lower():gsub("^https?://", ""):gsub("/$", "")
    if authority:find("/") then return false end
    local credentials = authority:match("^([^@]+)@")
    if credentials and credentials:gsub("%%%x%x", ""):find("%%") then
        return false, "proxy_encoding"
    end
    local endpoint = authority:gsub("^[^@]+@", "")
    local host, port = endpoint:match("^(.-):(%d+)$")
    if port and (tonumber(port) < 1 or tonumber(port) > 65535) then return false end
    host = host or endpoint
    return host:match("^[%w_-][%w_.-]*$") ~= nil or host:match("^%[[%x:%.]+%]$") ~= nil
end

function M.index(key, target)
    for i, item in ipairs(M.choices[key]) do
        if item == target then return i end
    end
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
            for key, default in pairs(M.defaults) do
                local value = decoded[key]
                if type(value) == type(default) then
                    local range = M.ranges[key]
                    if range then
                        M.values[key] = math.max(range.min, math.min(range.max, value))
                    elseif key == "clearMemoryNonce" or key == "textPromptNonce" then
                        M.values[key] = math.max(0, math.floor(value))
                    elseif key == "customProxyUrl" then
                        M.values[key] = M.validProxy(value) and value or ""
                    elseif not M.choices[key] or M.index(key, value) then
                        M.values[key] = value
                    end
                end
                if value ~= nil and M.values[key] ~= value then M.loadFailed = true end
            end
        else
            M.loadFailed = true
        end
    end
    if M.values.proxyMode == "custom" and M.values.customProxyUrl == "" then
        M.values.proxyMode = "direct"
        M.loadFailed = true
    end
    M.values.pttPressed = false
    M.values.textPrompt = ""
    M.values.previewAnimation = ""
    M.syncToIpc()
    return M.values
end

function M.save()
    if not M.values.enabled or M.values.pickupMode ~= "ptt" then M.values.pttPressed = false end
    if not M.values.enabled then M.values.textPrompt = "" end
    local persistent = {}
    for key, value in pairs(M.values) do
        if key ~= "textPrompt" and key ~= "pttPressed" and key ~= "previewAnimation" and key ~= "updatedAtMs" then
            persistent[key] = value
        end
    end
    M.saveFailed = not writeFileSafe(M.path, jsonCodec.encode(persistent))
    if not M.saveFailed then M.loadFailed = false end
    return M.syncToIpc() and not M.saveFailed
end

function M.syncToIpc()
    M.values.updatedAtMs = M.nowMs()
    M.syncFailed = not writeFileSafe(M.ipcSettingsPath, jsonCodec.encode(M.values))
    return not M.syncFailed
end

return M
