-- Pure in-game Cyberpunk 2077 action executor. Zero OS or external file access.
local config = require("modules/config")
local luaSandbox = require("modules/lua_sandbox")

local M = {}

local function resolveEntityId(target)
    if target == nil then
        return nil
    end
    local tt = type(target)
    if tt == "number" or tt == "string" then
        return target
    end
    if tt == "table" or tt == "userdata" then
        local okMethod, eid = pcall(function()
            if type(target.GetEntityID) == "function" then
                return target:GetEntityID()
            end
            return nil
        end)
        if okMethod and eid ~= nil then
            return eid
        end
        local okField, fieldId = pcall(function()
            return target.entityId
        end)
        if okField and fieldId ~= nil then
            return fieldId
        end
        return target
    end
    return nil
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

local function distanceBetween(a, b)
    if not a or not b then
        return math.huge
    end
    local dx = a.x - b.x
    local dy = a.y - b.y
    local dz = (a.z or 0) - (b.z or 0)
    return math.sqrt(dx * dx + dy * dy + dz * dz)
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

local function isEntityHostile(ent, player)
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
    local okAtt, attHostile = pcall(function()
        if player and type(ent.GetAttitudeTowards) == "function" and type(EAIAttitude) == "table" then
            return ent:GetAttitudeTowards(player) == EAIAttitude.AIA_Hostile
        end
        return nil
    end)
    if okAtt and type(attHostile) == "boolean" then
        return attHostile
    end
    local okF, hostF = pcall(function()
        return ent.isHostile
    end)
    if okF and type(hostF) == "boolean" then
        return hostF
    end
    return false
end

