-- Screen-space portrait and Relic captions. Only draw during CET onDraw.
local i18n = require("modules/i18n")
local portrait = require("modules/portrait")
local M = {
    previewUntilTime = 0,
    previewState = "idle",
    release = portrait.release,
    portraitFailed = portrait.failed,
    retryPortrait = portrait.retry,
    states = {
        "idle", "listening", "speaking", "thinking", "playful",
        "teasing", "combat_high", "swarm_eyes", "blackwall_breach"
    }
}
local known = {}
for _, state in ipairs(M.states) do known[state] = true end
local lastLayout, captions = {}, {}
local PREVIEW_SECONDS = 4
local closing = { ["，"] = true, ["。"] = true, ["！"] = true, ["？"] = true, ["、"] = true, ["…"] = true }

function M.triggerPreview(stateName)
    M.previewState = stateName
    -- Native Settings can run outside the ImGui frame. Start on the next draw.
    M.previewUntilTime = nil
end

function M.canPreview(state, settings)
    return known[state] and (state ~= "swarm_eyes" or settings.allowSwarmEyes)
        and (state ~= "blackwall_breach" or settings.allowBlackwall)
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
    return known[anim] and anim or "idle"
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
    -- ImGui can wrap a final CJK stop onto an otherwise empty line. Move
    -- its clause with it, but never sacrifice the latest transcript to do so.
    if height > lineHeight and closing[display:sub(-3)] then
        local before = display:sub(1, -4)
        local _, withoutStop = ImGui.CalcTextSize(before, false, width)
        if withoutStop < height then
            local split = before:find("[\228-\233][\128-\191][\128-\191]$", -3)
            for glyph, nextByte in before:gmatch("([\226\227\239][\128-\191][\128-\191])()") do
                if closing[glyph] and nextByte <= #before then split = nextByte end
            end
            if split then
                local candidate = before:sub(1, split-1) .. "\n" .. display:sub(split)
                local _, adjusted = ImGui.CalcTextSize(candidate, false, width)
                if adjusted == height then display = candidate end
            end
        end
    end
    captions[slot] = { text = text, prefix = prefix, width = width, rows = rows,
        lineHeight = lineHeight, display = display, height = height }
    return display, height
end

