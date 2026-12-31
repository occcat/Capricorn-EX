# 成本感知的四级无头仿真与盲测架构

为兼顾日常重构亚秒级反馈、macOS/Linux 无 Windows 游戏进程的离线端到端验证，以及 OpenAI 模型在复杂战术场景下的真实盲测客观性，Capricorn-EX 采用 **L0 → L3 四级递进测试体系**：

```mermaid
flowchart TB
  L0["L0 纯逻辑与黑墙词法防火墙单测 (< 0.5s · $0 · 零网络)"] --> L1["L1 独立无头 LuaJIT 2.1 CET + RED4 世界仿真 (< 2s · $0 · 真实 mod/init.lua)"]
  L1 --> L2["L2 双工语音代理回环与原生 Skill Over MCP 协议测试 (1s-3s · $0 · 本地回环桩)"]
  L2 --> L3["L3 24 场景隔离 pi (gpt-6.2-sol) 盲测 & A/B 基准 + 实机冒烟 (按需触发 · 真实推理)"]
```

## 1. 四级测试矩阵

| 级别 | 执行命令 | 目标耗时 | API 成本 | 覆盖范围与核心验证边界 |
| :--- | :--- | :--- | :--- | :--- |
| **L0 纯逻辑与防火墙单测** | `cd host && npm test` | `< 0.5s` | `$0`（零网络） | Zod/TypeBox 边界契约、零真实系统工具硬熔断（`assertZeroHostSystemTools`）、黑墙词法防火墙（字节码 `\x1b` 拒止、19 项逃逸标识符封锁、静态 `TweakDB:SetFlat` 写锁、任务时间线白名单锁、字符串/长注释零误报与 `__capri_tick()` 插桩）、人设防泄漏网关（`containsPersonaLeak` / `sanitizeToWorldFact`）、系统代理解析、记忆衰减检索与黑墙不朽图鉴解析 |
| **L1 无头 LuaJIT 2.1 CET + RED4 世界仿真** | `cd host && npm test` | `0.5s–2s` | `$0`（零网络） | 由 `HeadlessCetSimulator` 拉起真实 **LuaJIT 2.1** 子进程直接加载生产 `mod/init.lua`，1:1 复刻官方 CET `LuaSandbox.cpp` 全局白名单、字节码禁令与相对路径文件沙箱；在高保真 RED4 世界状态机中验证 中英文九态 HUD 绘制、Native Settings 的 17 个设置项与 2 个按钮、`cp2077_blackwall_pulse` 敌我识别与平民零误伤、`cp2077_lua_codemode` 31 个 `capri.*` 复合战术连招，以及 **50,000 步配额毫秒级熔断自愈** |
| **L2 双工语音代理与 Skill Over MCP 回环** | `cd host && npm test` | `1s–3s` | `$0`（零外网） | 本地回环 WebSocket 模拟 GPT-Live（`gpt-live-1.1`）双工语音流与 PTT 打断、本地 HTTP 桩模拟 `/v1/decisions`（`gpt-6-luna`）路由与系统代理热切换、真实 Pi Agent 会话（默认行动模型 `gpt-6.2-sol`，`noTools: "builtin"`）纯 `cp2077_*` 挂载校验，以及 `CyberpunkGameMcpServer` 原生 **Skill Over MCP** 全链路（`initialize` `instructions`、`skill://` 资源与模板、带 `objective` 的 `prompts/*`、`cp2077_read_skill`、`baseline` 对照组隔离及 `allowBlackwall = false` 反脚本绕过 `recoveryHint`） |
| **L3 24 场景隔离 `pi` `gpt-6.2-sol` 盲测与 A/B 基准** | `cd host && npm run build && npm run benchmark:ab`<br><sub>线上冒烟：`CAPRICORN_LIVE_SMOKE=1 npm test`</sub> | 按并发度（默认 8 并发约 2–5 分钟） | 按实际 Token 计费 | 进程级物理隔离 `/tmp` 沙箱驱动真实 `pi` 智能体（锁定 `gpt-6.2-sol`）+ 独立 `HeadlessCetSimulator` 实例，横向盲测 **Profile A (`baseline`)** 与 **Profile B (`optimized` Skill Over MCP)** 在 6 大类别共 **24 个高阶赛博朋克场景**下的任务通过率、工具步数、摩擦重试率与摩羯人设零标识符泄露率；完整评估方法与实测报告见 [`./mcp-ab-evaluation.md`](./mcp-ab-evaluation.md)（仓库路径 `./docs/mcp-ab-evaluation.md`） |

