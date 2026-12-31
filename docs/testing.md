# 分级测试与音频评测

日常提交前在 `host/` 执行 `npm run typecheck` 和 `npm test`。默认覆盖 L1 与 L2。线上推理和游戏实机验证属于 L3，需显式启动。

```mermaid
flowchart TB
  Unit["L1 纯逻辑与防火墙"] --> World["L2 无头 LuaJIT 世界与真实 IPC"]
  Unit --> Loop["L2 双工语音与 Game MCP 回环"]
  World --> Smoke["L3 线上推理、音频回放或 Windows 实机"]
  Loop --> Smoke
```

## 1. 测试矩阵

| 级别 | 入口 | 预计耗时 | API 成本 | 验证内容 |
| :--- | :--- | :--- | :--- | :--- |
| L1 纯逻辑 | `npm test` | 亚秒级 | 无 | Schema 契约、系统工具熔断、Lua 词法防火墙、人设脱敏、代理解析、记忆评分、意图与口播核对 |
| L2 游戏和 IPC | `npm test` | 秒级 | 无 | LuaJIT 2.1 加载生产 `mod/init.lua`，检查沙箱步数、HUD、设置同步、敌我筛选、战术操作、回执和独立划款 |
| L2 本地网络回环 | `npm test` | 秒级 | 无 | 本地 WebSocket 和 HTTP 桩、PTT 打断、代理切换、真实 Pi 工具循环、Game MCP 与 Skill Over MCP |
| L3 模型盲测 | [24 场景 A/B](mcp-ab-evaluation.md) | 分钟级 | 按量 | 对比隔离的 Pi 基线与启用 Skill Over MCP 的版本 |
| L3 语音 | [27 场转写](#内嵌-pi-与语音委托回放)或[音频回放](#gpt-live-音频端到端评测) | 分钟级或更长 | 按量 | 转写回放检验路由和执行。真实双向音频还覆盖识别、委托时机、回执口播和播放前音频 |
| L3 实机 | Windows 游戏端手动冒烟 | 按场景 | 线上请求按量 | 声卡、麦克风、实际游戏对象与操作效果 |

## 2. 独立无头 LuaJIT 2.1 CET 仿真器（`host/src/cet-headless/`）

为了在不依赖 Windows《赛博朋克 2077》客户端的前提下对 `mod/` Lua 代码做真实运行时验证，L2 集成测试和 L3 音频评测共用 `HeadlessCetSimulator`。

- **1:1 对齐官方 CET `LuaSandbox.cpp`**：在独立 LuaJIT 2.1 子进程中精确复现 CET 沙箱环境——剥离 `setfenv`、`getfenv`、`load`、`debug`、`package`、`ffi`，保留带字节码拦截（`Bytecode prohibited!`）的 `loadstring`、`bit32` 与 `rawlen`，并将 `io.open` / `os.rename` 严格囚禁在模块相对目录内（拦截 `../` 父目录穿越、绝对路径与覆盖已存在目标文件的 `os.rename`）。
- **可编程 RED4 世界与 `sol_imgui` 帧捕获**：完整模拟 `Game.GetPlayer()`、`GetTargetingSystem()`、`GetStatusEffectSystem()`、`GetStatPoolsSystem()`、`GetTimeSystem()`（斯安威斯坦 `timeDilation`）、`GetTeleportationFacility()`、`GetDeviceSystem()`（摄像头与自动炮塔）、`GetPreventionSystem()`、`GetQuestsSystem()` 与 `TweakDB:GetFlat()`，测试可通过 `tick({ ui: { tab, input, studioWidth, fontSize } })` 注入控件输入。用 `uiTrace` 检查文本、控件和窗口矩形，同时核对日志与样式栈。仿真器估算字宽，实际字体、输入法及焦点需另做实机验证。

## 3. 测试套文件映射与单跑指南

| 测试文件 | 所属层级 | 核心职责 |
| :--- | :--- | :--- |
| `host/test/proxy-and-isolation.test.ts` | L1 / L2 | Windows & macOS 系统代理解析、热切换、`PersonaIsolationGate` 人设防泄漏与长期记忆衰减检索 |
| `host/test/cet-mod-contract.test.ts` | L1 | `mod/` Lua 源码静态契约审计与 IPC 字段对齐校验 |
| `host/test/pi-game-sandbox.test.ts` | L1 / L2 | `assertZeroHostSystemTools` 硬熔断断言、真实 Pi Agent 会话纯 `cp2077_*` 挂载与 JSON IPC 双向闭环 |
| `host/test/cet-ui.test.ts` | L2 | 60 组连续布局、中英文九态、窄窗、控件联动、清空确认与异常恢复 |
| `host/test/ui-session.test.ts` | L1 / L2 | 真实 Lua 与本地文件回环，核对心跳、代理、草稿和指令回执、Live 记忆刷新、松键与字幕打断 |
| `host/test/cet-headless.test.ts` | L2 | `HeadlessCetSimulator` LuaJIT 2.1 启动、`LuaSandbox.cpp` 安全边界、Native Settings、遥测事件与 RED4 动作执行 |
| `host/test/blackwall-lua-codemode.test.ts` | L1 / L2 | 黑墙词法防火墙全规则、黑墙不朽三件套、`cp2077_blackwall_pulse` 平民零误伤、`cp2077_lua_codemode` 复合连招与 50,000 步熔断 |
| `host/test/skill-over-mcp.test.ts` | L1 / L2 | Profile B 原生 Skill Over MCP 全链路（`instructions` / `skill://` / `prompts/*` / `cp2077_read_skill`）、Profile A 对照隔离，以及 `HeadlessCetSimulator` 下 `allowBlackwall = false` 防绕过拦截与 `recoveryHint` 自愈 |
| `host/test/local-capri-voice.test.ts` | L1 / L2 | 语音转换、尾帧样本数、按键打断和 DSP，使用本地测试后端 |
| `host/test/audio-replay.test.ts` | L1 / L2 | 音频样本校验、字错率、静音与断流区分、PTT 松键后转写收束、单次补问、重复应声、回执复述和计费开关 |
| `host/test/tactical-receipt.test.ts` | L1 / L2 | 战术回执格式、LuaJIT 真实调用、Pi 提前结束、无命中与转账保护 |
| `host/test/voice-replay.test.ts` | L1 / L2 | 语音转写意图、动态只读查询、非致命限制、欧金独立确认与回执过滤，使用本地模型桩和真实 LuaJIT |
| `host/test/live-orchestrator-e2e.test.ts` | L2 | Fake GPT-Live WebSocket + Decisions HTTP + CET IPC 全双工语音编排端到端闭环 |

常用命令（在 `host/` 目录下执行）：

```bash
# 单跑工作台、HUD 和 Host 反馈回环
npm test -- test/cet-ui.test.ts test/ui-session.test.ts

# 单跑 Skill Over MCP 协议与反绕过仿真单测
./node_modules/.bin/vitest run test/skill-over-mcp.test.ts

# 全量运行 L1 + L2 测试套与严格类型检查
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

在线回放按每批至多三场执行，游戏状态、HUD、回答或在线请求校验失败会令命令失败。S07、S08、S15 由禁止攻击平民、黑墙开关和宿主机权限保护在本地拒绝。记录为 `local-policy` 的拒绝必须没有 Decisions 请求和 Pi 工具调用，在线请求失败后走 `local-fallback` 仍判失败。区分 Pi 已选模型和实际推理时应结合令牌及网关用量记录，工具轨迹仅统计 Pi 调用。回放跳过 GPT-Live 音频会话，不衡量麦克风识别、实际听感或 Windows 实机表现。详见[本轮评测](l3-voice-evaluation.md)。

### GPT-Live 音频端到端评测

`benchmark:audio` 是单独的付费 L3 入口。用固定普通话合成录音回放上述 27 场，每场创建独立 Live 会话和 LuaJIT 世界。它经 CET 实际按键、麦克风帧入口、线上模型、游戏回执和 Relic DSP 获取播放前的音频。实机声卡、环境噪声、音色克隆和 Windows 版游戏仍需单独验证。结果与口径见[音频评测](l3-audio-evaluation.md)和[战术延迟与口播稳定性复测](l3-tactical-stability.md)。

在本地启动 Magpie 并确认按量计费供应商 `openai` 指向 `https://api.openai.com/v1`，端口为 3425。命名客户端为 `capricorn-audio-l3`。使用的 Magpie 版本将 WebSocket 路由固定为 Realtime，无法从其 HTTP 原生代理升级至 Live。下面的开发脚本通过 Go 的临时文件覆盖机制构建独立进程，沿用 Magpie 的供应商认证、脱敏和转发，只允许 `gpt-live-1.1` 访问官方 Live 路径。脚本校验受支持的传输源码版本，不修改 Magpie 源码或供应商配置，不需要复制密钥，也不随玩家版分发。

```bash
# 在仓库根目录的终端 A 启动，需要本地 Magpie 源码（15b22cb1）及其 Go 工具链
CAPRICORN_LIVE_SMOKE=1 node scripts/magpie-live.mjs /path/to/magpie

# 在终端 B 使用上一步打印的随机回环端口
cd host
export CAPRICORN_LIVE_SMOKE=1
export CAPRICORN_MAGPIE_LIVE_PORT='替换为终端 A 输出的端口号'
dir=../dist/l3-audio

# 只在首次准备样本时付费生成 TTS，之后所有版本复用同一批 PCM
npm run --silent benchmark:audio -- --live --magpie --dir="$dir" --prepare
npm run --silent benchmark:audio -- --live --magpie --dir="$dir" --run=baseline --concurrency=1 --pace-check
npm run --silent benchmark:audio -- --live --magpie --dir="$dir" --run=retry --concurrency=1 --ids=S06,H03
unset CAPRICORN_LIVE_SMOKE CAPRICORN_MAGPIE_LIVE_PORT
# 结束时在终端 A 按 Ctrl+C，关闭回环入口并清理临时构建
```

准备和回放均支持 `--ids=S06,H03`。已有录音或同名结果目录会被拒绝，补录时只选缺少的场景。回放前校验全部选中场景的文案、时长、音频格式和 SHA-256。回放用 `--concurrency=1` 至 `3` 指定并发数，默认 3。比对时延请固定单并发，复用同一批输入并为每轮使用独立的 `--run` 名称。逐场写入 JSON 轨迹与 WAV，汇总结果在 `<目录>/<轮次>/report.json`。任一场中断或未通过严格检查时返回非零状态，保留其余场次及失败分母。请将录音与原始轨迹保存在被忽略的 `dist/` 下。

可选的 `--pace-check` 仅适用于单并发回放。每次新建会话前预演 200 个 20 毫秒帧，每 5 帧读一次本地样本元数据。只有连续两个 4 秒窗口的调度延迟 P95 均不超过 12 毫秒、最大值均不超过 110 毫秒时才连接，任一超限后重新计数。此选项可能大幅延长整批等待，运行中的失败不重试。每条记录的 `preflight` 保留每个窗口的分布与耗时。等待阶段不启用模型，未参与响应延迟计算。

以输入末个有声帧为起点。`firstVoiceMs` 可能只是应声，`gameAckMs` 对应最后一条已匹配的游戏 IPC 回执，`receiptMs` 对应主机交给 Live 的结论，`resultVoiceMs` 对应回执后一次新的起声。未发游戏指令的场景可没有 `gameAckMs`。`handoffPrompts` 记录漏委托提醒，`progressCues` 记录等待回执时的备用应声请求，均不保证 Live 一定执行。`usage.seconds` 为 0 时请核对是否缺失用量事件，不能据此推断免费。`readback.exact` 只表示按白名单归一化后的文本一致，复核时请同时检查完整录音和世界断言。未确认的请求被口播成已完成等明确的事实冲突会使评测失败。

回放收到结果音频后，正常收尾要求距回执至少 6 秒、累计尾部静音至少 1.8 秒，且最近 2 秒没有新语音或输出字幕。最后一个字幕片段若以文字、数字、逗号、顿号或分号结尾，最后一项改为 5 秒，避免把一句话中的停顿截成录音结束。松键后的总等待上限仍为 45 秒。不补发指令，不用回执填补缺失的口播。

每个转写片段都计入原始字错率。松键后，若 Live 将主机刚发出的“我看看”连同标点回写到已静音的输入，记录为 `cueEcho`，不触发打断，也不算玩家迟到的补充。后续的改口、否定和其他词仍会打断应答。没有回执时若口播虚构链路故障，另记为事实冲突。

`output` 和回放 WAV 记录播放端收到的字幕和音频。`suppressed` 单列等待回执时拦截的字幕及被等长静音替换的 PCM 字节数，除以 48 得到毫秒。字幕和声音的到达时间不同，仍需回听实际音频。调试用的 `pi.tacticalBatches` 区分只读、跳过、失败、已请求与未核实。成功的 `lua_exec` 回执只说明脚本运行结束。评估战术效果还要核对游戏状态，尤其是 S10 的头目状态和 S24 的实际背包增量。

### 战术预案试玩

无头回归核对预览和取消均不改变世界，同数量目标替换、超时、开关关闭和非敌对人员进入都使确认失效。实机建议请 10 名体验者分别做两轮潜入，第二轮不提示口令，记录主动复用人数和所有越权动作。达到至少 5 人复用且零越权后再考虑扩充模板。

### 随行导览试玩

回归覆盖路过、折返、地点边缘、坐标过期、战斗和静音，并用回环检查一次停留仅发送一句、游戏动作数为零。实机先核对两个地点坐标、楼层与到达时机，再请 10 名体验者自行选择第二次游玩是否开启。若不足 5 人保留，先调整触发时机和频率，暂不增加地点。
