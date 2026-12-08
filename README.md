<div align="center">

<img src="docs/assets/banner.svg" alt="Capricorn-EX · 摩羯" width="100%" />

**住进你和 V 共用神经回路里的《边缘行者 2》全双工脑内语音伴侣**

<p>
  <img src="https://img.shields.io/badge/Cyberpunk%202077-CET%201.38%2B-FF2A5F?style=for-the-badge" alt="Cyberpunk 2077 CET 1.38+" />
  <img src="https://img.shields.io/badge/Voice-OpenAI%20GPT--Live-000000?style=for-the-badge" alt="OpenAI GPT-Live" />
  <img src="https://img.shields.io/badge/Isolation-OpenAI%20Decisions-22A6F2?style=for-the-badge" alt="OpenAI Decisions" />
  <img src="https://img.shields.io/badge/Sandbox-Pi%20Agent%20Game%20MCP-6C47FF?style=for-the-badge" alt="Pi Agent Game MCP" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3DA639?style=for-the-badge" alt="License MIT" /></a>
</p>

</div>

Capricorn-EX（摩羯）将《赛博朋克：边缘行者 2》中荒坂「灵魂杀手」衍生项目 **Project Capricorn** 创造的数字意识集群 **摩羯（Capri）** 带进《赛博朋克 2077》。她坐在你脑海的副驾驶位上：你可以随时按住说话或自由开口打断她，看她在游戏画面一角的全息 Relic 浮层里眨眼、坏笑或闪过第 4 集的「多眼真身」故障残影，同时让她顺着共用的神经回路直接替你抹掉 NCPD 通缉、往兜里塞一把不朽武士刀「觉」、叫来石中剑超跑，或者把夜之城切进一场霓虹夜雨。

现有的游戏 AI 语音插件大多把「录音转文字 → 调大模型拼工具 → 文字转语音」串成一条笨重的单工流水线：不仅每句话要干等三五秒，工具报错、`Items.Preset_*` 代码和「作为一个 AI 助手」还会直接漏进台词里瞬间出戏，有些甚至把你真实的 Windows 终端权限直接敞开给 Agent。Capricorn-EX 从设计之初就做成了**三层物理隔离**：所有语音流与代理网络留在进程外的轻量 Host，后台工具由**剥离了全部真实操作系统 API** 的 Pi Agent 纯游戏沙箱驱动，而一切技术输出都会先被 OpenAI Decisions 人设隔离层洗成纯粹的脑内体感，再由 `SOUL.md` 赋予灵魂的摩羯亲口说给你听。

## 快速开始

Capricorn-EX 运行在 Windows 10/11《赛博朋克 2077》（Steam / GOG）环境，同时支持在 macOS 开发机上完成全套离线开发、分级测试与 Nexus Mods 发行打包。

### 1. 安装

选一种适合你的方式。

**1.1 从发行包直接安装（Nexus Mods / Vortex / 手动解压）**

1. 确保游戏已安装 **Cyber Engine Tweaks（v1.38+）**；推荐同时安装 **Native Settings UI（v1.96+）** 以开启游戏主菜单原生 `Mods` 设置页（未安装时会自动回退到 CET 控制台内置工作台）。
2. 用 Vortex 安装 `Capricorn-EX-CET-Mod-v0.1.0.zip`，或直接解压到《赛博朋克 2077》游戏根目录（自动落位至 `bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/`）。
3. 解压 `Capricorn-EX-Companion-Host-v0.1.0.zip`，复制 `.env.example` 为 `.env` 并填入你的 `OPENAI_API_KEY`，双击 `scripts/start-host.cmd` 即可（自动探测 Steam 与 GOG 游戏目录，使用 Windows 内置 `.NET WinMM` 音频桥，无需安装 C++ 编译链或 FFmpeg）。

**1.2 从源码构建与一键热部署（开发者模式）**

```bash
# 1. 安装 Host 依赖并执行环境自检
cd host
npm install
npm run doctor

# 2. 在 Windows 游戏电脑将 mod/ 一键同步至 2077 插件目录
powershell -ExecutionPolicy Bypass -File ../scripts/deploy-dev.ps1

# 3. 启动摩羯全双工语音宿主（或用 npm run repl 在终端进行无麦脑内对话调试）
npm start
```

### 2. 在游戏设置页配置代理（可选）并唤醒摩羯

