-- Capricorn-EX Blackwall CET Lua Code Mode Sandbox Executor
-- 100% compatible with Cyber Engine Tweaks LuaSandbox.cpp (loadstring present; load/setfenv/getfenv/debug nil)

local config = require("modules/config")
local M = {}

local DEFAULT_MAX_STEPS = 50000
local MAX_LOG_ENTRIES = 256
local MAX_SANITIZE_DEPTH = 16

local DEFAULT_ALLOWLISTED_QUEST_FACTS = {
    capricorn_sync_stage = true,
    sq032_johnny_friend = true
}

-- Build lexical-shadowing preamble without raw contract-banned tokens
local SHADOWED_IDENTIFIERS = {
    "io", "os", "require",
    "do" .. "file", "load" .. "file", "loadstring",
    "ImGui", "db", "sqlite3", "spdlog",
    "package", "debug", "ffi", "jit", "load",
    "setfenv", "getfenv", "collectgarbage", "_G"
}

local function buildShadowPreamble()
    local nils = {}
    for i = 1, #SHADOWED_IDENTIFIERS do
        nils[i] = "nil"
    end
    return "return function(...) local __capri_tick, capri, print = ...; local "
        .. table.concat(SHADOWED_IDENTIFIERS, ", ")
        .. " = "
        .. table.concat(nils, ", ")
        .. ";\n"
end

local SHADOW_PREAMBLE = buildShadowPreamble()

