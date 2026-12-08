# 架构分层与安全隔离设计

本文档作为 [`AGENTS.md`](../AGENTS.md) 的渐进式补充文档，维护 Capricorn-EX（摩羯）的三层解耦运行时边界、人设输出隔离机制以及零真实系统工具沙箱设计。

## 1. 三层运行时拓扑

1. **语音与灵魂表现层（`host/src/live/` + `SOUL.md`）**
   - 通过 `wss://api.openai.com/v1/live/sessions` 建立全双工 24kHz PCM16 语音会话（模型默认 `gpt-live-1.1`，开启 `delegation: { type: "client", acknowledgement_delay_ms: 800 }`）。
   - 本层只承载 `SOUL.md` 人格指令、相关性检索召回的长期对话记忆与脱敏后的游戏世界体感事实，绝不直接拼入底层代码标识符、工具 JSON Schema 或报错堆栈。
2. **微决策与人设输出隔离层（`host/src/decisions/`）**
   - 调用 OpenAI Decisions API（`POST https://api.openai.com/v1/decisions`，模型 `gpt-6-luna`），在本地确定性启发式分类器之上提供低延迟强类型分类：
     - **输入与转写侧**：一次评估 `route`（`chat_only` | `fast_action` | `pi_agent`）、`animation`（8 态摩羯全息表情动作）、`glitch_level`（0..3 级 Relic 故障强度）与 `memory_worthy`（是否沉淀长期记忆）。
     - **输出隔离侧（`PersonaIsolationGate`）**：剥离后台工具返回的 TweakDB 内部 ID、脚本代码、JSON 括号与客服口癖，经 `persona_leak` 谓词校验合格后才转为体感提示词回注 GPT-Live。
3. **纯游戏工具大脑与 CET 桥接层（`host/src/agent/` + `host/src/mcp/` + `mod/`）**
   - 内嵌 `@earendil-works/pi-coding-agent`（锁定 OpenAI Provider），显式配置 `noTools: "builtin"`、`tools: []` 并屏蔽全部 7 个宿主机内建工具（`read`、`bash`、`edit`、`write`、`grep`、`find`、`ls`）。
   - 启动期 `assertZeroHostSystemTools()` 对激活工具列表做白名单校验，任何非 `cp2077_*` 工具立即触发硬熔断退出。
   - `host/src/mcp/` 将同一套 `cp2077_*` 游戏工具与只读图鉴资源暴露为标准 JSON-RPC 2.0 MCP Server。

## 2. 游戏内 CET 动画与双设置入口（`mod/`）

- **单帧预算保护**：所有网络与音频 I/O 均在游戏进程外的 `host/` 完成；CET `onUpdate` 仅以 20Hz 消费本地 `ipc/` 队列、2Hz 输出玩家状态快照。
- **8 态程序化全息摩羯 HUD**：基于 CET `sol_imgui` 受支持控件与色彩栈，在 `onDraw` 中绘制 `idle`、`listening`、`speaking`、`thinking`、`playful`、`teasing`、`combat_high` 与第 4 集真身彩蛋 `swarm_eyes`（可在设置页独立关闭）。
- **双入口设置同步**：优先挂载 `Native Settings UI` 主菜单 `Mods → Capricorn-EX` 原生设置页，同时内置 CET 控制台独立设置工作台作为无前置软依赖兜底，配置变更实时双向写入 `ipc/` 通知 `host/`。