local function drawPanel(settings, host, preview, scale, pad, line, width, height, side, frame, portraitOnly)
    local list = ImGui.GetWindowDrawList()
    local x, y = ImGui.GetWindowPos()
    if portraitOnly then
        portrait.draw(list, x + pad, y + pad, side)
        return
    end
    local left = x + side + (side > 0 and pad or 0)
    local right = x + width
    local textX, textW = left + pad, right - left - 2*pad
    local primary, secondary = "", ""
    if settings.bilingualCaptions then
        primary = host.hud.captionPrimary:match("^%s*(.-)%s*$")
        secondary = host.hud.captionSecondary:match("^%s*(.-)%s*$")
        if preview then
            primary, secondary = i18n.t("hud_preview_hint"), ""
        elseif frame.state == "listening" then
            primary = i18n.t("hud_listening")
        elseif not host.hostOnline then
            primary = i18n.t("hud_offline")
        end
    end

    local rows = math.floor(3.5 * scale)
    local primaryH, secondaryH = 0, 0
    local playerRows = primary == "" and rows or math.max(1, math.floor(rows / 3))
    if primary ~= "" then
        primary, primaryH = fitCaption(1, primary, "", textW, secondary == "" and rows or rows-playerRows, line)
    end
    if secondary ~= "" then
        secondary, secondaryH = fitCaption(2, secondary, i18n.t("hud_player"), textW, playerRows, line)
    end
    local content = primaryH + secondaryH + (primaryH > 0 and secondaryH > 0 and 5 or 0)
    local panelH = line * 2 + pad*2 + 8 + (content > 0 and content + 13 or 0)
    local top = y + math.floor((height - panelH) / 2)
    local bottom = top + panelH
    local title = "CAPRI  //  " .. i18n.t("anim_" .. frame.state)
    local badge = preview and i18n.t("hud_preview") or i18n.connection(host)
    local warning = not preview and (not host.hostOnline or host.studio.live == "error")
    local hot = frame.state == "combat_high" or frame.state == "blackwall_breach"
    local ink = ImGui.GetColorU32(0.035, 0.025, 0.08, 1)
    local panel = ImGui.GetColorU32(0.032, 0.031, 0.082, settings.hudOpacity)
    local pink = ImGui.GetColorU32(1, 0.04, 0.31, 1)
    local accent = hot and ImGui.GetColorU32(1, 0.27, 0.41, 1) or ImGui.GetColorU32(0.19, 1, 0.66, 1)
    local cut = pad
    ImGui.ImDrawListAddRectFilled(list, left, top, right, bottom-cut, panel, 0)
    ImGui.ImDrawListAddQuadFilled(list, left, bottom-cut, right, bottom-cut, right-cut, bottom, left, bottom, panel)
    ImGui.ImDrawListAddTriangleFilled(list, left-2*pad, bottom, left, bottom-3*pad, left, bottom, panel)
    ImGui.ImDrawListAddLine(list, right-cut*2, bottom, right-cut, bottom, pink, 2)
    ImGui.ImDrawListAddLine(list, right-cut, bottom, right, bottom-cut, pink, 2)
    local headerH = line + pad
    local tip = math.min(right - cut, textX + ImGui.CalcTextSize(title) + 1.6*pad)
    ImGui.ImDrawListAddQuadFilled(list, left, top, tip, top, tip-pad, top+headerH, left-pad, top+headerH, accent)
    ImGui.ImDrawListAddText(list, textX, top+math.floor(pad/2), ink, title)

    -- A single incoming sweep denotes an open microphone. Only the actual
    -- reply envelope drives a voice spectrum.
    local span = right - pad - tip
    local bars = math.min(23, math.floor(span / math.max(3, 4*scale)))
    local midY = top + headerH * 0.5
    local sweep = (frame.age % 1.3) / 1.3
    for n = 1, bars do
        local energy = 0
        if frame.state == "listening" then
            energy = math.max(0, 1 - 5*math.abs(n/bars - 1.2 + sweep*1.4))
        elseif frame.voice > 0.005 then
            energy = frame.voice * math.abs(math.sin(n*1.32 + frame.time*9) * math.cos(n*0.41 - frame.time*5))
        end
        energy = energy + 0.25 * frame.interference
        local half = 1 + energy * (headerH*0.36)
        local px = tip + (n-1)*span/bars
        ImGui.ImDrawListAddRectFilled(list, px, midY-half, px + span/bars*0.56, midY+half, accent, 0)
    end

    local badgeY = top + headerH + 5
    local signal = warning and ImGui.GetColorU32(1, 0.76, 0.45, 1) or ImGui.GetColorU32(0.64, 0.78, 0.87, 1)
    ImGui.ImDrawListAddCircleFilled(list, textX + 3, badgeY + line/2, 3, warning and signal or accent)
    ImGui.ImDrawListAddText(list, textX + 12, badgeY, signal, badge)
    if content > 0 then
        local ty = badgeY + line + 13
        ImGui.ImDrawListAddLine(list, textX, ty-7, right-pad, ty-7, ImGui.GetColorU32(0.55, 0.65, 0.84, 0.29), 1)
        if primaryH > 0 then
            ImGui.ImDrawListAddText(list, line, textX, ty, ImGui.GetColorU32(1, 0.985, 1, 1), primary, textW)
            ty = ty + primaryH + 5
        end
        if secondaryH > 0 then
            ImGui.ImDrawListAddText(list, line, textX, ty, ImGui.GetColorU32(0.71, 0.83, 0.98, 1), secondary, textW)
        end
    end
    if side > 0 then portrait.draw(list, x + pad, y + math.floor((height - side)/2), side) end
end