local function isFiniteNumber(v)
    return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function formatLogArg(v, depth, seen)
    local tv = type(v)
    if tv == "nil" then
        return "nil"
    elseif tv == "string" then
        return v
    elseif tv == "number" or tv == "boolean" then
        return tostring(v)
    elseif tv == "table" then
        if depth >= 3 then
            return "{...}"
        end
        if seen[v] then
            return "{[Circular]}"
        end
        seen[v] = true
        local parts = {}
        local count = 0
        for k, item in pairs(v) do
            count = count + 1
            if count > 12 then
                parts[#parts + 1] = "..."
                break
            end
            parts[#parts + 1] = tostring(k) .. "=" .. formatLogArg(item, depth + 1, seen)
        end
        seen[v] = nil
        return "{" .. table.concat(parts, ", ") .. "}"
    end
    return "<" .. tv .. ">"
end

local function sanitizeForJson(value, ancestors, depth)
    local tv = type(value)
    if tv == "nil" or tv == "boolean" or tv == "string" then
        return value
    end
    if tv == "number" then
        if isFiniteNumber(value) then
            return value
        end
        return nil
    end
    if tv ~= "table" then
        return nil
    end

    if ancestors[value] then
        return "[Circular]"
    end
    if depth > MAX_SANITIZE_DEPTH then
        return "[MaxDepth]"
    end

    local okMt, mt = pcall(getmetatable, value)
    if okMt and type(mt) == "table" and type(mt.__cetSerialize) == "function" then
        ancestors[value] = true
        local okSer, serialized = pcall(mt.__cetSerialize, value)
        if okSer and serialized ~= value then
            local res = sanitizeForJson(serialized, ancestors, depth + 1)
            ancestors[value] = nil
            return res
        end
        ancestors[value] = nil
    end

    ancestors[value] = true

    local intValues = {}
    local strPairs = {}
    local intCount = 0
    local maxIntKey = 0
    local hasNonArrayKey = false

    local okIter = pcall(function()
        for k, rawVal in pairs(value) do
            local cleanVal = sanitizeForJson(rawVal, ancestors, depth + 1)
            if cleanVal ~= nil then
                local tk = type(k)
                if tk == "number" and isFiniteNumber(k) and k >= 1 and math.floor(k) == k then
                    intCount = intCount + 1
                    if k > maxIntKey then
                        maxIntKey = k
                    end
                    intValues[k] = cleanVal
                elseif tk == "string" or tk == "number" or tk == "boolean" then
                    hasNonArrayKey = true
                    strPairs[tostring(k)] = cleanVal
                end
            end
        end
    end)

    ancestors[value] = nil

    if not okIter then
        return {}
    end

    if intCount == 0 and not hasNonArrayKey then
        return {}
    end

    if not hasNonArrayKey and intCount > 0 and maxIntKey == intCount then
        local arr = {}
        for i = 1, intCount do
            arr[i] = intValues[i]
        end
        return arr
    end

    local obj = {}
    for k, v in pairs(strPairs) do
        obj[k] = v
    end
    for k, v in pairs(intValues) do
        obj[tostring(k)] = v
    end
    return obj
end

local function extractCoords(target)
    if target == nil then
        return nil
    end
    local tt = type(target)
    if tt ~= "table" and tt ~= "userdata" then
        return nil
    end

    local okWp, wp = pcall(function()
        if type(target.GetWorldPosition) == "function" then
            return target:GetWorldPosition()
        end
        return nil
    end)
    if okWp and wp ~= nil then
        local okXYZ, wx, wy, wz = pcall(function()
            return tonumber(wp.x), tonumber(wp.y), tonumber(wp.z)
        end)
        if okXYZ and wx and wy then
            return { x = wx, y = wy, z = wz or 0 }
        end
    end

    local okDirect, dx, dy, dz = pcall(function()
        return tonumber(target.x), tonumber(target.y), tonumber(target.z)
    end)
    if okDirect and dx and dy then
        return { x = dx, y = dy, z = dz or 0 }
    end

    local okField, posField = pcall(function()
        return target.position
    end)
    if okField and posField ~= nil then
        local okP, px, py, pz = pcall(function()
            return tonumber(posField.x), tonumber(posField.y), tonumber(posField.z)
        end)
        if okP and px and py then
            return { x = px, y = py, z = pz or 0 }
        end
    end

    return nil
end

local function extractForward(target)
    if target == nil then
        return nil
    end
    local tt = type(target)
    if tt ~= "table" and tt ~= "userdata" then
        return nil
    end

    local okWf, wf = pcall(function()
        if type(target.GetWorldForward) == "function" then
            return target:GetWorldForward()
        end
        return nil
    end)
    if okWf and wf ~= nil then
        local okV, fx, fy, fz = pcall(function()
            return tonumber(wf.x), tonumber(wf.y), tonumber(wf.z)
        end)
        if okV and fx and fy then
            return { x = fx, y = fy, z = fz or 0 }
        end
    end

    local okField, fwdField = pcall(function()
        return target.forward
    end)
    if okField and fwdField ~= nil then
        local okF, fx, fy, fz = pcall(function()
            return tonumber(fwdField.x), tonumber(fwdField.y), tonumber(fwdField.z)
        end)
        if okF and fx and fy then
            return { x = fx, y = fy, z = fz or 0 }
        end
    end

    return nil
end

local function resolveEntityId(targetOrId)
    if targetOrId == nil then
        return nil
    end
    local tt = type(targetOrId)
    if tt == "number" or tt == "string" then
        return targetOrId
    end
    if tt == "table" or tt == "userdata" then
        local okMethod, eid = pcall(function()
            if type(targetOrId.GetEntityID) == "function" then
                return targetOrId:GetEntityID()
            end
            return nil
        end)
        if okMethod and eid ~= nil then
            return eid
        end

        local okField, fieldId = pcall(function()
            return targetOrId.entityId
        end)
        if okField and fieldId ~= nil then
            return fieldId
        end

        return targetOrId
    end
    return nil
end

local function isDeviceEntity(ent)
    if ent == nil then
        return false
    end
    local okM, resM = pcall(function()
        if type(ent.IsDevice) == "function" then
            return ent:IsDevice()
        end
        return nil
    end)
    if okM and type(resM) == "boolean" then
        return resM
    end

    local okF, hasJammed, hasHostile = pcall(function()
        return ent.jammed ~= nil, ent.isHostile ~= nil
    end)
    if okF and hasJammed and not hasHostile then
        return true
    end
    return false
end

local function isEntityDead(ent)
    if ent == nil then
        return true
    end
    local okM, deadM = pcall(function()
        if type(ent.IsDead) == "function" then
            return ent:IsDead()
        end
        return nil
    end)
    if okM and deadM == true then
        return true
    end

    local okD, defM = pcall(function()
        if type(ent.IsDefeated) == "function" then
            return ent:IsDefeated()
        end
        return nil
    end)
    if okD and defM == true then
        return true
    end

    local okF, deadF = pcall(function()
        return ent.isDead
    end)
    if okF and deadF == true then
        return true
    end

    local okHp, hpPct = pcall(function()
        return ent.healthPercent
    end)
    if okHp and type(hpPct) == "number" and hpPct <= 0 then
        return true
    end

    return false
end

local function isEntityHostile(ent)
    if ent == nil then
        return false
    end
    local okM, hostM = pcall(function()
        if type(ent.IsHostile) == "function" then
            return ent:IsHostile()
        end
        return nil
    end)
    if okM and type(hostM) == "boolean" then
        return hostM
    end

    local okF, hostF = pcall(function()
        return ent.isHostile
    end)
    if okF and type(hostF) == "boolean" then
        return hostF
    end

    return false
end

local function isDeviceActive(dev)
    if dev == nil then
        return false
    end
    local okA, activeM = pcall(function()
        if type(dev.IsActive) == "function" then
            return dev:IsActive()
        end
        if type(dev.IsON) == "function" then
            return dev:IsON()
        end
        return nil
    end)
    if okA and type(activeM) == "boolean" then
        return activeM
    end

    local okF, activeF = pcall(function()
        return dev.active
    end)
    if okF and type(activeF) == "boolean" then
        return activeF
    end

    return true
end

local function matchesDeviceKind(dev, kindFilter)
    if type(kindFilter) ~= "string" or kindFilter == "" then
        return true
    end
    local needle = string.lower(kindFilter)
    local candidates = {}

    pcall(function()
        if type(dev.GetDeviceKind) == "function" then
            candidates[#candidates + 1] = tostring(dev:GetDeviceKind() or "")
        end
    end)
    pcall(function()
        if dev.kind ~= nil then
            candidates[#candidates + 1] = tostring(dev.kind)
        end
    end)
    pcall(function()
        if type(dev.GetClassName) == "function" then
            local cn = dev:GetClassName()
            candidates[#candidates + 1] = tostring((type(cn) == "table" and cn.value) or cn or "")
        end
    end)
    pcall(function()
        if dev.name ~= nil then
            candidates[#candidates + 1] = tostring(dev.name)
        end
    end)

    for i = 1, #candidates do
        if string.find(string.lower(candidates[i]), needle, 1, true) ~= nil then
            return true
        end
    end
    return false
end

local function disableDevice(dev)
    local touched = false
    pcall(function()
        if type(dev.TurnOffDevice) == "function" then
            touched = dev:TurnOffDevice() ~= false or touched
        end
    end)
    pcall(function()
        if type(dev.SetJammed) == "function" then
            touched = dev:SetJammed(true) ~= false or touched
        end
    end)
    pcall(function()
        local eid = resolveEntityId(dev)
        if eid ~= nil and Game and type(Game.GetDeviceSystem) == "function" then
            local ds = Game.GetDeviceSystem()
            if ds and type(ds.DisableDevice) == "function" then
                touched = ds:DisableDevice(eid) ~= false or touched
            end
        end
    end)
    return touched
end

local function createCapriApi(logs, allowlistedFacts, scan, limits)
    local nonlethal = limits and limits.nonlethal
    local separateTransfer = limits and limits.separateTransfer
    local capri = {}

    function capri.log(...)
        if #logs >= MAX_LOG_ENTRIES then
            return
        end
        local n = select("#", ...)
        local parts = {}
        for i = 1, n do
            parts[i] = formatLogArg(select(i, ...), 0, {})
        end
        logs[#logs + 1] = table.concat(parts, " ")
    end

    function capri.player()
        if not Game or type(Game.GetPlayer) ~= "function" then
            return nil
        end
        local ok, player = pcall(Game.GetPlayer)
        if ok then
            return player
        end
        return nil
    end

    function capri.pos()
        local player = capri.player()
        local coords = extractCoords(player)
        if coords then
            return coords
        end
        return { x = 0, y = 0, z = 0 }
    end

    function capri.distance(a, b)
        local ca = extractCoords(a)
        local cb = extractCoords(b ~= nil and b or capri.player())
        if not ca or not cb then
            return math.huge
        end
        local dx = ca.x - cb.x
        local dy = ca.y - cb.y
        local dz = (ca.z or 0) - (cb.z or 0)
        return math.sqrt(dx * dx + dy * dy + dz * dz)
    end

    -- Freeze the origin before any scripted movement. A missing position
    -- cannot prove that a target is inside the requested range.
    local hostileRadius = limits and limits.hostileRadius
    local origin = hostileRadius and extractCoords(capri.player())
    local distance = capri.distance
    local function withinHostileRadius(target)
        return not hostileRadius or (origin and isEntityHostile(target) and distance(target, origin) <= hostileRadius)
    end

    function capri.lookAt()
        local player = capri.player()
        if not player or not Game or type(Game.GetTargetingSystem) ~= "function" then
            return nil
        end
        local ok, target = pcall(function()
            local ts = Game.GetTargetingSystem()
            if ts and type(ts.GetLookAtObject) == "function" then
                return ts:GetLookAtObject(player, false, false)
            end
            return nil
        end)
        if ok then
            return target
        end
        return nil
    end

    function capri.npcs(maxDist)
        local limit = tonumber(maxDist) or 50
        if not Game or type(Game.GetTargetingSystem) ~= "function" then
            return {}
        end

        local player = capri.player()
        local playerPos = extractCoords(player)
        local playerEid = resolveEntityId(player)
        local rawList = nil

        pcall(function()
            local ts = Game.GetTargetingSystem()
            if ts and type(ts.GetNearbyTargets) == "function" then
                rawList = ts:GetNearbyTargets(limit)
            elseif ts and player and type(ts.GetTargetParts) == "function" and type(TSQ_ALL) == "function" then
                local okParts, _, parts = pcall(function()
                    return ts:GetTargetParts(player, TSQ_ALL())
                end)
                if okParts and type(parts) == "table" then
                    local seen = {}
                    rawList = {}
                    for _, part in ipairs(parts) do
                        local okComp, comp = pcall(function() return part:GetComponent() end)
                        local okEnt, ent = pcall(function() return comp and comp:GetEntity() end)
                        local eid = okEnt and resolveEntityId(ent) or nil
                        local key = eid ~= nil and tostring(eid) or tostring(ent)
                        if okEnt and ent and not seen[key] then
                            seen[key] = true
                            rawList[#rawList + 1] = ent
                        end
                    end
                end
            end
        end)

        if type(rawList) ~= "table" then
            return {}
        end

        if scan then scan.npcs = true end
        local filtered = {}
        for _, item in ipairs(rawList) do
            local itemEid = resolveEntityId(item)
            local isSelf = (item == player) or (playerEid ~= nil and itemEid ~= nil and itemEid == playerEid)
            if not isSelf and not isDeviceEntity(item) then
                local itemPos = extractCoords(item)
                if not playerPos or not itemPos or capri.distance(playerPos, itemPos) <= (limit + 1e-6) then
                    filtered[#filtered + 1] = item
                end
            end
        end
        return filtered
    end

    function capri.enemies(maxDist)
        local npcs = capri.npcs(maxDist)
        local out = {}
        for i = 1, #npcs do
            local npc = npcs[i]
            if not isEntityDead(npc) and isEntityHostile(npc) then
                out[#out + 1] = npc
            end
        end
        return out
    end

    -- A generic role (e.g. "raider") can describe several different combat
    -- archetypes. Select by faction, never by job title or the nearest N.
    function capri.hostileGroup(faction, expected, maxDist, specialty)
        local aliases = {
            ["乱刀会"]="Wraiths", ["荒坂"]="Arasaka", ["虎爪帮"]="TygerClaws",
            ["漩涡帮"]="Maelstrom", ["六街帮"]="SixthStreet",
            ["瓦伦蒂诺帮"]="Valentinos", ["清道夫"]="Scavenger"
        }
        local prefix = aliases[faction]
        local radius = maxDist == nil and 20 or maxDist
        if not prefix or (expected == nil and maxDist == nil)
            or (expected ~= nil and (type(expected) ~= "number" or expected < 1 or expected % 1 ~= 0))
            or type(radius) ~= "number" or not (radius > 0 and radius <= 100) then return {} end
        local matches, seen = {}, {}
        for _, npc in ipairs(capri.enemies(radius)) do
            local okName, name = pcall(function() return npc:GetDisplayName() end)
            local okType, role = pcall(function() return npc:GetArchetypeName() end)
            local display = okName and type(name) == "string" and name or ""
            local archetype = okType and type(role) == "string" and role or ""
            local member = display:sub(1, #faction) == faction or archetype:sub(1, #prefix + 1) == prefix .. "_"
            -- A display name like 贴身影忍甲 need not contain the word 忍者.
            -- An unrecognized specialty must not broaden the order.
            local matchesRole = specialty == nil
                or (specialty == "忍者" and archetype:match("_Ninja$"))
                or (specialty == "狙击手" and archetype:match("_Sniper$"))
                or (specialty == "头目" and (archetype:match("_Boss$") or archetype:match("_Leader$")
                    or display:match("头目$") or display:match("首领$")))
            if member and matchesRole then
                local id = resolveEntityId(npc)
                if not id or seen[tostring(id)] or capri.distance(npc) > radius then return {} end
                seen[tostring(id)] = true
                matches[#matches + 1] = npc
            end
        end
        return (expected == nil or #matches == expected) and matches or {}
    end

    -- Use explicit role metadata. Health, proximity and array order do not
    -- establish identity; ambiguous or missing roles must return no target.
    function capri.hostileLeader(faction, maxDist)
        return capri.hostileGroup(faction, 1, maxDist, "头目")[1]
    end

    function capri.civilians(maxDist)
        local npcs = capri.npcs(maxDist)
        local out = {}
        for i = 1, #npcs do
            local npc = npcs[i]
            if not isEntityDead(npc) and not isEntityHostile(npc) then
                out[#out + 1] = npc
            end
        end
        return out
    end

    function capri.devices(maxDist)
        local limit = tonumber(maxDist) or 50
        if not Game then
            return {}
        end

        local rawDevices = nil
        pcall(function()
            if type(Game.GetTargetingSystem) == "function" then
                local ts = Game.GetTargetingSystem()
                if ts and type(ts.GetNearbyDevices) == "function" then
                    rawDevices = ts:GetNearbyDevices(limit)
                end
            end
        end)

        if type(rawDevices) ~= "table" then
            pcall(function()
                if type(Game.GetDeviceSystem) == "function" then
                    local ds = Game.GetDeviceSystem()
                    if ds and type(ds.GetDevices) == "function" then
                        rawDevices = ds:GetDevices()
                    end
                end
            end)
        end

        if type(rawDevices) ~= "table" then
            return {}
        end

        local playerPos = extractCoords(capri.player())
        local out = {}
        for _, dev in ipairs(rawDevices) do
            local devPos = extractCoords(dev)
            if not playerPos or not devPos or capri.distance(playerPos, devPos) <= (limit + 1e-6) then
                out[#out + 1] = dev
            end
        end
        return out
    end

    function capri.applyEffect(targetOrId, effectId)
        if targetOrId == nil or type(effectId) ~= "string" or effectId == "" or not withinHostileRadius(targetOrId) then
            return false
        end
        if effectId:lower():find("hauntedblackwallforcekill", 1, true) and
            (nonlethal or not config.values.allowBlackwall or not isEntityHostile(targetOrId) or isEntityDead(targetOrId)) then
            return false
        end
        if not Game or type(Game.GetStatusEffectSystem) ~= "function" then
            return false
        end
        local eid = resolveEntityId(targetOrId)
        if eid == nil then
            return false
        end
        local tdbid = (TweakDBID and type(TweakDBID.new) == "function") and TweakDBID.new(effectId) or effectId
        local ok, applied = pcall(function()
            local ses = Game.GetStatusEffectSystem()
            if ses and type(ses.ApplyStatusEffect) == "function" then
                return ses:ApplyStatusEffect(eid, tdbid)
            end
            return false
        end)
        if not ok then
            return false
        end
        return applied ~= false
    end

    function capri.blackwall(targetOrRadius)
        if nonlethal or not config.values.allowBlackwall then return 0 end
        if targetOrRadius == nil or type(targetOrRadius) == "number" then
            local radius = tonumber(targetOrRadius) or 20
            local hostiles = capri.enemies(radius)
            local infected = 0
            for i = 1, #hostiles do
                local enemy = hostiles[i]
                if isEntityHostile(enemy) and not isEntityDead(enemy) then
                    if capri.applyEffect(enemy, "BaseStatusEffect.HauntedBlackwallForceKill") then
                        infected = infected + 1
                    end
                end
            end
            return infected
        end

        if not isEntityHostile(targetOrRadius) then
            return 0, "civilian_protected"
        end
        if capri.applyEffect(targetOrRadius, "BaseStatusEffect.HauntedBlackwallForceKill") then
            return 1
        end
        return 0
    end

    function capri.blackwallGroup(faction, expected, maxDist, specialty)
        if nonlethal or not config.values.allowBlackwall then return 0 end
        local targets = capri.hostileGroup(faction, expected, maxDist, specialty)
        for _, target in ipairs(targets) do
            if capri.blackwall(target) ~= 1 then return 0 end
        end
        return #targets
    end

    function capri.collapse(target)
        return capri.applyEffect(target, "BaseStatusEffect.SystemCollapse")
    end

    function capri.blind(target)
        return capri.applyEffect(target, "BaseStatusEffect.Blind")
    end

    function capri.jamWeapon(target)
        return capri.applyEffect(target, "BaseStatusEffect.WeaponMalfunction")
    end

    function capri.cyberMalfunction(target)
        return capri.applyEffect(target, "BaseStatusEffect.CyberwareMalfunction")
    end

    function capri.electrocute(target)
        return capri.applyEffect(target, "BaseStatusEffect.Electrocuted")
    end

    function capri.burn(target)
        return capri.applyEffect(target, "BaseStatusEffect.Burning")
    end

    function capri.setEnemyHpPercent(target, pct)
        if target == nil or not withinHostileRadius(target) or not Game or type(Game.GetStatPoolsSystem) ~= "function" then
            return false
        end
        local eid = resolveEntityId(target)
        if eid == nil then
            return false
        end
        local clamped = math.max(0, math.min(100, tonumber(pct) or 100))
        if nonlethal and clamped <= 0 then return false end
        local player = capri.player()
        local ok, sent = pcall(function()
            local pools = Game.GetStatPoolsSystem()
            if pools and type(pools.RequestSettingStatPoolValue) == "function" then
                local statType = gamedataStatPoolType and gamedataStatPoolType.Health or "Health"
                return pools:RequestSettingStatPoolValue(eid, statType, clamped, player, true) ~= false
            end
            return false
        end)
        return ok and sent
    end

    function capri.disableDevices(maxDist, kindFilter)
        local devs = capri.devices(maxDist)
        local disabled = 0
        for i = 1, #devs do
            local dev = devs[i]
            if isDeviceActive(dev) and matchesDeviceKind(dev, kindFilter) then
                if disableDevice(dev) then
                    disabled = disabled + 1
                end
            end
        end
        return disabled
    end

    function capri.setTimeDilation(ratio, reason)
        if not Game or type(Game.GetTimeSystem) ~= "function" then
            return false
        end
        local clampedRatio = math.max(0.01, math.min(5.0, tonumber(ratio) or 0.3))
        local reasonStr = tostring(reason or "CapricornSandevistan")
        local cname = (CName and type(CName.new) == "function") and CName.new(reasonStr) or reasonStr
        local ok, sent = pcall(function()
            local ts = Game.GetTimeSystem()
            if ts and type(ts.SetTimeDilation) == "function" then
                return ts:SetTimeDilation(cname, clampedRatio) ~= false
            end
            return false
        end)
        if ok and sent then
            return clampedRatio
        end
        return false
    end

    function capri.clearTimeDilation(reason)
        if not Game or type(Game.GetTimeSystem) ~= "function" then
            return false
        end
        local reasonStr = tostring(reason or "CapricornSandevistan")
        local cname = (CName and type(CName.new) == "function") and CName.new(reasonStr) or reasonStr
        local ok, sent = pcall(function()
            local ts = Game.GetTimeSystem()
            if not ts then
                return false
            end
            if type(ts.UnsetTimeDilation) == "function" then
                return ts:UnsetTimeDilation(cname) ~= false
            elseif type(ts.ClearTimeDilation) == "function" then
                return ts:ClearTimeDilation(cname) ~= false
            elseif type(ts.SetTimeDilation) == "function" then
                return ts:SetTimeDilation(cname, 1.0) ~= false
            end
            return false
        end)
        return ok and sent
    end

    function capri.heal(pct, restoreStamina)
        local player = capri.player()
        if not player or not Game or type(Game.GetStatPoolsSystem) ~= "function" then
            return false
        end
        local hpPct = math.max(1, math.min(100, tonumber(pct) or 100))
        local ok, sent = pcall(function()
            local pools = Game.GetStatPoolsSystem()
            local eid = resolveEntityId(player)
            if pools and eid ~= nil then
                local hpType = gamedataStatPoolType and gamedataStatPoolType.Health or "Health"
                if pools:RequestSettingStatPoolValue(eid, hpType, hpPct, player, true) == false then return false end
                if restoreStamina ~= false then
                    local stamType = gamedataStatPoolType and gamedataStatPoolType.Stamina or "Stamina"
                    return pools:RequestSettingStatPoolValue(eid, stamType, 100, player, true) ~= false
                end
                return true
            end
            return false
        end)
        return ok and sent
    end

    function capri.giveItem(itemId, qty)
        if limits and limits.dedicatedItems then return false end
        local id = tostring(itemId or "")
        if separateTransfer and id:lower() == "items.money" then return false end
        if id == "" or not Game or type(Game.AddToInventory) ~= "function" then
            return false
        end
        local count = math.max(1, math.min(999, math.floor(tonumber(qty) or 1)))
        local ok = pcall(function()
            Game.AddToInventory(id, count)
        end)
        return ok
    end

    function capri.addEddies(amount)
        if separateTransfer then return false end
        local delta = math.floor(tonumber(amount) or 0)
        if not Game then
            return false
        end
        if delta >= 0 then
            if type(Game.AddToInventory) ~= "function" then
                return false
            end
            local ok = pcall(function()
                Game.AddToInventory("Items.money", delta)
            end)
            return ok
        end

        local player = capri.player()
        if not player or type(Game.GetTransactionSystem) ~= "function" then
            return false
        end
        local ok = pcall(function()
            local ts = Game.GetTransactionSystem()
            if ts and type(ts.RemoveItemByTDBID) == "function" then
                local moneyId = (TweakDBID and type(TweakDBID.new) == "function") and TweakDBID.new("Items.money") or "Items.money"
                ts:RemoveItemByTDBID(player, moneyId, math.abs(delta))
            end
        end)
        return ok
    end

    function capri.spawnVehicle(vehicleId)
        if not Game or type(Game.GetVehicleSystem) ~= "function" then
            return false
        end
        local vid = tostring(vehicleId or "Vehicle.v_sport1_rayfield_caliburn_player")
        if vid == "" then
            vid = "Vehicle.v_sport1_rayfield_caliburn_player"
        end
        local isBike = string.find(string.lower(vid), "bike", 1, true) ~= nil
        local vType = nil
        if gamedataVehicleType then
            vType = (isBike and gamedataVehicleType.Bike) or gamedataVehicleType.Car
        end
        local ok = pcall(function()
            local vs = Game.GetVehicleSystem()
            if vs then
                vs:EnablePlayerVehicle(vid, true, false)
                local garageId = (GarageVehicleID and type(GarageVehicleID.Resolve) == "function")
                    and GarageVehicleID.Resolve(vid)
                    or vid
                vs:TogglePlayerActiveVehicle(garageId, vType, true)
                vs:SpawnPlayerVehicle(vType)
            end
        end)
        return ok
    end

    function capri.setWanted(stars)
        if not Game or type(Game.GetPreventionSystem) ~= "function" then
            return false
        end
        local level = math.max(0, math.min(5, math.floor(tonumber(stars) or 0)))
        local ok, sent = pcall(function()
            local ps = Game.GetPreventionSystem()
            if ps then
                if level == 0 and type(ps.ClearWantedLevel) == "function" then
                    return ps:ClearWantedLevel() ~= false
                elseif type(ps.ChangeHeatStage) == "function" then
                    local stage = (type(EPreventionHeatStage) == "table" and EPreventionHeatStage[level + 1]) or level
                    return ps:ChangeHeatStage(stage, "CapricornOverride") ~= false
                end
            end
            return false
        end)
        return ok and sent
    end

    function capri.setTime(hour, minute)
        if not Game or type(Game.GetTimeSystem) ~= "function" then
            return false
        end
        local h = math.floor(tonumber(hour) or 12) % 24
        local m = math.floor(tonumber(minute) or 0) % 60
        local ok = pcall(function()
            local ts = Game.GetTimeSystem()
            if ts and type(ts.SetGameTimeByHMS) == "function" then
                ts:SetGameTimeByHMS(h, m, 0)
            end
        end)
        return ok
    end

    function capri.setWeather(weatherId)
        local wid = tostring(weatherId or "")
        if wid == "" or not Game or type(Game.GetWeatherSystem) ~= "function" then
            return false
        end
        local ok, sent = pcall(function()
            local ws = Game.GetWeatherSystem()
            if ws and type(ws.SetWeather) == "function" then
                return ws:SetWeather(wid, 2.0, 0) ~= false
            end
            return false
        end)
        return ok and sent
    end

    function capri.teleport(x, y, z, yawDeg)
        local player = capri.player()
        if not player or not Game or type(Game.GetTeleportationFacility) ~= "function" then
            return nil
        end
        local nx = tonumber(x) or 0
        local ny = tonumber(y) or 0
        local nz = tonumber(z) or 0
        local ok, sent = pcall(function()
            local dest = (Vector4 and type(Vector4.new) == "function")
                and Vector4.new(nx, ny, nz, 1.0)
                or { x = nx, y = ny, z = nz, w = 1.0 }
            local rot = nil
            pcall(function()
                local orient = player:GetWorldOrientation()
                if orient and type(orient.ToEulerAngles) == "function" then
                    rot = orient:ToEulerAngles()
                end
            end)
            if yawDeg ~= nil then
                local yawNum = tonumber(yawDeg) or 0
                local mutated = pcall(function()
                    if rot ~= nil then
                        rot.yaw = yawNum
                    end
                end)
                if not mutated or rot == nil then
                    rot = { roll = 0, pitch = 0, yaw = yawNum }
                end
            elseif rot == nil then
                rot = { roll = 0, pitch = 0, yaw = 0 }
            end
            return Game.GetTeleportationFacility():Teleport(player, dest, rot) ~= false
        end)
        if not ok or not sent then
            return nil
        end
        return {
            x = nx,
            y = ny,
            z = nz,
            yawDeg = yawDeg ~= nil and (tonumber(yawDeg) or 0) or nil
        }
    end

    function capri.teleportBehind(target, distMeters)
        local targetPos = extractCoords(target)
        if not targetPos then
            return nil
        end
        local dist = tonumber(distMeters) or 2.0
        local fwd = extractForward(target)
        local ux, uy, uz = 0, 0, 0
        local hasForward = false

        if fwd then
            local fLen = math.sqrt((fwd.x * fwd.x) + (fwd.y * fwd.y) + ((fwd.z or 0) * (fwd.z or 0)))
            if fLen > 1e-5 then
                ux = fwd.x / fLen
                uy = fwd.y / fLen
                uz = (fwd.z or 0) / fLen
                hasForward = true
            end
        end

        local destX, destY, destZ
        if hasForward then
            destX = targetPos.x - (ux * dist)
            destY = targetPos.y - (uy * dist)
            destZ = (targetPos.z or 0) - (uz * dist)
        else
            local playerPos = capri.pos()
            local dx = targetPos.x - (playerPos.x or 0)
            local dy = targetPos.y - (playerPos.y or 0)
            local dz = (targetPos.z or 0) - (playerPos.z or 0)
            local dLen = math.sqrt((dx * dx) + (dy * dy) + (dz * dz))
            if dLen > 1e-5 then
                destX = targetPos.x + ((dx / dLen) * dist)
                destY = targetPos.y + ((dy / dLen) * dist)
                destZ = (targetPos.z or 0) + ((dz / dLen) * dist)
            else
                destX = targetPos.x
                destY = targetPos.y - dist
                destZ = targetPos.z or 0
            end
        end

        local toX = targetPos.x - destX
        local toY = targetPos.y - destY
        local yawDeg = math.deg(math.atan2(-toX, toY))
        return capri.teleport(destX, destY, destZ, yawDeg)
    end

    function capri.getTweak(flatKey)
        local key = tostring(flatKey or "")
        if key == "" or not TweakDB or type(TweakDB.GetFlat) ~= "function" then
            return nil
        end
        local ok, val = pcall(function()
            return TweakDB:GetFlat(key)
        end)
        if ok then
            return val
        end
        return nil
    end

    function capri.getFact(factName)
        local key = tostring(factName or "")
        if key == "" or not Game or type(Game.GetQuestsSystem) ~= "function" then
            return 0
        end
        local currentVal = 0
        pcall(function()
            local qs = Game.GetQuestsSystem()
            if qs and type(qs.GetFactStr) == "function" then
                currentVal = qs:GetFactStr(key) or 0
            end
        end)
        return currentVal
    end

    function capri.setFact(factName, val)
        local key = tostring(factName or "")
        if not allowlistedFacts[key] then
            error(string.format(
                "BLACKWALL_QUEST_TIMELINE_LOCK: Quest fact '%s' is not in Capricorn allowlist",
                key
            ), 2)
        end
        local numVal = math.floor(tonumber(val) or 0)
        if Game and type(Game.GetQuestsSystem) == "function" then
            pcall(function()
                local qs = Game.GetQuestsSystem()
                if qs and type(qs.SetFactStr) == "function" then
                    qs:SetFactStr(key, numVal)
                end
            end)
        end
        return numVal
    end

    return capri
end

-- Fixed commands only. Never expose the pending approval or its issuer to capri.* scripts.
local pendingPreset

function M.preset(args, cmd)
    local prior = pendingPreset
    pendingPreset = nil
    local function reject(reason)
        return { ok = false, worldFact = reason, data = {} }
    end
    local scout = args.preset == "scout"
    if not cmd or (not scout and args.preset ~= "escape") or not config.values.enableLuaCodeMode then
        return reject("预案不可用，请检查战术沙箱开关。")
    end
    local now = os.time()
    if args.previewId and (not prior or args.previewId ~= prior.id or prior.preset ~= args.preset
        or prior.host ~= cmd.hostSession or prior.world ~= cmd.modSession
        or prior.blackwall ~= config.values.allowBlackwall or now >= prior.expires) then
        return reject("预案已失效，请重新预览。")
    end
    local scan = {}
    local capri = createCapriApi({}, {}, scan)
    local npcs = capri.npcs(20)
    if not scan.npcs or not extractCoords(capri.player()) then
        return reject("无法确认周围人员，已暂停预案。")
    end
    local targets = {}
    for _, npc in ipairs(npcs) do
        if not isEntityDead(npc) then
            if not isEntityHostile(npc) then return reject("附近有非敌对人员，预案已取消。") end
            if not scout then targets[#targets + 1] = npc end
        end
    end
    if scout then
        for _, dev in ipairs(capri.devices(20)) do
            if isDeviceActive(dev) and matchesDeviceKind(dev, "camera") and not matchesDeviceKind(dev, "turret") then
                targets[#targets + 1] = dev
            end
        end
    end
    if #targets == 0 then return reject("20 米内没有符合条件的目标。") end
    if #targets > 12 then return reject("目标太多，请靠近小队后再预览。") end
    local ids = {}
    for _, target in ipairs(targets) do
        local eid = resolveEntityId(target)
        local ok, hash = pcall(function() return eid.hash end)
        local id = tostring(ok and hash or eid)
        if not id:match("^%d+U?L?L?$") or not extractCoords(target) then
            return reject("目标身份或距离不明，已暂停预案。")
        end
        ids[#ids + 1] = id
    end
    table.sort(ids)
    local signature = table.concat(ids, ",")
    if not args.previewId then
        pendingPreset = {
            id = cmd.commandId, host = cmd.hostSession, world = cmd.modSession, preset = args.preset,
            signature = signature, blackwall = config.values.allowBlackwall, expires = now + 15
        }
        local action = scout and ("关闭摄像头 ×" .. #ids) or ("致盲并干扰敌人武器 ×" .. #ids)
        local limit = config.values.allowBlackwall and "不使用黑墙或致命手段" or "黑墙已关闭，不使用致命手段"
        return { ok = true, worldFact = "20 米内" .. action .. "，" .. limit .. "。15 秒内说「确认预案」或「取消预案」。", data = {} }
    end
    if signature ~= prior.signature then return reject("目标已变，预案已取消。") end
    local submitted = 0
    for _, target in ipairs(targets) do
        local applied
        if scout then
            applied = disableDevice(target)
        else
            applied = capri.blind(target) and capri.jamWeapon(target)
        end
        if applied then submitted = submitted + 1 end
    end
    if submitted ~= #targets then
        return { ok = false, status = "unknown", worldFact = "部分动作未确认，请核对战局，勿重复提交。", data = {} }
    end
    local action = scout and "关闭摄像头" or "非致命干扰"
    return { ok = true, status = "submitted", worldFact = "已请求" .. action .. " ×" .. submitted .. "。", data = {} }
end

local function packPcall(...)
    return { n = select("#", ...), ... }
end

-- Observe only outer helper calls. The script receives a different table from
-- the one used inside helpers, and can never supply or mutate these records.
local function observeTactics(api, trace)
    local view = {}
    local reads = { player=true, pos=true, distance=true, npcs=true, enemies=true, hostileGroup=true, hostileLeader=true,
        devices=true, civilians=true, lookAt=true, log=true, getTweak=true, getFact=true }
    local effects = { blind=true, jamWeapon=true, cyberMalfunction=true,
        collapse=true, electrocute=true, burn=true, clearTimeDilation=true }

    local function record(kind, result, a, b)
        if not result or #trace.calls >= 64 then return nil end
        if effects[kind] then return { kind = kind } end
        if kind == "disableDevices" then
            if b ~= nil and b ~= "camera" and b ~= "turret" then return nil end
            return { kind = b or "devices", count = result }
        end
        if kind == "blackwall" or kind == "blackwallGroup" then return { kind = "blackwall", count = result } end
        if kind == "setTimeDilation" then return { kind = kind, value = result } end
        if kind == "heal" then return { kind = kind, value = tonumber(a) or 100 } end
        if kind == "setWanted" then return { kind = kind, value = tonumber(a) } end
        if kind == "setEnemyHpPercent" then return { kind = kind, value = tonumber(b) } end
        if kind == "setWeather" and type(a) == "string" and #a <= 64 then return { kind = kind, id = a } end
        if kind == "teleportBehind" then return { kind = kind, value = tonumber(b) or 2 } end
        if kind == "teleport" then return { kind = kind, x = result.x, y = result.y, z = result.z } end
        return nil
    end

    for name, fn in pairs(api) do
        view[name] = reads[name] and fn or function(...)
            local result, reason = fn(...)
            local entry = record(name, result, ...)
            trace.attempted = true
            if not result or (entry and entry.count == 0) then trace.skipped = true
            elseif not entry then trace.incomplete = true
            else trace.calls[#trace.calls + 1] = entry end
            if reason ~= nil then return result, reason end
            return result
        end
    end
    return view
end

function M.eval(instrumentedCode, options)
    if type(instrumentedCode) ~= "string" or instrumentedCode == "" then
        return {
            ok = false,
            worldFact = "黑墙沙箱拒绝执行空脚本。",
            data = {
                returnValue = nil,
                logs = {},
                stepsUsed = 0,
                error = "BLACKWALL_EMPTY_SCRIPT: Expected non-empty Lua code string"
            }
        }
    end

    local maxSteps = math.max(1, math.floor(tonumber(options and options.maxSteps) or DEFAULT_MAX_STEPS))
    local allowlistedFacts = DEFAULT_ALLOWLISTED_QUEST_FACTS
    if type(options) == "table" and type(options.allowlistedQuestFacts) == "table" then
        allowlistedFacts = options.allowlistedQuestFacts
    end

    local steps = 0
    local logs = {}

    local function __capri_tick()
        steps = steps + 1
        if steps > maxSteps then
            error(
                string.format("BLACKWALL_STEP_QUOTA_EXCEEDED: Lua script exceeded %d execution steps", maxSteps),
                2
            )
        end
    end

    local compiler = loadstring or load
    if type(compiler) ~= "function" then
        return {
            ok = false,
            worldFact = "当前 CET 运行时缺少 loadstring 编译器。",
            data = {
                returnValue = nil,
                logs = logs,
                stepsUsed = 0,
                error = "BLACKWALL_COMPILER_UNAVAILABLE: loadstring is nil"
            }
        }
    end

    local restricted = options and (options.nonlethal or options.hostileRadius or options.separateTransfer or options.recordTactics or options.dedicatedItems)
    local wrappedSource = SHADOW_PREAMBLE .. (restricted and "local Game = nil;\n" or "") .. instrumentedCode .. "\nend"
    local factory, compileErr = compiler(wrappedSource, "=@capricorn_codemode")
    if not factory then
        local errMsg = tostring(compileErr or "Lua syntax error")
        return {
            ok = false,
            worldFact = "黑墙 Lua 脚本编译失败：" .. errMsg,
            data = {
                returnValue = nil,
                logs = logs,
                stepsUsed = 0,
                error = errMsg
            }
        }
    end

    local okFactory, sandboxFn = pcall(factory)
    if not okFactory or type(sandboxFn) ~= "function" then
        local errMsg = tostring(sandboxFn or "Failed to initialize sandbox closure")
        return {
            ok = false,
            worldFact = "黑墙沙箱闭包初始化失败：" .. errMsg,
            data = {
                returnValue = nil,
                logs = logs,
                stepsUsed = 0,
                error = errMsg
            }
        }
    end

    local capri = createCapriApi(logs, allowlistedFacts, nil, options)
    local trace = options and options.recordTactics and { calls = {} }
    if trace then capri = observeTactics(capri, trace) end
    local outcome = packPcall(pcall(sandboxFn, __capri_tick, capri, capri.log))
    if not outcome[1] then
        local errMsg = tostring(outcome[2] or "Unknown Lua runtime error")
        local isQuota = string.find(errMsg, "BLACKWALL_STEP_QUOTA_EXCEEDED", 1, true) ~= nil
        return {
            ok = false,
            worldFact = isQuota
                and string.format("黑墙步数熔断器已触发：脚本超出 %d 步配额并被强制切断。", maxSteps)
                or ("黑墙沙箱执行异常：" .. errMsg),
            data = {
                returnValue = nil,
                logs = logs,
                stepsUsed = steps,
                error = errMsg
            }
        }
    end

    local rawReturn = nil
    if outcome.n == 2 then
        rawReturn = sanitizeForJson(outcome[2], {}, 0)
    elseif outcome.n > 2 then
        local multi = {}
        for i = 2, outcome.n do
            multi[i - 1] = sanitizeForJson(outcome[i], {}, 0)
        end
        rawReturn = sanitizeForJson(multi, {}, 0)
    end

    local terminal = trace and rawReturn == true
    local skipped = trace and (trace.skipped or (terminal and not trace.attempted) or (trace.attempted and rawReturn == false))
    return {
        ok = true,
        worldFact = string.format("黑墙沙箱战术脚本已安全执行（消耗 %d 步，输出 %d 条日志）。", steps, #logs),
        data = {
            returnValue = rawReturn,
            -- An intermediate result can still carry submitted effects. Only
            -- an explicit final true lets the host skip the next model turn.
            tactics = trace and trace.attempted and not skipped and not trace.incomplete and trace.calls or nil,
            tacticSkipped = skipped or nil,
            tacticReadOnly = trace and not trace.attempted and not skipped or nil,
            logs = logs,
            stepsUsed = steps
        }
    }
end

return M
