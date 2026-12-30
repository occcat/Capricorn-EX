-- Procedural Capri (Project Capricorn) Holo-Avatar & Relic Caption HUD
-- Strictly called inside CET onDraw event using verified sol_imgui bindings.
local i18n = require("modules/i18n")
local M = {
    previewUntilTime = 0,
    previewState = "idle"
}
local lastLayout = {}
local captions = {}
local PREVIEW_SECONDS = 4

local SWARM_EYE_OFFSETS = {
    { -28, -22, 7 }, { 0, -27, 9 }, { 27, -21, 7 },
    { -36, -6, 6 },  { -15, -10, 8 }, { 14, -11, 8 }, { 35, -5, 6 },
    { -29, 10, 7 },  { -4, 4, 11 },   { 25, 9, 7 },
    { -18, 23, 6 },  { 8, 22, 7 },    { 31, 22, 5 },
    { -38, 18, 5 },  { 0, -40, 6 },   { -21, -36, 5 }, { 22, -35, 5 }
}

function M.triggerPreview(stateName)
    M.previewState = stateName
    -- Native Settings can run outside the ImGui frame. Start on the next draw.
    M.previewUntilTime = nil
end

function M.canPreview(state, settings)
    return (state ~= "swarm_eyes" or settings.allowSwarmEyes)
        and (state ~= "blackwall_breach" or settings.allowBlackwall)
end

local function drawBlock(list, originX, originY, relX, relY, w, h, r, g, b, a, rounding)
    local x, y = originX + relX, originY + relY
    ImGui.ImDrawListAddRectFilled(list, x, y, x + w, y + h, ImGui.GetColorU32(r, g, b, a), rounding or 3)
end

local function resolveActiveState(settings, hostState, preview)
    if preview then return M.previewState end
    if not hostState.hostOnline then return "idle" end
    if settings.pickupMode == "ptt" and settings.pttPressed
        and hostState.studio.live == "ready" and hostState.studio.audioEnabled then
        return "listening"
    end
    local anim = hostState.hud.animation
    if anim == "swarm_eyes" and not settings.allowSwarmEyes then return "teasing" end
    if anim == "blackwall_breach" and not settings.allowBlackwall then return "combat_high" end
    return anim
end