1. 进入《赛博朋克 2077》，打开 **主菜单 / 暂停菜单 → Mods → Capricorn-EX (摩羯)**（或按 CET 热键打开 **Capricorn-EX Studio** 窗口）。
2. **网络代理默认不做任何配置（直连）**。如果你本机开启了 Clash / FlClash / v2rayN 等系统代理，只需在设置页打开 **「一键跟随系统代理」** 开关——Host 会立即读取系统代理并免重启热切换后续全部 OpenAI 请求。
3. 在 CET 按键绑定中为 **「按住与摩羯说话 (Push-to-Talk)」** 绑定顺手的按键（或切到自由麦 VAD），对着麦克风说一句：

```text
喂，摩羯，条子追上来了！帮我把通缉清掉，再给我背包里塞一把趁手的武士刀！
```

摩羯的全息头像会立刻切入倾听声波与神经同步矩阵，一边嘴碎吐槽你的驾驶技术，一边抹平你的 NCPD 通缉星级并把不朽武士刀送进你的背包。

## Capricorn-EX 的亮点

| 特性 | 它能做什么 |
|---|---|
| **全链路纯 OpenAI 驱动：单把密钥打通实时语音、微决策与游戏控制** | 统一采用 OpenAI 官方接口：前脑使用 `gpt-live-1.1` 全双工 24kHz 原生语音流（边听边说、随时开口打断），中枢使用 `gpt-6-luna` Decisions API 做低延迟意图分流与情绪判定，后台使用 OpenAI 模型驱动 Pi Agent，无需拼凑多套第三方密钥。 |
| **忠于《边缘行者 2》原著的 `SOUL.md` 与长期共同记忆** | 完整还原荒坂「摩羯计划」黑客意识集群设定：表面是坐在你“粉扑扑肉脑 CPU”副驾驶上的绯红全息少女，好奇、毒舌、把夜之城当游乐场；底层是缺乏成人道德包袱的战斗算法。跨存档会话自动记忆你的武器流派偏好、共同死里逃生的街区与彼此约定。 |
| **Decisions 人设输出隔离架构：彻底消灭代码术语与 AI 客服腔** | 工具层的 `Items.Preset_Katana_Saburo`、JSON 返回体、坐标浮点数或失败栈绝不会漏进摩羯的嘴里。后台执行结果必须先过 `PersonaIsolationGate` 净化并通过 `persona_leak` 谓词校验，压平为纯粹的芯片神经体感事实后才交由摩羯转述。 |
| **100% 纯游戏沙箱 Pi Agent + Game MCP，零真实系统 Tools API** | 显式以 `noTools: "builtin"` 启动 `@earendil-works/pi-coding-agent`，物理剥离 `bash`、`powershell`、`read`、`write`、`edit` 等全部宿主机系统工具，并配有启动期 `assertZeroHostSystemTools` 硬熔断断言。即使模型被恶意提示词诱导，也只能操作 2077 游戏世界内的白名单接口。 |
| **8 态程序化全息 Relic 动画 HUD，零帧率拖累** | 严格在 CET `onDraw` 周期内绘制摩羯全息形象：呼吸悬浮、倾听声波环、跟随输出音频实时 RMS 振幅跳动的口型与频谱、神经矩阵旋转、俏皮弯眼、毒舌色差残影、战斗赤红脉冲，以及还原动画第 4 集意识空间的「多眼真身」故障闪现（支持在设置页独立关闭）。 |
| **游戏内双设置入口 + 默认直连、一键跟随系统代理** | 原生接入 `Native Settings UI` 主菜单设置页并自带 CET 控制台双面板同步兜底。代理出厂默认直连（零硬编码端口），勾选「一键跟随系统代理」即可实时读取 Windows 注册表 / macOS 系统代理并热更新全部 OpenAI 连接。 |

## Capricorn-EX 与传统方案的对比

| 能力维度 | Capricorn-EX（摩羯） | 传统串联式语音 Mod<br><sub>Whisper + LLM + TTS</sub> | 通用桌面语音 Agent<br><sub>挂载本机 Shell/MCP</sub> | 静态脚本伴侣 Mod<br><sub>固定台词触发</sub> |
|---|:---:|:---:|:---:|:---:|
| 全双工实时语音与随时打断 | ✓ | — | ✓ | — |
| 人设台词与工具底层代码物理隔离 | ✓ | — | — | ✓ |
| 零宿主机真实系统 API 暴露风险 | ✓ | ✓ | — | ✓ |
| 实时操纵 2077 装备/载具/通缉/天象 | ✓ | 部分 | — | 部分 |
| 游戏内音频振幅联动全息动画 HUD | ✓ | — | — | — |
| 跨会话长期对话记忆与一键重置 | ✓ | — | ✓ | — |
| 游戏内原生设置页热切换系统代理 | ✓ | — | — | — |
| 标准 Nexus Mods / Vortex 目录结构 | ✓ | 部分 | — | ✓ |

