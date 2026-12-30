-- Headless Cyber Engine Tweaks (CET) LuaJIT 2.1 Simulation Runtime
-- Protocol: NDJSON over stdin/stdout (strictly 1 JSON envelope per stdout line)

local H = {
    io = io,
    os = os,
    loadstring = loadstring,
    setfenv = setfenv,
    require = require,
    bit = require("bit"),
    type = type,
    tostring = tostring,
    tonumber = tonumber,
    pairs = pairs,
    ipairs = ipairs,
    next = next,
    pcall = pcall,
    xpcall = xpcall,
    error = error,
    assert = assert,
    select = select,
    unpack = unpack,
    rawget = rawget,
    rawset = rawset,
    rawequal = rawequal,
    getmetatable = getmetatable,
    setmetatable = setmetatable,
    collectgarbage = collectgarbage,
    strByte = string.byte,
    strChar = string.char,
    strSub = string.sub,
    strFind = string.find,
    strMatch = string.match,
    strGsub = string.gsub,
    strFormat = string.format,
    strLower = string.lower,
    tblInsert = table.insert,
    tblRemove = table.remove,
    tblConcat = table.concat,
    mathFloor = math.floor,
    mathMax = math.max,
    mathMin = math.min,
    mathSqrt = math.sqrt,
    mathSin = math.sin,
    mathCos = math.cos,
    mathRad = math.rad,
    mathHuge = math.huge,
}

local HOST_LUA_VERSION = (H.type(jit) == "table" and H.type(jit.version) == "string")
    and jit.version
    or _VERSION

-- Prevent any accidental host global print from polluting stdout protocol stream
local pendingLogs = {}
local jsonArrays = H.setmetatable({}, { __mode = "k" })
local JSON_NULL = {}

local function markJsonArray(t)
    jsonArrays[t] = true
    return t
end

markJsonArray(pendingLogs)

local function appendLog(msg)
    H.tblInsert(pendingLogs, H.tostring(msg))
end

local function formatPrintArgs(...)
    local n = H.select("#", ...)
    if n == 0 then
        return ""
    end
    local parts = {}
    for i = 1, n do
        local argi = H.select(i, ...)
        parts[i] = H.tostring(argi)
    end
    return H.tblConcat(parts, "\t")
end

print = function(...)
    appendLog(formatPrintArgs(...))
end

local function drainLogs()
    local out = markJsonArray({})
    for i = 1, #pendingLogs do
        out[i] = pendingLogs[i]
        pendingLogs[i] = nil
    end
    return out
end

-- ============================================================================
-- Pure Lua JSON Codec (UTF-8, escapes, surrogate pairs, empty array/object)
-- ============================================================================

local ESCAPE_MAP = {
    ['"'] = '\\"',
    ["\\"] = "\\\\",
    ["\b"] = "\\b",
    ["\f"] = "\\f",
    ["\n"] = "\\n",
    ["\r"] = "\\r",
    ["\t"] = "\\t",
}

local function escapeChar(c)
    return ESCAPE_MAP[c] or H.strFormat("\\u%04x", H.strByte(c))
end

local function encodeJsonString(s)
    return '"' .. H.strGsub(s, '[%z\1-\31\\"]', escapeChar) .. '"'
end

local ARRAY_HINT_KEYS = {
    events = true,
    results = true,
    commands = true,
    logs = true,
    windowsDrawn = true,
    textsDrawn = true,
    unlockedVehicles = true,
    npcs = true,
    devices = true,
    statusEffects = true,
    nativeSettingsTabs = true,
    nativeSettingsSubcategories = true,
    nativeSettingsOptions = true,
    nativeSettingsPaths = true,
}

local function encodeJsonValue(val, visited, parentKey)
    if val == nil or val == JSON_NULL then
        return "null"
    end

    local tv = H.type(val)
    if tv == "boolean" then
        return val and "true" or "false"
    end

    if tv == "number" then
        if val ~= val or val == H.mathHuge or val == -H.mathHuge then
            return "null"
        end
        if val == 0 then
            return "0"
        end
        if val == H.mathFloor(val) and val >= -9007199254740991 and val <= 9007199254740991 then
            return H.strFormat("%.0f", val)
        end
        local s = H.tostring(val)
        return (H.strGsub(s, ",", "."))
    end

    if tv == "string" then
        return encodeJsonString(val)
    end

    if tv == "table" then
        if visited[val] then
            H.error("Cannot JSON encode cyclic table", 2)
        end
        visited[val] = true

        if jsonArrays[val] then
            local n = #val
            if n == 0 then
                visited[val] = nil
                return "[]"
            end
            local items = {}
            for i = 1, n do
                items[i] = encodeJsonValue(val[i], visited, nil)
            end
            visited[val] = nil
            return "[" .. H.tblConcat(items, ",") .. "]"
        end

        local count = 0
        local isSeq = true
        for k, _ in H.pairs(val) do
            count = count + 1
            if H.type(k) ~= "number" or k < 1 or k ~= H.mathFloor(k) then
                isSeq = false
            end
        end

        if count == 0 then
            visited[val] = nil
            if parentKey and ARRAY_HINT_KEYS[parentKey] then
                return "[]"
            end
            return "{}"
        end

        if isSeq then
            for i = 1, count do
                if H.rawget(val, i) == nil then
                    isSeq = false
                    break
                end
            end
        end

        if isSeq then
            local items = {}
            for i = 1, count do
                items[i] = encodeJsonValue(val[i], visited, nil)
            end
            visited[val] = nil
            return "[" .. H.tblConcat(items, ",") .. "]"
        end

        local entries = {}
        for k, v in H.pairs(val) do
            local ks = H.tostring(k)
            H.tblInsert(entries, encodeJsonString(ks) .. ":" .. encodeJsonValue(v, visited, ks))
        end
        visited[val] = nil
        return "{" .. H.tblConcat(entries, ",") .. "}"
    end

    H.error("Unsupported JSON value type: " .. tv, 2)
end

local function encodeJson(val)
    return encodeJsonValue(val, {}, nil)
end

local function codepointToUtf8(cp)
    if cp <= 0x7F then
        return H.strChar(cp)
    elseif cp <= 0x7FF then
        local b1 = 0xC0 + H.mathFloor(cp / 0x40)
        local b2 = 0x80 + (cp % 0x40)
        return H.strChar(b1, b2)
    elseif cp <= 0xFFFF then
        local b1 = 0xE0 + H.mathFloor(cp / 0x1000)
        local b2 = 0x80 + (H.mathFloor(cp / 0x40) % 0x40)
        local b3 = 0x80 + (cp % 0x40)
        return H.strChar(b1, b2, b3)
    elseif cp <= 0x10FFFF then
        local b1 = 0xF0 + H.mathFloor(cp / 0x40000)
        local b2 = 0x80 + (H.mathFloor(cp / 0x1000) % 0x40)
        local b3 = 0x80 + (H.mathFloor(cp / 0x40) % 0x40)
        local b4 = 0x80 + (cp % 0x40)
        return H.strChar(b1, b2, b3, b4)
    end
    return ""
end

local UNESCAPE_SIMPLE = {
    ['"'] = '"',
    ["\\"] = "\\",
    ["/"] = "/",
    ["b"] = "\b",
    ["f"] = "\f",
    ["n"] = "\n",
    ["r"] = "\r",
    ["t"] = "\t",
}

local function decodeJsonInternal(str, nullSentinel)
    if H.type(str) ~= "string" then
        H.error("Expected JSON string", 2)
    end
    local len = #str
    local pos = 1

    local function skipWs()
        while pos <= len do
            local b = H.strByte(str, pos)
            if b == 32 or b == 9 or b == 10 or b == 13 then
                pos = pos + 1
            else
                break
            end
        end
    end

    local parseValue

    local function parseString()
        pos = pos + 1 -- skip opening '"'
        local chunks = {}
        local chunkStart = pos

        while pos <= len do
            local b = H.strByte(str, pos)
            if b == 34 then -- '"'
                if pos > chunkStart then
                    H.tblInsert(chunks, H.strSub(str, chunkStart, pos - 1))
                end
                pos = pos + 1
                return H.tblConcat(chunks)
            elseif b == 92 then -- '\'
                if pos > chunkStart then
                    H.tblInsert(chunks, H.strSub(str, chunkStart, pos - 1))
                end
                pos = pos + 1
                if pos > len then
                    H.error("Unterminated escape in JSON string at " .. pos)
                end
                local esc = H.strSub(str, pos, pos)
                local simple = UNESCAPE_SIMPLE[esc]
                if simple then
                    H.tblInsert(chunks, simple)
                    pos = pos + 1
                elseif esc == "u" then
                    local hex = H.strSub(str, pos + 1, pos + 4)
                    if #hex ~= 4 or not H.strMatch(hex, "^%x%x%x%x$") then
                        H.error("Invalid unicode escape at " .. pos)
                    end
                    local cp = H.tonumber(hex, 16)
                    pos = pos + 5
                    if cp >= 0xD800 and cp <= 0xDBFF then
                        if H.strSub(str, pos, pos + 1) == "\\u" then
                            local hex2 = H.strSub(str, pos + 2, pos + 5)
                            if #hex2 == 4 and H.strMatch(hex2, "^%x%x%x%x$") then
                                local low = H.tonumber(hex2, 16)
                                if low >= 0xDC00 and low <= 0xDFFF then
                                    cp = 0x10000 + ((cp - 0xD800) * 0x400) + (low - 0xDC00)
                                    pos = pos + 6
                                end
                            end
                        end
                    end
                    H.tblInsert(chunks, codepointToUtf8(cp))
                else
                    H.error("Invalid escape character '" .. esc .. "' at " .. pos)
                end
                chunkStart = pos
            elseif b < 32 then
                H.error("Control character in JSON string at " .. pos)
            else
                pos = pos + 1
            end
        end

        H.error("Unterminated JSON string")
    end

    local function parseNumber()
        local numStr = H.strMatch(str, "^-?%d+%.?%d*[eE]?[+-]?%d*", pos)
        if not numStr or numStr == "" then
            H.error("Invalid number at " .. pos)
        end
        local n = H.tonumber(numStr)
        if not n then
            H.error("Malformed number '" .. numStr .. "' at " .. pos)
        end
        pos = pos + #numStr
        return n
    end

    local function parseArray()
        pos = pos + 1 -- skip '['
        local arr = markJsonArray({})
        skipWs()
        if pos <= len and H.strByte(str, pos) == 93 then -- ']'
            pos = pos + 1
            return arr
        end
        local idx = 1
        while true do
            skipWs()
            local val = parseValue()
            arr[idx] = val
            idx = idx + 1
            skipWs()
            local b = H.strByte(str, pos)
            if b == 44 then -- ','
                pos = pos + 1
            elseif b == 93 then -- ']'
                pos = pos + 1
                return arr
            else
                H.error("Expected ',' or ']' in array at " .. pos)
            end
        end
    end

    local function parseObject()
        pos = pos + 1 -- skip '{'
        local obj = {}
        skipWs()
        if pos <= len and H.strByte(str, pos) == 125 then -- '}'
            pos = pos + 1
            return obj
        end
        while true do
            skipWs()
            if H.strByte(str, pos) ~= 34 then
                H.error("Expected string key in object at " .. pos)
            end
            local key = parseString()
            skipWs()
            if H.strByte(str, pos) ~= 58 then -- ':'
                H.error("Expected ':' after key at " .. pos)
            end
            pos = pos + 1
            skipWs()
            local val = parseValue()
            obj[key] = val
            skipWs()
            local b = H.strByte(str, pos)
            if b == 44 then -- ','
                pos = pos + 1
            elseif b == 125 then -- '}'
                pos = pos + 1
                return obj
            else
                H.error("Expected ',' or '}' in object at " .. pos)
            end
        end
    end

    parseValue = function()
        skipWs()
        if pos > len then
            H.error("Unexpected end of JSON input")
        end
        local b = H.strByte(str, pos)
        if b == 34 then -- '"'
            return parseString()
        elseif b == 123 then -- '{'
            return parseObject()
        elseif b == 91 then -- '['
            return parseArray()
        elseif b == 116 then -- 'true'
            if H.strSub(str, pos, pos + 3) == "true" then
                pos = pos + 4
                return true
            end
            H.error("Invalid literal at " .. pos)
        elseif b == 102 then -- 'false'
            if H.strSub(str, pos, pos + 4) == "false" then
                pos = pos + 5
                return false
            end
            H.error("Invalid literal at " .. pos)
        elseif b == 110 then -- 'null'
            if H.strSub(str, pos, pos + 3) == "null" then
                pos = pos + 4
                return nullSentinel
            end
            H.error("Invalid literal at " .. pos)
        elseif b == 45 or (b >= 48 and b <= 57) then
            return parseNumber()
        else
            H.error("Unexpected token '" .. H.strSub(str, pos, pos) .. "' at " .. pos)
        end
    end

    local result = parseValue()
    skipWs()
    if pos <= len then
        H.error("Trailing characters in JSON at " .. pos)
    end
    return result
end

local function sendStdoutEnvelope(tbl)
    local encoded = encodeJson(tbl)
    H.io.stdout:write(encoded .. "\n")
    H.io.stdout:flush()
end

-- ============================================================================
-- CLI Argument Parsing (--mod-root <dir> --sandbox-root <dir>)
-- ============================================================================

local modRoot = nil
local sandboxRoot = nil

do
    local argv = arg or {}
    local i = 1
    while i <= #argv do
        local a = argv[i]
        if a == "--mod-root" then
            modRoot = argv[i + 1]
            i = i + 2
        elseif H.strSub(a, 1, 11) == "--mod-root=" then
            modRoot = H.strSub(a, 12)
            i = i + 1
        elseif a == "--sandbox-root" then
            sandboxRoot = argv[i + 1]
            i = i + 2
        elseif H.strSub(a, 1, 15) == "--sandbox-root=" then
            sandboxRoot = H.strSub(a, 16)
            i = i + 1
        else
            i = i + 1
        end
    end
end

local function stripTrailingSlash(p)
    if H.type(p) ~= "string" or p == "" then
        return nil
    end
    if #p > 1 then
        p = H.strGsub(p, "/+$", "")
    end
    return p
end

modRoot = stripTrailingSlash(modRoot)
sandboxRoot = stripTrailingSlash(sandboxRoot)

if not modRoot or not sandboxRoot then
    sendStdoutEnvelope({
        ready = false,
        error = "Missing required CLI arguments: --mod-root <dir> --sandbox-root <dir>",
    })
    H.os.exit(1)
end

-- ============================================================================
-- Polyfills: rawlen & bit32 (from LuaJIT require("bit"))
-- ============================================================================

local sbRawlen = rawlen or function(v)
    local tv = H.type(v)
    if tv ~= "table" and tv ~= "string" then
        H.error("bad argument #1 to 'rawlen' (table or string expected, got " .. tv .. ")", 2)
    end
    return #v
end

local function toUint32(x)
    local n = H.tonumber(x)
    if not n then
        H.error("bad argument to bit32 (number expected)", 3)
    end
    local sb = H.bit.tobit(n)
    if sb < 0 then
        return sb + 4294967296
    end
    return sb
end

local sbBit32 = {}

function sbBit32.band(...)
    local n = H.select("#", ...)
    if n == 0 then
        return 4294967295
    end
    local first = H.select(1, ...)
    local acc = H.bit.tobit(H.tonumber(first) or H.error("number expected", 2))
    for i = 2, n do
        local argi = H.select(i, ...)
        local v = H.tonumber(argi) or H.error("number expected", 2)
        acc = H.bit.band(acc, H.bit.tobit(v))
    end
    if acc < 0 then
        return acc + 4294967296
    end
    return acc
end

function sbBit32.bor(...)
    local n = H.select("#", ...)
    if n == 0 then
        return 0
    end
    local first = H.select(1, ...)
    local acc = H.bit.tobit(H.tonumber(first) or H.error("number expected", 2))
    for i = 2, n do
        local argi = H.select(i, ...)
        local v = H.tonumber(argi) or H.error("number expected", 2)
        acc = H.bit.bor(acc, H.bit.tobit(v))
    end
    if acc < 0 then
        return acc + 4294967296
    end
    return acc
end

function sbBit32.bxor(...)
    local n = H.select("#", ...)
    if n == 0 then
        return 0
    end
    local first = H.select(1, ...)
    local acc = H.bit.tobit(H.tonumber(first) or H.error("number expected", 2))
    for i = 2, n do
        local argi = H.select(i, ...)
        local v = H.tonumber(argi) or H.error("number expected", 2)
        acc = H.bit.bxor(acc, H.bit.tobit(v))
    end
    if acc < 0 then
        return acc + 4294967296
    end
    return acc
end

function sbBit32.bnot(x)
    local v = H.tonumber(x) or H.error("number expected", 2)
    return toUint32(H.bit.bnot(H.bit.tobit(v)))
end

function sbBit32.btest(...)
    return sbBit32.band(...) ~= 0
end

function sbBit32.lshift(x, disp)
    local u = toUint32(x)
    local d = H.mathFloor(H.tonumber(disp) or H.error("number expected", 2))
    if d < 0 then
        return sbBit32.rshift(u, -d)
    end
    if d >= 32 then
        return 0
    end
    if d == 0 then
        return u
    end
    return toUint32(H.bit.lshift(H.bit.tobit(u), d))
end

