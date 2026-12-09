local i18n = require("modules/i18n")

local M = {
    nativeSettings = nil,
    optionRefs = {},
    previewIndex = 1,
    draftCustomProxy = "",
    draftPrompt = ""
}

local ANIM_LIST = {
    "idle", "listening", "speaking", "thinking",
    "playful", "teasing", "combat_high", "swarm_eyes",
    "blackwall_breach"
}
local LANG_CODES = { "zh", "en" }
local LANG_LABELS = { "简体中文", "English" }

local PICKUP_CODES = { "ptt", "vad", "text" }
local PICKUP_LABELS_ZH = { "按住说话 (PTT)", "自由麦 (VAD)", "仅文本对话" }
local PICKUP_LABELS_EN = { "Push-to-Talk (PTT)", "Open Mic (VAD)", "Text Only" }

local PROXY_CODES = { "direct", "system", "custom" }
local PROXY_LABELS_ZH = { "直连 (默认不配代理)", "跟随系统代理", "自定义代理地址" }
local PROXY_LABELS_EN = { "Direct (Default, No Proxy)", "Follow System Proxy", "Custom Proxy URL" }

local ANCHOR_CODES = { "top_right", "top_left", "bottom_right", "bottom_left" }
local ANCHOR_LABELS_ZH = { "右上角", "左上角", "右下角", "左下角" }
local ANCHOR_LABELS_EN = { "Top Right", "Top Left", "Bottom Right", "Bottom Left" }

local CHATTER_CODES = { "off", "low", "normal", "chatty" }
local CHATTER_LABELS_ZH = { "关闭", "低频克制", "标准互动", "话痨摩羯" }
local CHATTER_LABELS_EN = { "Off", "Low", "Normal", "Chatty Capri" }

local VOICE_CODES = { "coral", "marin", "quartz", "pearl", "sage", "ash" }

local CLONE_CODES = { "capri_zh", "capri_jp", "capri_en", "custom", "off" }
local CLONE_LABELS_ZH = {
    "摩羯·中配灵动少女 (默认)",
    "摩羯·日版古贺葵风",
    "摩羯·英版叛逆少女",
    "自定义原版干声 (voices/)",
    "关闭本地变声 (直出)"
}
local CLONE_LABELS_EN = {
    "Capri · Mandarin Lively (Default)",
    "Capri · JP Aoi Koga Style",
    "Capri · EN Brittany Style",
    "Custom Reference WAV (voices/)",
    "Off (Raw GPT-Live)"
}

local function indexOf(list, target)
    for idx, val in ipairs(list) do
        if val == target then
            return idx
        end
    end
    return 1
end

