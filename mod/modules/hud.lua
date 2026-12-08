-- Procedural Capri (Project Capricorn) Holo-Avatar & Relic Caption HUD
-- Strictly called inside CET onDraw event using verified sol_imgui bindings.
local M = {
    previewUntilTime = 0,
    previewState = "idle"
}

local SWARM_EYE_OFFSETS = {
    { -28, -22, 7 }, { 0, -27, 9 }, { 27, -21, 7 },
    { -36, -6, 6 },  { -15, -10, 8 }, { 14, -11, 8 }, { 35, -5, 6 },
    { -29, 10, 7 },  { -4, 4, 11 },   { 25, 9, 7 },
    { -18, 23, 6 },  { 8, 22, 7 },    { 31, 22, 5 },
    { -38, 18, 5 },  { 0, -40, 6 },   { -21, -36, 5 }, { 22, -35, 5 }
}

function M.triggerPreview(stateName, nowSec)
    M.previewState = stateName
    M.previewUntilTime = (nowSec or 0) + 4.5
end

local function drawBlock(id, originX, originY, relX, relY, w, h, r, g, b, a, rounding)
    ImGui.SetCursorPos(originX + relX, originY + relY)
    ImGui.PushStyleVar(ImGuiStyleVar.FrameRounding, rounding or 3.0)
    ImGui.ColorButton(id, { r, g, b, a }, ImGuiColorEditFlags.NoTooltip, math.max(2, w), math.max(2, h))
    ImGui.PopStyleVar(1)
end

local function resolveActiveState(settings, hostState, nowSec)
    local anim = "idle"
    if nowSec < M.previewUntilTime and M.previewState ~= "" then
        anim = M.previewState
    elseif settings.pttPressed then
        anim = "listening"
    elseif hostState and hostState.hud and type(hostState.hud.animation) == "string" then
        anim = hostState.hud.animation
    end
    if anim == "swarm_eyes" and not settings.allowSwarmEyes then
        anim = "teasing"
    end
    if anim == "blackwall_breach" and not settings.allowBlackwall then
        anim = "combat_high"
    end
    return anim
end

