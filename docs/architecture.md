# 架构分层与安全隔离设计

本文档作为 [`AGENTS.md`](../AGENTS.md) 的渐进式补充文档，维护 Capricorn-EX（摩羯）的三层解耦运行时边界、黑墙协议与第 9 态全息 HUD、语音驱动 CET Lua Code Mode 双层安全防火墙，以及原生 Skill Over MCP 协议架构。

## 1. 三层运行时拓扑

```mermaid
flowchart LR
  subgraph Tier1["1. 语音与灵魂表现层 (host/src/live/)"]
    Live["GPT-Live 24kHz 双工会话 (gpt-live-1.1)"]
    Soul["SOUL.md + 长期对话记忆召回"]
  end

  subgraph Tier2["2. 微决策与人设隔离层 (host/src/decisions/)"]
    Router["OpenAI Decisions 路由 (gpt-6-luna)"]
    Gate["PersonaIsolationGate (persona_leak 净化)"]
  end

  subgraph Tier3["3. 纯游戏工具大脑与 CET 桥接层"]
    Pi["PiGameAgent (默认 gpt-6.2-sol · noTools: builtin)"]
    MCP["CyberpunkGameMcpServer (Skill Over MCP)"]
    FW["第 1 层: 宿主词法防火墙 (lua-firewall.ts)"]
    IPC["原子 JSON IPC (ipc/*.json)"]
    CET["第 2 层: CET LuaJIT 2.1 沙箱 + 9 态 HUD (mod/)"]
  end

  Live --> Router
  Soul --> Live
  Router -->|"pi_agent / fast_action"| Pi
  Pi <--> MCP
  MCP --> FW
  FW --> IPC
  IPC <--> CET
  MCP -. "原始工具结果" .-> Gate
  Gate -. "纯净世界体感事实" .-> Live
```

1. **语音与灵魂表现层（`host/src/live/` + `SOUL.md`）**
   - 通过 `wss://api.openai.com/v1/live/sessions` 建立全双工 24kHz PCM16 语音会话（模型默认 `gpt-live-1.1`，开启 `delegation: { type: "client", acknowledgement_delay_ms: 800 }`）。
   - 本层只承载 `SOUL.md` 人格指令、相关性检索召回的长期对话记忆与脱敏后的游戏世界体感事实，绝不直接拼入底层代码标识符、工具 JSON Schema 或报错堆栈。
   - 委托使用同一编号关联等待、执行与回执。按住说话时，收到回执前最多放行一次简短应声。Host 对金额、百分比和已知型号转换中文读法，通过 `<say>` 请求朗读。等待与截断行为见[语音与 IPC 协议](protocol-and-proxy.md)。
2. **微决策与人设输出隔离层（`host/src/decisions/`）**
   - 调用 OpenAI Decisions API（`POST https://api.openai.com/v1/decisions`，模型 `gpt-6-luna`），在本地确定性启发式分类器之上提供低延迟强类型分类：
     - **输入与转写侧**单次评估 `route`（`chat_only` | `fast_action` | `pi_agent`）、`animation`（9 态摩羯全息表情动作，含 `blackwall_breach`）、`glitch_level`（0..3 级 Relic 故障强度）与 `memory_category`（`none` | `preference` | `episode` | `promise`）。
     - **输出隔离侧（`PersonaIsolationGate`）**：剥离后台工具返回的 `Items.*`、`Vehicle.*`、`BaseStatusEffect.*`、`capri.*`、`cp2077_*`、`BLACKWALL_*` 等引擎符号、Lua 脚本片段、三维坐标浮点数与 AI 客服口癖，经 `containsPersonaLeak` 谓词校验零残留后才转为体感提示词回注 GPT-Live。
3. **纯游戏工具大脑与 CET 桥接层（`host/src/agent/` + `host/src/mcp/` + `mod/`）**
   - 内嵌 `@earendil-works/pi-coding-agent`，锁定 OpenAI Provider，默认模型为 `gpt-6.2-sol`。配置 `noTools: "builtin"`，在 `tools` 和 `customTools` 中只注册游戏工具，并排除全部宿主机系统工具。
   - 完整战术批次由 CET 记录实际调用，Host 校验类型并生成“已请求、效果未确认”的回执。符合条件的批次可省去 Pi 的总结轮。单独划款仍须核对全部前置回执。
   - 启动期 `assertZeroHostSystemTools()` 对激活工具列表做白名单硬熔断校验，任何非 `cp2077_*` 前缀或命中 `FORBIDDEN_HOST_SYSTEM_TOOLS` 的工具立即抛出 `SecurityIsolationError` 中止启动。
   - `host/src/mcp/game-mcp-server.ts` 将同一套 `cp2077_*` 游戏工具、只读状态/图鉴资源与原生 **Skill Over MCP** 战术手册暴露为标准 JSON-RPC 2.0 MCP Server。