local function renderHoloAvatar(list, startX, startY, anim, scale, nowSec, audioLevel, glitchLevel)
    local boxSize = math.floor(96 * scale)
    local cx = boxSize * 0.5
    local cy = boxSize * 0.5
    local bob = math.sin(nowSec * 2.8) * 3.0 * scale

    -- Backdrop frame block
    drawBlock(list, startX, startY, 0, 0, boxSize, boxSize, 0.06, 0.03, 0.07, 0.85, 10 * scale)

    if anim == "blackwall_breach" then
        -- 9th State: Beyond the Blackwall data-erosion rift projection
        -- 1. Obsidian deep backdrop
        drawBlock(list, startX, startY, 2 * scale, 2 * scale, boxSize - 4 * scale, boxSize - 4 * scale, 0.02, 0.01, 0.03, 0.97, 8 * scale)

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
            drawBlock(list, startX, startY, colX, dropY, math.max(2, 3.5 * scale), clampedH, cr, cg, cb, flicker, 1)

            local pktY = 4 * scale + ((nowSec * speed * 1.38 + col * 41.3) % math.max(8, fallSpan - 8 * scale))
            if math.sin(nowSec * 61.0 + col * 2.9) > -0.25 then
                drawBlock(list, startX, startY, colX + 0.5 * scale, pktY, math.max(2, 2.5 * scale), 6 * scale, 1.0, 0.18, 0.26, flicker * 0.88, 1)
            end
        end

        -- 3. Torn crimson / dark-cyan glitch afterimage borders
        local tearX = math.sin(nowSec * 43.0) * 3.5 * scale
        local cyanShift = math.cos(nowSec * 31.0) * 3.0 * scale
        drawBlock(list, startX, startY, 3 * scale + cyanShift, 2 * scale, boxSize - 10 * scale, 2.5 * scale, 0.05, 0.56, 0.68, 0.72, 1)
        drawBlock(list, startX, startY, 5 * scale - cyanShift, boxSize - 4.5 * scale, boxSize - 10 * scale, 2.5 * scale, 0.05, 0.56, 0.68, 0.68, 1)
        drawBlock(list, startX, startY, 1 * scale + tearX, 1 * scale, boxSize - 4 * scale, 3 * scale, 1.0, 0.06, 0.16, 0.94, 1)
        drawBlock(list, startX, startY, 2 * scale - tearX, boxSize - 4 * scale, boxSize - 4 * scale, 3 * scale, 0.95, 0.05, 0.14, 0.92, 1)
        drawBlock(list, startX, startY, 1 * scale, 8 * scale + tearX * 0.5, 2.5 * scale, boxSize * 0.56, 1.0, 0.08, 0.18, 0.88, 1)
        drawBlock(list, startX, startY, boxSize - 3.5 * scale, boxSize * 0.30 - tearX * 0.5, 2.5 * scale, boxSize * 0.58, 1.0, 0.08, 0.18, 0.88, 1)

        -- 4. Dark rift silhouette & high-intensity crimson rift dual eyes
        local riftW = 54 * scale
        local riftH = 50 * scale
        drawBlock(list, startX, startY, cx - riftW * 0.5 + tearX * 0.35, cy - riftH * 0.5, riftW, riftH, 0.07, 0.01, 0.03, 0.92, 18 * scale)
        drawBlock(list, startX, startY, cx - 32 * scale - cyanShift, cy - 1 * scale, 64 * scale, 2.5 * scale, 0.07, 0.68, 0.78, 0.38, 1)

        local eyePulse = 0.88 + 0.18 * math.sin(nowSec * 29.0)
        local bwEyeW = 12 * scale
        local bwEyeH = 5.5 * scale * eyePulse
        local bwEyeY = cy - 4 * scale + math.sin(nowSec * 47.0) * 1.0 * scale
        local eyeShift = tearX * 0.3

        drawBlock(list, startX, startY, cx - 18 * scale + eyeShift, bwEyeY - 1.5 * scale, bwEyeW + 4 * scale, bwEyeH + 3 * scale, 0.92, 0.03, 0.12, 0.46, 3 * scale)
        drawBlock(list, startX, startY, cx + 4 * scale + eyeShift, bwEyeY - 1.5 * scale, bwEyeW + 4 * scale, bwEyeH + 3 * scale, 0.92, 0.03, 0.12, 0.46, 3 * scale)
        drawBlock(list, startX, startY, cx - 16 * scale + eyeShift, bwEyeY, bwEyeW, bwEyeH, 1.0, 0.08, 0.18, 1.0, 2 * scale)
        drawBlock(list, startX, startY, cx + 6 * scale + eyeShift, bwEyeY, bwEyeW, bwEyeH, 1.0, 0.08, 0.18, 1.0, 2 * scale)
        drawBlock(list, startX, startY, cx - 11.5 * scale + eyeShift, bwEyeY - 1.5 * scale, 3 * scale, bwEyeH + 3 * scale, 1.0, 0.74, 0.78, 0.98, 1 * scale)
        drawBlock(list, startX, startY, cx + 10.5 * scale + eyeShift, bwEyeY - 1.5 * scale, 3 * scale, bwEyeH + 3 * scale, 1.0, 0.74, 0.78, 0.98, 1 * scale)

        return
    end

    if anim == "swarm_eyes" then
        -- Edgerunners II Ep.4 True Form: Oversized dark gestalt silhouette covered in dozens of blinking eyes
        local swell = boxSize * 0.80
        local jitterX = math.sin(nowSec * 37.0) * 2.5 * scale
        drawBlock(list, startX, startY, cx - swell * 0.5 + jitterX, cy - swell * 0.5, swell, swell, 0.20, 0.01, 0.05, 0.94, swell * 0.45)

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
            drawBlock(list, startX, startY, ex - ew * 0.5, ey - eh * 0.5, ew, eh, er, eg, eb, 0.95, eh * 0.5)
            if openRatio > 0.4 then
                local pw = math.max(2, ew * 0.28)
                drawBlock(list, startX, startY, ex - pw * 0.5, ey - eh * 0.45, pw, eh * 0.9, 0.05, 0.01, 0.03, 1.0, 1.0)
            end
        end

        return
    end

    -- Listening / combat outer pulse ring
    if anim == "listening" or anim == "combat_high" then
        local pulse = (0.72 + 0.16 * math.sin(nowSec * 7.5)) * boxSize
        local rr = anim == "listening" and 0.18 or 1.0
        local rg = anim == "listening" and 0.92 or 0.14
        local rb = anim == "listening" and 0.98 or 0.26
        drawBlock(list, startX, startY, cx - pulse * 0.5, cy - pulse * 0.5 + bob, pulse, pulse, rr, rg, rb, 0.20, pulse * 0.5)
    end

    -- Chromatic glitch ghost in teasing / high glitch
    if anim == "teasing" or glitchLevel >= 1.2 then
        local gx = math.sin(nowSec * 23.0) * 4.0 * scale
        drawBlock(list, startX, startY, cx - 26 * scale + gx, cy - 24 * scale + bob, 52 * scale, 50 * scale, 0.15, 0.95, 1.0, 0.22, 24 * scale)
    end

    -- Crimson hair silhouette ("The Red Girl")
    local hairW = 58 * scale
    local hairH = 56 * scale
    drawBlock(list, startX, startY, cx - hairW * 0.5, cy - 28 * scale + bob, hairW, hairH, 0.82, 0.09, 0.24, 0.92, 24 * scale)
    drawBlock(list, startX, startY, cx - 31 * scale, cy - 6 * scale + bob * 1.2, 10 * scale, 34 * scale, 0.94, 0.14, 0.30, 0.95, 5 * scale)
    drawBlock(list, startX, startY, cx + 21 * scale, cy - 6 * scale + bob * 0.8, 10 * scale, 34 * scale, 0.94, 0.14, 0.30, 0.95, 5 * scale)

    -- Holo face core
    local faceW = 42 * scale
    local faceH = 38 * scale
    drawBlock(list, startX, startY, cx - faceW * 0.5, cy - 17 * scale + bob, faceW, faceH, 0.99, 0.88, 0.90, 0.96, 16 * scale)

    -- Crimson bangs + Relic cyber-halo visor bar
    drawBlock(list, startX, startY, cx - 22 * scale, cy - 23 * scale + bob, 44 * scale, 13 * scale, 0.95, 0.14, 0.31, 0.98, 6 * scale)
    drawBlock(list, startX, startY, cx - 18 * scale, cy - 26 * scale + bob, 36 * scale, 4 * scale, 0.20, 0.96, 1.0, 0.90, 2 * scale)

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

    drawBlock(list, startX, startY, cx - 13 * scale, eyeY, eyeW, eyeH, eyeR, eyeG, eyeB, 1.0, eyeH * 0.45)
    local rightEyeH = (anim == "playful" or anim == "teasing") and (2.5 * scale) or eyeH
    drawBlock(list, startX, startY, cx + 5 * scale, eyeY + (eyeH - rightEyeH) * 0.5, eyeW, rightEyeH, eyeR, eyeG, eyeB, 1.0, rightEyeH * 0.45)

    -- Thinking matrix orbiting dots
    if anim == "thinking" then
        for i = 1, 4 do
            local ang = nowSec * 5.0 + i * 1.57
            local ox = cx + math.cos(ang) * 34 * scale - 3 * scale
            local oy = cy + math.sin(ang) * 34 * scale - 3 * scale
            drawBlock(list, startX, startY, ox, oy, 6 * scale, 6 * scale, 0.22, 0.95, 1.0, 0.92, 3 * scale)
        end
    end

    -- Mouth / audio-reactive voice waveform
    local level = math.max(0.08, math.min(1.0, tonumber(audioLevel) or 0.0))
    if anim == "speaking" then
        local mouthH = (3 + level * 10) * scale
        drawBlock(list, startX, startY, cx - 6 * scale, cy + 9 * scale + bob, 12 * scale, mouthH, 0.95, 0.16, 0.34, 1.0, mouthH * 0.5)
        -- 5 mini spectrum bars along bottom of holo frame
        for b = 1, 5 do
            local wave = math.abs(math.sin(nowSec * 14.0 + b * 0.9)) * level
            local bh = math.max(3, (4 + wave * 16) * scale)
            local bx = 12 * scale + (b - 1) * 15 * scale
            drawBlock(list, startX, startY, bx, boxSize - bh - 4 * scale, 9 * scale, bh, 0.20, 0.95, 1.0, 0.88, 2 * scale)
        end
    else
        local smileW = (anim == "playful" or anim == "teasing") and (11 * scale) or (7 * scale)
        drawBlock(list, startX, startY, cx - smileW * 0.5, cy + 11 * scale + bob, smileW, 2.5 * scale, 0.86, 0.22, 0.36, 0.95, 1.5 * scale)
    end