local function renderHoloAvatar(anim, scale, nowSec, audioLevel, glitchLevel)
    local boxSize = math.floor(96 * scale)
    local startX, startY = ImGui.GetCursorPos()
    local cx = boxSize * 0.5
    local cy = boxSize * 0.5
    local bob = math.sin(nowSec * 2.8) * 3.0 * scale

    -- Backdrop frame block
    drawBlock("##capri_bg", startX, startY, 0, 0, boxSize, boxSize, 0.06, 0.03, 0.07, 0.85, 10 * scale)

    -- Relic scanlines
    local scanY = ((nowSec * 36) % (boxSize - 6))
    drawBlock("##capri_scan", startX, startY, 3, scanY, boxSize - 6, 2 * scale, 1.0, 0.18, 0.36, 0.24, 1)

    if anim == "blackwall_breach" then
        -- 9th State: Beyond the Blackwall data-erosion rift projection
        -- 1. Obsidian deep backdrop
        drawBlock("##bw_obsidian", startX, startY, 2 * scale, 2 * scale, boxSize - 4 * scale, boxSize - 4 * scale, 0.02, 0.01, 0.03, 0.97, 8 * scale)

        -- 2. Multi-column vertically falling deep-crimson Blackwall data erosion streaks
        local colCount = 7
        local innerSpan = boxSize - 14 * scale
        local colStep = innerSpan / colCount
        local fallSpan = math.max(12, boxSize - 8 * scale)
        for col = 1, colCount do
            local speed = (48 + (col * 17) % 39) * scale
            local jitterCol = math.sin(nowSec * 52.0 + col * 2.1) * 1.5 * scale
            local colX = 7 * scale + (col - 1) * colStep + jitterCol
            local streakH = (16 + (col * 7) % 20) * scale
            local dropY = 4 * scale + ((nowSec * speed + col * 19.7) % math.max(8, fallSpan - streakH * 0.35))
            local clampedH = math.max(3 * scale, math.min(streakH, boxSize - 4 * scale - dropY))
            local flicker = 0.46 + 0.50 * math.abs(math.sin(nowSec * 39.0 + col * 1.73))
            local cr = (col % 3 == 0) and 1.0 or 0.78
            local cg = (col % 3 == 0) and 0.10 or 0.02
            local cb = (col % 3 == 0) and 0.20 or 0.08
            drawBlock("##bw_col_" .. col, startX, startY, colX, dropY, math.max(2, 3.5 * scale), clampedH, cr, cg, cb, flicker, 1)

            local pktY = 4 * scale + ((nowSec * speed * 1.38 + col * 41.3) % math.max(8, fallSpan - 8 * scale))
            if math.sin(nowSec * 61.0 + col * 2.9) > -0.25 then
                drawBlock("##bw_pkt_" .. col, startX, startY, colX + 0.5 * scale, pktY, math.max(2, 2.5 * scale), 6 * scale, 1.0, 0.18, 0.26, flicker * 0.88, 1)
            end
        end

        -- 3. Torn crimson / dark-cyan glitch afterimage borders
        local tearX = math.sin(nowSec * 43.0) * 3.5 * scale
        local cyanShift = math.cos(nowSec * 31.0) * 3.0 * scale
        drawBlock("##bw_bdr_cyan_t", startX, startY, 3 * scale + cyanShift, 2 * scale, boxSize - 10 * scale, 2.5 * scale, 0.05, 0.56, 0.68, 0.72, 1)
        drawBlock("##bw_bdr_cyan_b", startX, startY, 5 * scale - cyanShift, boxSize - 4.5 * scale, boxSize - 10 * scale, 2.5 * scale, 0.05, 0.56, 0.68, 0.68, 1)
        drawBlock("##bw_bdr_red_t", startX, startY, 1 * scale + tearX, 1 * scale, boxSize - 4 * scale, 3 * scale, 1.0, 0.06, 0.16, 0.94, 1)
        drawBlock("##bw_bdr_red_b", startX, startY, 2 * scale - tearX, boxSize - 4 * scale, boxSize - 4 * scale, 3 * scale, 0.95, 0.05, 0.14, 0.92, 1)
        drawBlock("##bw_bdr_red_l", startX, startY, 1 * scale, 8 * scale + tearX * 0.5, 2.5 * scale, boxSize * 0.56, 1.0, 0.08, 0.18, 0.88, 1)
        drawBlock("##bw_bdr_red_r", startX, startY, boxSize - 3.5 * scale, boxSize * 0.30 - tearX * 0.5, 2.5 * scale, boxSize * 0.58, 1.0, 0.08, 0.18, 0.88, 1)

        -- 4. Dark rift silhouette & high-intensity crimson rift dual eyes
        local riftW = 54 * scale
        local riftH = 50 * scale
        drawBlock("##bw_core", startX, startY, cx - riftW * 0.5 + tearX * 0.35, cy - riftH * 0.5, riftW, riftH, 0.07, 0.01, 0.03, 0.92, 18 * scale)
        drawBlock("##bw_tear_bar", startX, startY, cx - 32 * scale - cyanShift, cy - 1 * scale, 64 * scale, 2.5 * scale, 0.07, 0.68, 0.78, 0.38, 1)

        local eyePulse = 0.88 + 0.18 * math.sin(nowSec * 29.0)
        local bwEyeW = 12 * scale
        local bwEyeH = 5.5 * scale * eyePulse
        local bwEyeY = cy - 4 * scale + math.sin(nowSec * 47.0) * 1.0 * scale
        local eyeShift = tearX * 0.3

        drawBlock("##bw_eye_glow_l", startX, startY, cx - 18 * scale + eyeShift, bwEyeY - 1.5 * scale, bwEyeW + 4 * scale, bwEyeH + 3 * scale, 0.92, 0.03, 0.12, 0.46, 3 * scale)
        drawBlock("##bw_eye_glow_r", startX, startY, cx + 4 * scale + eyeShift, bwEyeY - 1.5 * scale, bwEyeW + 4 * scale, bwEyeH + 3 * scale, 0.92, 0.03, 0.12, 0.46, 3 * scale)
        drawBlock("##bw_eye_l", startX, startY, cx - 16 * scale + eyeShift, bwEyeY, bwEyeW, bwEyeH, 1.0, 0.08, 0.18, 1.0, 2 * scale)
        drawBlock("##bw_eye_r", startX, startY, cx + 6 * scale + eyeShift, bwEyeY, bwEyeW, bwEyeH, 1.0, 0.08, 0.18, 1.0, 2 * scale)
        drawBlock("##bw_slit_l", startX, startY, cx - 11.5 * scale + eyeShift, bwEyeY - 1.5 * scale, 3 * scale, bwEyeH + 3 * scale, 1.0, 0.74, 0.78, 0.98, 1 * scale)
        drawBlock("##bw_slit_r", startX, startY, cx + 10.5 * scale + eyeShift, bwEyeY - 1.5 * scale, 3 * scale, bwEyeH + 3 * scale, 1.0, 0.74, 0.78, 0.98, 1 * scale)

        ImGui.SetCursorPos(startX + boxSize + 10 * scale, startY)
        return
    end

    if anim == "swarm_eyes" then
        -- Edgerunners II Ep.4 True Form: Oversized dark gestalt silhouette covered in dozens of blinking eyes
        local swell = boxSize * 0.80
        local jitterX = math.sin(nowSec * 37.0) * 2.5 * scale
        drawBlock("##swarm_aura", startX, startY, cx - swell * 0.5 + jitterX, cy - swell * 0.5, swell, swell, 0.20, 0.01, 0.05, 0.94, swell * 0.45)

        for idx, spec in ipairs(SWARM_EYE_OFFSETS) do
            local phase = (nowSec * 3.7 + idx * 1.13) % 4.2
            local openRatio = (phase < 0.22) and 0.18 or 1.0
            local ex = cx + (spec[1] * 0.95 * scale) + jitterX * 0.5
            local ey = cy + (spec[2] * 0.95 * scale)
            local ew = math.max(4, spec[3] * 1.15 * scale)
            local eh = math.max(2, spec[3] * 0.72 * scale * openRatio)
            local isGold = (idx % 4 == 0)
            local er = 1.0
            local eg = isGold and 0.78 or 0.12
            local eb = isGold and 0.15 or 0.24
            drawBlock("##se_w_" .. idx, startX, startY, ex - ew * 0.5, ey - eh * 0.5, ew, eh, er, eg, eb, 0.95, eh * 0.5)
            if openRatio > 0.4 then
                local pw = math.max(2, ew * 0.28)
                drawBlock("##se_p_" .. idx, startX, startY, ex - pw * 0.5, ey - eh * 0.45, pw, eh * 0.9, 0.05, 0.01, 0.03, 1.0, 1.0)
            end
        end

        ImGui.SetCursorPos(startX, startY + boxSize + 4)
        return
    end

    -- Listening / combat outer pulse ring
    if anim == "listening" or anim == "combat_high" then
        local pulse = (0.72 + 0.16 * math.sin(nowSec * 7.5)) * boxSize
        local rr = anim == "listening" and 0.18 or 1.0
        local rg = anim == "listening" and 0.92 or 0.14
        local rb = anim == "listening" and 0.98 or 0.26
        drawBlock("##capri_ring", startX, startY, cx - pulse * 0.5, cy - pulse * 0.5 + bob, pulse, pulse, rr, rg, rb, 0.20, pulse * 0.5)
    end

    -- Chromatic glitch ghost in teasing / high glitch
    if anim == "teasing" or glitchLevel >= 1.2 then
        local gx = math.sin(nowSec * 23.0) * 4.0 * scale
        drawBlock("##capri_ghost", startX, startY, cx - 26 * scale + gx, cy - 24 * scale + bob, 52 * scale, 50 * scale, 0.15, 0.95, 1.0, 0.22, 24 * scale)
    end

    -- Crimson hair silhouette ("The Red Girl")
    local hairW = 58 * scale
    local hairH = 56 * scale
    drawBlock("##capri_hair_back", startX, startY, cx - hairW * 0.5, cy - 28 * scale + bob, hairW, hairH, 0.82, 0.09, 0.24, 0.92, 24 * scale)
    drawBlock("##capri_lock_l", startX, startY, cx - 31 * scale, cy - 6 * scale + bob * 1.2, 10 * scale, 34 * scale, 0.94, 0.14, 0.30, 0.95, 5 * scale)
    drawBlock("##capri_lock_r", startX, startY, cx + 21 * scale, cy - 6 * scale + bob * 0.8, 10 * scale, 34 * scale, 0.94, 0.14, 0.30, 0.95, 5 * scale)

    -- Holo face core
    local faceW = 42 * scale
    local faceH = 38 * scale
    drawBlock("##capri_face", startX, startY, cx - faceW * 0.5, cy - 17 * scale + bob, faceW, faceH, 0.99, 0.88, 0.90, 0.96, 16 * scale)

    -- Crimson bangs + Relic cyber-halo visor bar
    drawBlock("##capri_bangs", startX, startY, cx - 22 * scale, cy - 23 * scale + bob, 44 * scale, 13 * scale, 0.95, 0.14, 0.31, 0.98, 6 * scale)
    drawBlock("##capri_visor", startX, startY, cx - 18 * scale, cy - 26 * scale + bob, 36 * scale, 4 * scale, 0.20, 0.96, 1.0, 0.90, 2 * scale)

    -- Eyes by animation state
    local blinkCycle = (nowSec % 3.6)
    local isBlink = (blinkCycle > 3.42)
    local eyeY = cy - 4 * scale + bob
    local eyeW = 8 * scale
    local eyeH = isBlink and (2 * scale) or (8 * scale)

    if anim == "playful" then
        eyeH = 4 * scale
    elseif anim == "teasing" then
        eyeH = 4.5 * scale
    elseif anim == "combat_high" then
        eyeH = 9 * scale
    end

    local eyeR = anim == "combat_high" and 1.0 or 0.88
    local eyeG = anim == "listening" and 0.85 or 0.10
    local eyeB = anim == "listening" and 0.95 or 0.28

    drawBlock("##capri_eye_l", startX, startY, cx - 13 * scale, eyeY, eyeW, eyeH, eyeR, eyeG, eyeB, 1.0, eyeH * 0.45)
    local rightEyeH = (anim == "playful" or anim == "teasing") and (2.5 * scale) or eyeH
    drawBlock("##capri_eye_r", startX, startY, cx + 5 * scale, eyeY + (eyeH - rightEyeH) * 0.5, eyeW, rightEyeH, eyeR, eyeG, eyeB, 1.0, rightEyeH * 0.45)

    -- Thinking matrix orbiting dots
    if anim == "thinking" then
        for i = 1, 4 do
            local ang = nowSec * 5.0 + i * 1.57
            local ox = cx + math.cos(ang) * 34 * scale - 3 * scale
            local oy = cy + math.sin(ang) * 34 * scale - 3 * scale
            drawBlock("##capri_orb_" .. i, startX, startY, ox, oy, 6 * scale, 6 * scale, 0.22, 0.95, 1.0, 0.92, 3 * scale)
        end
    end

    -- Mouth / audio-reactive voice waveform
    local level = math.max(0.08, math.min(1.0, tonumber(audioLevel) or 0.0))
    if anim == "speaking" then
        local mouthH = (3 + level * 10) * scale
        drawBlock("##capri_mouth", startX, startY, cx - 6 * scale, cy + 9 * scale + bob, 12 * scale, mouthH, 0.95, 0.16, 0.34, 1.0, mouthH * 0.5)
        -- 5 mini spectrum bars along bottom of holo frame
        for b = 1, 5 do
            local wave = math.abs(math.sin(nowSec * 14.0 + b * 0.9)) * level
            local bh = math.max(3, (4 + wave * 16) * scale)
            local bx = 12 * scale + (b - 1) * 15 * scale
            drawBlock("##capri_eq_" .. b, startX, startY, bx, boxSize - bh - 4 * scale, 9 * scale, bh, 0.20, 0.95, 1.0, 0.88, 2 * scale)
        end
    else
        local smileW = (anim == "playful" or anim == "teasing") and (11 * scale) or (7 * scale)
        drawBlock("##capri_mouth_idle", startX, startY, cx - smileW * 0.5, cy + 11 * scale + bob, smileW, 2.5 * scale, 0.86, 0.22, 0.36, 0.95, 1.5 * scale)
    end

    ImGui.SetCursorPos(startX + boxSize + 10 * scale, startY)
