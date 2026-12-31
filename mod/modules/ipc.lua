local jsonCodec = require("modules/json_codec")

local function emptyState()
    return {
        hostOnline = false,
        lastUpdatedMs = 0,
        proxySummary = "DIRECT",
        studio = {
            live = "unavailable",
            audioEnabled = false,
            proxyRejected = false,
            textPromptAck = 0,
            textPromptResult = "idle",
            clearMemoryAck = 0
        },
        hud = {
            animation = "idle",
            glitchLevel = 0.0,
            audioLevel = 0.0,
            speaker = "none",
            captionPrimary = "",
            captionSecondary = "",
            statusBadge = "RELIC STANDBY"
        }
    }
end

local M = {
    hostToModPath = "ipc/host-to-mod.json",
    modAckPath = "ipc/mod-ack.json",
    telemetryPath = "ipc/telemetry.json",
    recentResults = {},
    hostState = emptyState()
}

local function readAll(path)
    local f = io.open(path, "r")
    if not f then
        return nil
    end
    local raw = f:read("*a")
    f:close()
    return raw
end

local function writeAll(path, content)
    if not content then return false end
    local f = io.open(path, "w")
    if not f then
        return false
    end
    f:write(content)
    f:close()
    return true
end

-- Rotate on reload and on every observed world attachment. A persisted counter
-- keeps even two reloads within the same second distinct.
local function updateSession()
    local ok, player = pcall(Game.GetPlayer)
    local attached = ok and player ~= nil
    if M.attached ~= attached then
        M.attached = attached
        local epoch = (tonumber(readAll("ipc/world-epoch")) or 0) + 1
        M.modSession = writeAll("ipc/world-epoch", tostring(epoch))
            and tostring(os.time()) .. "-" .. tostring(epoch) or ""
    end
end

function M.writeTelemetry(snapshot)
    updateSession()
    snapshot.modSession = M.modSession
    writeAll(M.telemetryPath, jsonCodec.encode(snapshot))
end

function M.pollAndExecute(actionExecutor, enabled)
    updateSession()
    local decoded = jsonCodec.decode(readAll(M.hostToModPath))
    local now = os.time() * 1000
    if type(decoded) ~= "table" or type(decoded.updatedAtMs) ~= "number" then
        if M.hostState.hostOnline and now - M.hostState.lastUpdatedMs > 5000 then
            M.hostState = emptyState()
        end
        return
    end

    if decoded.hostOnline ~= true or now - decoded.updatedAtMs > 5000 or decoded.updatedAtMs - now > 2000 then
        if M.hostState.hostOnline then M.hostState = emptyState() end
        return
    end

    local nextState = emptyState()
    nextState.hostOnline = true
    nextState.lastUpdatedMs = decoded.updatedAtMs
    -- Older hosts included the full URL. Never echo it into an overlay.
    local summary = type(decoded.proxySummary) == "string" and decoded.proxySummary or ""
    nextState.proxySummary = summary == "SYSTEM (DIRECT)" and summary
        or summary:match("^SYSTEM") or summary:match("^CUSTOM") or "DIRECT"
    for _, section in ipairs({ "hud", "studio" }) do
        if type(decoded[section]) == "table" then
            for k, default in pairs(nextState[section]) do
                if type(decoded[section][k]) == type(default) then
                    nextState[section][k] = decoded[section][k]
                end
            end
        end
    end
    M.hostState = nextState

    local commands = decoded.commands
    if type(commands) ~= "table" then
        return
    end

    if not M.lastSeqHandled then
        local ack = jsonCodec.decode(readAll(M.modAckPath))
        M.lastSeqHandled = ack and tonumber(ack.ackSeq) or 0
    end
    local executedAny = false
    for _, cmd in ipairs(commands) do
        if type(cmd) == "table" and type(cmd.seq) == "number" and cmd.seq > M.lastSeqHandled then
            local ok, outcome = false, nil
            if enabled and M.attached and M.modSession ~= "" and cmd.modSession == M.modSession
                and type(cmd.commandId) == "string" and type(cmd.hostSession) == "string"
                and type(cmd.expiresAtMs) == "number" and now < cmd.expiresAtMs then
                ok, outcome = pcall(actionExecutor, cmd.action, cmd.args or {}, cmd)
            end
            M.lastSeqHandled = cmd.seq
            executedAny = true
            local entry = {
                seq = cmd.seq, hostSession = cmd.hostSession, modSession = cmd.modSession, commandId = cmd.commandId,
                status = ok and type(outcome) == "table" and (outcome.status or (outcome.ok and "submitted" or "failed")) or "failed",
                ok = ok and (type(outcome) == "table" and outcome.ok ~= false),
                action = tostring(cmd.action or "unknown"),
                worldFact = (ok and type(outcome) == "table" and outcome.worldFact) or "指令未能执行。",
                data = (ok and type(outcome) == "table" and outcome.data) or {}
            }
            table.insert(M.recentResults, entry)
            if #M.recentResults > 24 then
                table.remove(M.recentResults, 1)
            end
        end
    end

    if executedAny then
        writeAll(M.modAckPath, jsonCodec.encode({
            ackSeq = M.lastSeqHandled,
            updatedAtMs = (os.time() * 1000) + (math.floor(os.clock() * 1000) % 1000),
            results = M.recentResults
        }))
    end
end

return M