function sbBit32.rshift(x, disp)
    local u = toUint32(x)
    local d = H.mathFloor(H.tonumber(disp) or H.error("number expected", 2))
    if d < 0 then
        return sbBit32.lshift(u, -d)
    end
    if d >= 32 then
        return 0
    end
    if d == 0 then
        return u
    end
    return toUint32(H.bit.rshift(H.bit.tobit(u), d))
end

function sbBit32.arshift(x, disp)
    local u = toUint32(x)
    local d = H.mathFloor(H.tonumber(disp) or H.error("number expected", 2))
    if d < 0 then
        return sbBit32.lshift(u, -d)
    end
    local signed = H.bit.tobit(u)
    if d >= 32 then
        return signed < 0 and 4294967295 or 0
    end
    if d == 0 then
        return u
    end
    return toUint32(H.bit.arshift(signed, d))
end

function sbBit32.lrotate(x, disp)
    local u = toUint32(x)
    local d = H.mathFloor(H.tonumber(disp) or H.error("number expected", 2)) % 32
    if d == 0 then
        return u
    end
    return toUint32(H.bit.rol(H.bit.tobit(u), d))
end

function sbBit32.rrotate(x, disp)
    local u = toUint32(x)
    local d = H.mathFloor(H.tonumber(disp) or H.error("number expected", 2)) % 32
    if d == 0 then
        return u
    end
    return toUint32(H.bit.ror(H.bit.tobit(u), d))
end

function sbBit32.extract(n, field, width)
    local u = toUint32(n)
    local f = H.mathFloor(H.tonumber(field) or H.error("number expected", 2))
    local w = (width == nil) and 1 or H.mathFloor(H.tonumber(width) or H.error("number expected", 2))
    if f < 0 then
        H.error("bad argument #2 to 'extract' (field cannot be negative)", 2)
    end
    if w <= 0 then
        H.error("bad argument #3 to 'extract' (width must be positive)", 2)
    end
    if f + w > 32 then
        H.error("trying to access non-existent bits", 2)
    end
    local shifted = sbBit32.rshift(u, f)
    if w == 32 then
        return shifted
    end
    local mask = (2 ^ w) - 1
    return sbBit32.band(shifted, mask)
end

function sbBit32.replace(n, v, field, width)
    local u = toUint32(n)
    local rep = toUint32(v)
    local f = H.mathFloor(H.tonumber(field) or H.error("number expected", 2))
    local w = (width == nil) and 1 or H.mathFloor(H.tonumber(width) or H.error("number expected", 2))
    if f < 0 then
        H.error("bad argument #3 to 'replace' (field cannot be negative)", 2)
    end
    if w <= 0 then
        H.error("bad argument #4 to 'replace' (width must be positive)", 2)
    end
    if f + w > 32 then
        H.error("trying to access non-existent bits", 2)
    end
    if w == 32 then
        return rep
    end
    local mask = (2 ^ w) - 1
    local clearMask = sbBit32.bnot(sbBit32.lshift(mask, f))
    local inserted = sbBit32.lshift(sbBit32.band(rep, mask), f)
    return sbBit32.bor(sbBit32.band(u, clearMask), inserted)
end

-- ============================================================================
-- Simulation Clock, UI State, NativeSettings State & World State
-- ============================================================================

local simTimeSec = 0.0

local uiState = {
    overlayOpen = false,
    lastFrameDrawCalls = 0,
    windowsDrawn = markJsonArray({}),
    textsDrawn = markJsonArray({}),
    colorButtonsDrawn = 0,
}

local nativeSettingsState = {
    tabs = markJsonArray({}),
    tabSet = {},
    subcategories = markJsonArray({}),
    subSet = {},
    paths = markJsonArray({}),
    pathSet = {},
    options = markJsonArray({}),
}

local function resetNativeSettingsState()
    nativeSettingsState.tabs = markJsonArray({})
    nativeSettingsState.tabSet = {}
    nativeSettingsState.subcategories = markJsonArray({})
    nativeSettingsState.subSet = {}
    nativeSettingsState.paths = markJsonArray({})
    nativeSettingsState.pathSet = {}
    nativeSettingsState.options = markJsonArray({})
end

local DEFAULT_TWEAK_FLATS = {
    ["Items.Preset_Katana_Saburo.isIconic"] = true,
    ["Items.HauntedCyberdeck_Legendary.memory"] = 16,
    ["Items.Preset_Borg4a_HauntedGun.dps"] = 980,
    ["Player.MaxCarryCapacity"] = 450,
}

local world = {
    inGame = true,
    inMenu = false,
    inCombat = false,
    health = 100,
    maxHealth = 100,
    stamina = 100,
    armor = 100,
    eddies = 5000,
    level = 30,
    streetCred = 40,
    wantedStars = 0,
    district = "Watson",
    activeWeapon = "Items.Preset_Katana_Saburo",
    inVehicle = false,
    vehicleName = "",
    unlockedVehicles = markJsonArray({}),
    spawnedVehicle = "",
    gameHour = 21,
    gameMinute = 30,
    timeDilation = 1.0,
    timeDilationReason = "",
    weather = "24h_weather_sunny",
    position = { x = -1382.5, y = 1271.0, z = 123.1 },
    yawDeg = 0.0,
    inventory = {
        ["Items.money"] = 5000,
        ["Items.Preset_Katana_Saburo"] = 1,
    },
    questFacts = {},
    tweakFlats = {
        ["Items.Preset_Katana_Saburo.isIconic"] = DEFAULT_TWEAK_FLATS["Items.Preset_Katana_Saburo.isIconic"],
        ["Items.HauntedCyberdeck_Legendary.memory"] = DEFAULT_TWEAK_FLATS["Items.HauntedCyberdeck_Legendary.memory"],
        ["Items.Preset_Borg4a_HauntedGun.dps"] = DEFAULT_TWEAK_FLATS["Items.Preset_Borg4a_HauntedGun.dps"],
        ["Player.MaxCarryCapacity"] = DEFAULT_TWEAK_FLATS["Player.MaxCarryCapacity"],
    },
    lookAtEntityId = nil,
    npcs = markJsonArray({}),
    devices = markJsonArray({}),
    blackwallPulseCount = 0,
}

local activeGarageVehicle = ""

local function normalizeVector3(v, fallback)
    local fb = fallback or { x = 0, y = 0, z = 0 }
    if H.type(v) ~= "table" then
        return { x = fb.x, y = fb.y, z = fb.z }
    end
    return {
        x = H.tonumber(v.x) or fb.x,
        y = H.tonumber(v.y) or fb.y,
        z = H.tonumber(v.z) or fb.z,
    }
end

local function normalizeNpcRecord(raw, idx)
    local r = H.type(raw) == "table" and raw or {}
    local effects = markJsonArray({})
    if H.type(r.statusEffects) == "table" then
        for _, eff in H.ipairs(r.statusEffects) do
            if H.type(eff) == "string" and eff ~= "" then
                H.tblInsert(effects, eff)
            end
        end
    end
    local maxHp = H.mathMax(1, H.tonumber(r.maxHealth) or 100)
    local isDead = (r.isDead == true)
    local hpPct = H.tonumber(r.healthPercent)
    if hpPct == nil then
        hpPct = isDead and 0 or 100
    end
    hpPct = H.mathMax(0, H.mathMin(100, hpPct))
    if hpPct <= 0 then
        isDead = true
    end
    return {
        entityId = H.mathFloor(H.tonumber(r.entityId) or (100 + idx)),
        name = H.type(r.name) == "string" and r.name or ("NPC_" .. H.tostring(idx)),
        archetype = H.type(r.archetype) == "string" and r.archetype or "human",
        isHostile = (r.isHostile == true),
        isDead = isDead,
        healthPercent = hpPct,
        maxHealth = maxHp,
        position = normalizeVector3(r.position, { x = 0, y = 0, z = 0 }),
        forward = normalizeVector3(r.forward, { x = 0, y = 1, z = 0 }),
        statusEffects = effects,
    }
end

local function normalizeDeviceRecord(raw, idx)
    local r = H.type(raw) == "table" and raw or {}
    return {
        entityId = H.mathFloor(H.tonumber(r.entityId) or (200 + idx)),
        name = H.type(r.name) == "string" and r.name or ("Device_" .. H.tostring(idx)),
        kind = H.type(r.kind) == "string" and r.kind or "camera",
        active = (r.active ~= false),
        jammed = (r.jammed == true),
        position = normalizeVector3(r.position, { x = 0, y = 0, z = 0 }),
    }
end

local function deepCopyPlainValue(v)
    if v == JSON_NULL then
        return nil
    end
    if H.type(v) ~= "table" then
        return v
    end
    local out = {}
    if jsonArrays[v] then
        markJsonArray(out)
        for i = 1, #v do
            out[i] = deepCopyPlainValue(v[i])
        end
        return out
    end
    for k, val in H.pairs(v) do
        out[k] = deepCopyPlainValue(val)
    end
    return out
end

local function buildWorldSnapshot()
    local invCopy = {}
    for k, v in H.pairs(world.inventory) do
        if H.type(k) == "string" and H.type(v) == "number" then
            invCopy[k] = v
        end
    end

    local factsCopy = {}
    for k, v in H.pairs(world.questFacts) do
        if H.type(k) == "string" and H.type(v) == "number" then
            factsCopy[k] = v
        end
    end

    local flatsCopy = {}
    for k, v in H.pairs(world.tweakFlats) do
        if H.type(k) == "string" then
            flatsCopy[k] = (v == nil) and JSON_NULL or deepCopyPlainValue(v)
        end
    end

    local unlockedCopy = markJsonArray({})
    for i = 1, #world.unlockedVehicles do
        unlockedCopy[i] = H.tostring(world.unlockedVehicles[i])
    end

    local npcsCopy = markJsonArray({})
    for i = 1, #world.npcs do
        local npc = world.npcs[i]
        local effCopy = markJsonArray({})
        for j = 1, #npc.statusEffects do
            effCopy[j] = H.tostring(npc.statusEffects[j])
        end
        npcsCopy[i] = {
            entityId = npc.entityId,
            name = npc.name,
            archetype = npc.archetype,
            isHostile = npc.isHostile == true,
            isDead = npc.isDead == true,
            healthPercent = npc.healthPercent,
            maxHealth = npc.maxHealth,
            position = { x = npc.position.x, y = npc.position.y, z = npc.position.z },
            forward = { x = npc.forward.x, y = npc.forward.y, z = npc.forward.z },
            statusEffects = effCopy,
        }
    end

    local devicesCopy = markJsonArray({})
    for i = 1, #world.devices do
        local dev = world.devices[i]
        devicesCopy[i] = {
            entityId = dev.entityId,
            name = dev.name,
            kind = dev.kind,
            active = dev.active == true,
            jammed = dev.jammed == true,
            position = { x = dev.position.x, y = dev.position.y, z = dev.position.z },
        }
    end

    return {
        inGame = world.inGame == true,
        inMenu = world.inMenu == true,
        inCombat = world.inCombat == true,
        health = world.health,
        maxHealth = world.maxHealth,
        stamina = world.stamina,
        armor = world.armor,
        eddies = world.eddies,
        level = world.level,
        streetCred = world.streetCred,
        wantedStars = world.wantedStars,
        district = world.district,
        activeWeapon = world.activeWeapon,
        inVehicle = world.inVehicle == true,
        vehicleName = world.vehicleName,
        unlockedVehicles = unlockedCopy,
        spawnedVehicle = world.spawnedVehicle,
        gameHour = world.gameHour,
        gameMinute = world.gameMinute,
        timeDilation = world.timeDilation,
        timeDilationReason = world.timeDilationReason,
        weather = world.weather,
        position = { x = world.position.x, y = world.position.y, z = world.position.z },
        yawDeg = world.yawDeg,
        inventory = invCopy,
        questFacts = factsCopy,
        tweakFlats = flatsCopy,
        lookAtEntityId = (world.lookAtEntityId ~= nil) and world.lookAtEntityId or JSON_NULL,
        npcs = npcsCopy,
        devices = devicesCopy,
        blackwallPulseCount = world.blackwallPulseCount,
    }
end

local function applyWorldPatch(patch)
    if H.type(patch) ~= "table" then
        return buildWorldSnapshot()
    end

    if H.type(patch.inGame) == "boolean" then world.inGame = patch.inGame end
    if H.type(patch.inMenu) == "boolean" then world.inMenu = patch.inMenu end
    if H.type(patch.inCombat) == "boolean" then world.inCombat = patch.inCombat end
    if H.type(patch.inVehicle) == "boolean" then world.inVehicle = patch.inVehicle end

    if H.type(patch.maxHealth) == "number" then world.maxHealth = H.mathMax(1, patch.maxHealth) end
    if H.type(patch.health) == "number" then world.health = H.mathMax(0, patch.health) end
    if H.type(patch.stamina) == "number" then world.stamina = H.mathMax(0, patch.stamina) end
    if H.type(patch.armor) == "number" then world.armor = H.mathMax(0, patch.armor) end
    if H.type(patch.level) == "number" then world.level = H.mathMax(1, H.mathFloor(patch.level)) end
    if H.type(patch.streetCred) == "number" then world.streetCred = H.mathMax(1, H.mathFloor(patch.streetCred)) end
    if H.type(patch.wantedStars) == "number" then
        world.wantedStars = H.mathMax(0, H.mathMin(5, H.mathFloor(patch.wantedStars)))
    end
    if H.type(patch.gameHour) == "number" then world.gameHour = H.mathFloor(patch.gameHour) % 24 end
    if H.type(patch.gameMinute) == "number" then world.gameMinute = H.mathFloor(patch.gameMinute) % 60 end
    if H.type(patch.timeDilation) == "number" then world.timeDilation = patch.timeDilation end
    if H.type(patch.yawDeg) == "number" then world.yawDeg = patch.yawDeg end
    if H.type(patch.blackwallPulseCount) == "number" then
        world.blackwallPulseCount = H.mathMax(0, H.mathFloor(patch.blackwallPulseCount))
    end

    if H.type(patch.district) == "string" then world.district = patch.district end
    if H.type(patch.activeWeapon) == "string" then world.activeWeapon = patch.activeWeapon end
    if H.type(patch.vehicleName) == "string" then world.vehicleName = patch.vehicleName end
    if H.type(patch.spawnedVehicle) == "string" then world.spawnedVehicle = patch.spawnedVehicle end
    if H.type(patch.timeDilationReason) == "string" then world.timeDilationReason = patch.timeDilationReason end
    if H.type(patch.weather) == "string" then world.weather = patch.weather end

    if H.type(patch.position) == "table" then
        world.position = normalizeVector3(patch.position, world.position)
    end

    if H.type(patch.unlockedVehicles) == "table" then
        local uv = markJsonArray({})
        for _, v in H.ipairs(patch.unlockedVehicles) do
            if H.type(v) == "string" and v ~= "" then
                H.tblInsert(uv, v)
            end
        end
        world.unlockedVehicles = uv
    end

    if H.type(patch.inventory) == "table" then
        local nextInv = {}
        for k, v in H.pairs(patch.inventory) do
            if H.type(k) == "string" and H.type(v) == "number" then
                nextInv[k] = H.mathFloor(v)
            end
        end
        world.inventory = nextInv
        if patch.eddies == nil and H.type(nextInv["Items.money"]) == "number" then
            world.eddies = H.mathMax(0, nextInv["Items.money"])
        end
    end

    if H.type(patch.eddies) == "number" then
        world.eddies = H.mathMax(0, H.mathFloor(patch.eddies))
    end
    world.inventory["Items.money"] = world.eddies

    if H.type(patch.questFacts) == "table" then
        local nextFacts = {}
        for k, v in H.pairs(patch.questFacts) do
            if H.type(k) == "string" and H.type(v) == "number" then
                nextFacts[k] = H.mathFloor(v)
            end
        end
        world.questFacts = nextFacts
    end

    if H.type(patch.tweakFlats) == "table" then
        for k, v in H.pairs(patch.tweakFlats) do
            if H.type(k) == "string" then
                if v == JSON_NULL then
                    world.tweakFlats[k] = nil
                else
                    world.tweakFlats[k] = deepCopyPlainValue(v)
                end
            end
        end
    end

    if patch.lookAtEntityId == JSON_NULL then
        world.lookAtEntityId = nil
    elseif H.type(patch.lookAtEntityId) == "number" then
        world.lookAtEntityId = H.mathFloor(patch.lookAtEntityId)
    end

    if H.type(patch.npcs) == "table" then
        local nextNpcs = markJsonArray({})
        for i, item in H.ipairs(patch.npcs) do
            nextNpcs[i] = normalizeNpcRecord(item, i)
        end
        world.npcs = nextNpcs
    end

    if H.type(patch.devices) == "table" then
        local nextDevs = markJsonArray({})
        for i, item in H.ipairs(patch.devices) do
            nextDevs[i] = normalizeDeviceRecord(item, i)
        end
        world.devices = nextDevs
    end

    return buildWorldSnapshot()
end

-- ============================================================================
-- Sandboxed Filesystem Helpers (strictly inside sandboxRoot / modRoot)
-- ============================================================================