## 2. 黑墙协议（Blackwall Protocol）与第 9 态 `blackwall_breach` 全息 HUD

### 2.1 黑墙禁忌武装与平民零误伤铁律

- **《往日之影》黑墙不朽三件套**：内置图鉴（`CYBERPUNK_CODEX`）收录精确 TweakDB ID 与中英文语义别名，支持通过 `cp2077_give_item` 或 `capri.giveItem` 零误差发放：
  - 军用科技「篇章」Mk.6 黑墙网络接入仓（Militech Canto Mk.6）：`Items.HauntedCyberdeck_Legendary`
  - 「厄瑞玻斯」黑墙不朽冲锋枪（Erebus）：`Items.Preset_Borg4a_HauntedGun`
  - 「黑墙网关」快速破解程序芯片（Blackwall Gateway）：`Items.BlackWallProgram`
- **平民零误伤最高铁律（Civilian Zero-Harm Law）**：
  - 原子工具 `cp2077_blackwall_pulse` 与 Lua 战术接口 `capri.blackwall(targetOrRadius)` 在施加 `BaseStatusEffect.HauntedBlackwallForceKill` 前强制执行敌我识别（IFF）：仅作用于存活且 `isHostile == true` 的敌对目标，对 `isHostile == false` 的无辜平民目标 100% 跳过或安全拒止。
- **设置面板双向锁闭与防脚本绕过**：
  - 游戏设置项「允许黑墙协议与侵蚀投影」（`allowBlackwall`）同步至 `mod-settings.json` 后，当 `allowBlackwall = false` 时，不仅 `cp2077_blackwall_pulse` 拒绝执行，`CyberpunkGameMcpServer` 还会对 `cp2077_lua_codemode` 入参执行反绕过拦截（阻断 `capri.blackwall` / `capri:blackwall` 与 `HauntedBlackwallForceKill` 调用），并在 `optimized` 模式下返回结构化 `recoveryHint` 引导代理降级为 `capri.collapse` / `capri.blind` 等非黑墙手段。

### 2.2 正面 2D 全息 HUD 与双设置入口（`mod/`）

- **单帧预算保护**：所有网络与音频 I/O 均在游戏进程外的 `host/` 完成；CET `onUpdate` 仅以 20Hz 消费本地 `ipc/` 队列、2Hz 输出玩家遥测快照。
- **九态立绘动画**由 [HUD](../mod/modules/hud.lua) 和[立绘模块](../mod/modules/portrait.lua) 在 `onDraw` 中绘制。动画按时间采样姿态、平滑现有音量信号，按屏幕坐标分层绘制同一张 PNG。镜头和世界坐标不参与投影。
  - HUD 按当前分辨率和字体计算停靠位置与字幕行数。标题、连接徽标与说话人标签随界面语言切换。禁用黑墙时，`blackwall_breach` 回退到 `combat_high`。
  - Host 分别管理短暂动作、对话字幕与战斗警报的时限。Mod 以预览首个绘制帧为计时起点，4 秒后恢复当前状态。实际效果见[立绘与动画](portrait-hud.md)。
- **双入口设置同步（`mod/modules/settings_ui.lua`）** 由 Studio 和 Native Settings 共用默认值、枚举、范围与保存逻辑。原生菜单 `Mods → Capricorn-EX` 注册 17 项设置和预览、清空两个按钮。Studio 独立提供全部设置、文字对话与代理地址编辑。Host 通过 [本地 IPC](protocol-and-proxy.md) 返回状态和回执。

## 3. 语音驱动 CET Lua Code Mode 与双层黑墙安全防火墙

为让宿主行动代理（默认 `gpt-6.2-sol`）在单次工具调用内完成「空间感知 + 条件筛选 + 多步状态注入 + 几何折跃」复合战术，同时彻底杜绝宿主机逃逸、静态存档污染与游戏主线程死锁，`cp2077_lua_codemode` 采用**宿主静态编译审计 + CET 运行时隔离沙箱**双层纵深防御：

