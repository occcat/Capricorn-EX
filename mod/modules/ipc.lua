local jsonCodec = require("modules/json_codec")

local M = {
    hostToModPath = "ipc/host-to-mod.json",
    modAckPath = "ipc/mod-ack.json",
    telemetryPath = "ipc/telemetry.json",
    lastSeqHandled = 0,
    recentResults = {},
    hostState = {
        hostOnline = false,
        lastUpdatedMs = 0,
        proxySummary = "DIRECT",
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
    local f = io.open(path, "w")
    if not f then
        return false
    end
    f:write(content)
    f:close()
    return true
end

function M.writeTelemetry(snapshot)
    writeAll(M.telemetryPath, jsonCodec.encode(snapshot))
end

function M.pollAndExecute(actionExecutor)
    local raw = readAll(M.hostToModPath)
    local decoded = jsonCodec.decode(raw)
    if type(decoded) ~= "table" then
        return
    end

    M.hostState.hostOnline = decoded.hostOnline == true
    M.hostState.proxySummary = type(decoded.proxySummary) == "string" and decoded.proxySummary or "DIRECT"
    if type(decoded.hud) == "table" then
        for k, v in pairs(decoded.hud) do
            if M.hostState.hud[k] ~= nil then
                M.hostState.hud[k] = v
            end
        end
    end

    local commands = decoded.commands
    if type(commands) ~= "table" then
        return
    end

    local executedAny = false
    for _, cmd in ipairs(commands) do
        if type(cmd) == "table" and type(cmd.seq) == "number" and cmd.seq > M.lastSeqHandled then
            local ok, outcome = pcall(actionExecutor, cmd.action, cmd.args or {})
            M.lastSeqHandled = cmd.seq
            executedAny = true
            local entry = {
                seq = cmd.seq,
                ok = ok and (type(outcome) == "table" and outcome.ok ~= false),
                action = tostring(cmd.action or "unknown"),
                worldFact = (ok and type(outcome) == "table" and outcome.worldFact) or "神经回路指令已在宿主侧执行。",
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