local function normalizeRelativePath(rawPath, allowDotLua)
    if H.type(rawPath) ~= "string" or rawPath == "" then
        return nil
    end
    if H.strFind(rawPath, "%z") then
        return nil
    end
    local first = H.strSub(rawPath, 1, 1)
    if first == "/" or first == "\\" or first == "~" then
        return nil
    end
    if H.strFind(rawPath, ":", 1, true) then
        return nil
    end
    local unified = H.strGsub(rawPath, "\\", "/")
    local segments = {}
    for seg in string.gmatch(unified, "[^/]+") do
        if seg == ".." then
            return nil
        elseif seg ~= "." and seg ~= "" then
            H.tblInsert(segments, seg)
        end
    end
    if #segments == 0 then
        return nil
    end
    return H.tblConcat(segments, "/")
end

local function resolveSandboxFilePath(relPath)
    local norm = normalizeRelativePath(relPath)
    if not norm then
        return nil
    end
    return sandboxRoot .. "/" .. norm
end

local function hostPathExists(absPath)
    local f, _, errCode = H.io.open(absPath, "rb")
    if f ~= nil then
        f:close()
        return true
    end
    if errCode ~= nil and errCode ~= 2 then
        return true
    end
    return false
end

local function sbIoOpen(relPath, mode)
    local resolved = resolveSandboxFilePath(relPath)
    if not resolved then
        return nil, "Invalid or forbidden sandbox path"
    end
    local m = (mode == nil) and "r" or mode
    if H.type(m) ~= "string" then
        return nil, "Invalid mode"
    end
    return H.io.open(resolved, m)
end

local function sbOsRemove(relPath)
    local resolved = resolveSandboxFilePath(relPath)
    if not resolved then
        return nil, "Argument path is invalid!"
    end
    return H.os.remove(resolved)
end

local function sbOsRename(oldPath, newPath)
    local resolvedOld = resolveSandboxFilePath(oldPath)
    if not resolvedOld then
        return nil, "Argument oldPath is invalid!"
    end
    local resolvedNew = resolveSandboxFilePath(newPath)
    if not resolvedNew then
        return nil, "Argument newPath is invalid!"
    end
    -- Match official CET LuaSandbox.cpp: fail if target newPath already exists!
    if hostPathExists(resolvedNew) then
        return nil, "Argument newPath is invalid!"
    end
    return H.os.rename(resolvedOld, resolvedNew)
end

-- ============================================================================
-- CET Events, Hotkeys, Inputs, NativeSettings & ImGui
-- ============================================================================

local eventHandlers = {}
local hotkeys = {}
local inputs = {}

local function fireEvent(eventName, ...)
    local list = eventHandlers[eventName]
    if not list then
        return
    end
    for i = 1, #list do
        local ok, err = H.pcall(list[i], ...)
        if not ok then
            appendLog(H.strFormat("[CET][%s] Error: %s", H.tostring(eventName), H.tostring(err)))
        end
    end
end

local function sbRegisterForEvent(eventName, callback)
    if H.type(eventName) ~= "string" or H.type(callback) ~= "function" then
        return
    end
    if not eventHandlers[eventName] then
        eventHandlers[eventName] = {}
    end
    H.tblInsert(eventHandlers[eventName], callback)
end

local function sbRegisterHotkey(id, descOrCb, maybeCb)
    if H.type(id) ~= "string" or id == "" then
        return
    end
    local desc = ""
    local cb = nil
    if H.type(descOrCb) == "function" then
        cb = descOrCb
    elseif H.type(maybeCb) == "function" then
        desc = H.tostring(descOrCb or "")
        cb = maybeCb
    end
    if cb then
        hotkeys[id] = { id = id, description = desc, callback = cb }
    end
end

local function sbRegisterInput(id, descOrCb, maybeCb)
    if H.type(id) ~= "string" or id == "" then
        return
    end
    local desc = ""
    local cb = nil
    if H.type(descOrCb) == "function" then
        cb = descOrCb
    elseif H.type(maybeCb) == "function" then
        desc = H.tostring(descOrCb or "")
        cb = maybeCb
    end
    if cb then
        inputs[id] = { id = id, description = desc, callback = cb }
    end
end

-- NativeSettings mock ("nativeSettings" via GetMod)
local nativeSettingsMod = {}

local function stripNsSelf(a1, ...)
    if a1 == nativeSettingsMod then
        return ...
    end
    return a1, ...
end

local function addUniqueString(arr, setTbl, s)
    if not setTbl[s] then
        setTbl[s] = true
        H.tblInsert(arr, s)
    end
end

local function removeStringFromList(arr, setTbl, target)
    if not setTbl[target] then
        return
    end
    setTbl[target] = nil
    for i = #arr, 1, -1 do
        if arr[i] == target then
            H.tblRemove(arr, i)
        end
    end
end

function nativeSettingsMod.pathExists(...)
    local path = stripNsSelf(...)
    if H.type(path) ~= "string" then
        return false
    end
    return nativeSettingsState.pathSet[path] == true
end

function nativeSettingsMod.addTab(...)
    local path, label = stripNsSelf(...)
    if H.type(path) ~= "string" or path == "" then
        return
    end
    addUniqueString(nativeSettingsState.tabs, nativeSettingsState.tabSet, path)
    addUniqueString(nativeSettingsState.paths, nativeSettingsState.pathSet, path)
    return { path = path, label = H.tostring(label or path) }
end

function nativeSettingsMod.addSubcategory(...)
    local path, label = stripNsSelf(...)
    if H.type(path) ~= "string" or path == "" then
        return
    end
    addUniqueString(nativeSettingsState.subcategories, nativeSettingsState.subSet, path)
    addUniqueString(nativeSettingsState.paths, nativeSettingsState.pathSet, path)
    return { path = path, label = H.tostring(label or path) }
end

function nativeSettingsMod.removeSubcategory(...)
    local path = stripNsSelf(...)
    if H.type(path) ~= "string" then
        return
    end
    removeStringFromList(nativeSettingsState.subcategories, nativeSettingsState.subSet, path)
    removeStringFromList(nativeSettingsState.paths, nativeSettingsState.pathSet, path)
    local opts = nativeSettingsState.options
    for i = #opts, 1, -1 do
        if opts[i].path == path then
            H.tblRemove(opts, i)
        end
    end
end

local function registerNativeOption(opt)
    H.tblInsert(nativeSettingsState.options, opt)
    return opt
end

function nativeSettingsMod.removeOption(opt)
    for i, item in H.ipairs(nativeSettingsState.options) do
        if item == opt then
            H.tblRemove(nativeSettingsState.options, i)
            return
        end
    end
end

function nativeSettingsMod.addSwitch(...)
    local path, label, desc, currentVal, defaultVal, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "switch",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        value = (currentVal == true),
        defaultValue = (defaultVal == true),
        callback = callback,
    })
end

function nativeSettingsMod.addRangeInt(...)
    local path, label, desc, minV, maxV, stepV, currentVal, defaultVal, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "rangeInt",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        min = H.tonumber(minV) or 0,
        max = H.tonumber(maxV) or 100,
        step = H.tonumber(stepV) or 1,
        value = H.mathFloor(H.tonumber(currentVal) or 0),
        defaultValue = H.mathFloor(H.tonumber(defaultVal) or 0),
        callback = callback,
    })
end

function nativeSettingsMod.addRangeFloat(...)
    local path, label, desc, minV, maxV, stepV, fmt, currentVal, defaultVal, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "rangeFloat",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        min = H.tonumber(minV) or 0.0,
        max = H.tonumber(maxV) or 1.0,
        step = H.tonumber(stepV) or 0.05,
        format = H.tostring(fmt or "%.2f"),
        value = H.tonumber(currentVal) or 0.0,
        defaultValue = H.tonumber(defaultVal) or 0.0,
        callback = callback,
    })
end

function nativeSettingsMod.addSelectorString(...)
    local path, label, desc, elements, currentIdx, defaultIdx, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "selectorString",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        elements = H.type(elements) == "table" and elements or {},
        value = H.mathFloor(H.tonumber(currentIdx) or 1),
        defaultValue = H.mathFloor(H.tonumber(defaultIdx) or 1),
        callback = callback,
    })
end

function nativeSettingsMod.addButton(...)
    local path, label, desc, buttonText, textSize, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "button",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        buttonText = H.tostring(buttonText or ""),
        textSize = H.tonumber(textSize) or 45,
        value = H.tostring(buttonText or ""),
        callback = callback,
    })
end

function nativeSettingsMod.addKeyBinding(...)
    local path, label, desc, currentKey, defaultKey, isHold, callback = stripNsSelf(...)
    if H.type(isHold) == "function" and callback == nil then
        callback = isHold
        isHold = false
    end
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "keyBinding",
        label = H.tostring(label or ""),
        desc = H.tostring(desc or ""),
        value = H.tostring(currentKey or ""),
        defaultValue = H.tostring(defaultKey or ""),
        isHold = (isHold == true),
        callback = callback,
    })
end

function nativeSettingsMod.addCustom(...)
    local path, callback = stripNsSelf(...)
    return registerNativeOption({
        path = H.tostring(path or ""),
        kind = "custom",
        label = "custom",
        value = JSON_NULL,
        callback = callback,
    })
end

function nativeSettingsMod.setOption(...)
    local opt, val = stripNsSelf(...)
    if H.type(opt) == "table" and opt.value ~= val then
        opt.value = val
        if opt.callback then opt.callback(val) end
    end
end

function nativeSettingsMod.getOption(...)
    local opt = stripNsSelf(...)
    if H.type(opt) == "table" then
        return opt.value
    end
    return nil
end

local registeredMods = {
    nativeSettings = nativeSettingsMod,
}

local function sbGetMod(name)
    if H.type(name) ~= "string" then
        return nil
    end
    return registeredMods[name]
end

local function sbGetVersion()
    return "v1.32.3"
end

-- ImGui & ImGui Enums
local function makeEnumTable(tbl)
    return H.setmetatable(tbl, {
        __index = function(_, key)
            H.error("Unsupported ImGui enum: " .. key)
        end,
    })
end

local sbImGuiCond = makeEnumTable({
    None = 0,
    Always = 1,
    Once = 2,
    FirstUseEver = 4,
    Appearing = 8,
})

local sbImGuiWindowFlags = makeEnumTable({
    None = 0,
    NoTitleBar = 1,
    NoResize = 2,
    NoMove = 4,
    NoScrollbar = 8,
    NoScrollWithMouse = 16,
    NoCollapse = 32,
    AlwaysAutoResize = 64,
    NoBackground = 128,
    NoSavedSettings = 256,
    NoMouseInputs = 512,
    MenuBar = 1024,
    HorizontalScrollbar = 2048,
    NoFocusOnAppearing = 4096,
    NoBringToFrontOnFocus = 8192,
    AlwaysVerticalScrollbar = 16384,
    AlwaysHorizontalScrollbar = 32768,
    AlwaysUseWindowPadding = 65536,
    NoNavInputs = 262144,
    NoNavFocus = 524288,
    UnsavedDocument = 1048576,
    NoNav = 786432,
    NoDecoration = 43,
    NoInputs = 786944,
    NoDocking = 1048576,
})

local sbImGuiStyleVar = makeEnumTable({
    Alpha = 0,
    DisabledAlpha = 1,
    WindowPadding = 2,
    WindowRounding = 3,
    WindowBorderSize = 4,
    WindowMinSize = 5,
    WindowTitleAlign = 6,
    ChildRounding = 7,
    ChildBorderSize = 8,
    PopupRounding = 9,
    PopupBorderSize = 10,
    FramePadding = 11,
    FrameRounding = 12,
    FrameBorderSize = 13,
    ItemSpacing = 14,
    ItemInnerSpacing = 15,
    IndentSpacing = 16,
    CellPadding = 17,
    ScrollbarSize = 18,
    ScrollbarRounding = 19,
    GrabMinSize = 20,
    GrabRounding = 21,
    TabRounding = 22,
    ButtonTextAlign = 23,
    SelectableTextAlign = 24,
})

local sbImGuiCol = makeEnumTable({
    Text = 0,
    TextDisabled = 1,
    WindowBg = 2,
    ChildBg = 3,
    PopupBg = 4,
    Border = 5,
    BorderShadow = 6,
    FrameBg = 7,
    FrameBgHovered = 8,
    FrameBgActive = 9,
    TitleBg = 10,
    TitleBgActive = 11,
    TitleBgCollapsed = 12,
    MenuBarBg = 13,
    ScrollbarBg = 14,
    ScrollbarGrab = 15,
    ScrollbarGrabHovered = 16,
    ScrollbarGrabActive = 17,
    CheckMark = 18,
    SliderGrab = 19,
    SliderGrabActive = 20,
    Button = 21,
    ButtonHovered = 22,
    ButtonActive = 23,
    Header = 24,
    HeaderHovered = 25,
    HeaderActive = 26,
    Separator = 27,
    SeparatorHovered = 28,
    SeparatorActive = 29,
    Tab = 33,
    TabHovered = 34,
    TabActive = 35,
    TabSelected = 35,
})

local sbImGuiColorEditFlags = makeEnumTable({
    None = 0,
    NoAlpha = 2,
    NoPicker = 4,
    NoOptions = 8,
    NoSmallPreview = 16,
    NoInputs = 32,
    NoTooltip = 64,
    NoLabel = 128,
    NoSidePreview = 256,
    NoDragDrop = 512,
    NoBorder = 1024,
})

local frameDrawCalls = 0
local frameWindows = markJsonArray({})
local frameTexts = markJsonArray({})
local frameColorButtons = 0
local imguiCursorX = 0.0
local imguiCursorY = 0.0
local imguiNextWinX = 0.0
local imguiNextWinY = 0.0
local imguiNextWinW = 400.0
local imguiNextWinH = 300.0
local imguiWinX = 0.0
local imguiWinY = 0.0
local imguiWinW = 400.0
local imguiWinH = 300.0

-- Optional frame trace for layout and interaction tests. Coordinates are in
-- screen pixels. Glyph advances approximate a monospace Latin / full-width CJK font.
local ui = { font = 16, trace = markJsonArray({}), input = {}, saved = {} }

function ui.measure(text, wrap)
    local x, maxX, lines = 0, 0, 1
    for glyph in text:gmatch("[^\128-\191][\128-\191]*") do
        local w = #glyph > 1 and ui.font or ui.font * 0.5
        if glyph == "\n" or (wrap and wrap > 0 and x + w > wrap) then
            maxX, x, lines = H.mathMax(maxX, x), 0, lines + 1
        end
        if glyph ~= "\n" then x = x + w end
    end
    return H.mathMax(maxX, x), ui.font * lines
end

function ui.record(kind, label, x, y, width, height)
    if not ui.capture then return end
    H.tblInsert(ui.trace, {
        kind = kind, label = label, x = x, y = y, width = width, height = height,
        disabled = ui.disabled > 0
    })
end

function ui.stack(name, delta)
    ui.stacks[name] = (ui.stacks[name] or 0) + delta
    H.assert(ui.stacks[name] >= 0, "ImGui stack underflow: " .. name)
end

function ui.item(kind, label, w, h)
    local width = w or ui.itemWidth or ui.measure((label:gsub("##.*", ""))) + 18
    local height = h or ui.font + 10
    ui.record(kind, label, imguiWinX + imguiCursorX, imguiWinY + imguiCursorY, width, height)
    ui.previous = { x = imguiCursorX + width, y = imguiCursorY }
    imguiCursorX, imguiCursorY = ui.padX, imguiCursorY + height + ui.spaceY
    ui.itemWidth = nil
    local key = label:match("###(.+)$") or label
    local value = ui.input[key]
    ui.input[key] = nil
    if ui.disabled == 0 then return value end
end

local function resetFrameUiMetrics()
    ui.trace = markJsonArray({})
    ui.stacks, ui.disabled, ui.disabledStack = {}, 0, {}
    ui.firstTab, ui.itemWidth, ui.previous = true, nil, nil
    ui.padX, ui.padY, ui.spaceX, ui.spaceY = 8, 8, 8, 4
    ui.styles = {}
    frameDrawCalls = 0
    frameWindows = markJsonArray({})
    frameTexts = markJsonArray({})
    frameColorButtons = 0
    imguiCursorX = 0.0
    imguiCursorY = 0.0
end

local function commitFrameUiMetrics()
    for name, count in H.pairs(ui.stacks) do
        H.assert(count == 0, "Unbalanced ImGui stack: " .. name)
    end
    uiState.lastFrameDrawCalls = frameDrawCalls
    uiState.windowsDrawn = frameWindows
    uiState.textsDrawn = frameTexts
    uiState.colorButtonsDrawn = frameColorButtons
end

local function countDraw()
    frameDrawCalls = frameDrawCalls + 1
end