```mermaid
sequenceDiagram
  participant Agent as Pi Agent (gpt-6.2-sol)
  participant HostFW as 第 1 层: 宿主词法防火墙 (lua-firewall.ts)
  participant Bridge as CetIpcBridge (JSON IPC)
  participant CetSB as 第 2 层: CET LuaSandbox (lua_sandbox.lua)
  participant RED4 as RED4 Engine / HeadlessCetSimulator

  Agent->>HostFW: cp2077_lua_codemode({ code, intentSummary })
  HostFW->>HostFW: 字节码(\x1b)/体积校验 + Lua 5.1 完整词法切分
  HostFW->>HostFW: 封锁 19 个逃逸标识符 + 静态 TweakDB 写锁 + 任务时间线白名单锁
  HostFW->>HostFW: 括号/控制块配平校验 + 自动注入 __capri_tick() 探针
  alt 违反静态策略或 allowBlackwall=false 绕过
    HostFW-->>Agent: isError=true + violationCode + 结构化 recoveryHint
  else 静态审计通过
    HostFW->>Bridge: dispatchAction("lua_exec", { instrumentedCode })
    Bridge->>CetSB: 原子写入 host-to-mod.json
    CetSB->>CetSB: SHADOW_PREAMBLE 局部遮蔽敏感全局表 + 挂载 31 个 capri.* API
    CetSB->>RED4: pcall 执行脚本 (__capri_tick 每步计数 <= 50,000)
    RED4-->>CetSB: 状态变更 / 超过 50,000 步立即熔断
    CetSB-->>Bridge: 循环引用净化 JSON 结果 -> mod-ack.json
    Bridge-->>Agent: returnValue + logs + stepsUsed (或运行时 recoveryHint)
  end
```

1. **第一层：宿主侧词法与语法静态防火墙（`host/src/tools/lua-firewall.ts`）**
   - **二进制与体积边界**：直接拒绝含 `\x1b` 控制字节的 Lua/LuaJIT 预编译字节码（`BLACKWALL_BYTECODE_PROHIBITED`）与超 16KB 载荷（`BLACKWALL_SCRIPT_TOO_LARGE`）。
   - **零误伤完整 Lua 5.1 词法切分**：精确识别单双引号转义字符串、长括号字面量 `[=[...]=]` 与块注释 `--[=[...]=]`，确保注释/字符串内的敏感词零误报且绝不在字符串内部误插桩；同时区分独立标识符与表构造键/成员访问（如 `{ os = "relic" }`、`meta.os` 正常放行）。
   - **宿主机与 CET 逃逸封锁（`BLACKWALL_SANDBOX_ESCAPE`）**：拦截 `io`、`os`、`debug`、`package`、`ffi`、`jit`、`require`、`dofile`、`loadfile`、`loadstring`、`load`、`setfenv`、`getfenv`、`ImGui`、`sqlite3`、`db`、`spdlog`、`collectgarbage`、`_G` 共 19 个敏感标识符。
   - **静态 TweakDB 写保护（`BLACKWALL_TWEAKDB_MUTATION`）**：封锁 `SetFlat`、`SetFlatNoUpdate`、`CreateRecord`、`DeleteRecord`、`CloneRecord`、`UpdateRecord`（含 `TweakDB["SetFlat"]` 下标调用语法），同时完全放行只读 `TweakDB:GetFlat` 与 `capri.getTweak`。
   - **主线剧情时间线锁（`BLACKWALL_QUEST_TIMELINE_LOCK`）**：拦截动态变量拼装或非白名单剧情写入，`SetFactStr` / `SetFact` / `capri.setFact` 第一个参数必须为静态字符串字面量且属于白名单（`capricorn_sync_stage`、`sq032_johnny_friend`）；任意任务节点的只读查询（`capri.getFact`）不受限制。
   - **语法配平与探针插桩**：校验圆/方/花括号与 `function / if..then..elseif..else / while..do / for..do / repeat..until / end` 严格闭合，并在所有函数体入口、`do` 循环体与 `repeat` 块头部无损注入 `__capri_tick();`。