local function collectLiveNearbyNpcs(player, radius)
    if not Game or type(Game.GetTargetingSystem) ~= "function" then
        return {}
    end
    local playerPos = extractCoords(player)
    local playerEid = resolveEntityId(player)
    local rawList = nil

    pcall(function()
        local ts = Game.GetTargetingSystem()
        if ts and type(ts.GetNearbyTargets) == "function" then
            rawList = ts:GetNearbyTargets(radius)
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

    local out = {}
    for _, item in ipairs(rawList) do
        local itemEid = resolveEntityId(item)
        local isSelf = (item == player) or (playerEid ~= nil and itemEid ~= nil and itemEid == playerEid)
        if not isSelf and not isDeviceEntity(item) and not isEntityDead(item) then
            local itemPos = extractCoords(item)
            if not playerPos or not itemPos or distanceBetween(playerPos, itemPos) <= (radius + 1e-6) then
                out[#out + 1] = item
            end
        end
    end
    return out
end

-- Several CET setters return no value. A successful call confirms submission only.
local function submit(request, message, data, verify)
    local ok, result = pcall(request)
    if not ok or result == false then
        return { ok = false, worldFact = "游戏未确认这次操作，请先检查当前状态。", data = {} }
    end
    if verify then
        local readable, confirmed = pcall(verify)
        if not readable or not confirmed then
            return { ok = false, status = "unknown", worldFact = "已提交，但游戏状态未确认。请先核对，勿重复提交。", data = data }
        end
        return { ok = true, status = "verified", worldFact = message:gsub("已请求", "已确认"), data = data }
    end
    return { ok = true, status = "submitted", worldFact = message, data = data }
end

function M.execute(action, args, command)
    args = type(args) == "table" and args or {}

    if action == "blackwall_pulse" and config.values.allowBlackwall == false then
        return {
            ok = false,
            worldFact = "宿主已在摩羯设置面板中锁闭黑墙网关协议。",
            data = { disabled = true }
        }
    end

    if (action == "lua_exec" or action == "tactical_preset") and config.values.enableLuaCodeMode == false then
        return {
            ok = false,
            worldFact = "宿主已在设置面板中关闭语音 Lua 战术沙箱。",
            data = { disabled = true }
        }
    end

    if not Game or type(Game.GetPlayer) ~= "function" then
        return { ok = false, worldFact = "宿主当前尚未进入游戏存档世界。", data = {} }
    end

    local player = Game.GetPlayer()
    if not player then
        return { ok = false, worldFact = "宿主神经实体尚未就绪。", data = {} }
    end

    if action == "tactical_preset" then
        return luaSandbox.preset(args, command)
    end

    if action == "blackwall_pulse" then
        local radius = math.max(5, math.min(50, tonumber(args.radiusMeters) or 20))
        local npcs = collectLiveNearbyNpcs(player, radius)
        local count = 0
        local civCount = 0

        local effectId = (type(TweakDBID) == "table" and type(TweakDBID.new) == "function")
            and TweakDBID.new("BaseStatusEffect.HauntedBlackwallForceKill")
            or "BaseStatusEffect.HauntedBlackwallForceKill"
        local ses = (type(Game.GetStatusEffectSystem) == "function")
            and Game.GetStatusEffectSystem()
            or nil
        local playerRecordId = nil
        pcall(function()
            if type(player.GetRecordID) == "function" then
                playerRecordId = player:GetRecordID()
            end
        end)
        local playerEid = resolveEntityId(player)

        for _, npc in ipairs(npcs) do
            if isEntityHostile(npc, player) then
                local npcEid = resolveEntityId(npc)
                local applied = false
                if npcEid ~= nil and ses ~= nil and type(ses.ApplyStatusEffect) == "function" then
                    local okApply, resApply = pcall(function()
                        return ses:ApplyStatusEffect(npcEid, effectId, playerRecordId, playerEid)
                    end)
                    if okApply and resApply ~= false then
                        applied = true
                    end
                elseif type(StatusEffectHelper) == "table" and type(StatusEffectHelper.ApplyStatusEffect) == "function" then
                    local okHelper, resHelper = pcall(function()
                        return StatusEffectHelper.ApplyStatusEffect(npc, effectId)
                    end)
                    if okHelper and resHelper ~= false then
                        applied = true
                    end
                end
                if applied then
                    count = count + 1
                end
            else
                civCount = civCount + 1
            end
        end

        return {
            ok = true,
            worldFact = count > 0
                and string.format(
                    "黑墙网关侵蚀脉冲已扫过周围 %d 米：抹除 %d 名敌对目标，并主动绕开保护了 %d 名平民。",
                    math.floor(radius),
                    count,
                    civCount
                )
                or string.format(
                    "黑墙裂隙脉冲已扫描周围 %d 米：未发现存活敌对目标（已避开保护 %d 名平民）。",
                    math.floor(radius),
                    civCount
                ),
            data = {
                eliminatedCount = count,
                civiliansProtected = civCount,
                radiusMeters = radius
            }
        }
    end

    if action == "lua_exec" then
        local opts = {
            nonlethal = args.nonlethal == true,
            hostileRadius = args.hostileRadius,
            separateTransfer = args.separateTransfer == true,
            dedicatedItems = args.dedicatedItems == true,
            recordTactics = args.recordTactics == true,
            maxSteps = tonumber(args.maxSteps) or 50000
        }
        if type(args.allowlistedQuestFacts) == "table" then
            opts.allowlistedQuestFacts = args.allowlistedQuestFacts
        end
        local res = luaSandbox.eval(tostring(args.code or ""), opts)
        return {
            ok = res.ok,
            worldFact = res.worldFact,
            data = res.data
        }
    end

    if action == "give_item" then
        local itemId = tostring(args.itemId or "")
        local qty = math.max(1, math.min(50, tonumber(args.quantity) or 1))
        local label = tostring(args.label or itemId)
        if itemId == "" then
            return { ok = false, worldFact = "装备标识为空，无法写入背包。", data = {} }
        end
        local function quantity()
            local ref = ItemID.FromTDBID(TweakDBID.new(itemId))
            return Game.GetTransactionSystem():GetItemQuantity(player, ref)
        end
        local before = quantity()
        return submit(function()
            return Game.AddToInventory(itemId, qty)
        end, string.format("已请求将 %d 件「%s」放入随身背包。", qty, label),
            { itemId = itemId, quantity = qty }, function() return quantity() == before + qty end)
    end

    if action == "add_eddies" then
        local amount = math.floor(tonumber(args.amount) or 0)
        local function balance()
            return Game.GetTransactionSystem():GetItemQuantity(player, ItemID.FromTDBID(TweakDBID.new("Items.money")))
        end
        local before = balance()
        return submit(function()
            if amount >= 0 then return Game.AddToInventory("Items.money", amount) end
            local ts = Game.GetTransactionSystem()
            if not ts then return false end
            return ts:RemoveItemByTDBID(player, TweakDBID.new("Items.money"), math.abs(amount))
        end, string.format("已请求%s %d 欧金。", amount >= 0 and "转入" or "扣减", math.abs(amount)), { amount = amount }, function() return balance() == before + amount end)
    end

    if action == "spawn_vehicle" then
        local vehicleId = tostring(args.vehicleId or "Vehicle.v_sport1_rayfield_caliburn_player")
        local label = tostring(args.label or "载具")
        return submit(function()
            local vs = Game.GetVehicleSystem()
            if not vs or vs:EnablePlayerVehicle(vehicleId, true, false) == false then return false end
            local garageId = GarageVehicleID.Resolve(vehicleId)
            if vs:TogglePlayerActiveVehicle(garageId, gamedataVehicleType.Car, true) == false then return false end
            return vs:SpawnPlayerVehicle(gamedataVehicleType.Car)
        end, string.format("已请求召唤「%s」。", label), { vehicleId = vehicleId })
    end

    if action == "modify_vital" then
        local hpPct = math.max(1, math.min(100, tonumber(args.healthPercent) or 100))
        return submit(function()
            local pools = Game.GetStatPoolsSystem()
            local eid = player:GetEntityID()
            if not pools or not eid then return false end
            if pools:RequestSettingStatPoolValue(eid, gamedataStatPoolType.Health, hpPct, player, true) == false then
                return false
            end
            if args.restoreStamina ~= false then
                return pools:RequestSettingStatPoolValue(eid, gamedataStatPoolType.Stamina, 100, player, true)
            end
        end, string.format("已请求将生命值调节至 %d%%。", math.floor(hpPct)), { healthPercent = hpPct }, function()
            local pools = Game.GetStatPoolsSystem()
            local eid = player:GetEntityID()
            return math.abs(pools:GetStatPoolValue(eid, gamedataStatPoolType.Health, true) - hpPct) < 0.51
                and (args.restoreStamina == false or pools:GetStatPoolValue(eid, gamedataStatPoolType.Stamina, true) >= 99.5)
        end)
    end

    if action == "set_wanted_level" then
        local stars = math.max(0, math.min(5, math.floor(tonumber(args.stars) or 0)))
        return submit(function()
            local ps = Game.GetPreventionSystem()
            if not ps then return false end
            if stars == 0 and type(ps.ClearWantedLevel) == "function" then return ps:ClearWantedLevel() end
            if type(ps.ChangeHeatStage) ~= "function" then return false end
            return ps:ChangeHeatStage(EPreventionHeatStage[stars + 1] or stars, "CapricornOverride")
        end, string.format("已请求将 NCPD 通缉星级调整为 %d 星。", stars), { stars = stars }, function()
            return tonumber(EnumInt(Game.GetPreventionSystem():GetHeatStage())) == stars
        end)
    end

    if action == "set_time_weather" then
        return submit(function()
            if args.hour ~= nil then
                local hour = math.floor(tonumber(args.hour) or 12)
                if Game.GetTimeSystem():SetGameTimeByHMS(hour, 0, 0) == false then return false end
            end
            if type(args.weatherId) == "string" and args.weatherId ~= "" then
                return Game.GetWeatherSystem():SetWeather(args.weatherId, 2.0, 0)
            end
            return args.hour ~= nil
        end, "已提交夜之城环境调整请求。", {})
    end

    if action == "teleport" then
        local x = tonumber(args.x) or 0
        local y = tonumber(args.y) or 0
        local z = tonumber(args.z) or 0
        local label = tostring(args.label or "目标位置")
        return submit(function()
            local dest = Vector4.new(x, y, z, 1.0)
            local rot = player:GetWorldOrientation():ToEulerAngles()
            return Game.GetTeleportationFacility():Teleport(player, dest, rot)
        end, string.format("已请求传送至「%s」。", label), { label = label })
    end

    if action == "set_quest_fact" then
        local factName = tostring(args.factName or "")
        local val = math.floor(tonumber(args.value) or 0)
        return submit(function()
            return Game.GetQuestsSystem():SetFactStr(factName, val)
        end, string.format("已请求将记忆印记节点更新为 %d。", val), { factName = factName, value = val })
    end

    if action == "get_quest_fact" then
        local factName = tostring(args.factName or "")
        local ok, currentVal = pcall(function() return Game.GetQuestsSystem():GetFactStr(factName) end)
        if not ok or type(currentVal) ~= "number" then
            return { ok = false, worldFact = "暂时无法读取这个记忆印记节点。", data = {} }
        end
        return {
            ok = true,
            worldFact = string.format("当前记忆印记节点数值为 %d。", currentVal),
            data = { factName = factName, value = currentVal }
        }
    end

    return { ok = true, worldFact = "神经回路脉冲已送达。", data = {} }
end

return M