local imguiCore = {
    GetTime = function()
        countDraw()
        return simTimeSec
    end,
    GetCursorPos = function()
        countDraw()
        return imguiCursorX, imguiCursorY
    end,
    GetCursorPosX = function()
        countDraw()
        return imguiCursorX
    end,
    GetCursorPosY = function()
        countDraw()
        return imguiCursorY
    end,
    SetCursorPos = function(x, y)
        countDraw()
        imguiCursorX = H.tonumber(x) or 0.0
        imguiCursorY = H.tonumber(y) or 0.0
    end,
    SetCursorPosX = function(x)
        countDraw()
        imguiCursorX = H.tonumber(x) or 0.0
    end,
    SetCursorPosY = function(y)
        countDraw()
        imguiCursorY = H.tonumber(y) or 0.0
    end,
    GetCursorScreenPos = function()
        countDraw()
        return imguiWinX + imguiCursorX, imguiWinY + imguiCursorY
    end,
    SetCursorScreenPos = function(x, y)
        countDraw()
        imguiCursorX = (H.tonumber(x) or 0.0) - imguiWinX
        imguiCursorY = (H.tonumber(y) or 0.0) - imguiWinY
    end,
    GetWindowPos = function()
        countDraw()
        return imguiWinX, imguiWinY
    end,
    GetWindowSize = function()
        countDraw()
        return imguiWinW, imguiWinH
    end,
    GetWindowWidth = function()
        countDraw()
        return imguiWinW
    end,
    GetWindowHeight = function()
        countDraw()
        return imguiWinH
    end,
    GetContentRegionAvail = function()
        countDraw()
        return H.mathMax(0, imguiWinW - imguiCursorX - ui.padX), H.mathMax(0, imguiWinH - imguiCursorY - ui.padY)
    end,
    GetTextLineHeight = function()
        countDraw()
        return ui.font
    end,
    GetFrameHeight = function()
        countDraw()
        return ui.font + 10
    end,
    CalcTextSize = function(text, hideId, wrap)
        countDraw()
        return ui.measure(hideId and text:gsub("##.*", "") or text, wrap)
    end,
    GetWindowDrawList = function()
        countDraw()
        return frameWindows[#frameWindows]
    end,
    GetColorU32 = function(r, g, b, a)
        countDraw()
        return H.mathFloor(r * 255) + H.mathFloor(g * 255) * 256
            + H.mathFloor(b * 255) * 65536 + H.mathFloor(a * 255) * 16777216
    end,
    LoadTexture = function(path)
        countDraw()
        local file = sbIoOpen(path, "rb")
        if not file then return nil, "Texture unavailable" end
        local header = file:read(24)
        file:close()
        if not header or #header ~= 24 or H.strSub(header, 1, 8) ~= "\137PNG\r\n\26\n" then
            return nil, "Invalid PNG"
        end
        local function dimension(index)
            local a, b, c, d = H.strByte(header, index, index + 3)
            return ((a * 256 + b) * 256 + c) * 256 + d
        end
        return {
            path = path, size = { x = dimension(17), y = dimension(21) },
            Release = function(self) self.released = true end
        }
    end,
    Image = function(texture, size, uv0, uv1, tint)
        countDraw()
        H.assert(not texture.released and size.x > 0 and size.y > 0, "Invalid texture")
        if uv0 or uv1 then
            H.assert(uv0.x >= 0 and uv0.x < uv1.x and uv1.x <= 1
                and uv0.y >= 0 and uv0.y < uv1.y and uv1.y <= 1, "Reversed or invalid UV")
        end
        if tint then H.assert(tint.w >= 0 and tint.w <= 1, "Invalid opacity") end
        ui.item("image", texture.path, size.x, size.y)
    end,
    ImDrawListAddLine = function(_, ax, ay, bx, by)
        countDraw()
        local x, y = H.mathMin(ax, bx), H.mathMin(ay, by)
        ui.record("line", "", x, y, H.mathMax(ax, bx) - x, H.mathMax(ay, by) - y)
    end,
    ImDrawListAddTriangleFilled = function(_, ax, ay, bx, by, cx, cy)
        countDraw()
        local x, y = H.mathMin(ax, bx, cx), H.mathMin(ay, by, cy)
        ui.record("triangle", "", x, y, H.mathMax(ax, bx, cx) - x, H.mathMax(ay, by, cy) - y)
    end,
    ImDrawListAddQuadFilled = function(_, ax, ay, bx, by, cx, cy, dx, dy)
        countDraw()
        local x, y = H.mathMin(ax, bx, cx, dx), H.mathMin(ay, by, cy, dy)
        ui.record("quad", "", x, y, H.mathMax(ax, bx, cx, dx) - x, H.mathMax(ay, by, cy, dy) - y)
    end,
    ImDrawListAddRectFilled = function(_, x, y, right, bottom, color)
        countDraw()
        H.assert(H.type(color) == "number" and right >= x and bottom >= y, "Invalid filled rectangle")
        ui.record("rect", "", x, y, right - x, bottom - y)
    end,
    ImDrawListAddCircleFilled = function(_, x, y, radius)
        countDraw()
        ui.record("circle", "", x - radius, y - radius, radius * 2, radius * 2)
    end,
    ImDrawListAddText = function(_, a, b, c, d, text, wrap)
        countDraw()
        local x, y = text and b or a, text and c or b
        local value = text or d
        H.tblInsert(frameTexts, value)
        ui.record("text", value, x, y, ui.measure(value, wrap))
    end,
    SetNextWindowPos = function(x, y, cond)
        countDraw()
        ui.positionCondition = cond
        ui.setPosition = true
        imguiNextWinX = H.tonumber(x) or 0.0
        imguiNextWinY = H.tonumber(y) or 0.0
    end,
    SetNextWindowSize = function(w, h)
        countDraw()
        imguiNextWinW = H.tonumber(w) or 400.0
        imguiNextWinH = H.tonumber(h) or 300.0
    end,
    SetNextWindowSizeConstraints = function()
        countDraw()
    end,
    AlignTextToFramePadding = function()
        countDraw()
    end,
    SetNextItemWidth = function(width)
        countDraw()
        ui.itemWidth = width
    end,
    SetNextWindowBgAlpha = function()
        countDraw()
    end,
    PushStyleVar = function(key, x, y)
        countDraw()
        H.tblInsert(ui.styles, { ui.padX, ui.padY, ui.spaceX, ui.spaceY })
        if key == sbImGuiStyleVar.WindowPadding then ui.padX, ui.padY = x, y end
        if key == sbImGuiStyleVar.ItemSpacing then ui.spaceX, ui.spaceY = x, y end
        ui.stack("styleVar", 1)
    end,
    PopStyleVar = function(n)
        countDraw()
        ui.stack("styleVar", -(n or 1))
        for _ = 1, n or 1 do
            ui.padX, ui.padY, ui.spaceX, ui.spaceY = H.unpack(H.tblRemove(ui.styles))
        end
    end,
    PushStyleColor = function()
        countDraw()
        ui.stack("styleColor", 1)
    end,
    PopStyleColor = function(n)
        countDraw()
        ui.stack("styleColor", -(n or 1))
    end,
    PushTextWrapPos = function()
        countDraw()
    end,
    PopTextWrapPos = function()
        countDraw()
    end,
    PushItemWidth = function()
        countDraw()
    end,
    PopItemWidth = function()
        countDraw()
    end,
    PushID = function()
        countDraw()
    end,
    PopID = function()
        countDraw()
    end,
    Begin = function(name, pOpenOrFlags)
        countDraw()
        ui.stack("window", 1)
        H.tblInsert(frameWindows, H.tostring(name or ""))
        local id = name:match("###(.+)$") or name
        local previous = ui.saved[id]
        if ui.setPosition and (not previous or ui.positionCondition == sbImGuiCond.Always) then
            imguiWinX, imguiWinY = imguiNextWinX, imguiNextWinY
        else
            imguiWinX, imguiWinY = previous and previous.x or 0, previous and previous.y or 0
        end
        ui.saved[id], ui.setPosition = { x = imguiWinX, y = imguiWinY }, false
        imguiWinW = imguiNextWinW
        imguiWinH = imguiNextWinH
        if name:find("Studio") and ui.studioWidth then imguiWinW = ui.studioWidth end
        ui.record("window", name, imguiWinX, imguiWinY, imguiWinW, imguiWinH)
        imguiCursorX, imguiCursorY = ui.padX, ui.padY
        if H.type(pOpenOrFlags) == "boolean" then
            return true, pOpenOrFlags
        end
        return true
    end,
    End = function()
        countDraw()
        ui.stack("window", -1)
    end,
    BeginChild = function()
        countDraw()
        return true
    end,
    EndChild = function()
        countDraw()
    end,
    BeginTabBar = function()
        countDraw()
        ui.stack("tabBar", 1)
        return true
    end,
    EndTabBar = function()
        countDraw()
        ui.stack("tabBar", -1)
    end,
    BeginTabItem = function(label)
        countDraw()
        local key = label:match("###(.+)$") or label
        local selected = ui.tab == key or (not ui.tab and ui.firstTab)
        ui.firstTab = false
        if selected then ui.stack("tabItem", 1) end
        return selected
    end,
    EndTabItem = function()
        countDraw()
        ui.stack("tabItem", -1)
    end,
    BeginDisabled = function(disabled)
        countDraw()
        local count = disabled ~= false and 1 or 0
        H.tblInsert(ui.disabledStack, count)
        ui.disabled = ui.disabled + count
        ui.stack("disabled", 1)
    end,
    EndDisabled = function()
        countDraw()
        ui.stack("disabled", -1)
        ui.disabled = ui.disabled - H.tblRemove(ui.disabledStack)
    end,
    Text = function(text)
        countDraw()
        H.tblInsert(frameTexts, H.tostring(text or ""))
        ui.item("label", text, ui.measure(text))
    end,
    TextWrapped = function(text)
        countDraw()
        H.tblInsert(frameTexts, H.tostring(text or ""))
        ui.item("label", text, ui.measure(text, imguiWinW - imguiCursorX - ui.padX))
    end,
    TextDisabled = function(text)
        countDraw()
        H.tblInsert(frameTexts, H.tostring(text or ""))
    end,
    BulletText = function(text)
        countDraw()
        H.tblInsert(frameTexts, H.tostring(text or ""))
    end,
    TextColored = function(r, g, b, a, text)
        countDraw()
        if H.type(r) == "table" then
            H.tblInsert(frameTexts, H.tostring(g or ""))
        else
            H.tblInsert(frameTexts, H.tostring(text or ""))
        end
    end,
    ColorButton = function()
        countDraw()
        frameColorButtons = frameColorButtons + 1
        return false
    end,
    Button = function(label, w, h)
        countDraw()
        return ui.item("button", label, w, h) == true
    end,
    SmallButton = function()
        countDraw()
        return false
    end,
    InvisibleButton = function()
        countDraw()
        return false
    end,
    Checkbox = function(label, val)
        countDraw()
        local width = ui.measure((label:gsub("##.*", ""))) + ui.font + 14
        local input = ui.item("checkbox", label, width)
        if input == nil then return val, false end
        return input, input ~= val
    end,
    Combo = function(label, currentIdx, choices, count)
        countDraw()
        H.assert(currentIdx >= 0 and currentIdx < count and count == #choices, "Invalid combo index")
        local input = ui.item("combo", label)
        if input == nil then return currentIdx, false end
        H.assert(input >= 0 and input < count, "Outside combo list")
        return input, input ~= currentIdx
    end,
    InputText = function(_, text)
        countDraw()
        return H.tostring(text or ""), false
    end,
    InputTextWithHint = function(label, _, text, size, flags)
        countDraw()
        local input = ui.item("input", label) or text
        H.assert(#input < size, "Input exceeds CET buffer")
        if flags == 32 then
            local enter = ui.input.enter == true
            ui.input.enter = nil
            return input, enter
        end
        return input, input ~= text
    end,
    InputFloat = function(_, val)
        countDraw()
        return H.tonumber(val) or 0.0, false
    end,
    InputInt = function(_, val)
        countDraw()
        return H.mathFloor(H.tonumber(val) or 0), false
    end,
    SliderFloat = function(label, val)
        countDraw()
        local input = ui.item("slider", label)
        if input == nil then return val, false end
        return input, input ~= val
    end,
    SliderInt = function(_, val)
        countDraw()
        return H.mathFloor(H.tonumber(val) or 0), false
    end,
    Separator = function()
        countDraw()
    end,
    Spacing = function()
        countDraw()
    end,
    SameLine = function(offset, spacing)
        countDraw()
        imguiCursorX = offset and offset > 0 and offset or ui.previous.x + (spacing or ui.spaceX)
        imguiCursorY = ui.previous.y
    end,
    NewLine = function()
        countDraw()
    end,
    Dummy = function()
        countDraw()
    end,
}

local sbImGui = H.setmetatable(imguiCore, {
    __index = function(_, key)
        H.error("Unsupported ImGui call: " .. key)
    end,
})

-- ============================================================================
-- RED4 Value Types, Enums & Stateful Game Subsystems
-- ============================================================================

local SERIALIZE_KEY = "__cetSerialize"

local function extractIdString(ref)
    if ref == nil then
        return ""
    end
    local tr = H.type(ref)
    if tr == "string" then
        return ref
    end
    if tr == "number" then
        return H.tostring(ref)
    end
    if tr == "table" then
        if H.type(ref.value) == "string" then
            return ref.value
        end
        if H.type(ref.id) == "table" and H.type(ref.id.value) == "string" then
            return ref.id.value
        end
        if H.type(ref.recordID) == "table" and H.type(ref.recordID.value) == "string" then
            return ref.recordID.value
        end
        if H.type(ref.name) == "string" then
            return ref.name
        end
    end
    return H.tostring(ref)
end

local function hashString32(s)
    local h = 2166136261
    for i = 1, #s do
        h = sbBit32.bxor(h, H.strByte(s, i))
        h = (h * 16777619) % 4294967296
    end
    return h
end

local function distance3D(a, b)
    local ax = H.tonumber(a and a.x) or 0
    local ay = H.tonumber(a and a.y) or 0
    local az = H.tonumber(a and a.z) or 0
    local bx = H.tonumber(b and b.x) or 0
    local by = H.tonumber(b and b.y) or 0
    local bz = H.tonumber(b and b.z) or 0
    local dx = ax - bx
    local dy = ay - by
    local dz = az - bz
    return H.mathSqrt(dx * dx + dy * dy + dz * dz)
end

-- Vector4
local Vector4 = {}
local vector4Mt = {
    __index = Vector4,
    __tostring = function(v)
        return H.strFormat("Vector4(%.3f, %.3f, %.3f, %.3f)", v.x, v.y, v.z, v.w)
    end,
    __add = function(a, b)
        return Vector4.new((a.x or 0) + (b.x or 0), (a.y or 0) + (b.y or 0), (a.z or 0) + (b.z or 0), a.w or 1.0)
    end,
    __sub = function(a, b)
        return Vector4.new((a.x or 0) - (b.x or 0), (a.y or 0) - (b.y or 0), (a.z or 0) - (b.z or 0), a.w or 1.0)
    end,
    __mul = function(a, b)
        if H.type(a) == "number" then
            return Vector4.new(a * b.x, a * b.y, a * b.z, b.w)
        elseif H.type(b) == "number" then
            return Vector4.new(a.x * b, a.y * b, a.z * b, a.w)
        end
        return Vector4.new(a.x * b.x, a.y * b.y, a.z * b.z, a.w * b.w)
    end,
    __unm = function(a)
        return Vector4.new(-a.x, -a.y, -a.z, a.w)
    end,
    [SERIALIZE_KEY] = function(v)
        return { x = v.x, y = v.y, z = v.z, w = v.w }
    end,
}

function Vector4.new(x, y, z, w)
    if x == Vector4 then
        x, y, z, w = y, z, w, nil
    end
    return H.setmetatable({
        x = H.tonumber(x) or 0.0,
        y = H.tonumber(y) or 0.0,
        z = H.tonumber(z) or 0.0,
        w = (w ~= nil) and (H.tonumber(w) or 1.0) or 1.0,
    }, vector4Mt)
end

function Vector4.Zero()
    return Vector4.new(0, 0, 0, 0)
end

function Vector4.Distance(a, b)
    if a == Vector4 then a, b = b, nil end
    return distance3D(a, b)
end

function Vector4.Distance2D(a, b)
    local dx = (H.tonumber(a and a.x) or 0) - (H.tonumber(b and b.x) or 0)
    local dy = (H.tonumber(a and a.y) or 0) - (H.tonumber(b and b.y) or 0)
    return H.mathSqrt(dx * dx + dy * dy)
end

function Vector4.DistanceSquared(a, b)
    local d = distance3D(a, b)
    return d * d
end

function Vector4.Length(v)
    return H.mathSqrt((v.x or 0) ^ 2 + (v.y or 0) ^ 2 + (v.z or 0) ^ 2)
end

function Vector4.Normalize(v)
    local len = Vector4.Length(v)
    if len <= 1e-9 then
        return Vector4.new(0, 0, 0, 0)
    end
    return Vector4.new(v.x / len, v.y / len, v.z / len, 0)
end

function Vector4.Dot3(a, b)
    return (a.x or 0) * (b.x or 0) + (a.y or 0) * (b.y or 0) + (a.z or 0) * (b.z or 0)
end

H.setmetatable(Vector4, {
    __call = function(_, x, y, z, w)
        return Vector4.new(x, y, z, w)
    end,
})

-- EulerAngles & Quaternion
local EulerAngles = {}
local Quaternion = {}

local eulerMt = {
    __index = EulerAngles,
    __tostring = function(e)
        return H.strFormat("EulerAngles(%.2f, %.2f, %.2f)", e.roll, e.pitch, e.yaw)
    end,
    [SERIALIZE_KEY] = function(e)
        return { roll = e.roll, pitch = e.pitch, yaw = e.yaw }
    end,
}

function EulerAngles.new(roll, pitch, yaw)
    if roll == EulerAngles then
        roll, pitch, yaw = pitch, yaw, nil
    end
    return H.setmetatable({
        roll = H.tonumber(roll) or 0.0,
        pitch = H.tonumber(pitch) or 0.0,
        yaw = H.tonumber(yaw) or 0.0,
    }, eulerMt)
end

function EulerAngles:ToQuat()
    return Quaternion.fromYaw(self.yaw)
end

H.setmetatable(EulerAngles, {
    __call = function(_, roll, pitch, yaw)
        return EulerAngles.new(roll, pitch, yaw)
    end,
})

local quatMt = {
    __index = Quaternion,
    [SERIALIZE_KEY] = function(q)
        return { i = q.i, j = q.j, k = q.k, r = q.r, yaw = q._yaw or 0 }
    end,
}

function Quaternion.new(i, j, k, r, yaw)
    return H.setmetatable({
        i = H.tonumber(i) or 0.0,
        j = H.tonumber(j) or 0.0,
        k = H.tonumber(k) or 0.0,
        r = (r ~= nil) and (H.tonumber(r) or 1.0) or 1.0,
        _yaw = H.tonumber(yaw) or 0.0,
    }, quatMt)
end

function Quaternion.fromYaw(yawDeg)
    local halfRad = H.mathRad((H.tonumber(yawDeg) or 0.0) * 0.5)
    return Quaternion.new(0.0, 0.0, H.mathSin(halfRad), H.mathCos(halfRad), yawDeg)
end

function Quaternion:ToEulerAngles()
    return EulerAngles.new(0.0, 0.0, self._yaw or 0.0)
end

function Quaternion:GetForward()
    local rad = H.mathRad(self._yaw or 0.0)
    return Vector4.new(-H.mathSin(rad), H.mathCos(rad), 0.0, 0.0)
end

H.setmetatable(Quaternion, {
    __call = function(_, i, j, k, r)
        return Quaternion.new(i, j, k, r)
    end,
})

-- CName
local CName = {}
local cnameMt = {
    __index = CName,
    __tostring = function(c)
        return c.value
    end,
    __eq = function(a, b)
        return extractIdString(a) == extractIdString(b)
    end,
    [SERIALIZE_KEY] = function(c)
        return c.value
    end,
}

function CName.new(val)
    if val == CName then val = nil end
    local s = extractIdString(val)
    local h = hashString32(s)
    return H.setmetatable({
        value = s,
        hash_lo = h,
        hash_hi = 0,
    }, cnameMt)
end

function CName.AsString(c)
    return extractIdString(c)
end

function CName.ToString(c)
    return extractIdString(c)
end

H.setmetatable(CName, {
    __call = function(_, val)
        return CName.new(val)
    end,
})

-- TweakDBID
local TweakDBID = {}
local tdbidMt = {
    __index = TweakDBID,
    __tostring = function(t)
        return t.value
    end,
    __eq = function(a, b)
        return extractIdString(a) == extractIdString(b)
    end,
    [SERIALIZE_KEY] = function(t)
        return t.value
    end,
}

function TweakDBID.new(val)
    if val == TweakDBID then val = nil end
    local s = extractIdString(val)
    return H.setmetatable({
        value = s,
        hash = hashString32(s),
        length = #s,
    }, tdbidMt)
end

H.setmetatable(TweakDBID, {
    __call = function(_, val)
        return TweakDBID.new(val)
    end,
})

-- ItemID
local ItemID = {}
local itemIdMt = {
    __index = ItemID,
    __tostring = function(it)
        return it.id.value
    end,
    __eq = function(a, b)
        return extractIdString(a) == extractIdString(b)
    end,
    [SERIALIZE_KEY] = function(it)
        return { id = it.id.value, rng_seed = it.rng_seed }
    end,
}

function ItemID.new(tdbid, rngSeed)
    if tdbid == ItemID then
        tdbid, rngSeed = rngSeed, nil
    end
    local tid = TweakDBID.new(tdbid)
    return H.setmetatable({
        id = tid,
        tdbid = tid,
        rng_seed = H.tonumber(rngSeed) or 2,
    }, itemIdMt)
end

function ItemID.FromTDBID(a1, a2)
    local tdbid = (a1 == ItemID) and a2 or a1
    return ItemID.new(tdbid, 2)
end

function ItemID:GetTDBID()
    return self.id
end

function ItemID:IsValid()
    return self.id ~= nil and self.id.value ~= ""
end

H.setmetatable(ItemID, {
    __call = function(_, tdbid, rngSeed)
        return ItemID.new(tdbid, rngSeed)
    end,
})

-- EntityID / entEntityID
local EntityID = {}
local entityIdMt = {
    __index = EntityID,
    __tostring = function(e)
        return H.tostring(e.hash)
    end,
    __eq = function(a, b)
        local ha = (H.type(a) == "table") and a.hash or H.tonumber(a)
        local hb = (H.type(b) == "table") and b.hash or H.tonumber(b)
        return ha == hb
    end,
    [SERIALIZE_KEY] = function(e)
        return e.hash
    end,
}

function EntityID.new(hash)
    if hash == EntityID then hash = nil end
    local h = 0
    if H.type(hash) == "number" then
        h = H.mathFloor(hash)
    elseif H.type(hash) == "table" and H.type(hash.hash) == "number" then
        h = H.mathFloor(hash.hash)
    end
    return H.setmetatable({ hash = h }, entityIdMt)
end

function EntityID:IsDefined()
    return self.hash ~= 0
end

H.setmetatable(EntityID, {
    __call = function(_, hash)
        return EntityID.new(hash)
    end,
})

local function resolveEntityIdNum(ref)
    if ref == nil then
        return nil
    end
    local tr = H.type(ref)
    if tr == "number" then
        return H.mathFloor(ref)
    end
    if tr == "table" then
        if H.type(ref.hash) == "number" then
            return H.mathFloor(ref.hash)
        end
        if H.type(ref.entityId) == "number" then
            return H.mathFloor(ref.entityId)
        end
        if H.type(ref.GetEntityID) == "function" then
            local ok, eid = H.pcall(ref.GetEntityID, ref)
            if ok and H.type(eid) == "table" and H.type(eid.hash) == "number" then
                return H.mathFloor(eid.hash)
            elseif ok and H.type(eid) == "number" then
                return H.mathFloor(eid)
            end
        end
    end
    return nil
end

local function findNpcById(eid)
    if eid == nil then
        return nil
    end
    for i = 1, #world.npcs do
        if world.npcs[i].entityId == eid then
            return world.npcs[i]
        end
    end
    return nil
end

local function findDeviceById(eid)
    if eid == nil then
        return nil
    end
    for i = 1, #world.devices do
        if world.devices[i].entityId == eid then
            return world.devices[i]
        end
    end
    return nil
end

-- GarageVehicleID
local GarageVehicleID = {}
function GarageVehicleID.Resolve(a1, a2)
    local vid = extractIdString((a1 == GarageVehicleID) and a2 or a1)
    return {
        recordID = TweakDBID.new(vid),
        name = vid,
        value = vid,
    }
end
GarageVehicleID.new = GarageVehicleID.Resolve

-- EnumInt
local ENUM_NAME_VALUES = {
    Heat_0 = 0,
    Heat_1 = 1,
    Heat_2 = 2,
    Heat_3 = 3,
    Heat_4 = 4,
    Heat_5 = 5,
    Health = 0,
    Stamina = 1,
    Armor = 2,
    Memory = 3,
    Oxygen = 4,
    Car = 0,
    Bike = 1,
    Panzer = 2,
}

local function sbEnumInt(val)
    local tv = H.type(val)
    if tv == "number" then
        return H.mathFloor(val)
    end
    if tv == "table" then
        if H.type(val.value) == "number" then
            return H.mathFloor(val.value)
        end
        if H.type(val.value) == "string" and ENUM_NAME_VALUES[val.value] ~= nil then
            return ENUM_NAME_VALUES[val.value]
        end
    end
    if tv == "string" then
        if ENUM_NAME_VALUES[val] ~= nil then
            return ENUM_NAME_VALUES[val]
        end
        local trailing = H.strMatch(val, "(%d+)$")
        if trailing then
            return H.tonumber(trailing) or 0
        end
        return H.tonumber(val) or 0
    end
    return 0
end

-- GameTime
local GameTime = {}
local gameTimeMt = {
    __index = GameTime,
    [SERIALIZE_KEY] = function(gt)
        return {
            seconds = gt.seconds,
            hours = GameTime.Hours(gt),
            minutes = GameTime.Minutes(gt),
        }
    end,
}

function GameTime.new(sec)
    if sec == GameTime then sec = 0 end
    return H.setmetatable({ seconds = H.mathFloor(H.tonumber(sec) or 0) }, gameTimeMt)
end

function GameTime.MakeGameTime(days, hours, minutes, seconds)
    local total = (H.mathFloor(H.tonumber(days) or 0) * 86400)
        + (H.mathFloor(H.tonumber(hours) or 0) * 3600)
        + (H.mathFloor(H.tonumber(minutes) or 0) * 60)
        + H.mathFloor(H.tonumber(seconds) or 0)
    return GameTime.new(total)
end

function GameTime.Hours(gt)
    local s = H.type(gt) == "table" and (gt.seconds or 0) or 0
    return H.mathFloor((s % 86400) / 3600)
end

function GameTime.Minutes(gt)
    local s = H.type(gt) == "table" and (gt.seconds or 0) or 0
    return H.mathFloor((s % 3600) / 60)
end

function GameTime.Seconds(gt)
    local s = H.type(gt) == "table" and (gt.seconds or 0) or 0
    return H.mathFloor(s % 60)
end

function GameTime.Days(gt)
    local s = H.type(gt) == "table" and (gt.seconds or 0) or 0
    return H.mathFloor(s / 86400)
end

function GameTime.GetSeconds(gt)
    return H.type(gt) == "table" and (gt.seconds or 0) or 0
end

H.setmetatable(GameTime, {
    __call = function(_, sec)
        return GameTime.new(sec)
    end,
})

-- RED4 Enums
local gamedataStatPoolType = {
    Health = "Health",
    Stamina = "Stamina",
    Armor = "Armor",
    Memory = "Memory",
    Oxygen = "Oxygen",
    Overshield = "Overshield",
}

local gamedataVehicleType = {
    Car = "Car",
    Bike = "Bike",
    Panzer = "Panzer",
    Invalid = "Invalid",
}

-- Supports both EPreventionHeatStage[stars + 1] (1-indexed table in actions.lua) and named Heat_0..Heat_5
local EPreventionHeatStage = {
    [1] = 0,
    [2] = 1,
    [3] = 2,
    [4] = 3,
    [5] = 4,
    [6] = 5,
    Heat_0 = 0,
    Heat_1 = 1,
    Heat_2 = 2,
    Heat_3 = 3,
    Heat_4 = 4,
    Heat_5 = 5,
}

-- TweakDB
local TweakDB = {}

function TweakDB.GetFlat(a1, a2)
    local key = extractIdString((a1 == TweakDB) and a2 or a1)
    if key == "" then
        return nil
    end
    return deepCopyPlainValue(world.tweakFlats[key])
end

function TweakDB.SetFlat(a1, a2, a3)
    local key, val
    if a1 == TweakDB then
        key, val = extractIdString(a2), a3
    else
        key, val = extractIdString(a1), a2
    end
    if key == "" then
        return false
    end
    world.tweakFlats[key] = deepCopyPlainValue(val)
    return true
end

TweakDB.SetFlatNoUpdate = TweakDB.SetFlat
function TweakDB.Update()
    return true
end

-- Status Effect Application Logic (Blackwall ForceKill & SystemCollapse)
local playerStatusEffects = {}

local function hasStringInList(list, target)
    for i = 1, #list do
        if list[i] == target then
            return true
        end
    end
    return false
end

local function removeStringOnce(list, target)
    for i = #list, 1, -1 do
        if list[i] == target then
            H.tblRemove(list, i)
            return true
        end
    end
    return false
end

local function applyStatusEffectToTarget(targetRef, effectRef)
    local effectId = extractIdString(effectRef)
    if effectId == "" then
        return false
    end
    local eid = resolveEntityIdNum(targetRef)
    if eid == nil then
        return false
    end

    if effectId == "BaseStatusEffect.HauntedBlackwallForceKill" then
        world.blackwallPulseCount = world.blackwallPulseCount + 1
    end

    local isLethalCollapse = (effectId == "BaseStatusEffect.HauntedBlackwallForceKill")
        or (effectId == "BaseStatusEffect.SystemCollapse")

    if eid == 1 then
        if not hasStringInList(playerStatusEffects, effectId) then
            H.tblInsert(playerStatusEffects, effectId)
        end
        if isLethalCollapse then
            world.health = 0
        end
        return true
    end

    local npc = findNpcById(eid)
    if npc then
        if not hasStringInList(npc.statusEffects, effectId) then
            H.tblInsert(npc.statusEffects, effectId)
        end
        if isLethalCollapse then
            npc.healthPercent = 0
            npc.isDead = true
        end
        return true
    end

    return false
end

local function removeStatusEffectFromTarget(targetRef, effectRef)
    local effectId = extractIdString(effectRef)
    local eid = resolveEntityIdNum(targetRef)
    if eid == 1 then
        return removeStringOnce(playerStatusEffects, effectId)
    end
    local npc = findNpcById(eid)
    if npc then
        return removeStringOnce(npc.statusEffects, effectId)
    end
    return false
end

local function removeAllStatusEffectsFromTarget(targetRef)
    local eid = resolveEntityIdNum(targetRef)
    if eid == 1 then
        playerStatusEffects = {}
        return true
    end
    local npc = findNpcById(eid)
    if npc then
        npc.statusEffects = markJsonArray({})
        return true
    end
    return false
end

local function targetHasStatusEffect(targetRef, effectRef)
    local effectId = extractIdString(effectRef)
    local eid = resolveEntityIdNum(targetRef)
    if eid == 1 then
        return hasStringInList(playerStatusEffects, effectId)
    end
    local npc = findNpcById(eid)
    if npc then
        return hasStringInList(npc.statusEffects, effectId)
    end
    return false
end

local function getTargetAppliedEffects(targetRef)
    local eid = resolveEntityIdNum(targetRef)
    local src = nil
    if eid == 1 then
        src = playerStatusEffects
    else
        local npc = findNpcById(eid)
        if npc then
            src = npc.statusEffects
        end
    end
    local out = markJsonArray({})
    if src then
        for i = 1, #src do
            local effId = src[i]
            out[i] = {
                statusEffectId = effId,
                GetRecord = function()
                    return {
                        GetID = function()
                            return TweakDBID.new(effId)
                        end,
                    }
                end,
            }
        end
    end
    return out
end

local StatusEffectHelper = {}

function StatusEffectHelper.ApplyStatusEffect(a1, a2, a3)
    if a1 == StatusEffectHelper then
        return applyStatusEffectToTarget(a2, a3)
    end
    return applyStatusEffectToTarget(a1, a2)
end

function StatusEffectHelper.RemoveStatusEffect(a1, a2, a3)
    if a1 == StatusEffectHelper then
        return removeStatusEffectFromTarget(a2, a3)
    end
    return removeStatusEffectFromTarget(a1, a2)
end

function StatusEffectHelper.RemoveAllStatusEffects(a1, a2)
    if a1 == StatusEffectHelper then
        return removeAllStatusEffectsFromTarget(a2)
    end
    return removeAllStatusEffectsFromTarget(a1)
end

function StatusEffectHelper.HasStatusEffect(a1, a2, a3)
    if a1 == StatusEffectHelper then
        return targetHasStatusEffect(a2, a3)
    end
    return targetHasStatusEffect(a1, a2)
end

function StatusEffectHelper.GetAppliedEffects(a1, a2)
    if a1 == StatusEffectHelper then
        return getTargetAppliedEffects(a2)
    end
    return getTargetAppliedEffects(a1)
end

-- Entity Proxies (Weapon, Vehicle, Player, NPC, Device)
local function makeWeaponProxy(weaponId)
    return {
        GetItemID = function()
            return ItemID.FromTDBID(TweakDBID.new(weaponId))
        end,
        GetDisplayName = function()
            return weaponId
        end,
    }
end

local function makeVehicleProxy()
    local label = (world.vehicleName ~= "" and world.vehicleName)
        or (world.spawnedVehicle ~= "" and world.spawnedVehicle)
        or "Vehicle"
    return {
        GetEntityID = function()
            return EntityID.new(9000)
        end,
        GetDisplayName = function()
            return label
        end,
        GetRecordID = function()
            return TweakDBID.new(world.spawnedVehicle ~= "" and world.spawnedVehicle or label)
        end,
        IsPlayerMounted = function()
            return world.inVehicle == true
        end,
        GetCurrentSpeed = function()
            return world.inVehicle and 24.0 or 0.0
        end,
    }
end

local playerMethods = {
    GetEntityID = function()
        return EntityID.new(1)
    end,
    IsPlayer = function()
        return true
    end,
    IsNPC = function()
        return false
    end,
    IsDevice = function()
        return false
    end,
    IsReplacer = function()
        return false
    end,
    IsInCombat = function()
        return world.inCombat == true
    end,
    IsDead = function()
        return world.health <= 0
    end,
    GetWorldPosition = function()
        return Vector4.new(world.position.x, world.position.y, world.position.z, 1.0)
    end,
    GetWorldOrientation = function()
        return Quaternion.fromYaw(world.yawDeg)
    end,
    GetWorldForward = function()
        return Quaternion.fromYaw(world.yawDeg):GetForward()
    end,
    GetWorldYaw = function()
        return world.yawDeg
    end,
    GetDisplayName = function()
        return "V"
    end,
    GetClassName = function()
        return CName.new("PlayerPuppet")
    end,
    IsA = function(_, cls)
        local c = extractIdString(cls)
        return c == "PlayerPuppet" or c == "ScriptedPuppet" or c == "gamePuppet" or c == "gameObject"
    end,
    GetActiveWeapon = function()
        if world.activeWeapon == "" or world.activeWeapon == "Unarmed" then
            return nil
        end
        return makeWeaponProxy(world.activeWeapon)
    end,
    SetWarningMessage = function(_, msg)
        appendLog("[RelicWarning] " .. H.tostring(msg or ""))
    end,
}

local playerProxyMt = {
    __index = function(_, key)
        if playerMethods[key] then
            return playerMethods[key]
        end
        if key == "entityId" then
            return 1
        end
        return nil
    end,
    [SERIALIZE_KEY] = function()
        return {
            entityId = 1,
            name = "V",
            health = world.health,
            maxHealth = world.maxHealth,
            inCombat = world.inCombat,
            position = { x = world.position.x, y = world.position.y, z = world.position.z },
        }
    end,
}

local function makePlayerProxy()
    return H.setmetatable({}, playerProxyMt)
end

local function makeNpcProxy(npc)
    local methods = {
        GetEntityID = function()
            return EntityID.new(npc.entityId)
        end,
        GetDisplayName = function()
            return npc.name
        end,
        GetArchetypeName = function()
            return npc.archetype
        end,
        IsPlayer = function()
            return false
        end,
        IsNPC = function()
            return true
        end,
        IsPuppet = function()
            return true
        end,
        IsDevice = function()
            return false
        end,
        IsHostile = function()
            return npc.isHostile == true
        end,
        IsAggressive = function()
            return npc.isHostile == true
        end,
        IsDead = function()
            return npc.isDead == true
        end,
        IsIncapacitated = function()
            return npc.isDead == true
        end,
        IsActive = function()
            return not npc.isDead
        end,
        GetWorldPosition = function()
            return Vector4.new(npc.position.x, npc.position.y, npc.position.z, 1.0)
        end,
        GetWorldForward = function()
            return Vector4.new(npc.forward.x, npc.forward.y, npc.forward.z, 0.0)
        end,
        GetWorldOrientation = function()
            return Quaternion.new(0, 0, 0, 1, 0)
        end,
        GetClassName = function()
            return CName.new("NPCPuppet")
        end,
        IsA = function(_, cls)
            local c = extractIdString(cls)
            return c == "NPCPuppet" or c == "ScriptedPuppet" or c == "gamePuppet" or c == "gameObject"
        end,
        Kill = function()
            npc.healthPercent = 0
            npc.isDead = true
            return true
        end,
    }
    return H.setmetatable({}, {
        __index = function(_, key)
            if methods[key] ~= nil then
                return methods[key]
            end
            return npc[key]
        end,
        __newindex = function(_, key, val)
            if npc[key] ~= nil then
                npc[key] = val
            end
        end,
        [SERIALIZE_KEY] = function()
            local effCopy = markJsonArray({})
            for i = 1, #npc.statusEffects do
                effCopy[i] = npc.statusEffects[i]
            end
            return {
                entityId = npc.entityId,
                name = npc.name,
                archetype = npc.archetype,
                isHostile = npc.isHostile,
                isDead = npc.isDead,
                healthPercent = npc.healthPercent,
                maxHealth = npc.maxHealth,
                position = { x = npc.position.x, y = npc.position.y, z = npc.position.z },
                forward = { x = npc.forward.x, y = npc.forward.y, z = npc.forward.z },
                statusEffects = effCopy,
            }
        end,
    })
end

local function makeDeviceProxy(dev)
    local psProxy = {
        IsON = function()
            return dev.active == true and not dev.jammed
        end,
        IsDisabled = function()
            return (not dev.active) or dev.jammed
        end,
        TurnOff = function()
            dev.active = false
            return true
        end,
        ForceDisableDevice = function()
            dev.active = false
            dev.jammed = true
            return true
        end,
    }
    local methods = {
        GetEntityID = function()
            return EntityID.new(dev.entityId)
        end,
        GetDisplayName = function()
            return dev.name
        end,
        GetDeviceName = function()
            return dev.name
        end,
        GetDeviceKind = function()
            return dev.kind
        end,
        IsPlayer = function()
            return false
        end,
        IsNPC = function()
            return false
        end,
        IsDevice = function()
            return true
        end,
        IsActive = function()
            return dev.active == true and not dev.jammed
        end,
        IsON = function()
            return dev.active == true and not dev.jammed
        end,
        IsJammed = function()
            return dev.jammed == true
        end,
        GetWorldPosition = function()
            return Vector4.new(dev.position.x, dev.position.y, dev.position.z, 1.0)
        end,
        GetClassName = function()
            return CName.new("SensorDevice")
        end,
        IsA = function(_, cls)
            local c = extractIdString(cls)
            return c == "Device"
                or c == "InteractiveDevice"
                or c == "SensorDevice"
                or c == "SecurityTurret"
                or c == "SurveillanceCamera"
                or c == "gameDeviceBase"
                or c == "gameObject"
        end,
        DisableDevice = function()
            dev.active = false
            dev.jammed = true
            return true
        end,
        TurnOffDevice = function()
            dev.active = false
            return true
        end,
        DeactivateDevice = function()
            dev.active = false
            return true
        end,
        TurnOnDevice = function()
            dev.active = true
            dev.jammed = false
            return true
        end,
        JamDevice = function()
            dev.active = false
            dev.jammed = true
            return true
        end,
        SetJammed = function(_, flag)
            local j = (flag == nil) and true or (flag == true)
            dev.jammed = j
            if j then
                dev.active = false
            end
            return true
        end,
        GetDevicePS = function()
            return psProxy
        end,
    }
    return H.setmetatable({}, {
        __index = function(_, key)
            if methods[key] ~= nil then
                return methods[key]
            end
            return dev[key]
        end,
        __newindex = function(_, key, val)
            if dev[key] ~= nil then
                dev[key] = val
            end
        end,
        [SERIALIZE_KEY] = function()
            return {
                entityId = dev.entityId,
                name = dev.name,
                kind = dev.kind,
                active = dev.active,
                jammed = dev.jammed,
                position = { x = dev.position.x, y = dev.position.y, z = dev.position.z },
            }
        end,
    })
end

-- Subsystems
local statPoolsSystem = {}

local function normalizePoolKind(poolType)
    local s = extractIdString(poolType)
    if s == "0" or s == "Health" then return "Health" end
    if s == "1" or s == "Stamina" then return "Stamina" end
    if s == "2" or s == "Armor" then return "Armor" end
    return s
end

function statPoolsSystem.GetStatPoolValue(a1, a2, a3, a4)
    local eidRef, poolType, inPerc
    if a1 == statPoolsSystem then
        eidRef, poolType, inPerc = a2, a3, a4
    else
        eidRef, poolType, inPerc = a1, a2, a3
    end
    local eid = resolveEntityIdNum(eidRef)
    local kind = normalizePoolKind(poolType)
    local asPct = (inPerc == nil) and true or (inPerc == true)

    if eid == 1 then
        if kind == "Health" then
            if asPct then
                return (world.maxHealth > 0) and ((world.health / world.maxHealth) * 100.0) or 0.0
            end
            return world.health
        elseif kind == "Stamina" then
            return world.stamina
        elseif kind == "Armor" then
            return world.armor
        end
        return 100.0
    end

    local npc = findNpcById(eid)
    if npc then
        if kind == "Health" then
            if asPct then
                return npc.healthPercent
            end
            return (npc.healthPercent / 100.0) * npc.maxHealth
        end
        return npc.isDead and 0.0 or 100.0
    end
    return 0.0
end

function statPoolsSystem.GetStatPoolMaxPointValue(a1, a2, a3)
    local eidRef, poolType
    if a1 == statPoolsSystem then
        eidRef, poolType = a2, a3
    else
        eidRef, poolType = a1, a2
    end
    local eid = resolveEntityIdNum(eidRef)
    local kind = normalizePoolKind(poolType)

    if eid == 1 then
        if kind == "Health" then
            return world.maxHealth
        elseif kind == "Stamina" then
            return 100.0
        elseif kind == "Armor" then
            return H.mathMax(100.0, world.armor)
        end
        return 100.0
    end

    local npc = findNpcById(eid)
    if npc then
        return npc.maxHealth
    end
    return 100.0
end

function statPoolsSystem.RequestSettingStatPoolValue(a1, a2, a3, a4, a5, a6)
    local eidRef, poolType, rawVal, inPerc
    if a1 == statPoolsSystem then
        eidRef, poolType, rawVal, _, inPerc = a2, a3, a4, a5, a6
    else
        eidRef, poolType, rawVal, _, inPerc = a1, a2, a3, a4, a5
    end
    local eid = resolveEntityIdNum(eidRef)
    local kind = normalizePoolKind(poolType)
    local val = H.tonumber(rawVal) or 0.0
    local asPct = (inPerc == nil) and true or (inPerc == true)

    if eid == 1 then
        if kind == "Health" then
            if asPct then
                local pct = H.mathMax(0.0, H.mathMin(100.0, val))
                world.health = (pct / 100.0) * world.maxHealth
            else
                world.health = H.mathMax(0.0, H.mathMin(world.maxHealth, val))
            end
        elseif kind == "Stamina" then
            world.stamina = H.mathMax(0.0, H.mathMin(100.0, val))
        elseif kind == "Armor" then
            world.armor = H.mathMax(0.0, val)
        end
        return true
    end

    local npc = findNpcById(eid)
    if npc then
        if kind == "Health" then
            if asPct then
                npc.healthPercent = H.mathMax(0.0, H.mathMin(100.0, val))
            else
                local maxHp = H.mathMax(1.0, npc.maxHealth)
                local pts = H.mathMax(0.0, H.mathMin(maxHp, val))
                npc.healthPercent = (pts / maxHp) * 100.0
            end
            npc.isDead = (npc.healthPercent <= 0.0)
        end
        return true
    end
    return false
end

function statPoolsSystem.RequestChangingStatPoolValue(a1, a2, a3, a4, a5, a6)
    local eidRef, poolType, deltaVal, instigator, inPerc
    if a1 == statPoolsSystem then
        eidRef, poolType, deltaVal, instigator, inPerc = a2, a3, a4, a5, a6
    else
        eidRef, poolType, deltaVal, instigator, inPerc = a1, a2, a3, a4, a5
    end
    local asPct = (inPerc == nil) and true or (inPerc == true)
    local current = statPoolsSystem:GetStatPoolValue(eidRef, poolType, asPct)
    local nextVal = current + (H.tonumber(deltaVal) or 0.0)
    return statPoolsSystem:RequestSettingStatPoolValue(eidRef, poolType, nextVal, instigator, asPct)
end

function statPoolsSystem.RequestSettingStatPoolMinValue(a1, a2, a3, a4)
    local eidRef, poolType, instigator
    if a1 == statPoolsSystem then
        eidRef, poolType, instigator = a2, a3, a4
    else
        eidRef, poolType, instigator = a1, a2, a3
    end
    return statPoolsSystem:RequestSettingStatPoolValue(eidRef, poolType, 0.0, instigator, true)
end

function statPoolsSystem.RequestSettingStatPoolMaxValue(a1, a2, a3, a4)
    local eidRef, poolType, instigator
    if a1 == statPoolsSystem then
        eidRef, poolType, instigator = a2, a3, a4
    else
        eidRef, poolType, instigator = a1, a2, a3
    end
    return statPoolsSystem:RequestSettingStatPoolValue(eidRef, poolType, 100.0, instigator, true)
end

-- TransactionSystem
local transactionSystem = {}

local function addInventoryInternal(itemIdRef, qtyRef)
    local idStr = extractIdString(itemIdRef)
    if idStr == "" then
        return false
    end
    local qty = H.mathFloor(H.tonumber(qtyRef) or 1)
    if idStr == "Items.money" then
        world.eddies = H.mathMax(0, world.eddies + qty)
        world.inventory["Items.money"] = world.eddies
        return true
    end
    local cur = H.tonumber(world.inventory[idStr]) or 0
    local nextQty = H.mathMax(0, cur + qty)
    if nextQty > 0 then
        world.inventory[idStr] = nextQty
    else
        world.inventory[idStr] = nil
    end
    return true
end

local function removeInventoryInternal(itemIdRef, qtyRef)
    local idStr = extractIdString(itemIdRef)
    if idStr == "" then
        return false
    end
    local removeQty = H.mathMax(0, H.mathFloor(H.tonumber(qtyRef) or 1))
    if idStr == "Items.money" then
        world.eddies = H.mathMax(0, world.eddies - removeQty)
        world.inventory["Items.money"] = world.eddies
        return true
    end
    local cur = H.tonumber(world.inventory[idStr]) or 0
    local nextQty = H.mathMax(0, cur - removeQty)
    if nextQty > 0 then
        world.inventory[idStr] = nextQty
    else
        world.inventory[idStr] = nil
    end
    return true
end

function transactionSystem.GetItemQuantity(a1, a2, a3)
    local itemRef = (a1 == transactionSystem) and a3 or a2
    local idStr = extractIdString(itemRef)
    if idStr == "Items.money" then
        return world.eddies
    end
    return H.tonumber(world.inventory[idStr]) or 0
end

function transactionSystem.HasItem(a1, a2, a3)
    return transactionSystem.GetItemQuantity(a1, a2, a3) > 0
end

function transactionSystem.GiveItem(a1, a2, a3, a4)
    local itemRef, qty = a2, a3
    if a1 == transactionSystem then
        itemRef, qty = a3, a4
    end
    return addInventoryInternal(itemRef, qty)
end

transactionSystem.GiveItemByTDBID = transactionSystem.GiveItem

function transactionSystem.RemoveItem(a1, a2, a3, a4)
    local itemRef, qty = a2, a3
    if a1 == transactionSystem then
        itemRef, qty = a3, a4
    end
    return removeInventoryInternal(itemRef, qty)
end

transactionSystem.RemoveItemByTDBID = transactionSystem.RemoveItem

function transactionSystem.GetItemInSlot(a1, a2, a3)
    local slotRef = (a1 == transactionSystem) and a3 or a2
    local slotStr = extractIdString(slotRef)
    if slotStr == "" or H.strFind(slotStr, "Weapon", 1, true) then
        if world.activeWeapon == "" or world.activeWeapon == "Unarmed" then
            return nil
        end
        return makeWeaponProxy(world.activeWeapon)
    end
    return nil
end

function transactionSystem.GetItemList()
    local list = markJsonArray({})
    for k, qty in H.pairs(world.inventory) do
        if qty > 0 then
            H.tblInsert(list, {
                GetID = function() return ItemID.new(k) end,
                GetQuantity = function() return qty end,
                GetName = function() return CName.new(k) end,
            })
        end
    end
    return true, list
end

-- VehicleSystem
local vehicleSystem = {}

function vehicleSystem.EnablePlayerVehicle(a1, a2, a3)
    local vid, enable
    if a1 == vehicleSystem then
        vid, enable = extractIdString(a2), a3
    else
        vid, enable = extractIdString(a1), a2
    end
    if vid == "" then
        return false
    end
    if enable ~= false then
        if not hasStringInList(world.unlockedVehicles, vid) then
            H.tblInsert(world.unlockedVehicles, vid)
        end
    else
        removeStringOnce(world.unlockedVehicles, vid)
    end
    return true
end

function vehicleSystem.IsVehiclePlayerUnlocked(a1, a2)
    local vid = extractIdString((a1 == vehicleSystem) and a2 or a1)
    return hasStringInList(world.unlockedVehicles, vid)
end

function vehicleSystem.TogglePlayerActiveVehicle(a1, a2, a3, a4)
    local garageId, enable
    if a1 == vehicleSystem then
        garageId, enable = a2, a4
    else
        garageId, enable = a1, a3
    end
    local vid = extractIdString(garageId)
    if enable ~= false and vid ~= "" then
        activeGarageVehicle = vid
    end
    return true
end

function vehicleSystem.SpawnPlayerVehicle()
    local vid = (activeGarageVehicle ~= "" and activeGarageVehicle)
        or world.unlockedVehicles[1]
        or "Vehicle.v_sport1_rayfield_caliburn_player"
    world.spawnedVehicle = vid
    return true
end

function vehicleSystem.DespawnPlayerVehicle()
    world.spawnedVehicle = ""
    if world.inVehicle then
        world.inVehicle = false
        world.vehicleName = ""
    end
    return true
end

-- PreventionSystem
local preventionSystem = {}

function preventionSystem.ClearWantedLevel()
    world.wantedStars = 0
    return true
end

preventionSystem.ClearHeat = preventionSystem.ClearWantedLevel

function preventionSystem.ChangeHeatStage(a1, a2)
    local stage = (a1 == preventionSystem) and a2 or a1
    local stars = H.mathMax(0, H.mathMin(5, H.mathFloor(H.tonumber(sbEnumInt(stage)) or 0)))
    world.wantedStars = stars
    return true
end

preventionSystem.SetHeatStage = preventionSystem.ChangeHeatStage

function preventionSystem.GetHeatStage()
    return world.wantedStars
end

function preventionSystem.IsChasingPlayer()
    return world.wantedStars > 0
end

-- TimeSystem
local timeSystem = {}

function timeSystem.GetGameTime()
    local sec = (world.gameHour * 3600) + (world.gameMinute * 60)
    return GameTime.new(sec)
end

function timeSystem.SetGameTimeByHMS(a1, a2, a3)
    local h, m
    if a1 == timeSystem then
        h, m = a2, a3
    else
        h, m = a1, a2
    end
    world.gameHour = H.mathFloor(H.tonumber(h) or 0) % 24
    world.gameMinute = H.mathFloor(H.tonumber(m) or 0) % 60
    return true
end

function timeSystem.SetGameTimeBySeconds(a1, a2)
    local total = H.mathFloor(H.tonumber((a1 == timeSystem) and a2 or a1) or 0) % 86400
    world.gameHour = H.mathFloor(total / 3600)
    world.gameMinute = H.mathFloor((total % 3600) / 60)
    return true
end

function timeSystem.SetTimeDilation(a1, a2, a3)
    local arg1, arg2
    if a1 == timeSystem then
        arg1, arg2 = a2, a3
    else
        arg1, arg2 = a1, a2
    end
    if H.type(arg1) == "number" then
        world.timeDilation = arg1
        world.timeDilationReason = (arg2 ~= nil) and extractIdString(arg2) or "TimeDilation"
    else
        world.timeDilationReason = extractIdString(arg1)
        world.timeDilation = H.tonumber(arg2) or 1.0
    end
    return true
end

function timeSystem.UnsetTimeDilation()
    world.timeDilation = 1.0
    world.timeDilationReason = ""
    return true
end

function timeSystem.IsTimeDilationActive(a1, a2)
    local reasonRef = (a1 == timeSystem) and a2 or a1
    if world.timeDilation == 1.0 then
        return false
    end
    local r = extractIdString(reasonRef)
    if r ~= "" and world.timeDilationReason ~= "" then
        return world.timeDilationReason == r
    end
    return true
end

function timeSystem.GetActiveTimeDilation()
    return world.timeDilation
end

-- WeatherSystem
local weatherSystem = {}

function weatherSystem.SetWeather(a1, a2)
    local wid = extractIdString((a1 == weatherSystem) and a2 or a1)
    if wid ~= "" then
        world.weather = wid
    end
    return true
end

function weatherSystem.ResetWeather()
    world.weather = "24h_weather_sunny"
    return true
end

function weatherSystem.GetWeatherState()
    return { name = CName.new(world.weather), probability = 1.0 }
end

-- TeleportationFacility
local teleportationFacility = {}

function teleportationFacility.Teleport(a1, a2, a3, a4)
    local ent, destPos, destRot
    if a1 == teleportationFacility then
        ent, destPos, destRot = a2, a3, a4
    else
        ent, destPos, destRot = a1, a2, a3
    end
    local eid = resolveEntityIdNum(ent) or 1
    if eid == 1 then
        if H.type(destPos) == "table" then
            world.position.x = H.tonumber(destPos.x) or world.position.x
            world.position.y = H.tonumber(destPos.y) or world.position.y
            world.position.z = H.tonumber(destPos.z) or world.position.z
        end
        if H.type(destRot) == "table" and destRot.yaw ~= nil then
            world.yawDeg = H.tonumber(destRot.yaw) or world.yawDeg
        elseif H.type(destRot) == "number" then
            world.yawDeg = destRot
        end
        return true
    end
    local npc = findNpcById(eid)
    if npc and H.type(destPos) == "table" then
        npc.position.x = H.tonumber(destPos.x) or npc.position.x
        npc.position.y = H.tonumber(destPos.y) or npc.position.y
        npc.position.z = H.tonumber(destPos.z) or npc.position.z
        return true
    end
    return false
end

-- QuestsSystem
local questsSystem = {}

function questsSystem.SetFactStr(a1, a2, a3)
    local factName, val
    if a1 == questsSystem then
        factName, val = extractIdString(a2), a3
    else
        factName, val = extractIdString(a1), a2
    end
    if factName == "" then
        return false
    end
    world.questFacts[factName] = H.mathFloor(H.tonumber(val) or 0)
    return true
end

questsSystem.SetFact = questsSystem.SetFactStr

function questsSystem.GetFactStr(a1, a2)
    local factName = extractIdString((a1 == questsSystem) and a2 or a1)
    return H.tonumber(world.questFacts[factName]) or 0
end

questsSystem.GetFact = questsSystem.GetFactStr

-- TargetingSystem
local targetingSystem = {}

function targetingSystem.GetLookAtObject()
    if world.lookAtEntityId == nil then
        return nil
    end
    local npc = findNpcById(world.lookAtEntityId)
    if npc then
        return makeNpcProxy(npc)
    end
    local dev = findDeviceById(world.lookAtEntityId)
    if dev then
        return makeDeviceProxy(dev)
    end
    return nil
end

local function parseProximityArgs(selfObj, ...)
    local startIdx = 1
    if H.select(1, ...) == selfObj then
        startIdx = 2
    end
    local origin = world.position
    local maxDist = nil
    local boolFlag = nil
    local includeDead = false

    local n = H.select("#", ...)
    for i = startIdx, n do
        local argVal = H.select(i, ...)
        local ta = H.type(argVal)
        if ta == "number" then
            maxDist = argVal
        elseif ta == "boolean" then
            boolFlag = argVal
        elseif ta == "table" then
            if H.type(argVal.GetWorldPosition) == "function" then
                local ok, p = H.pcall(argVal.GetWorldPosition, argVal)
                if ok and H.type(p) == "table" then
                    origin = p
                end
            elseif argVal.x ~= nil and argVal.y ~= nil then
                origin = argVal
            else
                if H.type(argVal.maxDistance) == "number" then maxDist = argVal.maxDistance end
                if H.type(argVal.radius) == "number" then maxDist = argVal.radius end
                if H.type(argVal.hostileOnly) == "boolean" then boolFlag = argVal.hostileOnly end
                if H.type(argVal.activeOnly) == "boolean" then boolFlag = argVal.activeOnly end
                if H.type(argVal.includeDead) == "boolean" then includeDead = argVal.includeDead end
            end
        end
    end

    return origin, maxDist, boolFlag, includeDead
end

function targetingSystem.GetNearbyTargets(...)
    local origin, maxDist, hostileOnly, includeDead = parseProximityArgs(targetingSystem, ...)
    local out = markJsonArray({})
    for i = 1, #world.npcs do
        local npc = world.npcs[i]
        local aliveOk = includeDead or (not npc.isDead)
        local hostileOk = (not hostileOnly) or (npc.isHostile == true)
        local distOk = (maxDist == nil) or (distance3D(origin, npc.position) <= maxDist)
        if aliveOk and hostileOk and distOk then
            H.tblInsert(out, makeNpcProxy(npc))
        end
    end
    return out
end

function targetingSystem.GetNearbyDevices(...)
    local origin, maxDist, activeOnly = parseProximityArgs(targetingSystem, ...)
    local out = markJsonArray({})
    for i = 1, #world.devices do
        local dev = world.devices[i]
        local activeOk = (not activeOnly) or (dev.active == true and not dev.jammed)
        local distOk = (maxDist == nil) or (distance3D(origin, dev.position) <= maxDist)
        if activeOk and distOk then
            H.tblInsert(out, makeDeviceProxy(dev))
        end
    end
    return out
end

-- StatusEffectSystem
local statusEffectSystem = {}

function statusEffectSystem.ApplyStatusEffect(a1, a2, a3)
    if a1 == statusEffectSystem then
        return applyStatusEffectToTarget(a2, a3)
    end
    return applyStatusEffectToTarget(a1, a2)
end

function statusEffectSystem.RemoveStatusEffect(a1, a2, a3)
    if a1 == statusEffectSystem then
        return removeStatusEffectFromTarget(a2, a3)
    end
    return removeStatusEffectFromTarget(a1, a2)
end

function statusEffectSystem.RemoveAllStatusEffects(a1, a2)
    if a1 == statusEffectSystem then
        return removeAllStatusEffectsFromTarget(a2)
    end
    return removeAllStatusEffectsFromTarget(a1)
end

function statusEffectSystem.HasStatusEffect(a1, a2, a3)
    if a1 == statusEffectSystem then
        return targetHasStatusEffect(a2, a3)
    end
    return targetHasStatusEffect(a1, a2)
end

function statusEffectSystem.GetAppliedEffects(a1, a2)
    if a1 == statusEffectSystem then
        return getTargetAppliedEffects(a2)
    end
    return getTargetAppliedEffects(a1)
end

-- DeviceSystem
local deviceSystem = {}

function deviceSystem.GetDevices(a1, a2)
    local filter = (a1 == deviceSystem) and a2 or a1
    local out = markJsonArray({})
    for i = 1, #world.devices do
        local dev = world.devices[i]
        local keep = true
        if H.type(filter) == "string" and filter ~= "" then
            keep = (H.strLower(dev.kind) == H.strLower(filter))
        elseif H.type(filter) == "number" then
            keep = (distance3D(world.position, dev.position) <= filter)
        end
        if keep then
            H.tblInsert(out, makeDeviceProxy(dev))
        end
    end
    return out
end

function deviceSystem.DisableDevice(a1, a2, a3)
    local targetRef, jamFlag
    if a1 == deviceSystem then
        targetRef, jamFlag = a2, a3
    else
        targetRef, jamFlag = a1, a2
    end
    local eid = resolveEntityIdNum(targetRef)
    local dev = findDeviceById(eid)
    if not dev then
        return false
    end
    dev.active = false
    dev.jammed = (jamFlag == nil) and true or (jamFlag == true)
    return true
end

function deviceSystem.JamDevice(a1, a2)
    local targetRef = (a1 == deviceSystem) and a2 or a1
    return deviceSystem.DisableDevice(deviceSystem, targetRef, true)
end

function deviceSystem.EnableDevice(a1, a2)
    local targetRef = (a1 == deviceSystem) and a2 or a1
    local eid = resolveEntityIdNum(targetRef)
    local dev = findDeviceById(eid)
    if not dev then
        return false
    end
    dev.active = true
    dev.jammed = false
    return true
end

-- StatsSystem & AudioSystem (extra RED4 convenience systems)
local statsSystem = {
    GetStatValue = function(a1, a2, a3)
        local statRef = (a1 == nil or H.type(a1) == "table" and a3 ~= nil) and a3 or a2
        local s = extractIdString(statRef)
        if s == "Armor" then return world.armor end
        if s == "Health" then return world.maxHealth end
        if s == "Stamina" then return 100 end
        if s == "Level" then return world.level end
        if s == "StreetCred" then return world.streetCred end
        if s == "MaxCarryCapacity" then return H.tonumber(world.tweakFlats["Player.MaxCarryCapacity"]) or 450 end
        return 0
    end,
}

local audioSystem = {
    Play = function()
        return true
    end,
    Stop = function()
        return true
    end,
}

-- Game root namespace
local Game = {}

function Game.GetPlayer()
    if not world.inGame then
        return nil
    end
    return makePlayerProxy()
end

function Game.AddToInventory(a1, a2, a3)
    if a1 == Game then
        return addInventoryInternal(a2, a3)
    end
    return addInventoryInternal(a1, a2)
end

function Game.GetStatPoolsSystem()
    return statPoolsSystem
end

function Game.GetTransactionSystem()
    return transactionSystem
end

function Game.GetVehicleSystem()
    return vehicleSystem
end

function Game.GetMountedVehicle(a1, a2)
    local _ = (a1 == Game) and a2 or a1
    if not world.inGame or not world.inVehicle then
        return nil
    end
    return makeVehicleProxy()
end

function Game.GetPreventionSystem()
    return preventionSystem
end

function Game.GetTimeSystem()
    return timeSystem
end

function Game.GetWeatherSystem()
    return weatherSystem
end

function Game.GetTeleportationFacility()
    return teleportationFacility
end

function Game.GetQuestsSystem()
    return questsSystem
end

function Game.GetTargetingSystem()
    return targetingSystem
end

function Game.GetStatusEffectSystem()
    return statusEffectSystem
end

function Game.GetDeviceSystem()
    return deviceSystem
end

function Game.GetStatsSystem()
    return statsSystem
end

function Game.GetAudioSystem()
    return audioSystem
end

function Game.FindEntityByID(a1, a2)
    local ref = (a1 == Game) and a2 or a1
    local eid = resolveEntityIdNum(ref)
    if eid == 1 then
        return Game.GetPlayer()
    end
    local npc = findNpcById(eid)
    if npc then
        return makeNpcProxy(npc)
    end
    local dev = findDeviceById(eid)
    if dev then
        return makeDeviceProxy(dev)
    end
    return nil
end

-- ============================================================================
-- Official CET LuaSandbox.cpp Sandbox Environment (sbEnv)
-- ============================================================================

local function shallowCopyTable(src)
    local dst = {}
    for k, v in H.pairs(src) do
        dst[k] = v
    end
    return dst
end

local sbEnv = {}
local loadedModules = {}

local function sbLoadstring(str, chunkName)
    if H.type(str) ~= "string" then
        H.error("bad argument #1 to 'loadstring' (string expected, got " .. H.type(str) .. ")", 2)
    end
    if H.strByte(str, 1) == 27 then
        return nil, "Bytecode prohibited!"
    end
    local fn, err
    if chunkName ~= nil then
        fn, err = H.loadstring(str, H.tostring(chunkName))
    else
        fn, err = H.loadstring(str)
    end
    if not fn then
        return nil, err
    end
    H.setfenv(fn, sbEnv)
    return fn
end

local function resolveModModulePath(name)
    if H.type(name) ~= "string" or name == "" then
        return nil, nil
    end
    if H.strFind(name, "%z") or H.strFind(name, "..", 1, true) or H.strFind(name, ":", 1, true) then
        return nil, nil
    end
    local first = H.strSub(name, 1, 1)
    if first == "/" or first == "\\" or first == "~" then
        return nil, nil
    end

    local clean = H.strGsub(name, "\\", "/")
    clean = H.strGsub(clean, "%.lua$", "")
    local normDirect = normalizeRelativePath(clean)
    if not normDirect then
        return nil, nil
    end

    local candidates = { normDirect }
    if H.strFind(normDirect, ".", 1, true) then
        local dotted = normalizeRelativePath(H.strGsub(normDirect, "%.", "/"))
        if dotted and dotted ~= normDirect then
            H.tblInsert(candidates, dotted)
        end
    end

    for i = 1, #candidates do
        local rel = candidates[i]
        local absFile = modRoot .. "/" .. rel .. ".lua"
        local f = H.io.open(absFile, "rb")
        if f then
            local src = f:read("*a")
            f:close()
            return rel, src
        end
        local absInit = modRoot .. "/" .. rel .. "/init.lua"
        local fi = H.io.open(absInit, "rb")
        if fi then
            local src = fi:read("*a")
            fi:close()
            return rel, src
        end
    end

    return nil, nil
end

local function sbRequire(name)
    if H.type(name) ~= "string" or name == "" then
        H.error("bad argument #1 to 'require' (non-empty string expected)", 2)
    end
    if H.strFind(name, "..", 1, true)
        or H.strFind(name, ":", 1, true)
        or H.strSub(name, 1, 1) == "/"
        or H.strSub(name, 1, 1) == "\\"
    then
        H.error("Invalid module path '" .. name .. "'", 2)
    end

    local cacheKey, src = resolveModModulePath(name)
    if not cacheKey then
        local normalizedKey = H.strGsub(H.strGsub(name, "\\", "/"), "%.lua$", "")
        if loadedModules[normalizedKey] ~= nil then
            return loadedModules[normalizedKey]
        end
        H.error("module '" .. name .. "' not found in mod root", 2)
    end

    if loadedModules[cacheKey] ~= nil then
        return loadedModules[cacheKey]
    end

    if H.strByte(src, 1) == 27 then
        H.error("Bytecode prohibited in module '" .. name .. "'", 2)
    end

    local chunk, err = H.loadstring(src, "@" .. cacheKey .. ".lua")
    if not chunk then
        H.error(err, 2)
    end
    H.setfenv(chunk, sbEnv)
    local res = chunk(cacheKey)
    if res == nil then
        res = true
    end
    loadedModules[cacheKey] = res
    return res
end

local sbJson = {
    encode = function(val)
        return encodeJson(val)
    end,
    decode = function(str)
        return decodeJsonInternal(str, nil)
    end,
}

local sbSpdlog = {
    trace = function(...) appendLog("[spdlog.trace] " .. formatPrintArgs(...)) end,
    debug = function(...) appendLog("[spdlog.debug] " .. formatPrintArgs(...)) end,
    info = function(...) appendLog("[spdlog.info] " .. formatPrintArgs(...)) end,
    warning = function(...) appendLog("[spdlog.warning] " .. formatPrintArgs(...)) end,
    error = function(...) appendLog("[spdlog.error] " .. formatPrintArgs(...)) end,
    critical = function(...) appendLog("[spdlog.critical] " .. formatPrintArgs(...)) end,
}

local function populateSandboxEnv()
    -- Strictly whitelisted Lua & CET globals (load, setfenv, getfenv, debug, package, coroutine, ffi, jit, dofile, loadfile are all nil)
    sbEnv._G = sbEnv
    sbEnv._VERSION = _VERSION
    sbEnv.assert = H.assert
    sbEnv.error = H.error
    sbEnv.getmetatable = H.getmetatable
    sbEnv.ipairs = H.ipairs
    sbEnv.next = H.next
    sbEnv.pairs = H.pairs
    sbEnv.pcall = H.pcall
    sbEnv.rawequal = H.rawequal
    sbEnv.rawget = H.rawget
    sbEnv.rawlen = sbRawlen
    sbEnv.rawset = H.rawset
    sbEnv.select = H.select
    sbEnv.setmetatable = H.setmetatable
    sbEnv.tonumber = H.tonumber
    sbEnv.tostring = H.tostring
    sbEnv.type = H.type
    sbEnv.unpack = H.unpack
    sbEnv.xpcall = H.xpcall
    sbEnv.collectgarbage = H.collectgarbage

    sbEnv.string = shallowCopyTable(string)
    sbEnv.table = shallowCopyTable(table)
    sbEnv.math = shallowCopyTable(math)
    sbEnv.bit32 = shallowCopyTable(sbBit32)
    sbEnv.json = sbJson
    sbEnv.IconGlyphs = {}

    sbEnv.loadstring = sbLoadstring
    sbEnv.require = sbRequire
    sbEnv.print = function(...)
        appendLog(formatPrintArgs(...))
    end
    sbEnv.spdlog = sbSpdlog

    sbEnv.io = {
        open = sbIoOpen,
        type = H.io.type,
    }

    sbEnv.os = {
        clock = function()
            return simTimeSec
        end,
        time = H.os.time,
        date = H.os.date,
        difftime = H.os.difftime,
        remove = sbOsRemove,
        rename = sbOsRename,
    }

    -- CET Core & UI Globals
    sbEnv.registerForEvent = sbRegisterForEvent
    sbEnv.registerHotkey = sbRegisterHotkey
    sbEnv.registerInput = sbRegisterInput
    sbEnv.GetVersion = sbGetVersion
    sbEnv.GetMod = sbGetMod
    sbEnv.GetDisplayResolution = function() return ui.displayWidth or 1920, ui.displayHeight or 1080 end
    sbEnv.ModArchiveExists = function() return false end

    sbEnv.ImGui = sbImGui
    sbEnv.ImVec2 = { new = function(x, y) return { x = x, y = y } end }
    sbEnv.ImVec4 = { new = function(x, y, z, w) return { x = x, y = y, z = z, w = w } end }
    sbEnv.ImGuiCond = sbImGuiCond
    sbEnv.ImGuiWindowFlags = sbImGuiWindowFlags
    sbEnv.ImGuiStyleVar = sbImGuiStyleVar
    sbEnv.ImGuiCol = sbImGuiCol
    sbEnv.ImGuiColorEditFlags = sbImGuiColorEditFlags
    sbEnv.ImGuiTabItemFlags = { SetSelected = 2 }
    sbEnv.ImGuiInputTextFlags = { EnterReturnsTrue = 32, Password = 1024 }

    -- RED4 Types, Enums & Game Globals
    sbEnv.Vector4 = Vector4
    sbEnv.EulerAngles = EulerAngles
    sbEnv.Quaternion = Quaternion
    sbEnv.CName = CName
    sbEnv.ToCName = CName.new
    sbEnv.NameToString = CName.ToString
    sbEnv.TweakDBID = TweakDBID
    sbEnv.ToTweakDBID = TweakDBID.new
    sbEnv.ItemID = ItemID
    sbEnv.EntityID = EntityID
    sbEnv.entEntityID = EntityID
    sbEnv.GarageVehicleID = GarageVehicleID
    sbEnv.EnumInt = sbEnumInt
    sbEnv.GameTime = GameTime
    sbEnv.gamedataStatPoolType = gamedataStatPoolType
    sbEnv.gamedataVehicleType = gamedataVehicleType
    sbEnv.EPreventionHeatStage = EPreventionHeatStage
    sbEnv.TweakDB = TweakDB
    sbEnv.StatusEffectHelper = StatusEffectHelper
    sbEnv.Game = Game

    -- Explicitly guarantee forbidden escapes remain nil
    sbEnv.load = nil
    sbEnv.setfenv = nil
    sbEnv.getfenv = nil
    sbEnv.debug = nil
    sbEnv.package = nil
    sbEnv.coroutine = nil
    sbEnv.ffi = nil
    sbEnv.jit = nil
    sbEnv.dofile = nil
    sbEnv.loadfile = nil
end

populateSandboxEnv()

-- ============================================================================
-- NDJSON Command Handlers (11 Commands)
-- ============================================================================

local function sanitizeForJson(val, visited)
    if val == nil or val == JSON_NULL then
        return JSON_NULL
    end
    local tv = H.type(val)
    if tv == "boolean" or tv == "string" then
        return val
    end
    if tv == "number" then
        if val ~= val or val == H.mathHuge or val == -H.mathHuge then
            return JSON_NULL
        end
        return val
    end
    if tv == "table" then
        local mt = H.getmetatable(val)
        if H.type(mt) == "table" and H.type(mt[SERIALIZE_KEY]) == "function" then
            return sanitizeForJson(mt[SERIALIZE_KEY](val), visited)
        end
        visited = visited or {}
        if visited[val] then
            return "<cycle>"
        end
        visited[val] = true

        if jsonArrays[val] then
            local arr = markJsonArray({})
            for i = 1, #val do
                arr[i] = sanitizeForJson(val[i], visited)
            end
            visited[val] = nil
            return arr
        end

        local count = 0
        local isSeq = true
        for k, v in H.pairs(val) do
            if H.type(v) ~= "function" then
                count = count + 1
                if H.type(k) ~= "number" or k < 1 or k ~= H.mathFloor(k) then
                    isSeq = false
                end
            end
        end

        if count == 0 then
            visited[val] = nil
            return {}
        end

        if isSeq then
            for i = 1, count do
                if H.rawget(val, i) == nil or H.type(H.rawget(val, i)) == "function" then
                    isSeq = false
                    break
                end
            end
        end

        if isSeq then
            local arr = markJsonArray({})
            for i = 1, count do
                arr[i] = sanitizeForJson(val[i], visited)
            end
            visited[val] = nil
            return arr
        end

        local obj = {}
        for k, v in H.pairs(val) do
            if H.type(v) ~= "function" then
                obj[H.tostring(k)] = sanitizeForJson(v, visited)
            end
        end
        visited[val] = nil
        return obj
    end
    return "<" .. tv .. ">"
end

local function handleInit()
    loadedModules = {}
    eventHandlers = {}
    hotkeys = {}
    inputs = {}
    resetNativeSettingsState()

    local initPath = modRoot .. "/init.lua"
    local f, openErr = H.io.open(initPath, "rb")
    if not f then
        H.error("Unable to open mod init.lua at '" .. initPath .. "': " .. H.tostring(openErr))
    end
    local src = f:read("*a")
    f:close()

    if H.strByte(src, 1) == 27 then
        H.error("Bytecode prohibited in init.lua")
    end

    local chunk, compileErr = H.loadstring(src, "@init.lua")
    if not chunk then
        H.error(compileErr)
    end
    H.setfenv(chunk, sbEnv)
    chunk()

    fireEvent("onInit")
    if uiState.overlayOpen then
        fireEvent("onOverlayOpen")
    end

    local pathsCopy = markJsonArray({})
    for i = 1, #nativeSettingsState.paths do
        pathsCopy[i] = nativeSettingsState.paths[i]
    end

    return {
        logs = drainLogs(),
        nativeSettingsRegistered = (#pathsCopy > 0) or (#nativeSettingsState.options > 0),
        nativeSettingsPaths = pathsCopy,
    }
end

local function handleTick(args)
    local opts = H.type(args) == "table" and args or {}
    local controls = opts.ui or {}
    ui.capture = opts.ui ~= nil
    ui.displayWidth, ui.displayHeight = controls.displayWidth, controls.displayHeight
    ui.font, ui.studioWidth = controls.fontSize or 16, controls.studioWidth
    ui.input, ui.tab = controls.input or {}, controls.tab
    local delta = (H.type(opts.delta) == "number") and opts.delta or (1.0 / 60.0)
    local frames = (H.type(opts.frames) == "number") and H.mathMax(0, H.mathFloor(opts.frames)) or 1
    local doDraw = (opts.draw == nil) and true or (opts.draw == true)

    local tickDrawCalls = 0
    local tickWindows = markJsonArray({})
    local tickTexts = markJsonArray({})
    local tickColorButtons = 0

    for _ = 1, frames do
        simTimeSec = simTimeSec + delta
        fireEvent("onUpdate", delta)
        if doDraw then
            resetFrameUiMetrics()
            fireEvent("onDraw")
            commitFrameUiMetrics()
            tickDrawCalls = frameDrawCalls
            tickWindows = frameWindows
            tickTexts = frameTexts
            tickColorButtons = frameColorButtons
        end
    end

    return {
        simTimeSec = simTimeSec,
        drawCalls = tickDrawCalls,
        windowsDrawn = tickWindows,
        textsDrawn = tickTexts,
        colorButtonsDrawn = tickColorButtons,
        uiTrace = doDraw and frames > 0 and ui.trace or markJsonArray({}),
        logs = drainLogs(),
    }
end

local function handleOverlay(args)
    local opts = H.type(args) == "table" and args or {}
    local open = (opts.open == true)
    uiState.overlayOpen = open
    if open then
        fireEvent("onOverlayOpen")
    else
        fireEvent("onOverlayClose")
    end
    return {
        overlayOpen = uiState.overlayOpen,
    }
end

local function handleHotkey(args)
    local opts = H.type(args) == "table" and args or {}
    local id = H.type(opts.id) == "string" and opts.id or ""
    local entry = hotkeys[id]
    if not entry then
        return { triggered = false }
    end
    local ok, err = H.pcall(entry.callback)
    if not ok then
        appendLog(H.strFormat("[CET][hotkey:%s] Error: %s", id, H.tostring(err)))
    end
    return { triggered = true }
end

local function handleInput(args)
    local opts = H.type(args) == "table" and args or {}
    local id = H.type(opts.id) == "string" and opts.id or ""
    local down = (opts.down == true)
    local entry = inputs[id]
    if not entry then
        return { triggered = false }
    end
    local ok, err = H.pcall(entry.callback, down)
    if not ok then
        appendLog(H.strFormat("[CET][input:%s] Error: %s", id, H.tostring(err)))
    end
    return { triggered = true }
end

local function handleGetUiState()
    local tabsCopy = markJsonArray({})
    for i = 1, #nativeSettingsState.tabs do
        tabsCopy[i] = nativeSettingsState.tabs[i]
    end

    local subsCopy = markJsonArray({})
    for i = 1, #nativeSettingsState.subcategories do
        subsCopy[i] = nativeSettingsState.subcategories[i]
    end

    local optsCopy = markJsonArray({})
    for i = 1, #nativeSettingsState.options do
        local opt = nativeSettingsState.options[i]
        optsCopy[i] = {
            path = opt.path,
            kind = opt.kind,
            label = opt.label,
            value = sanitizeForJson(opt.value),
        }
    end

    local winsCopy = markJsonArray({})
    for i = 1, #uiState.windowsDrawn do
        winsCopy[i] = uiState.windowsDrawn[i]
    end

    local textsCopy = markJsonArray({})
    for i = 1, #uiState.textsDrawn do
        textsCopy[i] = uiState.textsDrawn[i]
    end

    return {
        overlayOpen = uiState.overlayOpen,
        lastFrameDrawCalls = uiState.lastFrameDrawCalls,
        windowsDrawn = winsCopy,
        textsDrawn = textsCopy,
        colorButtonsDrawn = uiState.colorButtonsDrawn,
        nativeSettingsTabs = tabsCopy,
        nativeSettingsSubcategories = subsCopy,
        nativeSettingsOptions = optsCopy,
    }
end

local function handleSetNativeOption(args)
    local opts = H.type(args) == "table" and args or {}
    local query = H.type(opts.labelOrPath) == "string" and opts.labelOrPath or ""
    local rawVal = opts.value
    if rawVal == JSON_NULL then
        rawVal = nil
    end

    if query == "" then
        return { matched = false }
    end

    local matchedOpt = nil
    local list = nativeSettingsState.options

    for i = 1, #list do
        if list[i].label == query then
            matchedOpt = list[i]
            break
        end
    end
    if not matchedOpt then
        for i = 1, #list do
            if (list[i].path .. "/" .. list[i].label) == query then
                matchedOpt = list[i]
                break
            end
        end
    end
    if not matchedOpt then
        for i = 1, #list do
            if list[i].path == query then
                matchedOpt = list[i]
                break
            end
        end
    end

    if not matchedOpt then
        return { matched = false }
    end

    local matchedLabel = matchedOpt.label
    local nextVal = rawVal

    if matchedOpt.kind == "switch" then
        nextVal = (rawVal == true)
        matchedOpt.value = nextVal
    elseif matchedOpt.kind == "rangeInt" then
        local n = H.mathFloor(H.tonumber(rawVal) or matchedOpt.value or 0)
        if matchedOpt.min then n = H.mathMax(matchedOpt.min, n) end
        if matchedOpt.max then n = H.mathMin(matchedOpt.max, n) end
        nextVal = n
        matchedOpt.value = nextVal
    elseif matchedOpt.kind == "rangeFloat" then
        local n = H.tonumber(rawVal) or matchedOpt.value or 0.0
        if matchedOpt.min then n = H.mathMax(matchedOpt.min, n) end
        if matchedOpt.max then n = H.mathMin(matchedOpt.max, n) end
        nextVal = n
        matchedOpt.value = nextVal
    elseif matchedOpt.kind == "selectorString" then
        if H.type(rawVal) == "string" and H.type(matchedOpt.elements) == "table" then
            local foundIdx = nil
            for idx, elem in H.ipairs(matchedOpt.elements) do
                if elem == rawVal then
                    foundIdx = idx
                    break
                end
            end
            nextVal = foundIdx or matchedOpt.value or 1
        else
            nextVal = H.mathFloor(H.tonumber(rawVal) or matchedOpt.value or 1)
        end
        matchedOpt.value = nextVal
    elseif matchedOpt.kind == "button" then
        nextVal = matchedOpt.value
    else
        matchedOpt.value = nextVal
    end

    if H.type(matchedOpt.callback) == "function" then
        if matchedOpt.kind == "button" then
            matchedOpt.callback()
        else
            matchedOpt.callback(nextVal)
        end
    end

    return {
        matched = true,
        label = matchedLabel,
        value = sanitizeForJson(nextVal),
    }
end

local function packPcallResult(ok, ...)
    return ok, H.select("#", ...), ...
end

local function handleEvalModChunk(args)
    local opts = H.type(args) == "table" and args or {}
    local code = opts.code
    if H.type(code) ~= "string" then
        return {
            ok = false,
            error = "evalModChunk requires a string 'code' field",
        }
    end
    if H.strByte(code, 1) == 27 then
        return {
            ok = false,
            error = "Bytecode prohibited!",
        }
    end

    local fn, compileErr = sbLoadstring("return " .. code, "=(evalModChunk)")
    if not fn then
        fn, compileErr = sbLoadstring(code, "=(evalModChunk)")
    end
    if not fn then
        return {
            ok = false,
            error = H.tostring(compileErr),
        }
    end

    local execOk, retCount, firstRet = packPcallResult(H.pcall(fn))
    if not execOk then
        return {
            ok = false,
            error = H.tostring(firstRet),
        }
    end

    if retCount == 0 then
        return { ok = true }
    end

    return {
        ok = true,
        result = sanitizeForJson(firstRet),
    }
end

local function dispatchCommand(cmd, args)
    if cmd == "init" then
        return handleInit()
    elseif cmd == "tick" then
        return handleTick(args)
    elseif cmd == "overlay" then
        return handleOverlay(args)
    elseif cmd == "hotkey" then
        return handleHotkey(args)
    elseif cmd == "input" then
        return handleInput(args)
    elseif cmd == "getWorld" then
        return buildWorldSnapshot()
    elseif cmd == "patchWorld" then
        return applyWorldPatch(args)
    elseif cmd == "getUiState" then
        return handleGetUiState()
    elseif cmd == "setNativeOption" then
        return handleSetNativeOption(args)
    elseif cmd == "evalModChunk" then
        return handleEvalModChunk(args)
    elseif cmd == "shutdown" then
        fireEvent("onShutdown")
        return { shutdown = true }
    else
        H.error("Unknown Headless CET command: " .. H.tostring(cmd))
    end
end

-- ============================================================================
-- Startup Handshake & Main NDJSON Event Loop
-- ============================================================================

sendStdoutEnvelope({
    ready = true,
    luaVersion = HOST_LUA_VERSION,
})

while true do
    local rawLine = H.io.stdin:read("*l")
    if rawLine == nil then
        break
    end
    local trimmed = H.strMatch(rawLine, "^%s*(.-)%s*$")
    if trimmed ~= "" then
        local parseOk, msg = H.pcall(decodeJsonInternal, trimmed, JSON_NULL)
        if parseOk and H.type(msg) == "table" and H.type(msg.id) == "number" then
            local cmd = H.tostring(msg.cmd or "")
            local cmdOk, res = H.pcall(dispatchCommand, cmd, msg.args)
            if cmdOk then
                sendStdoutEnvelope({
                    id = msg.id,
                    ok = true,
                    result = res,
                })
                if cmd == "shutdown" then
                    H.os.exit(0)
                end
            else
                sendStdoutEnvelope({
                    id = msg.id,
                    ok = false,
                    error = H.tostring(res),
                })
            end
        elseif parseOk and H.type(msg) == "table" then
            H.io.stderr:write("[cet-runtime] Envelope missing numeric id\n")
            H.io.stderr:flush()
        else
            H.io.stderr:write("[cet-runtime] Invalid JSON line: " .. H.tostring(msg) .. "\n")
            H.io.stderr:flush()
        end
    end
end