end

function M.draw(settings, hostState, overlayOpen)
    if not settings.enabled or not settings.hudVisible then
        return
    end

    local nowSec = ImGui.GetTime()
    local scale = math.max(0.6, math.min(1.6, tonumber(settings.hudScale) or 1.0))
    local winW = math.floor(350 * scale)
    local winH = math.floor(132 * scale)

    local anchor = settings.hudAnchor or "top_right"
    local posX = 36
    local posY = 36
    local pivotX = 0.0
    local pivotY = 0.0
    if anchor == "top_right" then
        posX, posY, pivotX, pivotY = 1884, 36, 1.0, 0.0
    elseif anchor == "bottom_right" then
        posX, posY, pivotX, pivotY = 1884, 1044, 1.0, 1.0
    elseif anchor == "bottom_left" then
        posX, posY, pivotX, pivotY = 36, 1044, 0.0, 1.0
    end

    local cond = overlayOpen and ImGuiCond.FirstUseEver or ImGuiCond.Appearing
    ImGui.SetNextWindowPos(posX, posY, cond, pivotX, pivotY)
    ImGui.SetNextWindowSize(winW, winH, ImGuiCond.Always)
    ImGui.SetNextWindowBgAlpha(tonumber(settings.hudOpacity) or 0.88)

    local flags = ImGuiWindowFlags.NoTitleBar + ImGuiWindowFlags.NoResize + ImGuiWindowFlags.NoScrollbar
    if not overlayOpen then
        flags = flags + ImGuiWindowFlags.NoInputs + ImGuiWindowFlags.NoMove
    end

    ImGui.PushStyleVar(ImGuiStyleVar.WindowRounding, 12.0)
    ImGui.PushStyleColor(ImGuiCol.Border, 0.96, 0.18, 0.35, 0.72)
    ImGui.PushStyleColor(ImGuiCol.WindowBg, 0.05, 0.03, 0.07, tonumber(settings.hudOpacity) or 0.88)

    local shouldDraw = ImGui.Begin("##CapricornEX_RelicHUD", flags)
    if shouldDraw then
        local anim = resolveActiveState(settings, hostState, nowSec)
        local hud = (hostState and hostState.hud) or {}
        local audioLevel = tonumber(hud.audioLevel) or 0.0
        local glitchLevel = tonumber(hud.glitchLevel) or 0.0

        local rowStartX, rowStartY = ImGui.GetCursorPos()
        renderHoloAvatar(anim, scale, nowSec, audioLevel, glitchLevel)

        local textX = rowStartX + math.floor(108 * scale)
        ImGui.SetCursorPos(textX, rowStartY + 2)
        ImGui.TextColored(1.0, 0.24, 0.42, 1.0, string.format("CAPRI // %s", string.upper(anim)))

        local onlineTag = (hostState and hostState.hostOnline) and (hostState.proxySummary or "ONLINE") or "HOST OFFLINE"
        ImGui.SetCursorPos(textX, rowStartY + math.floor(22 * scale))
        ImGui.TextColored(0.24, 0.92, 0.98, 0.88, onlineTag)

        if settings.bilingualCaptions then
            local primary = tostring(hud.captionPrimary or "")
            if primary == "" then
                primary = settings.pttPressed and "正在收听宿主神经语音..." or "“喂，别发呆呀，夜之城可不会等你。”"
            end
            ImGui.SetCursorPos(textX, rowStartY + math.floor(44 * scale))
            ImGui.PushTextWrapPos(winW - 12)
            ImGui.TextColored(0.95, 0.93, 0.96, 0.96, primary)
            local secondary = tostring(hud.captionSecondary or "")
            if secondary ~= "" then
                ImGui.TextColored(0.66, 0.68, 0.74, 0.85, secondary)
            end
            ImGui.PopTextWrapPos()
        end
    end
    ImGui.End()

    ImGui.PopStyleColor(2)
    ImGui.PopStyleVar(1)
end

return M