2. **第二层：对齐官方 CET `LuaSandbox.cpp` 的运行时沙箱（`mod/modules/lua_sandbox.lua`）**
   - **词法级局部遮蔽（`SHADOW_PREAMBLE`）**：官方 CET `LuaSandbox.cpp` 默认移除了 `setfenv`、`getfenv`、`debug` 与 `load`，仅保留禁字节码的 `loadstring`。摩羯沙箱通过外层工厂闭包 `local io, os, require, ..., _G = nil, nil, ...` 在词法作用域彻底遮蔽 19 个敏感符号，仅显式注入 `__capri_tick`、`capri` 与安全 `print`（映射至 `capri.log`）。
   - **50,000 步硬配额熔断器**：每次循环迭代或函数递归触发 `__capri_tick()` 累加步数，一旦超出 `50,000` 步立即抛出 `BLACKWALL_STEP_QUOTA_EXCEEDED` 并在 `pcall` 边界毫秒级回收，确保死循环或无限尾递归绝不卡死 CET 渲染主循环。
   - **31 个 `capri.*` RED4 战术辅助 API**：覆盖宿主实体、三维坐标、空间测距与准星锁定（`player`、`pos`、`distance`、`lookAt`），敌群/平民/全 NPC/安防设备分层扫描（`enemies`、`civilians`、`npcs`、`devices`），黑墙网关脉冲与 7 类原生 RED4 快速破解状态注入（`blackwall`、`applyEffect`、`collapse`、`blind`、`jamWeapon`、`cyberMalfunction`、`electrocute`、`burn`），敌方精准血量百分比控制与摄像头/炮塔分类瘫痪（`setEnemyHpPercent`、`disableDevices`），斯安威斯坦时间延缓与解除（`setTimeDilation`、`clearTimeDilation`），三维折跃与敌后背刺几何定位（`teleport`、`teleportBehind`），宿主生命耐力/物品/欧金/载具/通缉/时间/天象调控（`heal`、`giveItem`、`addEddies`、`spawnVehicle`、`setWanted`、`setTime`、`setWeather`），只读引擎参数与受控剧情节点读写（`getTweak`、`getFact`、`setFact`）以及结构化沙箱日志（`log` / `print`）等 31 项 RED4 战术辅助能力。

## 4. 原生 Skill Over MCP 协议架构（`host/src/mcp/` + `skills/`）

为避免在每轮系统提示词中静态塞入上万字的 RED4 常量表与 Lua API 手册，同时彻底消除大模型盲猜 TweakDB ID 导致的试错摩擦，`CyberpunkGameMcpServer` 实现了完整的 **原生 Skill Over MCP** 渐进式披露协议，并内置 **Profile A（`baseline`）** 与 **Profile B（`optimized`）** 双档位供 24 场景定量盲测（详见 [`./mcp-ab-evaluation.md`](./mcp-ab-evaluation.md)，仓库根路径 `./docs/mcp-ab-evaluation.md`）：

| MCP 协议原语 | Profile B（`optimized`，默认生产档） | Profile A（`baseline`，A/B 对照组） |
| :--- | :--- | :--- |
| **`initialize`** | 完整声明 `tools`、`resources`、`prompts` 三项 capability，并返回含渐进式技能读取指南、平民安全铁律与摩羯人设隔离红线的 `instructions` | 仅声明 `tools` 与基础 `resources`，不返回 `instructions`，不声明 `prompts` |
| **`resources/list` & `resources/read`** | 暴露 `skill://capricorn-ex/cet-lua-codemode/SKILL.md` 与 `skill://capricorn-ex/blackwall-protocol/SKILL.md`（直读 `skills/*/SKILL.md` 全文）及实时遥测/图鉴资源 | 仅暴露基础状态与图鉴 JSON，访问 `skill://` 返回 `-32602` |
| **`resources/templates/list`** | 暴露参数化模板 `skill://capricorn-ex/{skillName}/SKILL.md` | 返回空数组 `[]` |
| **`prompts/list` & `prompts/get`** | 暴露 `capricorn-lua-codemode` 与 `capricorn-blackwall-protocol`，支持传入 `objective` 参数动态组装战术手册与当前宿主语音意图 | 不支持，返回 JSON-RPC `-32601` |
| **`tools/list` & `cp2077_read_skill`** | 14 项 `cp2077_*` 工具：除 13 项游戏动作工具外新增 `cp2077_read_skill`（支持 `"cet-lua-codemode"` / `"blackwall-protocol"` / `"all"`），工具描述内嵌精准技能锚点 | 仅暴露 13 项精简描述的基础 `cp2077_*` 工具，调用 `cp2077_read_skill` 返回 `-32601` |
| **错误反馈与自愈指引** | 工具报错或被黑墙防火墙/协议锁拦截时，在响应文本与 `structuredContent.recoveryHint` 中附带明确可执行的自愈修正方案 | 剥离全部 `recoveryHint` 与结构化诊断细节，仅返回基础错误文本 |
