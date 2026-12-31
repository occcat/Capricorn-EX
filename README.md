<div align="center">

<a href="mod/assets/capri.png"><img src="docs/assets/banner.png" alt="Capricorn-EX · 摩羯，点击查看游戏使用的透明正面立绘" width="100%" /></a>

**住进你和 V 共用神经回路里的《边缘行者 2》全双工原版声纹与黑墙脑内伴侣**

<p>
  <img src="https://img.shields.io/badge/Cyberpunk%202077-CET%201.38%2B-FF2A5F?style=for-the-badge" alt="Cyberpunk 2077 CET 1.38+" />
  <img src="https://img.shields.io/badge/Voice-GPT--Live%20%2B%20DirectML%20OpenVoice%20V2-000000?style=for-the-badge" alt="OpenAI GPT-Live + DirectML OpenVoice V2" />
  <img src="https://img.shields.io/badge/Isolation-OpenAI%20Decisions-22A6F2?style=for-the-badge" alt="OpenAI Decisions" />
  <img src="https://img.shields.io/badge/Sandbox-Pi%20Agent%20Game%20MCP-6C47FF?style=for-the-badge" alt="Pi Agent Game MCP" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3DA639?style=for-the-badge" alt="License MIT" /></a>
</p>

</div>

Capricorn-EX（摩羯）将《赛博朋克：边缘行者 2》中荒坂「灵魂杀手」衍生项目 **Project Capricorn** 创造的数字意识集群 **摩羯（Capri）** 带进《赛博朋克 2077》。她坐在你脑海的副驾驶位上：你可以随时按住说话或自由开口打断她，看她在游戏画面一角的全息 Relic 浮层里眨眼、坏笑、闪过第 4 集的「多眼真身」故障残影或切入第 9 态「黑墙侵蚀裂隙」，同时让她顺着共用的神经回路替你抹掉 NCPD 通缉、捞出黑墙禁忌三件套、开启斯安威斯坦时停闪现到荒坂队长身后，或撕开黑墙脉冲精准清剿敌群并护住身旁无辜路人。

现有的游戏 AI 语音插件大多把「录音转文字 → 调大模型拼工具 → 文字转语音」串成笨重的单工流水线：不仅每句话要干等数秒，工具报错、`Items.Preset_*` 标识符和「作为一个 AI 助手」还会直接漏进台词里瞬间出戏，有些甚至把宿主机真实的终端与文件系统权限直接敞开给 Agent。Capricorn-EX 从架构底层做成了**三层物理隔离 + 双层黑墙沙箱**：所有语音流与代理网络留在进程外轻量 Host，后台行动大脑（默认 `gpt-6.2-sol`）运行在**剥离全部真实操作系统 API** 的 Pi Agent 纯游戏沙箱中，通过**原生 Skill Over MCP** 按需挂载战术手册与受控 **CET Lua Code Mode**，一切技术输出先经 OpenAI Decisions 人设隔离层洗成纯粹的脑内体感，再由 `SOUL.md` 赋予灵魂的摩羯亲口说给你听。

## 快速开始

Capricorn-EX 100% 独立运行在 Windows 10/11《赛博朋克 2077》（Steam / GOG）游戏电脑上（零外部服务器或 Python 依赖），同时支持在 macOS 开发机上通过独立无头 LuaJIT 2.1 CET 仿真器完成全套离线开发、分级测试、24 场景盲测评估与 Nexus Mods 发行打包。

### 1. 安装

选一种适合你的方式。

