local M = {
    prevInCombat = false,
    prevLowHealth = false,
    prevWanted = 0,
    prevInVehicle = false,
    eventSeq = 0,
    eventHistory = {}
}

local function wallNowMs()
    return (os.time() * 1000) + (math.floor(os.clock() * 1000) % 1000)
end

local function pushEvent(kind, detail)
    local nowMs = wallNowMs()
    M.eventSeq = M.eventSeq + 1
    table.insert(M.eventHistory, {
        id = string.format("cet_evt_%d_%d", nowMs, M.eventSeq),
        kind = kind,
        detail = detail or "",
        timestampMs = nowMs
    })
    while #M.eventHistory > 10 do
        table.remove(M.eventHistory, 1)
    end
end

function M.collect()
    local nowMs = wallNowMs()
    local snapshot = {
        timestampMs = nowMs,
        inGame = false,
        inMenu = true,
        inCombat = false,
        health = 100,
        maxHealth = 100,
        stamina = 100,
        armor = 0,
        eddies = 0,
        level = 1,
        streetCred = 1,
        wantedStars = 0,
        district = "Night City",
        activeWeapon = "Unarmed",
        inVehicle = false,
        vehicleName = "",
        gameHour = 12,
        weather = "Sunny",
        position = { x = 0, y = 0, z = 0 },
        events = M.eventHistory
    }

    if not Game or type(Game.GetPlayer) ~= "function" then
        return snapshot
    end

    local okPlayer, player = pcall(Game.GetPlayer)
    if not okPlayer or not player then
        return snapshot
    end

    snapshot.inGame = true
    snapshot.inMenu = false
    snapshot.inDialogue = M.quiet == true
    pcall(function()
        if player:IsInDialogue() then snapshot.inDialogue = true end
    end)
    pcall(function()
        local board = GetAllBlackboardDefs().UI_System
        snapshot.inMenu = Game.GetBlackboardSystem():Get(board):GetBool(board.IsInMenu) == true
    end)

    pcall(function()
        local pos = player:GetWorldPosition()
        if pos then
            snapshot.position = { x = pos.x or 0, y = pos.y or 0, z = pos.z or 0 }
        end
        snapshot.inCombat = player:IsInCombat() == true
    end)

    pcall(function()
        local pools = Game.GetStatPoolsSystem()
        local entityId = player:GetEntityID()
        if pools and entityId then
            snapshot.health = pools:GetStatPoolValue(entityId, gamedataStatPoolType.Health, false) or 100
            snapshot.maxHealth = math.max(1, pools:GetStatPoolMaxPointValue(entityId, gamedataStatPoolType.Health) or 100)
            snapshot.stamina = pools:GetStatPoolValue(entityId, gamedataStatPoolType.Stamina, false) or 100
        end
    end)

    pcall(function()
        local ts = Game.GetTransactionSystem()
        if ts then
            snapshot.eddies = ts:GetItemQuantity(player, ItemID.FromTDBID(TweakDBID.new("Items.money"))) or 0
            local weaponObj = ts:GetItemInSlot(player, TweakDBID.new("AttachmentSlots.WeaponRight"))
            if weaponObj then
                snapshot.activeWeapon = tostring(weaponObj:GetItemID().id.value or "Weapon")
            end
        end
    end)

    pcall(function()
        local ps = Game.GetPreventionSystem()
        if ps and type(ps.GetHeatStage) == "function" then
            local stage = ps:GetHeatStage()
            snapshot.wantedStars = tonumber(EnumInt(stage)) or 0
        end
    end)

    pcall(function()
        local vehicle = Game.GetMountedVehicle(player)
        if vehicle then
            snapshot.inVehicle = true
            snapshot.vehicleName = tostring(vehicle:GetDisplayName() or "Vehicle")
        end
    end)

    pcall(function()
        local timeSys = Game.GetTimeSystem()
        if timeSys then
            local gt = timeSys:GetGameTime()
            snapshot.gameHour = GameTime.Hours(gt) + (GameTime.Minutes(gt) / 60.0)
        end
    end)

    if snapshot.inCombat and not M.prevInCombat then
        pushEvent("combat_enter", "Host entered active combat")
    elseif not snapshot.inCombat and M.prevInCombat then
        pushEvent("combat_exit", "Host left combat")
    end
    M.prevInCombat = snapshot.inCombat

    local lowHp = (snapshot.health / math.max(1, snapshot.maxHealth)) < 0.25 and snapshot.health > 0
    if lowHp and not M.prevLowHealth then
        pushEvent("low_health", string.format("HP critical: %d%%", math.floor(snapshot.health * 100 / math.max(1, snapshot.maxHealth))))
    end
    M.prevLowHealth = lowHp

    if snapshot.wantedStars ~= M.prevWanted then
        pushEvent("wanted_change", string.format("NCPD heat %d stars", snapshot.wantedStars))
        M.prevWanted = snapshot.wantedStars
    end

    if snapshot.inVehicle and not M.prevInVehicle then
        pushEvent("vehicle_enter", snapshot.vehicleName)
    end
    M.prevInVehicle = snapshot.inVehicle

    snapshot.events = M.eventHistory
    return snapshot
end

return M
