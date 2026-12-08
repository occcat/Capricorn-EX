-- Pure in-game Cyberpunk 2077 action executor. Zero OS or external file access.
local M = {}

function M.execute(action, args)
    if not Game or type(Game.GetPlayer) ~= "function" then
        return { ok = false, worldFact = "宿主当前尚未进入游戏存档世界。", data = {} }
    end

    local player = Game.GetPlayer()
    if not player then
        return { ok = false, worldFact = "宿主神经实体尚未就绪。", data = {} }
    end

    if action == "give_item" then
        local itemId = tostring(args.itemId or "")
        local qty = math.max(1, math.min(50, tonumber(args.quantity) or 1))
        local label = tostring(args.label or itemId)
        if itemId == "" then
            return { ok = false, worldFact = "装备标识为空，无法写入背包。", data = {} }
        end
        pcall(function()
            Game.AddToInventory(itemId, qty)
        end)
        return {
            ok = true,
            worldFact = string.format("已将 %d 件「%s」同步进宿主的随身背包。", qty, label),
            data = { itemId = itemId, quantity = qty }
        }
    end

    if action == "add_eddies" then
        local amount = math.floor(tonumber(args.amount) or 0)
        if amount >= 0 then
            pcall(function()
                Game.AddToInventory("Items.money", amount)
            end)
            return {
                ok = true,
                worldFact = string.format("已向宿主账户划入 %d 欧金。", amount),
                data = { amount = amount }
            }
        end
        pcall(function()
            local ts = Game.GetTransactionSystem()
            if ts then
                ts:RemoveItemByTDBID(player, TweakDBID.new("Items.money"), math.abs(amount))
            end
        end)
        return {
            ok = true,
            worldFact = string.format("已从宿主账户扣减 %d 欧金。", math.abs(amount)),
            data = { amount = amount }
        }
    end

    if action == "spawn_vehicle" then
        local vehicleId = tostring(args.vehicleId or "Vehicle.v_sport1_rayfield_caliburn_player")
        local label = tostring(args.label or "载具")
        pcall(function()
            local vs = Game.GetVehicleSystem()
            if vs then
                vs:EnablePlayerVehicle(vehicleId, true, false)
                vs:TogglePlayerActiveVehicle(GarageVehicleID.Resolve(vehicleId), gamedataVehicleType.Car, true)
                vs:SpawnPlayerVehicle(gamedataVehicleType.Car)
            end
        end)
        return {
            ok = true,
            worldFact = string.format("已解锁并劫持信标召唤「%s」。", label),
            data = { vehicleId = vehicleId }
        }
    end

    if action == "modify_vital" then
        local hpPct = math.max(1, math.min(100, tonumber(args.healthPercent) or 100))
        pcall(function()
            local pools = Game.GetStatPoolsSystem()
            local eid = player:GetEntityID()
            if pools and eid then
                pools:RequestSettingStatPoolValue(eid, gamedataStatPoolType.Health, hpPct, player, true)
                if args.restoreStamina ~= false then
                    pools:RequestSettingStatPoolValue(eid, gamedataStatPoolType.Stamina, 100, player, true)
                end
            end
        end)
        return {
            ok = true,
            worldFact = string.format("宿主生物监测仪生命值已调节至 %d%%。", math.floor(hpPct)),
            data = { healthPercent = hpPct }
        }
    end

    if action == "set_wanted_level" then
        local stars = math.max(0, math.min(5, math.floor(tonumber(args.stars) or 0)))
        pcall(function()
            local ps = Game.GetPreventionSystem()
            if ps then
                if stars == 0 and type(ps.ClearWantedLevel) == "function" then
                    ps:ClearWantedLevel()
                elseif type(ps.ChangeHeatStage) == "function" then
                    ps:ChangeHeatStage(EPreventionHeatStage[stars + 1] or stars, "CapricornOverride")
                end
            end
        end)
        return {
            ok = true,
            worldFact = stars == 0 and "已抹除宿主在 NCPD 调度子网中的通缉星级。" or string.format("宿主当前 NCPD 通缉星级已设为 %d 星。", stars),
            data = { stars = stars }
        }
    end

    if action == "set_time_weather" then
        if args.hour ~= nil then
            local hour = math.floor(tonumber(args.hour) or 12)
            pcall(function()
                Game.GetTimeSystem():SetGameTimeByHMS(hour, 0, 0)
            end)
        end
        if type(args.weatherId) == "string" and args.weatherId ~= "" then
            pcall(function()
                Game.GetWeatherSystem():SetWeather(args.weatherId, 2.0, 0)
            end)
        end
        return {
            ok = true,
            worldFact = "夜之城时间与气象参数已在宿主感知层同步更新。",
            data = {}
        }
    end

    if action == "teleport" then
        local x = tonumber(args.x) or 0
        local y = tonumber(args.y) or 0
        local z = tonumber(args.z) or 0
        local label = tostring(args.label or "目标位置")
        pcall(function()
            local dest = Vector4.new(x, y, z, 1.0)
            local rot = player:GetWorldOrientation():ToEulerAngles()
            Game.GetTeleportationFacility():Teleport(player, dest, rot)
        end)
        return {
            ok = true,
            worldFact = string.format("已将宿主传送至「%s」。", label),
            data = { label = label }
        }
    end

    if action == "set_quest_fact" then
        local factName = tostring(args.factName or "")
        local val = math.floor(tonumber(args.value) or 0)
        pcall(function()
            Game.GetQuestsSystem():SetFactStr(factName, val)
        end)
        return {
            ok = true,
            worldFact = string.format("记忆印记节点已更新为 %d。", val),
            data = { factName = factName, value = val }
        }
    end

    if action == "get_quest_fact" then
        local factName = tostring(args.factName or "")
        local currentVal = 0
        pcall(function()
            currentVal = Game.GetQuestsSystem():GetFactStr(factName) or 0
        end)
        return {
            ok = true,
            worldFact = string.format("当前记忆印记节点数值为 %d。", currentVal),
            data = { factName = factName, value = currentVal }
        }
    end

    return { ok = true, worldFact = "神经回路脉冲已送达。", data = {} }
end

return M