**1.1 从 [GitHub Release](https://github.com/occcat/Capricorn-EX/releases/tag/v0.4.0) 下载安装**

请同时下载下面两个同版本的压缩包。升级前先退出游戏和 Host，备份本地设置、`.env` 和自定义声纹。

1. 确保游戏已安装 **Cyber Engine Tweaks（v1.38+）**；推荐同时安装 **Native Settings UI（v1.96+）** 以开启游戏主菜单原生 `Mods` 设置页（未安装时会自动回退到 CET 控制台内置工作台）。
2. 用 Vortex 安装 [Capricorn-EX-CET-Mod-v0.4.0.zip](https://github.com/occcat/Capricorn-EX/releases/download/v0.4.0/Capricorn-EX-CET-Mod-v0.4.0.zip)，或直接解压到《赛博朋克 2077》游戏根目录。插件位于 `bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/`。
3. 安装 **Node.js 22.19.0 或更高版本**，将 [Capricorn-EX-Companion-Host-v0.4.0.zip](https://github.com/occcat/Capricorn-EX/releases/download/v0.4.0/Capricorn-EX-Companion-Host-v0.4.0.zip) 解压到独立目录。在 `Capricorn-EX-Host` 下双击 `scripts/setup-host.cmd`，按锁文件安装基础运行依赖并运行诊断。首次安装需要网络，依赖已就绪时直接诊断。
4. 复制 `.env.example` 为 `.env` 并填入你的 `OPENAI_API_KEY` 以启用在线对话。若需本地声纹，在解压目录执行 `scripts\setup-host.cmd --voice` 安装可选运行库，再用已安装的 Python 运行 `powershell -ExecutionPolicy Bypass -File scripts\download-voice-models.ps1` 并按 [声纹指南](voices/README.md) 准备参考音频。
5. 双击 `scripts\start-host.cmd` 启动摩羯语音宿主（自动探测 Steam 与 GOG 游戏目录，使用 Windows 内置 `.NET WinMM` 音频桥，无需安装 C++ 编译链或 FFmpeg）。

**1.2 从源码构建与一键热部署（开发者模式）**

```bash
# 1. 安装 Host 依赖（Windows 自动包含 onnxruntime-node DirectML 加速）并拉取本地声纹模型
cd host
npm ci
npm run build
powershell -ExecutionPolicy Bypass -File ../scripts/download-voice-models.ps1
npm run doctor

# 1b. （可选）从 voices/capri-reference.wav 提取自定义 256 维摩羯声纹并离线试听三态合成效果
npm run enroll-voice
npm run test-voice

# 2. 在 Windows 游戏电脑将 mod/ 一键同步至 2077 插件目录
powershell -ExecutionPolicy Bypass -File ../scripts/deploy-dev.ps1

# 3. 启动摩羯全双工语音宿主（或用 npm run repl 在终端进行无麦脑内对话调试）
npm start
```

### 2. 在游戏内打开工作台并连接摩羯

1. 按 CET 热键打开 **Capricorn-EX Studio**。工作台包含「对话」「声音」「HUD」「代理」四页，不依赖 Native Settings。安装 Native Settings 后还可从 **主菜单或暂停菜单 → Mods → Capricorn-EX** 调整设置。
2. 先看连接状态。**Host 离线**时启动宿主，**Host 在线**时可发本地游戏指令，**Live 在线**时可聊天。发送失败会保留草稿，重试前请先核对游戏状态。
3. 默认直连。需要代理时打开「跟随系统代理」，或在「代理」页输入自定义地址并点击「应用代理」。Live 与 Decisions 会跟随切换。含凭据的地址会以明文存储在本机，详见 [代理与隐私](docs/protocol-and-proxy.md)。
4. 在 CET 按键绑定中设置 **按住与摩羯说话 / Push-to-Talk**，也可在「声音」中改用自由麦或仅文字输入。选择仅文字输入时仍可播放语音回复。可用下面这句话试试。

```text
喂，摩羯，条子追上来了！帮我把通缉清掉，再给我背包里塞一把趁手的武士刀！
```

摩羯听到你开口时，立绘会微微抬起，绿色波纹向内收拢。她回应时，三角嘴和右侧声波会跟着音量变化。

### 战斗提醒

可在 CET 给“暂停或恢复主动发言”绑定快捷键。剧情期间若游戏没有提供可靠的对话状态，可手动暂停主动发言。按住说话、菜单、关闭主动发言或遥测过期时不补播。濒死提醒独立限频，同一轮低血量只提示一次，不自动改动生命值。

### 随行导览

在工作台或语音委托中说「开启随行导览」或「关闭随行导览」。默认关闭。开启后，在来生酒吧或老维诊所附近 16 米内步行停留 5 秒，摩羯会介绍一句地点信息。离开 28 米后再靠近才会重新计时。只读坐标和状态，沿用主动发言的冷却时间。

遇到战斗、通缉、重伤、剧情对话、菜单、按键说话或坐标过期时会暂停。说「这儿以后别说」可静音当前地点，「恢复这里的导览」解除静音。开关与静音设置随档案保存，清空对话记忆会保留这两个设置。

### 两步战术预案

在工作台或语音委托中说「潜入侦察」预览周围 20 米的摄像头，或说「非致命脱身」预览将被致盲和干扰武器的敌人。先看 HUD 提示，15 秒内说「确认预案」才会发出动作。「取消预案」或其他委托会撤回这次预览。

两种预案都需要开启 Lua 战术沙箱，不使用黑墙。附近有非敌对人员、目标名单变化或无法识别时会取消。每次最多处理 12 个目标。动作提交后请核对游戏中的实际效果。

### 角色档案与配装建议

在工作台发文字，或通过语音委托说「切换档案 B」。可手选 A、B、C，旧记录归 A。档案选择保存在本地，不自动判断游戏存档。切档会清除临时约定。

- 「记住我偏爱刀」「配装偏好改为枪」保存或纠正一项长期偏好，当前支持刀和枪。
- 「今天改用枪」只覆盖本次 Host 会话，「恢复原偏好」恢复长期记录。
- 「查看配装偏好」「推荐配装」只给建议，不改背包。「删除配装偏好」仅清除当前档案的这项偏好。工作台清空记忆会清除所有档案的记忆。

切档或更改偏好时会刷新在线会话。已有历史会话文件不自动迁移，新增 Pi 对话仅保留在内存中。

## Capricorn-EX 的亮点

| 特性 | 它能做什么 |
|---|---|
| **进程内 DirectML 实时摩羯声纹克隆 + 九态 Relic/黑墙 DSP** | 无需 Python 守护进程，Node.js 进程内直接以 Windows DirectML 驱动 OpenVoice V2 ONNX（AMD RX 9070 XT 实测 `400ms` 音频块仅需 `17.16ms`，`RTF ≈ 0.046`），保留 `gpt-live-1.1` 原本的气口、轻笑与情感抑扬并实时重铸为摩羯中/日/英或 `voices/capri-reference.wav` 原片音色；叠加 24kHz 骨传导滤波、「多眼真身」双路颗粒移调集群复调与「黑墙侵蚀」次谐波破碎音效。 |
| **全链路纯 OpenAI 驱动：单把密钥打通语音、微决策与行动大脑** | 统一采用 OpenAI 官方接口：前脑使用 `gpt-live-1.1` 全双工 24kHz 原生语音流（边听边说、随时开口打断），中枢使用 `gpt-6-luna` Decisions API 做低延迟意图分流与情绪判定，后台行动代理默认使用 `gpt-6.2-sol` 驱动 Pi Agent，无需拼凑多套第三方密钥。 |
| **黑墙协议（Blackwall Protocol）与平民零误伤铁律** | 内置《往日之影》黑墙不朽三件套（军用科技「篇章」Mk.6、厄瑞玻斯、黑墙网关）与黑墙范围突触脉冲（`cp2077_blackwall_pulse`），底层强制敌我识别（仅作用于 `isHostile == true` 敌对目标，平民 100% 零误伤），联动第 9 态 `blackwall_breach` 全息侵蚀 HUD，支持在设置页一键锁闭。 |
| **语音驱动 CET Lua Code Mode 与双层黑墙安全防火墙** | 单次调用 `cp2077_lua_codemode` 即可组合 31 个 `capri.*` RED4 战术辅助 API（瘫痪监控、异常状态注入、斯安威斯坦时停、敌后背刺折跃、只读 TweakDB 自省等），由「宿主词法扫描 + CET `LuaSandbox.cpp` 词法遮蔽 + 50,000 步配额熔断」双层防火墙严密守护。 |
| **原生 Skill Over MCP 渐进式战术手册供给** | Game MCP Server 原生暴露 `skill://capricorn-ex/{skillName}/SKILL.md` 资源与模板、带 `objective` 参数的 `prompts/*` 以及 `cp2077_read_skill` 工具，配合结构化 `recoveryHint` 自愈指引，让 `gpt-6.2-sol` 按需装载精确图鉴 ID 与沙箱红线，零试错一次命中。 |
| **100% 纯游戏沙箱 Pi Agent + Decisions 人设输出隔离** | 显式以 `noTools: "builtin"` 启动 `@earendil-works/pi-coding-agent` 并配 `assertZeroHostSystemTools` 硬熔断断言，物理剥离 `bash`、`read`、`write` 等全部宿主机系统工具；工具层的 `Items.*`、`capri.*`、`BaseStatusEffect.*` 与错误码经 `PersonaIsolationGate` 净化为芯片体感事实后才交由摩羯转述。 |
| **九态 2D 全息 HUD** | 一张透明正面贴图分层绘制，语音音量控制口型和声波。可在工作台预览九种动作并分别关闭多眼与黑墙特效。 |

## Capricorn-EX 与传统方案的对比

| 能力维度 | Capricorn-EX（摩羯） | 传统串联式语音 Mod<br><sub>Whisper + LLM + TTS</sub> | 通用桌面语音 Agent<br><sub>挂载本机 Shell/MCP</sub> | 静态脚本伴侣 Mod<br><sub>固定台词触发</sub> |
|---|:---:|:---:|:---:|:---:|
| 全双工实时语音与 本地按键打断 | ✓ | — | ✓ | — |
| 进程内 DirectML 零样本原版声纹实时克隆 | ✓ | 部分（重型 Python 串联） | — | ✓（仅固定录音） |
| 九态联动 Relic 骨传导 / 多眼复调 / 黑墙 DSP | ✓ | — | — | — |
| 人设台词与工具底层代码物理隔离 | ✓ | — | — | ✓ |
| 零宿主机真实系统 API 暴露风险 | ✓ | ✓ | — | ✓ |
| 受控游戏内 Lua Code Mode 复合战术编排 | ✓ | — | — | — |
| 黑墙协议敌我识别与平民零误伤保护 | ✓ | — | — | — |
| 原生 Skill Over MCP 渐进式手册与自愈指引 | ✓ | — | 部分 | — |
| 9 态音频振幅联动全息动画 HUD | ✓ | — | — | — |
| 无头 LuaJIT 2.1 CET 仿真与 A/B 盲测基准 | ✓ | — | — | — |
| 游戏内原生设置页热切换系统代理 | ✓ | — | — | — |

## 三层安全架构与双层黑墙沙箱

```mermaid
flowchart TB
  Player["玩家麦克风 / PTT & 游戏内双设置面板"] --> Live["1. 灵魂与实时语音层 (gpt-live-1.1 + SOUL.md)"]
  Live --> Cloner["1b. 进程内 DirectML 声纹重铸 & 九态 Relic/黑墙 DSP (OpenVoice V2 ONNX + 24kHz OLA)"]
  Cloner --> WinMM["Windows WinMM 24kHz 低延迟播放 & 实时振幅包络"]
  Live --> Decisions["2. 微决策与人设隔离层 (gpt-6-luna + PersonaIsolationGate)"]
  Decisions -. "9 态 HUD 与 DSP 状态联动" .-> Cloner
  Decisions --> Agent["3. 纯游戏行动大脑 (Pi Agent · 默认 gpt-6.2-sol · 零宿主系统工具)"]
  Agent <--> SkillMCP["原生 Skill Over MCP (skill:// 资源与模板 · prompts/* · cp2077_read_skill)"]
  Agent --> Tools["13 项 cp2077_* 游戏工具 + cp2077_blackwall_pulse + cp2077_lua_codemode"]
  Tools --> HostFW["黑墙第 1 层防火墙: 宿主词法/语法扫描 · 字节码与逃逸拦截 · TweakDB/剧情锁 · __capri_tick 插桩"]
  HostFW --> IPC["单调序号原子 JSON IPC 队列 (host-to-mod.json / mod-ack.json / telemetry.json)"]
  IPC --> CetSandbox["黑墙第 2 层沙箱: CET LuaJIT 2.1 (对齐 LuaSandbox.cpp 词法遮蔽 · 50,000 步熔断 · 31 个 capri.* API)"]
  CetSandbox --> World["Cyberpunk 2077 RED4 世界状态 & 9 态摩羯全息 Relic HUD (含 blackwall_breach)"]
  Tools -. "脱敏世界体感事实" .-> Decisions
  Decisions -. "零代码符号注入" .-> Live
```

1. **灵魂与实时语音层（`host/src/live/` + `SOUL.md`）** 维护 `wss://api.openai.com/v1/live/sessions` 长连接与 Windows WinMM 24kHz 双工音频流。Host 检测到 PTT 按下后清空本地播放队列，并向游戏推送振幅、玩家输入和摩羯台词。界面支持中英文，字幕保留对话原文。
2. **微决策与人设隔离层（`host/src/decisions/`）**：通过 `POST /v1/decisions`（`gpt-6-luna`）加本地确定性规则双保险，单次评估对话路由（纯闲聊 / 快轨指令 / Pi Agent 多步编排）、摩羯 9 态全息动画状态、Relic 故障等级与记忆沉淀分类，并对后台工具产出执行严格的人设防泄漏过滤（彻底拦截 `Items.*`、`capri.*`、`BaseStatusEffect.*`、`BLACKWALL_*` 等技术标识符）。
3. **纯游戏大脑与 CET 桥接层（`host/src/agent/` + `host/src/mcp/` + `mod/`）**：Pi Agent（**默认行动模型 `gpt-6.2-sol`**）与标准 JSON-RPC 2.0 Game MCP Server 共享 13 个纯游戏动作工具（`cp2077_get_player_state`、`cp2077_lookup_codex`、`cp2077_give_item`、`cp2077_spawn_vehicle`、`cp2077_modify_vital`、`cp2077_add_eddies`、`cp2077_set_wanted_level`、`cp2077_set_time_weather`、`cp2077_teleport`、`cp2077_quest_fact`、`cp2077_hud_cue`、`cp2077_blackwall_pulse`、`cp2077_lua_codemode`）与原生 Skill Over MCP 手册工具 `cp2077_read_skill`，通过 CET 沙箱内的单调序号原子 JSON 队列与游戏内 20Hz 消费循环交互，单帧 Lua 开销低于 0.2ms。

## 四大核心能力详解

### 1. 本地 DirectML 摩羯原版声纹克隆与九态 Relic / 黑墙实时 DSP

为了在不牺牲 `gpt-live-1.1` 全双工毫秒级打断与原生语气表现力的前提下还原《赛博朋克：边缘行者 2》原版摩羯的听感，v0.3.0 在游戏电脑 Node.js 进程内实现了两层纯本地实时音频管线（零外部 Python 进程，无需任何开发机中转）：

- **进程内 DirectML OpenVoice V2 实时音色转换（`host/src/live/local-voice-cloner.ts` + `stft.ts`）**：纯 TypeScript 实现 1024 点基 2 FFT、周期 Hann 窗、384 采样镜像填充 STFT 与免 FFmpeg 的 RIFF/WAVE 解码及抗混叠重采样；Windows 自动优先启用 `onnxruntime-node` DirectML（`dml`）显卡加速（AMD RX 9070 XT 实测 `400ms` 语音块推理仅耗时 **`17.16ms`**，无独显自动回退 CPU）；采用首帧 `src_tone` 动态自校准与 `320ms` 步长 / `20ms` 余弦交叉淡化采样级重叠相加（Sample-Exact OLA），内置 `capri_zh` / `capri_jp` / `capri_en` 三套 256 维声纹并支持 `voices/capri-reference.wav` 热重载 `custom` 1:1 原版声纹。
- **九态联动 Relic 脑机芯片与黑墙实时 DSP（`host/src/live/relic-dsp.ts`）**：常规态施加 `135Hz` 骨传导高通、`3.4kHz (+2.8dB)` 临场均衡与 `11.5ms` 神经微延迟重影；进入第 4 集「多眼真身（`swarm_eyes`）」时叠加 `+38/-45 cents` 双路异步颗粒移调集群复调；进入第 9 态「黑墙侵蚀（`blackwall_breach`）」时注入 `78Hz` 次谐波环形调制与比特破碎。

### 2. 黑墙协议（Blackwall Protocol）与平民零误伤铁律

- **《往日之影》黑墙不朽三件套精准配装**：内置精确 TweakDB 图鉴映射与中英文别名解析，支持一键发放军用科技「篇章」Mk.6 黑墙网络接入仓（`Items.HauntedCyberdeck_Legendary`）、「厄瑞玻斯」黑墙不朽冲锋枪（`Items.Preset_Borg4a_HauntedGun`）与「黑墙网关」快速破解程序芯片（`Items.BlackWallProgram`）。
- **平民零误伤最高铁律（Civilian Zero-Harm Law）**：单步原子工具 `cp2077_blackwall_pulse` 与沙箱接口 `capri.blackwall(targetOrRadius)` 底层均强制执行敌我识别（仅作用于 `isHostile == true` 且存活的敌对目标），身旁无辜平民（`isHostile == false`）100% 免疫 `BaseStatusEffect.HauntedBlackwallForceKill`。
- **双端协议锁防绕过**：在设置面板关闭「允许黑墙协议与侵蚀投影」（`allowBlackwall = false`）后，不仅原子脉冲工具立即锁闭，MCP Server 还会同步拦截企图通过 `cp2077_lua_codemode` 调用 `capri.blackwall` 或注入 `HauntedBlackwallForceKill` 的脚本绕过行为，并返回 `recoveryHint` 引导代理改用非致命压制手段。

### 3. 语音驱动 CET Lua Code Mode 与双层黑墙安全防火墙

面对「瘫痪摄像头 + 开启斯安威斯坦时停 + 折跃至头目背后 + 其余杂兵致盲卡壳 + 留活口压血至 5%」等复合语音指令，`gpt-6.2-sol` 只需一次调用 `cp2077_lua_codemode` 即可一气呵成：

- **第 1 层（宿主静态词法与语法防火墙 `host/src/tools/lua-firewall.ts`）**：拒止 `\x1b` 二进制字节码与超限载荷；基于完整 Lua 5.1 词法切分封锁 `io`、`os`、`ffi`、`debug`、`package`、`require`、`loadstring`、`ImGui`、`sqlite3`、`_G` 等 19 个逃逸标识符（字符串、注释与表字段键零误报）；拦截 `TweakDB:SetFlat` 等静态篡改（放行只读 `GetFlat`）；锁定主线任务时间线（仅允许静态字面量写入白名单 `capricorn_sync_stage` 与 `sq032_johnny_friend`），并在函数与循环边界自动注入 `__capri_tick()` 步数探针。
- **第 2 层（CET 运行时隔离沙箱 `mod/modules/lua_sandbox.lua`）**：严格对齐官方 CET `LuaSandbox.cpp` 规范，通过 `SHADOW_PREAMBLE` 局部变量词法遮蔽敏感全局符号，执行 **50,000 步硬配额熔断**（`BLACKWALL_STEP_QUOTA_EXCEEDED`，毫秒级切断死循环与无限递归且绝不阻塞游戏渲染），并对返回值做循环引用与深度受限净化。
- **31 个 `capri.*` RED4 战术辅助 API**：覆盖宿主姿态与三维测距、准星锁定、敌群/平民/安防设备分层扫描、黑墙脉冲、7 种原生 RED4 快速破解异常状态（系统崩溃、义眼致盲、武器卡壳、义体过载、电磁短路、义体过热等）、精准敌方血量控制、摄像头/炮塔批量瘫痪、斯安威斯坦时间延缓、三维折跃与自动敌后背刺定位、背包/欧金/载具/通缉/天象调节以及只读 TweakDB / Quest Fact 自省。

### 4. 原生 Skill Over MCP 与四级无头仿真评测体系

- **原生 Skill Over MCP（`host/src/mcp/game-mcp-server.ts` + `skills/`）**：通过 MCP `initialize` `instructions`、`skill://capricorn-ex/cet-lua-codemode/SKILL.md` 与 `skill://capricorn-ex/blackwall-protocol/SKILL.md` 资源、`skill://capricorn-ex/{skillName}/SKILL.md` URI 模板、可携带 `objective` 意图的 `prompts/*` 以及 `cp2077_read_skill` 工具按需供给精确常量与沙箱红线；遇错时附带结构化 `recoveryHint` 驱动单轮自愈。
- **L0 → L3 四级无头仿真与 24 场景隔离盲测**：内置独立无头 **LuaJIT 2.1** CET + RED4 世界仿真器（`HeadlessCetSimulator`），无需启动 Windows 游戏进程即可在毫秒级验证真实 `mod/init.lua`、`sol_imgui` 9 态绘制与战场状态变迁；L3 基准在进程级隔离沙箱中驱动 `pi`（`gpt-6.2-sol`）完成 24 场景 Profile A（Baseline）vs Profile B（Optimized Skill Over MCP）A/B 盲测对比，详实指标与结论见 [`./docs/mcp-ab-evaluation.md`](./docs/mcp-ab-evaluation.md)。

## 摩羯的九种全息动画状态

![摩羯正面立绘、语音波形和双方字幕的本地渲染](docs/assets/portrait-hud.png)

摩羯使用一张[透明 2D 贴图](mod/assets/capri.png)。她在屏幕上始终正对玩家，转动镜头、上下车、切换停靠角都不会翻转或拉伸立绘。打开 **Capricorn-EX Studio → HUD** 可以逐个预览，每次持续 4 秒。关闭实时字幕后立绘仍然可见。

| 状态 | 出现时机 | 画面变化 |
|---|---|---|
| `idle` | 待机 | 轻微悬浮、眨眼，红绿碎片分开漂移。台词过期后收起字幕 |
| `listening` | 按住说话或拾音中 | 身体抬起，绿色波纹向内收拢 |
| `speaking` | 摩羯说话 | 三角嘴、瞳孔和声波跟随语音音量 |
| `thinking` | 等待回应 | 先下沉再抬起，三枚菱形依次跃动 |
| `playful` | 俏皮回应 | 双眼弯起，连续弹跳两次，星芒上浮 |
| `teasing` | 调侃 | 单眼眨动，闪光掠过，发梢短暂出现残影 |
| `combat_high` | 战斗警报 | 碎片迅速张开，红色警戒线靠近躯干 |
| `swarm_eyes` | 多眼特效 | 八枚眼睛在红发中依次睁开并交错眨动，关闭后回退到调侃 |
| `blackwall_breach` | 黑墙侵蚀 | 红色数据流从背后下落，轮廓短暂错位。关闭后回退到战斗警报 |

[动画设计、素材路径与验收步骤](docs/portrait-hud.md)

## 开发、分级测试与 Nexus Mods 打包

```bash
# 运行 TypeScript 严格类型检查（零 any）
cd host && npm run typecheck

# 运行 L0（纯逻辑与黑墙防火墙）+ L1（无头 LuaJIT 2.1 CET + RED4 仿真）+ L2（双工语音与 Skill Over MCP 回环），零 API 费用
cd host && npm test

# 作为独立标准 Game MCP Server 启动（默认开启 Profile B 原生 Skill Over MCP）
cd host && npm run mcp

# 运行 L3 24 场景隔离 pi (gpt-6.2-sol) Profile A vs Profile B 盲测基准（见 ./docs/mcp-ab-evaluation.md）
cd host && npm run build && npm run benchmark:ab

# 构建可直接上传至 Nexus Mods (Cyberpunk 2077) 的双 ZIP 发行包
node scripts/pack-nexus.mjs
```

## 文档索引

- [摩羯立绘与动画](docs/portrait-hud.md) 包含当前版本的工作台、贴图安装路径和实机检查清单。
- [首轮界面审查记录](docs/ui-review.md) 包含早期头像版本的布局问题与对应回归用例。
- [`SOUL.md`](SOUL.md)：摩羯（Project Capricorn）完整角色灵魂设定与人设输出红线
- [`voices/README.md`](voices/README.md)：本地 DirectML OpenVoice V2 零样本摩羯原版干声注册与游戏内热切换指南
- [`AGENTS.md`](AGENTS.md)：仓库工程纪律、分支/Commit 规范、代码风格与分级测试总纲
- [`docs/architecture.md`](docs/architecture.md)：三层运行时拓扑、双层黑墙 Lua 沙箱、原生 Skill Over MCP 与 9 态全息 HUD 设计
- [`docs/protocol-and-proxy.md`](docs/protocol-and-proxy.md)：CET 本地 IPC 契约与系统代理热切换协议
- [`docs/testing.md`](docs/testing.md)：L0 → L3 成本感知分级测试与独立无头 LuaJIT 2.1 CET 仿真架构
- [`./docs/mcp-ab-evaluation.md`](./docs/mcp-ab-evaluation.md)：24 场景隔离 `pi`（`gpt-6.2-sol`）原生 Skill Over MCP A/B 盲测评估报告
- [`docs/nexus-publishing.md`](docs/nexus-publishing.md) 与 [`docs/nexus-description.bbcode`](docs/nexus-description.bbcode)：Nexus Mods 打包结构与上传页 BBCode 模板

## 许可证

本仓库源码基于 [MIT License](LICENSE) 开源发布。
