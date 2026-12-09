local M = {
    lang = "zh"
}

local STRINGS = {
    zh = {
        tab_title = "Capricorn-EX (摩羯)",
        sub_core = "核心与语音交互",
        sub_proxy = "网络代理 (OpenAI API)",
        sub_hud = "摩羯全息动画与 HUD",
        sub_memory = "原版摩羯声纹与记忆",

        opt_enabled = "启用摩羯神经芯片同步",
        opt_enabled_desc = "总开关：开启后与本机 Capricorn-EX Host 保持神经回路同步。",
        opt_lang = "界面语言 / Language",
        opt_lang_desc = "切换游戏内设置面板与状态徽标显示语言。",
        opt_pickup = "语音拾音方式",
        opt_pickup_desc = "按住说话 (PTT) 可避免音箱外放串音；自由麦 (VAD) 由语音会话自动检测开口。",
        opt_chatter = "摩羯主动吐槽频率",
        opt_chatter_desc = "进入战斗、濒死或被 NCPD 通缉时，摩羯主动插嘴吐槽的积极程度。",
        opt_lua_codemode = "启用语音 CET Lua Code Mode 沙箱",
        opt_lua_codemode_desc = "允许摩羯在双层黑墙防火墙与 5 万步熔断配额保护下动态编排复合游戏内战术脚本。",

        opt_follow_sys_proxy = "一键跟随系统代理",
        opt_follow_sys_proxy_desc = "默认关闭（直连）。开启后后续所有 OpenAI API 请求自动读取并跟随操作系统代理（无需重启游戏）。",
        opt_proxy_mode = "代理模式",
        opt_proxy_mode_desc = "直连（默认不做代理配置）/ 跟随系统代理 / 自定义代理地址（可在 CET 面板填写端口）。",

        opt_hud_visible = "显示摩羯全息 HUD 浮层",
        opt_hud_visible_desc = "在游戏画面角落渲染摩羯程序化全息形象、声波与实时字幕。",
        opt_hud_anchor = "HUD 停靠角落",
        opt_hud_anchor_desc = "选择摩羯全息浮层在屏幕上的锚定位置。",
        opt_hud_scale = "HUD 缩放比例",
        opt_hud_scale_desc = "调整全息摩羯头像与字幕卡片的整体尺寸。",
        opt_hud_opacity = "HUD 背景不透明度",
        opt_hud_opacity_desc = "调整 Relic 全息底板的深色半透明强度。",
        opt_swarm_eyes = "允许「多眼真身」故障闪现",
        opt_swarm_eyes_desc = "还原《边缘行者 2》第 4 集意识空间设定：高强度故障或濒死时短暂闪现多眼集群真身与多重叠影语音。",
        opt_blackwall = "允许黑墙协议与侵蚀投影",
        opt_blackwall_desc = "允许摩羯调用黑墙网关清除敌对目标并在 HUD 与语音中叠加第 9 态黑墙侵蚀特效。",
        opt_preview_anim = "循环预览摩羯全息动画",
        opt_preview_anim_desc = "点击依次切换预览 9 种摩羯程序化动画状态（持续 4 秒）。",
        btn_preview = "切换预览",

        opt_voice_clone = "摩羯本机声纹克隆 (DirectML ONNX)",
        opt_voice_clone_desc = "本机 GPU DirectML / CPU 实时将语音转换为摩羯少女声纹；支持在 voices/capri-reference.wav 放入原版干声免重启热切换。",
        opt_relic_dsp = "启用芯片脑内共鸣与九态黑墙音效",
        opt_relic_dsp_desc = "实时叠加脑内骨传导贴耳滤波、多眼真身复调重影及黑墙电流破碎音效。",
        opt_voice = "底层气口语调音源 (GPT-Live)",
        opt_voice_desc = "提供情绪气口与笑声韵律的基底音源（推荐 coral 或 marin，切换后自动热重连）。",
        opt_bilingual = "显示实时语音字幕",
        opt_bilingual_desc = "在摩羯全息浮层下方同步滚动显示识别文本与摩羯台词。",
        opt_clear_mem = "清空摩羯长期对话记忆",
        opt_clear_mem_desc = "清除摩羯记录的玩家流派偏好与夜之城共同经历记忆碎片。",
        btn_clear_mem = "清空记忆"
    },
    en = {
        tab_title = "Capricorn-EX (Capri)",
        sub_core = "Core & Voice Interaction",
        sub_proxy = "Network Proxy (OpenAI API)",
        sub_hud = "Capri Holo-Avatar & HUD",
        sub_memory = "Capri Voice Cloning & Memory",

        opt_enabled = "Enable Capricorn Neural Sync",
        opt_enabled_desc = "Master switch for syncing with the local Capricorn-EX companion host.",
        opt_lang = "UI Language / 界面语言",
        opt_lang_desc = "Switch language for in-game settings and HUD badges.",
        opt_pickup = "Voice Pickup Mode",
        opt_pickup_desc = "Push-to-Talk (PTT) prevents speaker echo; Open Mic (VAD) listens continuously.",
        opt_chatter = "Proactive Banter Frequency",
        opt_chatter_desc = "How often Capri comments proactively on combat, low HP, or NCPD wanted stars.",
        opt_lua_codemode = "Enable Voice CET Lua Code Mode Sandbox",
        opt_lua_codemode_desc = "Allow Capri to dynamically orchestrate composite in-game tactical scripts under dual Blackwall firewall and 50,000-step quota protection.",

        opt_follow_sys_proxy = "Follow System Proxy (One-Click)",
        opt_follow_sys_proxy_desc = "Off by default (Direct). When enabled, all subsequent OpenAI API calls dynamically use your OS system proxy.",
        opt_proxy_mode = "Proxy Mode",
        opt_proxy_mode_desc = "Direct (default, no proxy) / Follow System Proxy / Custom Proxy URL (editable in CET window).",

        opt_hud_visible = "Show Capri Holo-HUD Overlay",
        opt_hud_visible_desc = "Render Capri's procedural holo-avatar, audio waveform, and live captions in-game.",
        opt_hud_anchor = "HUD Screen Anchor",
        opt_hud_anchor_desc = "Choose which corner of the screen anchors the Capri Relic overlay.",
        opt_hud_scale = "HUD Scale",
        opt_hud_scale_desc = "Scale factor for the holo-avatar canvas and caption card.",
        opt_hud_opacity = "HUD Backdrop Opacity",
        opt_hud_opacity_desc = "Opacity of the dark Relic HUD frame.",
        opt_swarm_eyes = "Allow 'Swarm Eyes' True-Form Glitch",
        opt_swarm_eyes_desc = "Edgerunners II Ep.4 Easter egg: flash Capri's multi-eyed gestalt form and detuned swarm chorus.",
        opt_blackwall = "Allow Blackwall Protocol & Erosion Projection",
        opt_blackwall_desc = "Allow Capri to invoke the Blackwall Gateway against hostiles with 9th-state Blackwall HUD & audio glitch.",
        opt_preview_anim = "Cycle Capri Animation Preview",
        opt_preview_anim_desc = "Preview all 9 procedural holo-avatar animation states in game (4s each).",
        btn_preview = "Cycle State",

        opt_voice_clone = "Local Capri Voice Cloning (DirectML ONNX)",
        opt_voice_clone_desc = "Real-time on-device OpenVoice V2 timbre conversion; drop custom WAV into voices/capri-reference.wav.",
        opt_relic_dsp = "Enable Biochip & 9-State Blackwall Voice DSP",
        opt_relic_dsp_desc = "Real-time bone-conduction EQ, Swarm Gestalt detuned voices, and Blackwall glitch modulation.",
        opt_voice = "Base Prosody Source (GPT-Live)",
        opt_voice_desc = "Underlying prosody & laughter generator (coral or marin recommended).",
        opt_bilingual = "Show Live Captions",
        opt_bilingual_desc = "Display streaming transcripts below Capri's holo-avatar.",
        opt_clear_mem = "Clear Long-Term Memories",
        opt_clear_mem_desc = "Wipe saved playstyle preferences and shared Night City memories.",
        btn_clear_mem = "Wipe Memory"
    }
}

function M.t(key)
    local tableForLang = STRINGS[M.lang] or STRINGS.zh
    return tableForLang[key] or STRINGS.zh[key] or key
end

return M
