local i18n = require("modules/i18n")

local M = {
    optionRefs = {},
    bounds = {},
    previewIndex = 0,
    draftPrompt = "",
    showProxy = false,
    editingProxy = false
}

-- Keep the native page and the optional-dependency-free Studio on one set
-- of defaults, ranges, choice codes and change handlers.
local GROUPS = {
    { path = "/capricorn_ex/core", title = "sub_core", options = {
        { "enabled", "opt_enabled" }, { "language", "opt_lang" },
        { "pickupMode", "opt_pickup" }, { "proactiveChatter", "opt_chatter" },
        { "enableLuaCodeMode", "opt_lua_codemode" }
    } },
    { path = "/capricorn_ex/proxy", title = "sub_proxy", options = {
        { "followSystemProxy", "opt_follow_sys_proxy" }, { "proxyMode", "opt_proxy_mode" }
    } },
    { path = "/capricorn_ex/hud", title = "sub_hud", options = {
        { "hudVisible", "opt_hud_visible" }, { "hudAnchor", "opt_hud_anchor" },
        { "hudScale", "opt_hud_scale" }, { "hudOpacity", "opt_hud_opacity" },
        { "allowSwarmEyes", "opt_swarm_eyes" }, { "allowBlackwall", "opt_blackwall" }
    } },
    { path = "/capricorn_ex/memory", title = "sub_memory", options = {
        { "voiceCloneProfile", "opt_voice_clone" }, { "relicVoiceDsp", "opt_relic_dsp" },
        { "voice", "opt_voice" }, { "bilingualCaptions", "opt_bilingual" }
    } }
}

local function choiceLabels(config, key)
    return key == "voice" and config.choices.voice or i18n.t("choices_" .. key)
end

function M.syncOptionToNative(key, value)
    local ns, ref = M.nativeSettings, M.optionRefs[key]
    if not ns or not ref or M.synchronizing then return end
    -- Native Settings invokes the option callback on changed programmatic values.
    M.synchronizing = true
    local ok = pcall(ns.setOption, ref, value)
    M.synchronizing = false
    if not ok then print("[Capricorn-EX] Native Settings sync failed: " .. key) end
end

local function setOption(config, hud, key, value)
    if key == "followSystemProxy" then
        key, value = "proxyMode", value and "system" or "direct"
    end
    if key == "proxyMode" then
        M.editingProxy = false
        M.showProxy = false
        if value == "custom" and not config.validProxy(config.values.customProxyUrl) then
            M.editingProxy = true
            M.syncOptionToNative(key, config.index(key, config.values[key]))
            return
        end
    end
    config.values[key] = value
    config.save()
    if key == "language" then
        M.setupNativeSettings(config, hud)
        return
    end
    M.syncOptionToNative(key, config.choices[key] and config.index(key, value) or value)
    if key == "proxyMode" then
        M.syncOptionToNative("followSystemProxy", value == "system")
    end
end

local function clearMemory(config)
    if M.memoryStatus == "memory_wait" then return end
    local now = os.time()
    if not M.confirmUntil or now >= M.confirmUntil then
        M.confirmUntil = now + 5
        M.memoryStatus = "memory_confirm"
        return
    end
    M.confirmUntil = nil
    local values = config.values
    values.clearMemoryNonce = math.max(config.nowMs(), values.clearMemoryNonce + 1)
    config.save()
    M.memoryStatus = "memory_wait"
end

local function nativeMemoryButton(config)
    local ns = M.nativeSettings
    if M.optionRefs.clearMemory then
        if not ns.removeOption then return end
        ns.removeOption(M.optionRefs.clearMemory)
    end
    local label = M.confirmUntil and "btn_confirm" or "btn_clear_mem"
    if M.memoryStatus == "memory_done" then label = "btn_cleared" end
    if M.memoryStatus == "memory_wait" then label = "btn_wait" end
    M.optionRefs.clearMemory = ns.addButton("/capricorn_ex/memory",
        i18n.t("opt_clear_mem"), i18n.t(M.memoryStatus or "opt_clear_mem_desc"),
        i18n.t(label), 40, function()
            clearMemory(config)
            nativeMemoryButton(config)
        end)