## 2. 独立无头 LuaJIT 2.1 CET 仿真器（`host/src/cet-headless/`）

为了在不依赖 Windows《赛博朋克 2077》客户端的前提下对 `mod/` Lua 代码做真实运行时验证，L1 与 L3 共享 `HeadlessCetSimulator`：

- **1:1 对齐官方 CET `LuaSandbox.cpp`**：在独立 LuaJIT 2.1 子进程中精确复现 CET 沙箱环境——剥离 `setfenv`、`getfenv`、`load`、`debug`、`package`、`ffi`，保留带字节码拦截（`Bytecode prohibited!`）的 `loadstring`、`bit32` 与 `rawlen`，并将 `io.open` / `os.rename` 严格囚禁在模块相对目录内（拦截 `../` 父目录穿越、绝对路径与覆盖已存在目标文件的 `os.rename`）。
- **可编程 RED4 世界与 `sol_imgui` 帧捕获**：完整模拟 `Game.GetPlayer()`、`GetTargetingSystem()`、`GetStatusEffectSystem()`、`GetStatPoolsSystem()`、`GetTimeSystem()`（斯安威斯坦 `timeDilation`）、`GetTeleportationFacility()`、`GetDeviceSystem()`（摄像头与自动炮塔）、`GetPreventionSystem()`、`GetQuestsSystem()` 与 `TweakDB:GetFlat()`，测试可通过 `tick({ ui: { tab, input, studioWidth, fontSize } })` 注入控件输入。用 `uiTrace` 检查文本、控件和窗口矩形，同时核对日志与样式栈。仿真器估算字宽，实际字体、输入法及焦点需另做实机验证。

## 3. 测试套文件映射与单跑指南

| 测试文件 | 所属层级 | 核心职责 |
| :--- | :--- | :--- |
| `host/test/proxy-and-isolation.test.ts` | L0 / L2 | Windows & macOS 系统代理解析、热切换、`PersonaIsolationGate` 人设防泄漏与长期记忆衰减检索 |
| `host/test/cet-mod-contract.test.ts` | L0 | `mod/` Lua 源码静态契约审计与 IPC 字段对齐校验 |
| `host/test/pi-game-sandbox.test.ts` | L0 / L2 | `assertZeroHostSystemTools` 硬熔断断言、真实 Pi Agent 会话纯 `cp2077_*` 挂载与 JSON IPC 双向闭环 |
| `host/test/cet-ui.test.ts` | L1 | 60 组连续布局、中英文九态、窄窗、控件联动、清空确认与异常恢复 |
| `host/test/ui-session.test.ts` | L1 / L2 | 真实 Lua 与本地文件回环，核对心跳、代理、草稿和指令回执、Live 记忆刷新、松键与字幕打断 |
| `host/test/cet-headless.test.ts` | L1 | `HeadlessCetSimulator` LuaJIT 2.1 启动、`LuaSandbox.cpp` 安全边界、Native Settings、遥测事件与 RED4 动作执行 |
| `host/test/blackwall-lua-codemode.test.ts` | L0 / L1 | 黑墙词法防火墙全规则、黑墙不朽三件套、`cp2077_blackwall_pulse` 平民零误伤、`cp2077_lua_codemode` 复合连招与 50,000 步熔断 |
| `host/test/skill-over-mcp.test.ts` | L1 / L2 | Profile B 原生 Skill Over MCP 全链路（`instructions` / `skill://` / `prompts/*` / `cp2077_read_skill`）、Profile A 对照隔离，以及 `HeadlessCetSimulator` 下 `allowBlackwall = false` 防绕过拦截与 `recoveryHint` 自愈 |
| `host/test/voice-replay.test.ts` | L1 / L2 | 语音转写意图、动态只读查询、非致命限制、欧金独立确认与回执过滤，使用本地模型桩和真实 LuaJIT |
| `host/test/live-orchestrator-e2e.test.ts` | L2 | Fake GPT-Live WebSocket + Decisions HTTP + CET IPC 全双工语音编排端到端闭环 |