## 三层安全与人设隔离架构

1. **灵魂与实时语音层（`host/src/live/` + `SOUL.md`）**：维护 `wss://api.openai.com/v1/live/sessions` 长连接与 Windows WinMM 24kHz 双工音频流，按键说话（PTT）按下时在 5ms 内清空本地播放队列实现丝滑打断，实时向游戏内推送语音振幅与双语流式字幕。
2. **微决策与人设隔离层（`host/src/decisions/`）**：通过 `POST /v1/decisions`（`gpt-6-luna`）加本地确定性规则双保险，单次评估对话路由（纯闲聊 / 快轨指令 / Pi Agent 多步操作）、摩羯全息动画状态、Relic 故障等级与记忆沉淀分类，并对后台工具产出执行严格的人设防泄漏过滤。
3. **纯游戏大脑与 CET 桥接层（`host/src/agent/` + `host/src/mcp/` + `mod/`）**：Pi Agent 与标准 JSON-RPC 2.0 Game MCP Server 共享 11 个纯游戏工具（`cp2077_get_player_state`、`cp2077_lookup_codex`、`cp2077_give_item`、`cp2077_spawn_vehicle`、`cp2077_modify_vital`、`cp2077_add_eddies`、`cp2077_set_wanted_level`、`cp2077_set_time_weather`、`cp2077_teleport`、`cp2077_quest_fact`、`cp2077_hud_cue`），通过 CET 沙箱内的单调序号原子 JSON 队列与游戏内 20Hz 消费循环交互，单帧 Lua 开销低于 0.2ms。

## 摩羯的八种全息动画状态

| 状态名 | 触发时机 | 游戏内视觉表现 |
|---|---|---|
| `idle` | 日常待机巡航 | 绯红全息短发随正弦波轻柔呼吸浮动，自然周期眨眼与微弱 Relic 扫描线 |
| `listening` | 玩家按住 PTT 或开口说话 | 青色神经拾音脉冲环向外扩散，眼神切换为高敏青红追踪态 |
| `speaking` | 摩羯实时语音输出中 | 嘴部开合与底部 5 段全息频谱柱跟随 24kHz PCM 实时音量包络同步跳动 |
| `thinking` | 后台检索图鉴或改写游戏状态 | 4 枚青色荒坂数据节点围绕全息核心高速公转 |
| `playful` | 闲聊调侃、刷出好装备 | 弯月笑眼与轻快浮动节奏 |
| `teasing` | 毒舌嘲笑宿主吃瘪或高故障度 | 不对称坏笑半眯眼，叠加青红双色微错位全息残影 |
| `combat_high` | 拔枪进入交火、高星通缉 | 高频赤红警戒光环脉动，眼神凌厉放大 |
| `swarm_eyes` | 宿主濒死重伤或提及灵魂杀手真相 | **第 4 集彩蛋（可在设置关闭）**：剧烈色差抖动，轮廓膨胀为布满 17 只异步眨动猩红与暗金复眼的集群真身 |

## 开发、分级测试与 Nexus Mods 打包

```bash
# 运行 TypeScript 严格类型检查
cd host && npm run typecheck

# 运行 L1（极速纯逻辑单测）+ L2（Fake GPT-Live / Decisions / CET IPC 全链路回环测试，零 API 费用）
cd host && npm test

# 作为独立标准 Game MCP Server 启动（仅暴露 2077 游戏内工具）
cd host && npm run mcp

# 构建可直接上传至 Nexus Mods (Cyberpunk 2077) 的双 ZIP 发行包
node scripts/pack-nexus.mjs
```

## 文档索引

- [`SOUL.md`](SOUL.md)：摩羯（Project Capricorn）完整角色灵魂设定与人设输出红线
- [`AGENTS.md`](AGENTS.md)：仓库工程纪律、分支/Commit 规范、代码风格与分级测试总纲
- [`docs/architecture.md`](docs/architecture.md)：三层运行时拓扑与零真实系统工具沙箱细节
- [`docs/protocol-and-proxy.md`](docs/protocol-and-proxy.md)：CET 本地原子 IPC 契约与系统代理热切换协议
- [`docs/testing.md`](docs/testing.md)：成本感知的 L1 / L2 / L3 分级测试架构
- [`docs/nexus-publishing.md`](docs/nexus-publishing.md) 与 [`docs/nexus-description.bbcode`](docs/nexus-description.bbcode)：Nexus Mods 打包结构与上传页 BBCode 模板

## 许可证

本仓库源码基于 [MIT License](LICENSE) 开源发布。