end

function M.setupNativeSettings(config, hud)
    i18n.lang = config.values.language
    M.draftCustomProxy = M.draftCustomProxy or config.values.customProxyUrl
    M.optionRefs, M.nativeSettings = {}, nil
    local ns = GetMod and GetMod("nativeSettings")
    if not ns then return false end
    for _, name in ipairs({ "pathExists", "addTab", "addSubcategory", "removeSubcategory",
        "addSwitch", "addRangeFloat", "addSelectorString", "addButton", "setOption" }) do
        if type(ns[name]) ~= "function" then return false end
    end
    M.nativeSettings = ns
    if not ns.pathExists("/capricorn_ex") then ns.addTab("/capricorn_ex", i18n.t("tab_title")) end

    for _, group in ipairs(GROUPS) do
        if ns.pathExists(group.path) then ns.removeSubcategory(group.path) end
        ns.addSubcategory(group.path, i18n.t(group.title))
        for _, option in ipairs(group.options) do
            local key, label = option[1], option[2]
            local current, default = config.values[key], config.defaults[key]
            if key == "followSystemProxy" then current, default = config.values.proxyMode == "system", false end
            local choices, range = config.choices[key], config.ranges[key]
            local function changed(value)
                if M.synchronizing then return end
                setOption(config, hud, key, choices and choices[value] or value)
            end
            local title, desc = i18n.t(label), i18n.t(label .. "_desc")
            if choices then
                local labels = choiceLabels(config, key)
                if key == "proxyMode" and not config.validProxy(config.values.customProxyUrl) then
                    labels = { labels[1], labels[2], i18n.t("proxy_setup") }
                end
                M.optionRefs[key] = ns.addSelectorString(group.path, title, desc, labels,
                    config.index(key, current), config.index(key, default), changed)
            elseif range then
                M.optionRefs[key] = ns.addRangeFloat(group.path, title, desc,
                    range.min, range.max, range.step, "%.2f", current, default, changed)
            else
                M.optionRefs[key] = ns.addSwitch(group.path, title, desc, current, default, changed)
            end
        end
        if group.title == "sub_hud" then
            ns.addButton(group.path, i18n.t("opt_preview_anim"), i18n.t("opt_preview_anim_desc"),
                i18n.t("btn_preview"), 45, function()
                    repeat
                        M.previewIndex = (M.previewIndex % #hud.states) + 1
                    until hud.canPreview(hud.states[M.previewIndex], config.values)
                    hud.triggerPreview(hud.states[M.previewIndex])
                end)
        end
    end
    nativeMemoryButton(config)
    return true
end

function M.update(config, host)
    local now = os.time()
    local previous = M.memoryStatus
    if M.confirmUntil and now >= M.confirmUntil then
        M.confirmUntil, M.memoryStatus = nil, nil
    elseif M.memoryStatus == "memory_wait" and host.hostOnline
        and host.studio.clearMemoryAck == config.values.clearMemoryNonce then
        M.memoryStatus, M.doneUntil = "memory_done", now + 5
    elseif M.memoryStatus == "memory_done" and now >= M.doneUntil then
        M.memoryStatus = nil
    end
    if previous ~= M.memoryStatus and M.nativeSettings then nativeMemoryButton(config) end

    if not M.pending then return end
    local received = host.hostOnline and host.studio.textPromptAck == M.pending.nonce
    if not received and host.hostOnline and config.values.enabled and now < M.pending.deadline then return end
    M.sendStatus = received and host.studio.textPromptResult or "failed"
    if M.sendStatus == "accepted" and M.draftPrompt == M.pending.draft then M.draftPrompt = "" end
    M.pending = nil
    config.values.textPrompt = ""
    config.syncToIpc()
end

local function sendPrompt(config)
    local values = config.values
    values.textPrompt = M.draftPrompt:match("^%s*(.-)%s*$")
    values.textPromptNonce = math.max(config.nowMs(), values.textPromptNonce + 1)
    if not config.syncToIpc() then
        values.textPrompt = ""
        M.sendStatus = "failed"
        return
    end
    M.pending = { nonce = values.textPromptNonce, draft = M.draftPrompt, deadline = os.time() + 30 }
    M.sendStatus = "busy"
end

local function section(key)
    ImGui.Spacing()
    ImGui.TextColored(0.25, 1, 0.71, 1, i18n.t("group_" .. key))
end

local function note(key, warning)
    if warning then
        ImGui.PushStyleColor(ImGuiCol.Text, 1, 0.74, 0.42, 1)
    else
        ImGui.PushStyleColor(ImGuiCol.Text, 0.71, 0.76, 0.85, 1)
    end
    ImGui.TextWrapped(i18n.t(key))
    ImGui.PopStyleColor(1)
end

local function primaryButton(label, width)
    ImGui.PushStyleColor(ImGuiCol.Button, 0.19, 1, 0.66, 1)
    ImGui.PushStyleColor(ImGuiCol.ButtonHovered, 0.5, 1, 0.82, 1)
    ImGui.PushStyleColor(ImGuiCol.ButtonActive, 0.18, 0.81, 0.62, 1)
    ImGui.PushStyleColor(ImGuiCol.Text, 0.04, 0.07, 0.11, 1)
    local pressed = ImGui.Button(label, width, ImGui.GetFrameHeight())
    ImGui.PopStyleColor(4)
    return pressed
end

local function drawOption(config, hud, key)
    local choices, range = config.choices[key], config.ranges[key]
    local current = config.values[key]
    if key == "followSystemProxy" then current = config.values.proxyMode == "system" end
    if key == "proxyMode" and M.editingProxy then current = "custom" end
    local label = i18n.t("label_" .. key)
    local id = "###" .. key
    local available = ImGui.GetContentRegionAvail()
    if not choices and not range then
        local wrap = ImGui.CalcTextSize(label) + ImGui.GetFrameHeight() + 8 > available
        local value, changed = ImGui.Checkbox((wrap and "" or label) .. id, current)
        if wrap then
            ImGui.SameLine()
            ImGui.TextWrapped(label)
        end
        if changed then setOption(config, hud, key, value) end
        return
    end

    local column = math.floor(available * 0.43)
    local inline = ImGui.CalcTextSize(label) + 10 <= column
    local labels = choices and choiceLabels(config, key)
    if choices then
        local longest = 0
        for _, choice in ipairs(labels) do longest = math.max(longest, ImGui.CalcTextSize(choice)) end
        inline = inline and longest + ImGui.GetFrameHeight() + 20 <= available - column
    end
    local start = ImGui.GetCursorPosX()
    if inline then ImGui.AlignTextToFramePadding() end
    ImGui.Text(label)
    if inline then ImGui.SameLine(start + column) end
    ImGui.SetNextItemWidth(inline and (available - column) or available)
    if choices then
        local index, changed = ImGui.Combo(id, config.index(key, current) - 1, labels, #labels)
        if not changed then return end
        if key == "proxyMode" and choices[index + 1] == "custom" then
            M.editingProxy = true
            return
        end
        setOption(config, hud, key, choices[index + 1])
        return
    end
    local value, changed = ImGui.SliderFloat(id, current, range.min, range.max, "%.2f")
    if changed then
        local rounded = range.min + math.floor((value - range.min) / range.step + 0.5) * range.step
        setOption(config, hud, key, math.min(range.max, math.max(range.min, rounded)))
    end
end

local function drawChat(config, hud, host)
    section("chat")
    local available = ImGui.GetContentRegionAvail()
    local sendWidth = ImGui.CalcTextSize(i18n.t("btn_send")) + 34
    local inline = available - sendWidth > 11 * ImGui.GetTextLineHeight()
    local inputWidth = inline and (available - sendWidth - 8) or available
    local hint = i18n.t("prompt_hint")
    if ImGui.CalcTextSize(hint) + 22 > inputWidth then hint = i18n.t("prompt_short") end
    ImGui.SetNextItemWidth(inputWidth)
    local draft, enter = ImGui.InputTextWithHint("###textPrompt", hint,
        M.draftPrompt, 513, ImGuiInputTextFlags.EnterReturnsTrue)
    if draft ~= M.draftPrompt and not M.pending then M.sendStatus = nil end
    M.draftPrompt = draft
    if inline then ImGui.SameLine(0, 8) end
    local ready = host.hostOnline and config.values.enabled and not M.pending and draft:find("%S") ~= nil
    ImGui.BeginDisabled(not ready)
    local clicked = primaryButton(i18n.t("btn_send") .. "###send", inline and sendWidth or available)
    ImGui.EndDisabled()
    if ready and (clicked or enter) then sendPrompt(config) end
    if M.sendStatus then
        note("hint_" .. M.sendStatus, M.sendStatus == "failed" or M.sendStatus == "unavailable")
    end

    section("behaviour")
    drawOption(config, hud, "language")
    drawOption(config, hud, "proactiveChatter")
    drawOption(config, hud, "enableLuaCodeMode")

    ImGui.Spacing()
    ImGui.Separator()
    section("memory")
    note(M.memoryStatus or "memory_detail", M.confirmUntil ~= nil)
    local confirming = M.confirmUntil ~= nil
    local buttonText = i18n.t(confirming and "btn_confirm" or "memory_action")
    ImGui.BeginDisabled(M.memoryStatus == "memory_wait")
    ImGui.PushStyleColor(ImGuiCol.Text, 1, 0.52, 0.59, 1)
    local clear = ImGui.Button(buttonText .. "###clearMemory")
    ImGui.PopStyleColor(1)
    ImGui.EndDisabled()
    if clear then
        clearMemory(config)
        if M.nativeSettings then nativeMemoryButton(config) end
    end
    if confirming then
        if ImGui.CalcTextSize(buttonText .. i18n.t("btn_cancel")) + 48 < available then ImGui.SameLine() end
        if ImGui.Button(i18n.t("btn_cancel") .. "###cancelClear") then
            M.confirmUntil, M.memoryStatus = nil, nil
            if M.nativeSettings then nativeMemoryButton(config) end
        end
    end
end

local function drawAudio(config, hud, host)
    section("mic")
    drawOption(config, hud, "pickupMode")
    note("hint_" .. config.values.pickupMode)
    if host.hostOnline and not host.studio.audioEnabled then note("hint_audio_off", true) end
    section("voice")
    drawOption(config, hud, "voice")
    drawOption(config, hud, "voiceCloneProfile")
    if config.values.voiceCloneProfile == "custom" then note("hint_custom_voice") end
    drawOption(config, hud, "relicVoiceDsp")
end

local function drawHud(config, hud)
    section("hud")
    drawOption(config, hud, "hudVisible")
    drawOption(config, hud, "bilingualCaptions")
    drawOption(config, hud, "hudAnchor")
    drawOption(config, hud, "hudScale")
    drawOption(config, hud, "hudOpacity")
    drawOption(config, hud, "allowSwarmEyes")
    drawOption(config, hud, "allowBlackwall")
    if hud.portraitFailed() then
        note("portrait_missing", true)
        if ImGui.Button(i18n.t("btn_portrait") .. "###retryPortrait") then
            hud.retryPortrait()
            hud.triggerPreview("idle")
        end
    end
    section("preview")
    local available = ImGui.GetContentRegionAvail()
    local widest = 0
    for _, state in ipairs(hud.states) do
        widest = math.max(widest, ImGui.CalcTextSize(i18n.t("anim_" .. state)))
    end
    local columns = math.max(1, math.min(3, math.floor((available + 8) / (widest + 32))))
    local width = math.floor((available - 8 * (columns - 1)) / columns)
    for index, state in ipairs(hud.states) do
        if (index - 1) % columns ~= 0 then ImGui.SameLine(0, 8) end
        local active = hud.previewState == state and (not hud.previewUntilTime or ImGui.GetTime() < hud.previewUntilTime)
        if active then ImGui.PushStyleColor(ImGuiCol.Button, 0.58, 0.15, 0.28, 1) end
        ImGui.BeginDisabled(not hud.canPreview(state, config.values))
        if ImGui.Button(i18n.t("anim_" .. state) .. "###preview_" .. state, width, ImGui.GetFrameHeight() + 3) then
            hud.triggerPreview(state)
        end
        ImGui.EndDisabled()
        if active then ImGui.PopStyleColor(1) end
    end
    note("hint_preview")
end

local function drawProxy(config, hud, host)
    section("network")
    drawOption(config, hud, "followSystemProxy")
    drawOption(config, hud, "proxyMode")
    if host.studio.proxyRejected then note("proxy_rejected", true) end
    if not M.editingProxy and config.values.proxyMode ~= "custom" then return end

    local available = ImGui.GetContentRegionAvail()
    ImGui.Text(i18n.t("label_proxy_url"))
    ImGui.SetNextItemWidth(available)
    M.draftCustomProxy = ImGui.InputTextWithHint("###customProxyUrl", "http://127.0.0.1:7890",
        M.draftCustomProxy, 257, M.showProxy and 0 or ImGuiInputTextFlags.Password)
    M.showProxy = ImGui.Checkbox(i18n.t("btn_show") .. "###showProxy", M.showProxy)
    if M.draftCustomProxy:find("@", 1, true) then
        note("hint_proxy_storage", true)
    end
    local url = M.draftCustomProxy:match("^%s*(.-)%s*$")
    local valid, reason = config.validProxy(url)
    if url ~= "" and not valid then note(reason or "proxy_invalid", true) end
    local apply, cancel = i18n.t("btn_apply"), i18n.t("btn_cancel")
    ImGui.BeginDisabled(not valid)
    local clicked = primaryButton(apply .. "###applyProxy", ImGui.CalcTextSize(apply) + 32)
    ImGui.EndDisabled()
    if clicked and valid then
        local first = config.values.customProxyUrl == ""
        config.values.customProxyUrl, M.draftCustomProxy = url, url
        setOption(config, hud, "proxyMode", "custom")
        if first and M.nativeSettings then M.setupNativeSettings(config, hud) end
    end
    if ImGui.CalcTextSize(apply .. cancel) + 64 < available then ImGui.SameLine() end
    if ImGui.Button(cancel .. "###cancelProxy") then
        M.editingProxy, M.showProxy = false, false
        M.draftCustomProxy = config.values.customProxyUrl
    end
    note("hint_proxy")
end

local TABS = {
    { id = "chat", draw = drawChat }, { id = "audio", draw = drawAudio },
    { id = "hud", draw = drawHud }, { id = "proxy", draw = drawProxy }
}

local COLORS = {
    { "WindowBg", 0.052, 0.055, 0.095, 0.98 },
    { "TitleBg", 0.1, 0.095, 0.16 }, { "TitleBgActive", 0.19, 0.09, 0.15 },
    { "Text", 0.96, 0.96, 1 }, { "Border", 0.46, 0.23, 0.33 },
    { "Separator", 0.24, 0.25, 0.35 }, { "FrameBg", 0.13, 0.15, 0.22 },
    { "FrameBgHovered", 0.2, 0.24, 0.32 }, { "FrameBgActive", 0.23, 0.32, 0.4 },
    { "Button", 0.17, 0.19, 0.27 }, { "ButtonHovered", 0.26, 0.31, 0.41 },
    { "ButtonActive", 0.27, 0.41, 0.47 }, { "CheckMark", 0.19, 1, 0.66 },
    { "SliderGrab", 0.10, 0.47, 0.39 }, { "SliderGrabActive", 0.13, 0.55, 0.48 },
    { "Tab", 0.12, 0.13, 0.2 }, { "TabHovered", 0.44, 0.18, 0.28 },
    { "TabSelected", 0.57, 0.13, 0.25 },
    { "Header", 0.5, 0.15, 0.25 }, { "HeaderHovered", 0.39, 0.22, 0.32 },
    { "HeaderActive", 0.55, 0.18, 0.27 }
}

function M.drawStudioWindow(config, hud, host)
    local screenW, screenH = GetDisplayResolution()
    if screenW <= 0 or screenH <= 0 then return end
    local line = ImGui.GetTextLineHeight()
    local width = math.min(screenW, math.max(472, line * 26))
    local height = math.min(screenH, math.max(606, line * 36))
    local margin = math.min(24, math.floor((screenW - width) / 2), math.floor((screenH - height) / 2))
    local dockedLeft = config.values.hudAnchor == "top_left" or config.values.hudAnchor == "bottom_left"
    ImGui.SetNextWindowPos(dockedLeft and (screenW - width - margin) or margin, margin, ImGuiCond.FirstUseEver)
    ImGui.SetNextWindowSizeConstraints(math.min(screenW, 300), math.min(screenH, 220), screenW, screenH)
    ImGui.SetNextWindowSize(width, height, ImGuiCond.FirstUseEver)
    ImGui.PushStyleVar(ImGuiStyleVar.WindowPadding, 16, 14)
    ImGui.PushStyleVar(ImGuiStyleVar.FramePadding, 9, 5)
    ImGui.PushStyleVar(ImGuiStyleVar.ItemSpacing, 8, 8)
    ImGui.PushStyleVar(ImGuiStyleVar.WindowRounding, 8)
    ImGui.PushStyleVar(ImGuiStyleVar.FrameRounding, 4)
    ImGui.PushStyleVar(ImGuiStyleVar.TabRounding, 4)
    for _, color in ipairs(COLORS) do
        ImGui.PushStyleColor(ImGuiCol[color[1]], color[2], color[3], color[4], color[5] or 1)
    end

    local title = i18n.t("studio_title")
    if ImGui.CalcTextSize(title) + line + 40 > (M.bounds.width or width) then title = i18n.t("studio_short") end
    local visible = ImGui.Begin(title .. "###CapricornEXStudio")
    M.bounds.x, M.bounds.y = ImGui.GetWindowPos()
    M.bounds.width, M.bounds.height = ImGui.GetWindowSize()
    if visible then
        local available = ImGui.GetContentRegionAvail()
        local badge = i18n.connection(host)
        local toggleW = ImGui.CalcTextSize(i18n.t("label_enabled")) + ImGui.GetFrameHeight() + 12
        local start = ImGui.GetCursorPosX()
        local inline = ImGui.CalcTextSize(badge) + toggleW + 12 <= available
        if inline then ImGui.AlignTextToFramePadding() end
        local warning = not host.hostOnline or host.studio.live == "error"
        if warning then
            ImGui.PushStyleColor(ImGuiCol.Text, 1, 0.74, 0.42, 1)
        else
            ImGui.PushStyleColor(ImGuiCol.Text, 0.25, 1, 0.71, 1)
        end
        ImGui.TextWrapped(badge)
        ImGui.PopStyleColor(1)
        if inline then ImGui.SameLine(start + available - toggleW) end
        drawOption(config, hud, "enabled")
        if not config.values.enabled then
            note("hint_disabled")
        elseif not host.hostOnline then
            note("hud_offline")
        elseif host.studio.live == "unavailable" then
            note("hint_local")
        end
        if config.saveFailed or config.syncFailed or config.loadFailed then
            note(config.syncFailed and "sync_error" or config.saveFailed and "save_error" or "load_error", true)
            if ImGui.Button(i18n.t("btn_retry") .. "###retrySave") then config.save() end
        end

        ImGui.Spacing()
        local titles, required = {}, 0
        for index, tab in ipairs(TABS) do
            titles[index] = i18n.t("tab_" .. tab.id)
            required = required + ImGui.CalcTextSize(titles[index]) + 24
        end
        if required > available then
            ImGui.SetNextItemWidth(available)
            local page = ImGui.Combo("###studioPage", (M.currentTab or 1) - 1, titles, #titles)
            M.currentTab, M.compact = page + 1, true
            TABS[M.currentTab].draw(config, hud, host)
        elseif ImGui.BeginTabBar("CapricornStudioTabs") then
            local selected = M.compact and M.currentTab
            M.compact = false
            for index, tab in ipairs(TABS) do
                local flags = selected == index and ImGuiTabItemFlags.SetSelected or 0
                if ImGui.BeginTabItem(titles[index] .. "###" .. tab.id, flags) then
                    M.currentTab = index
                    tab.draw(config, hud, host)
                    ImGui.EndTabItem()
                end
            end
            ImGui.EndTabBar()
        end
        if M.currentTab ~= 4 then M.showProxy = false end
    end
    ImGui.End()
    ImGui.PopStyleColor(#COLORS)
    ImGui.PopStyleVar(6)
end

return M