end

-- Measure with the same font and wrap width used for rendering. Streaming
-- transcripts should retain their newest lines, including explicit newlines.
local function fitCaption(slot, text, prefix, width, rows, lineHeight)
    local cached = captions[slot]
    if cached and cached.text == text and cached.prefix == prefix and cached.width == width
        and cached.rows == rows and cached.lineHeight == lineHeight then
        return cached.display, cached.height
    end

    local display = prefix .. text
    local _, height = ImGui.CalcTextSize(display, false, width)
    local limit = rows * lineHeight
    if height > limit then
        local low, high, start = 1, #text + 1, #text + 1
        display, height = prefix .. "…", lineHeight
        while low <= high do
            local mid = math.floor((low + high) / 2)
            local first = text:find("[^\128-\191]", mid) or (#text + 1)
            local candidate = prefix .. "…" .. text:sub(first)
            local _, measured = ImGui.CalcTextSize(candidate, false, width)
            if measured <= limit then
                display, height, start = candidate, measured, first
                high = mid - 1
            else
                low = first + 1
            end
        end
        -- Prefer a whole word if the cut falls just inside a Latin word.
        local nextWord = text:find("%s+%S", start)
        if nextWord and nextWord - start <= 12 and text:sub(start - 1, start):match("^%w%w$") then
            display = prefix .. "…" .. text:sub(nextWord):gsub("^%s+", "")
            _, height = ImGui.CalcTextSize(display, false, width)
        end
    end
    captions[slot] = { text = text, prefix = prefix, width = width, rows = rows,
        lineHeight = lineHeight, display = display, height = height }
    return display, height
end

local function drawCard(settings, host, preview, nowSec, scale, padding, gap, lineHeight, width, height)
    local anim = resolveActiveState(settings, host, preview)
    local list = ImGui.GetWindowDrawList()
    local x, y = ImGui.GetWindowPos()
    local size = math.floor(96 * scale)
    local avatarX, avatarY = x + padding, y + math.floor((height - size) * 0.5)
    local level = preview and (0.55 + 0.4 * math.sin(nowSec * 9)) or host.hud.audioLevel
    renderHoloAvatar(list, avatarX, avatarY, anim, scale, nowSec, level, preview and 0 or host.hud.glitchLevel)
    drawBlock(list, avatarX, avatarY, 3, (nowSec * 36) % (size - 4), size - 6, 1.5 * scale, 1, 0.28, 0.39, 0.24, 0)

    local textX = avatarX + size + gap
    local textW = width - 2 * padding - size - gap
    local top = settings.bilingualCaptions and (y + padding) or (y + math.floor((height - 2 * lineHeight - 4) / 2))
    local title = "CAPRI  //  " .. i18n.t("anim_" .. anim)
    local badge = preview and i18n.t("hud_preview") or i18n.connection(host)
    local warning = not preview and (not host.hostOnline or host.studio.live == "error")
    local signal = warning and ImGui.GetColorU32(1, 0.72, 0.39, 1) or ImGui.GetColorU32(0.34, 0.94, 0.94, 1)
    ImGui.ImDrawListAddText(list, textX, top, ImGui.GetColorU32(1, 0.34, 0.46, 1), title)
    local badgeY = top + lineHeight + 3
    ImGui.ImDrawListAddCircleFilled(list, textX + 3, badgeY + lineHeight / 2, 3, signal)
    ImGui.ImDrawListAddText(list, textX + 12, badgeY, signal, badge)
    if not settings.bilingualCaptions then return end

    local subtitleY = badgeY + lineHeight + 10
    drawBlock(list, textX, subtitleY, 0, -5, textW, 1, 0.74, 0.81, 0.91, 0.2, 0)
    local primary = host.hud.captionPrimary:match("^%s*(.-)%s*$")
    local secondary = host.hud.captionSecondary:match("^%s*(.-)%s*$")
    if preview then
        primary, secondary = i18n.t("hud_preview_hint"), ""
    end
    if anim == "listening" and not preview then
        primary = i18n.t("hud_listening")
    elseif primary == "" and secondary == "" then
        primary = i18n.t(host.hostOnline and "hud_idle" or "hud_offline")
    end

    local both = primary ~= "" and secondary ~= ""
    local rows = math.floor((y + height - padding - subtitleY - (both and 3 or 0)) / lineHeight)
    local playerRows = secondary == "" and 0 or (both and math.max(1, math.floor(rows / 3)) or rows)
    if primary ~= "" then
        local line, used = fitCaption(1, primary, "", textW, rows - playerRows, lineHeight)
        ImGui.ImDrawListAddText(list, lineHeight, textX, subtitleY, ImGui.GetColorU32(0.98, 0.97, 1, 1), line, textW)
        subtitleY = subtitleY + used + 3
    end
    if secondary ~= "" then
        local line = fitCaption(2, secondary, i18n.t("hud_player"), textW, playerRows, lineHeight)
        ImGui.ImDrawListAddText(list, lineHeight, textX, subtitleY, ImGui.GetColorU32(0.73, 0.82, 0.91, 1), line, textW)
    end
end

function M.draw(settings, host, overlayOpen, studio)
    local nowSec = ImGui.GetTime()
    if not M.previewUntilTime then M.previewUntilTime = nowSec + PREVIEW_SECONDS end
    local preview = nowSec < M.previewUntilTime and M.canPreview(M.previewState, settings)
    if not preview and (not settings.enabled or not settings.hudVisible) then
        lastLayout.anchor = nil
        return
    end

    local displayW, displayH = GetDisplayResolution()
    if displayW <= 0 or displayH <= 0 then return end
    local scale = math.max(0.6, math.min(1.6, settings.hudScale))
    local line = math.ceil(ImGui.GetTextLineHeight())
    local padding = math.max(9, math.floor(12 * scale))
    local gap = math.max(9, math.floor(14 * scale))
    local size = math.floor(96 * scale)
    local minText = math.max(11 * line, ImGui.CalcTextSize("CAPRI  //  Swarm Eyes"), ImGui.CalcTextSize(i18n.connection(host)) + 12)
    local width = math.min(displayW, math.max(math.floor(376 * scale), size + gap + 2 * padding + minText))
    local textH = settings.bilingualCaptions and (line * (2 + math.floor(3.5 * scale)) + 16) or (line * 2 + 3)
    local height = math.min(displayH, math.max(size, textH) + 2 * padding)
    local anchor = settings.hudAnchor
    local right = anchor == "top_right" or anchor == "bottom_right"
    local bottom = anchor == "bottom_left" or anchor == "bottom_right"
    local margin = math.max(0, math.min(36, math.floor((displayW - width) / 2), math.floor((displayH - height) / 2)))
    local x = right and (displayW - margin - width) or margin
    local y = bottom and (displayH - margin - height) or margin

    -- A preview should remain visible even if the editor now covers the selected corner.
    if preview and overlayOpen and studio.x and x < studio.x + studio.width and x + width > studio.x
        and y < studio.y + studio.height and y + height > studio.y then
        local otherX = right and margin or displayW - width - margin
        local otherY = bottom and margin or displayH - height - margin
        if otherX >= studio.x + studio.width or otherX + width <= studio.x then
            x = otherX
        elseif otherY >= studio.y + studio.height or otherY + height <= studio.y then
            y = otherY
        end
    end

    -- Permit temporary dragging in the editor. Dock again on any layout change or overlay close.
    if not overlayOpen or lastLayout.anchor ~= anchor or lastLayout.width ~= width or lastLayout.height ~= height
        or lastLayout.x ~= x or lastLayout.y ~= y then
        ImGui.SetNextWindowPos(x, y, ImGuiCond.Always)
        lastLayout.anchor, lastLayout.width, lastLayout.height = anchor, width, height
        lastLayout.x, lastLayout.y = x, y
    end
    ImGui.SetNextWindowSize(width, height, ImGuiCond.Always)
    local flags = ImGuiWindowFlags.NoTitleBar + ImGuiWindowFlags.NoResize + ImGuiWindowFlags.NoScrollbar
        + ImGuiWindowFlags.NoScrollWithMouse + ImGuiWindowFlags.NoSavedSettings
        + ImGuiWindowFlags.NoFocusOnAppearing + ImGuiWindowFlags.NoDocking
    if not overlayOpen then flags = flags + ImGuiWindowFlags.NoInputs + ImGuiWindowFlags.NoMove end

    ImGui.PushStyleVar(ImGuiStyleVar.WindowRounding, 9)
    ImGui.PushStyleVar(ImGuiStyleVar.WindowBorderSize, 1)
    ImGui.PushStyleColor(ImGuiCol.Border, 0.98, 0.25, 0.4, 0.64)
    ImGui.PushStyleColor(ImGuiCol.WindowBg, 0.045, 0.043, 0.085, settings.hudOpacity)
    local visible = ImGui.Begin("##CapricornEX_RelicHUD", flags)
    if visible then
        local ok, err = pcall(drawCard, settings, host, preview, nowSec, scale, padding, gap, line, width, height)
        if not ok and M.lastError ~= err then
            M.lastError = err
            print("[Capricorn-EX] HUD: " .. tostring(err))
        end
    end
    ImGui.End()
    ImGui.PopStyleColor(2)
    ImGui.PopStyleVar(2)
end

return M