function M.setupNativeSettings(config, hud)
    i18n.lang = config.values.language or "zh"
    M.draftCustomProxy = config.values.customProxyUrl or ""

    if not GetMod then
        return false
    end
    local ns = GetMod("nativeSettings")
    if not ns then
        return false
    end
    M.nativeSettings = ns

    if ns.pathExists("/capricorn_ex") then
        for _, sub in ipairs({ "core", "proxy", "hud", "memory" }) do
            if ns.pathExists("/capricorn_ex/" .. sub) then
                ns.removeSubcategory("/capricorn_ex/" .. sub)
            end
        end
    else
        ns.addTab("/capricorn_ex", i18n.t("tab_title"))
    end

    ns.addSubcategory("/capricorn_ex/core", i18n.t("sub_core"))
    ns.addSubcategory("/capricorn_ex/proxy", i18n.t("sub_proxy"))
    ns.addSubcategory("/capricorn_ex/hud", i18n.t("sub_hud"))
    ns.addSubcategory("/capricorn_ex/memory", i18n.t("sub_memory"))

    local isZh = (i18n.lang == "zh")

    -- 1. Core & Voice Interaction
    M.optionRefs.enabled = ns.addSwitch(
        "/capricorn_ex/core",
        i18n.t("opt_enabled"),
        i18n.t("opt_enabled_desc"),
        config.values.enabled,
        true,
        function(state)
            config.values.enabled = state
            config.save()
        end
    )

    M.optionRefs.lang = ns.addSelectorString(
        "/capricorn_ex/core",
        i18n.t("opt_lang"),
        i18n.t("opt_lang_desc"),
        LANG_LABELS,
        indexOf(LANG_CODES, config.values.language),
        1,
        function(idx)
            config.values.language = LANG_CODES[idx] or "zh"
            i18n.lang = config.values.language
            config.save()
            M.setupNativeSettings(config, hud)
        end
    )

    M.optionRefs.pickup = ns.addSelectorString(
        "/capricorn_ex/core",
        i18n.t("opt_pickup"),
        i18n.t("opt_pickup_desc"),
        isZh and PICKUP_LABELS_ZH or PICKUP_LABELS_EN,
        indexOf(PICKUP_CODES, config.values.pickupMode),
        1,
        function(idx)
            config.values.pickupMode = PICKUP_CODES[idx] or "ptt"
            config.save()
        end
    )

    M.optionRefs.chatter = ns.addSelectorString(
        "/capricorn_ex/core",
        i18n.t("opt_chatter"),
        i18n.t("opt_chatter_desc"),
        isZh and CHATTER_LABELS_ZH or CHATTER_LABELS_EN,
        indexOf(CHATTER_CODES, config.values.proactiveChatter),
        3,
        function(idx)
            config.values.proactiveChatter = CHATTER_CODES[idx] or "normal"
            config.save()
        end
    )

    M.optionRefs.enableLuaCodeMode = ns.addSwitch(
        "/capricorn_ex/core",
        i18n.t("opt_lua_codemode"),
        i18n.t("opt_lua_codemode_desc"),
        config.values.enableLuaCodeMode,
        true,
        function(state)
            config.values.enableLuaCodeMode = state
            config.save()
        end
    )

    -- 2. Network Proxy (Default: direct, One-Click Follow System Proxy)
    M.optionRefs.followSystemProxy = ns.addSwitch(
        "/capricorn_ex/proxy",
        i18n.t("opt_follow_sys_proxy"),
        i18n.t("opt_follow_sys_proxy_desc"),
        config.values.proxyMode == "system",
        false,
        function(state)
            config.values.proxyMode = state and "system" or "direct"
            config.save()
            if M.optionRefs.proxyMode and ns.setOption then
                pcall(ns.setOption, M.optionRefs.proxyMode, indexOf(PROXY_CODES, config.values.proxyMode))
            end
        end
    )

    M.optionRefs.proxyMode = ns.addSelectorString(
        "/capricorn_ex/proxy",
        i18n.t("opt_proxy_mode"),
        i18n.t("opt_proxy_mode_desc"),
        isZh and PROXY_LABELS_ZH or PROXY_LABELS_EN,
        indexOf(PROXY_CODES, config.values.proxyMode),
        1,
        function(idx)
            config.values.proxyMode = PROXY_CODES[idx] or "direct"
            config.save()
            if M.optionRefs.followSystemProxy and ns.setOption then
                pcall(ns.setOption, M.optionRefs.followSystemProxy, config.values.proxyMode == "system")
            end
        end
    )

    -- 3. Holo-Avatar & HUD
    M.optionRefs.hudVisible = ns.addSwitch(
        "/capricorn_ex/hud",
        i18n.t("opt_hud_visible"),
        i18n.t("opt_hud_visible_desc"),
        config.values.hudVisible,
        true,
        function(state)
            config.values.hudVisible = state
            config.save()
        end
    )

    M.optionRefs.hudAnchor = ns.addSelectorString(
        "/capricorn_ex/hud",
        i18n.t("opt_hud_anchor"),
        i18n.t("opt_hud_anchor_desc"),
        isZh and ANCHOR_LABELS_ZH or ANCHOR_LABELS_EN,
        indexOf(ANCHOR_CODES, config.values.hudAnchor),
        1,
        function(idx)
            config.values.hudAnchor = ANCHOR_CODES[idx] or "top_right"
            config.save()
        end
    )

    M.optionRefs.hudScale = ns.addRangeFloat(
        "/capricorn_ex/hud",
        i18n.t("opt_hud_scale"),
        i18n.t("opt_hud_scale_desc"),
        0.6,
        1.6,
        0.05,
        "%.2f",
        config.values.hudScale,
        1.0,
        function(val)
            config.values.hudScale = val
            config.save()
        end
    )

    M.optionRefs.hudOpacity = ns.addRangeFloat(
        "/capricorn_ex/hud",
        i18n.t("opt_hud_opacity"),
        i18n.t("opt_hud_opacity_desc"),
        0.25,
        1.0,
        0.05,
        "%.2f",
        config.values.hudOpacity,
        0.88,
        function(val)
            config.values.hudOpacity = val
            config.save()
        end
    )

    M.optionRefs.swarmEyes = ns.addSwitch(
        "/capricorn_ex/hud",
        i18n.t("opt_swarm_eyes"),
        i18n.t("opt_swarm_eyes_desc"),
        config.values.allowSwarmEyes,
        true,
        function(state)
            config.values.allowSwarmEyes = state
            config.save()
        end
    )

    M.optionRefs.allowBlackwall = ns.addSwitch(
        "/capricorn_ex/hud",
        i18n.t("opt_blackwall"),
        i18n.t("opt_blackwall_desc"),
        config.values.allowBlackwall,
        true,
        function(state)
            config.values.allowBlackwall = state
            config.save()
        end
    )

    ns.addButton(
        "/capricorn_ex/hud",
        i18n.t("opt_preview_anim"),
        i18n.t("opt_preview_anim_desc"),
        i18n.t("btn_preview"),
        45,
        function()
            M.previewIndex = (M.previewIndex % #ANIM_LIST) + 1
            local picked = ANIM_LIST[M.previewIndex]
            config.values.previewAnimation = picked
            config.save()
            hud.triggerPreview(picked, os.clock())
        end
    )

    -- 4. Original Capri Voice Cloning, Biochip DSP & Memory
    M.optionRefs.voiceClone = ns.addSelectorString(
        "/capricorn_ex/memory",
        i18n.t("opt_voice_clone"),
        i18n.t("opt_voice_clone_desc"),
        isZh and CLONE_LABELS_ZH or CLONE_LABELS_EN,
        indexOf(CLONE_CODES, config.values.voiceCloneProfile),
        1,
        function(idx)
            config.values.voiceCloneProfile = CLONE_CODES[idx] or "capri_zh"
            config.save()
        end
    )

    M.optionRefs.relicDsp = ns.addSwitch(
        "/capricorn_ex/memory",
        i18n.t("opt_relic_dsp"),
        i18n.t("opt_relic_dsp_desc"),
        config.values.relicVoiceDsp,
        true,
        function(state)
            config.values.relicVoiceDsp = state
            config.save()
        end
    )

    M.optionRefs.voice = ns.addSelectorString(
        "/capricorn_ex/memory",
        i18n.t("opt_voice"),
        i18n.t("opt_voice_desc"),
        VOICE_CODES,
        indexOf(VOICE_CODES, config.values.voice),
        1,
        function(idx)
            config.values.voice = VOICE_CODES[idx] or "coral"
            config.save()
        end
    )

    M.optionRefs.bilingual = ns.addSwitch(
        "/capricorn_ex/memory",
        i18n.t("opt_bilingual"),
        i18n.t("opt_bilingual_desc"),
        config.values.bilingualCaptions,
        true,
        function(state)
            config.values.bilingualCaptions = state
            config.save()
        end
    )

    ns.addButton(
        "/capricorn_ex/memory",
        i18n.t("opt_clear_mem"),
        i18n.t("opt_clear_mem_desc"),
        i18n.t("btn_clear_mem"),
        45,
        function()
            config.values.clearMemoryNonce = (tonumber(config.values.clearMemoryNonce) or 0) + 1
            config.save()
        end
    )

    return true
end

function M.syncOptionToNative(refKey, val)
    if M.nativeSettings and M.nativeSettings.setOption and M.optionRefs[refKey] then
        pcall(M.nativeSettings.setOption, M.optionRefs[refKey], val)
    end
end

function M.drawStudioWindow(config, hud, hostState)
    ImGui.SetNextWindowSize(480, 540, ImGuiCond.FirstUseEver)
    local shouldDraw = ImGui.Begin("Capricorn-EX Studio (摩羯控制台)")
    if shouldDraw then
        local online = hostState and hostState.hostOnline
        if online then
            ImGui.TextColored(0.22, 0.95, 0.62, 1.0, "● Host 已连接 | 代理通道: " .. tostring(hostState.proxySummary or "DIRECT"))
        else
            ImGui.TextColored(1.0, 0.35, 0.35, 1.0, "○ Host 未连接 (请运行 Capricorn-EX Host)")
        end

        ImGui.Separator()

        if ImGui.BeginTabBar("CapricornStudioTabs") then
            if ImGui.BeginTabItem("代理与摩羯声纹") then
                local enabledVal, enabledChanged = ImGui.Checkbox("启用摩羯芯片同步", config.values.enabled)
                if enabledChanged then
                    config.values.enabled = enabledVal
                    config.save()
                    M.syncOptionToNative("enabled", enabledVal)
                end

                local cloneIdx = indexOf(CLONE_CODES, config.values.voiceCloneProfile) - 1
                local nextCloneIdx, cloneClicked = ImGui.Combo("摩羯本地声纹克隆", cloneIdx, CLONE_LABELS_ZH, #CLONE_LABELS_ZH)
                if cloneClicked then
                    config.values.voiceCloneProfile = CLONE_CODES[nextCloneIdx + 1] or "capri_zh"
                    config.save()
                    M.syncOptionToNative("voiceClone", nextCloneIdx + 1)
                end

                local dspVal, dspChanged = ImGui.Checkbox("启用芯片脑内共鸣与九态黑墙音效 (Relic DSP)", config.values.relicVoiceDsp)
                if dspChanged then
                    config.values.relicVoiceDsp = dspVal
                    config.save()
                    M.syncOptionToNative("relicDsp", dspVal)
                end

                local luaModeVal, luaModeChanged = ImGui.Checkbox("启用语音 CET Lua Code Mode 沙箱", config.values.enableLuaCodeMode)
                if luaModeChanged then
                    config.values.enableLuaCodeMode = luaModeVal
                    config.save()
                    M.syncOptionToNative("enableLuaCodeMode", luaModeVal)
                end

                local followSys = (config.values.proxyMode == "system")
                local newFollow, followChanged = ImGui.Checkbox("一键跟随系统代理 (推荐开启代理时勾选)", followSys)
                if followChanged then
                    config.values.proxyMode = newFollow and "system" or "direct"
                    config.save()
                    M.syncOptionToNative("followSystemProxy", newFollow)
                    M.syncOptionToNative("proxyMode", indexOf(PROXY_CODES, config.values.proxyMode))
                end

                local proxyIdx = indexOf(PROXY_CODES, config.values.proxyMode) - 1
                local nextProxyIdx, proxyClicked = ImGui.Combo("代理模式", proxyIdx, PROXY_LABELS_ZH, #PROXY_LABELS_ZH)
                if proxyClicked then
                    config.values.proxyMode = PROXY_CODES[nextProxyIdx + 1] or "direct"
                    config.save()
                    M.syncOptionToNative("proxyMode", nextProxyIdx + 1)
                    M.syncOptionToNative("followSystemProxy", config.values.proxyMode == "system")
                end

                if config.values.proxyMode == "custom" then
                    local nextUrl, urlChanged = ImGui.InputTextWithHint("自定义代理", "http://127.0.0.1:7890", M.draftCustomProxy, 256)
                    if urlChanged then
                        M.draftCustomProxy = nextUrl
                    end
                    if ImGui.Button("保存并热应用自定义代理") then
                        config.values.customProxyUrl = M.draftCustomProxy
                        config.save()
                    end
                end

                ImGui.Spacing()
                local nextPrompt, promptChanged = ImGui.InputTextWithHint("##TextToCapri", "直接给摩羯发脑内文本指令...", M.draftPrompt, 512)
                if promptChanged then
                    M.draftPrompt = nextPrompt
                end
                ImGui.SameLine()
                if ImGui.Button("发送") and M.draftPrompt ~= "" then
                    config.values.textPrompt = M.draftPrompt
                    config.values.textPromptNonce = (tonumber(config.values.textPromptNonce) or 0) + 1
                    config.save()
                    M.draftPrompt = ""
                end

                ImGui.EndTabItem()
            end

            if ImGui.BeginTabItem("摩羯全息动画工作台") then
                local visVal, visChanged = ImGui.Checkbox("显示游戏内 HUD 浮层", config.values.hudVisible)
                if visChanged then
                    config.values.hudVisible = visVal
                    config.save()
                    M.syncOptionToNative("hudVisible", visVal)
                end

                local swarmVal, swarmChanged = ImGui.Checkbox("允许第 4 集「多眼真身」故障闪现", config.values.allowSwarmEyes)
                if swarmChanged then
                    config.values.allowSwarmEyes = swarmVal
                    config.save()
                    M.syncOptionToNative("swarmEyes", swarmVal)
                end

                local bwVal, bwChanged = ImGui.Checkbox("允许黑墙协议与侵蚀投影", config.values.allowBlackwall)
                if bwChanged then
                    config.values.allowBlackwall = bwVal
                    config.save()
                    M.syncOptionToNative("allowBlackwall", bwVal)
                end

                local nextScale, scaleUsed = ImGui.SliderFloat("HUD 缩放", config.values.hudScale, 0.6, 1.6, "%.2f")
                if scaleUsed then
                    config.values.hudScale = nextScale
                    config.save()
                    M.syncOptionToNative("hudScale", nextScale)
                end

                ImGui.Text("点击实时预览 9 种程序化动画状态：")
                for i, stateName in ipairs(ANIM_LIST) do
                    if ImGui.Button(stateName, 102, 26) then
                        hud.triggerPreview(stateName, ImGui.GetTime())
                    end
                    if i % 4 ~= 0 and i < #ANIM_LIST then
                        ImGui.SameLine()
                    end
                end

                ImGui.EndTabItem()
            end

            ImGui.EndTabBar()
        end
    end
    ImGui.End()
end

return M