function M.draw(settings, host, overlayOpen, studio)
    local nowSec = ImGui.GetTime()
    local restart = not M.previewUntilTime
    if restart then M.previewUntilTime = nowSec + PREVIEW_SECONDS end
    local preview = nowSec < M.previewUntilTime and M.canPreview(M.previewState, settings)
    if not preview and (not settings.enabled or not settings.hudVisible) then
        lastLayout.anchor = nil
        return
    end

    local displayW, displayH = GetDisplayResolution()
    if displayW <= 0 or displayH <= 0 then return end
    local scale = math.max(0.6, math.min(1.6, settings.hudScale))
    local line = math.ceil(ImGui.GetTextLineHeight())
    local pad = math.max(9, math.floor(13 * scale))
    local minText = math.max(11 * line, ImGui.CalcTextSize("CAPRI  //  Swarm Eyes") + pad,
        ImGui.CalcTextSize(i18n.connection(host)) + 12, ImGui.CalcTextSize(i18n.t("hud_preview")) + 12)
    local side = portrait.available() and math.max(0, math.min(math.floor(198*scale),
        displayW - minText - 3*pad, displayH - 2*pad)) or 0
    local panelW = math.max(math.floor(284*scale), minText + 2*pad)
    local width = math.min(displayW, panelW + (side > 0 and side+pad or 0))
    local textH = line*2 + pad*2 + 8 + (settings.bilingualCaptions and line*math.floor(3.5*scale) + 18 or 0)
    local height = math.min(displayH, math.max(side + 2*pad, textH))
    local state = resolveActiveState(settings, host, preview)
    local level = preview and (0.48 + 0.45 * math.sin(nowSec*9)) or host.hud.audioLevel
    local glitch = preview and (state == "blackwall_breach" and 3 or 0) or host.hud.glitchLevel
    local frame = portrait.advance(nowSec, state, level, glitch, restart)
    local anchor = settings.hudAnchor
    local right = anchor == "top_right" or anchor == "bottom_right"
    local bottom = anchor == "bottom_left" or anchor == "bottom_right"
    local margin = math.max(0, math.min(36, math.floor((displayW - width) / 2), math.floor((displayH - height) / 2)))
    local x = right and (displayW - margin - width) or margin
    local y = bottom and (displayH - margin - height) or margin
    local portraitOnly = false

    -- A preview should remain visible even if the editor now covers the selected corner.
    if preview and overlayOpen and studio.x and x < studio.x + studio.width and x + width > studio.x
        and y < studio.y + studio.height and y + height > studio.y then
        local otherX = right and margin or displayW - width - margin
        local otherY = bottom and margin or displayH - height - margin
        if otherX >= studio.x + studio.width or otherX + width <= studio.x then
            x = otherX
        elseif otherY >= studio.y + studio.height or otherY + height <= studio.y then
            y = otherY
        elseif side > 0 then
            -- On a tall Studio at 720p neither corner may fit. Use the
            -- wider gutter, dropping the timer panel before losing the face.
            local roomL, roomR = studio.x, displayW - studio.x - studio.width
            local gutter = math.floor(math.max(roomL, roomR)) - 16
            if gutter >= 80 + 2*pad then
                if gutter >= minText + 3*pad + 96 then
                    width = math.min(width, gutter)
                    side = math.min(side, width - minText - 3*pad)
                else
                    portraitOnly = true
                    side = math.min(side, gutter - 2*pad)
                    width, height = side + 2*pad, side + 2*pad
                    y = bottom and (displayH - margin - height) or margin
                end
                x = roomR >= roomL and (displayW - width - 8) or 8
            end
        end
    end

    -- Permit temporary dragging in the editor. Dock again on any layout change or overlay close.
    if not overlayOpen or restart or lastLayout.anchor ~= anchor or lastLayout.width ~= width or lastLayout.height ~= height
        or lastLayout.x ~= x or lastLayout.y ~= y then
        ImGui.SetNextWindowPos(x, y, ImGuiCond.Always)
        lastLayout.anchor, lastLayout.width, lastLayout.height = anchor, width, height
        lastLayout.x, lastLayout.y = x, y
    end
    ImGui.SetNextWindowSize(width, height, ImGuiCond.Always)
    local flags = ImGuiWindowFlags.NoTitleBar + ImGuiWindowFlags.NoResize + ImGuiWindowFlags.NoScrollbar
        + ImGuiWindowFlags.NoScrollWithMouse + ImGuiWindowFlags.NoSavedSettings
        + ImGuiWindowFlags.NoFocusOnAppearing + ImGuiWindowFlags.NoDocking + ImGuiWindowFlags.NoBackground
    if not overlayOpen then flags = flags + ImGuiWindowFlags.NoInputs + ImGuiWindowFlags.NoMove end

    ImGui.PushStyleVar(ImGuiStyleVar.WindowPadding, 0, 0)
    local visible = ImGui.Begin("##CapricornEX_RelicHUD", flags)
    if visible then
        local ok, err = pcall(drawPanel, settings, host, preview, scale, pad, line, width, height, side, frame, portraitOnly)
        if not ok and M.lastError ~= err then
            M.lastError = err
            print("[Capricorn-EX] HUD: " .. tostring(err))
        end
    end
    ImGui.End()
    ImGui.PopStyleVar(1)
end

return M