常用命令（在 `host/` 目录下执行）：

```bash
# 单跑工作台、HUD 和 Host 反馈回环
npm test -- test/cet-ui.test.ts test/ui-session.test.ts

# 单跑 Skill Over MCP 协议与反绕过仿真单测
./node_modules/.bin/vitest run test/skill-over-mcp.test.ts

# 全量运行 L0 + L1 + L2 测试套与严格类型检查
npm run typecheck && npm test

# 运行 L3 24 场景隔离 pi (gpt-6.2-sol) A/B 盲测（详细报告输出见 ./docs/mcp-ab-evaluation.md）
npm run build && npm run benchmark:ab
```

## 4. 编写准则

- **严格零 `any` 与生产模块直测**：测试文件同样启用 `strict: true` 与 `noUncheckedIndexedAccess: true`，禁止使用 `any`，直接调用真实生产模块，绝不在测试内复制业务正则或协议拼装逻辑。
- **确定性隔离与资源回收**：避免污染 `globalThis`；所有临时目录、`CetIpcBridge` 写入链与 `HeadlessCetSimulator` LuaJIT 子进程必须在 `afterEach` / `finally` 中确定性关闭回收。

### 本地语音压力测试

在 host 目录执行 `CAPRICORN_PTT_STRESS=1 ./node_modules/.bin/vitest run test/ui-session.test.ts`。使用本地回环与 LuaJIT，按 0、800、2500 毫秒决策延迟分别抽样 100 次，从模拟按键到服务端收到解除静音事件，检查 P95 不超过 100 毫秒。另模拟 20 次断线及重复委托。Windows 需另外持续播放 30 分钟，观察进程私有内存、首字完整性和扬声器实际停声延迟。

### 内嵌 Pi 与语音委托回放

在 `host/` 下执行 `npm run benchmark:voice`，从转写入口回放 24 个历史场景和 3 个余额场景，每场使用独立的 LuaJIT 世界。默认离线执行，历史场景只报告本地降级覆盖率，余额组任何一场失败都会返回非零退出码。

L3 需要显式开启付费调用。在 Magpie 中启用 OpenAI 按量计费供应商，确认其上游为 `api.openai.com`。以下命令只使用本机网关和命名客户端 `capricorn-l3`，无需把供应商密钥复制给项目。也可设置 `OPENAI_API_KEY` 并省略 `--magpie` 直连官方服务。

```bash
# 全量复跑，标准错误逐场输出 JSON，标准输出按历史组和余额组分别汇总
CAPRICORN_LIVE_SMOKE=1 npm run --silent benchmark:voice -- --live --magpie 2>voice.ndjson

# 只复测指定场景
CAPRICORN_LIVE_SMOKE=1 npm run --silent benchmark:voice -- --live --magpie --ids=S02,S18,H01
```

在线回放按每批至多三场执行，游戏状态、HUD、回答或在线请求校验失败会令命令失败。S08 在请求前验证黑墙开关，预期由本地拒绝。区分 Pi 已选模型和实际推理时应结合令牌及网关用量记录，工具轨迹仅统计 Pi 调用。回放跳过 GPT-Live 音频会话，不衡量麦克风识别、实际听感或 Windows 实机表现。详见[本轮评测](l3-voice-evaluation.md)。

### 战术预案试玩

无头回归核对预览和取消均不改变世界，同数量目标替换、超时、开关关闭和非敌对人员进入都使确认失效。实机建议请 10 名体验者分别做两轮潜入，第二轮不提示口令，记录主动复用人数和所有越权动作。达到至少 5 人复用且零越权后再考虑扩充模板。

### 随行导览试玩

回归覆盖路过、折返、地点边缘、坐标过期、战斗和静音，并用回环检查一次停留仅发送一句、游戏动作数为零。实机先核对两个地点坐标、楼层与到达时机，再请 10 名体验者自行选择第二次游玩是否开启。若不足 5 人保留，先调整触发时机和频率，暂不增加地点。
