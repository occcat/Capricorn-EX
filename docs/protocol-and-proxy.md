# 本地 IPC 与代理切换

## 文件与时序

Host 定位 `<Cyberpunk 2077>/bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/ipc/`。Lua 使用 Mod 内的相对路径读写 JSON。Host 用 Zod 解析输入，保留上次有效的设置与遥测，输出先写临时文件，再重命名替换快照。Lua 直接写入自己的文件，读取方需容忍写入中间态。

| 文件 | 方向 | 内容 |
| --- | --- | --- |
| `telemetry.json` | Mod → Host | 启用同步时约每 500 毫秒提交世界快照与近期事件 |
| `mod-settings.json` | Mod → Host | 设置、按键状态、文字请求及清空记忆的序号 |
| `host-to-mod.json` | Host → Mod | 在线状态、代理摘要、`studio` 回执、`hud` 与动作队列 |
| `mod-ack.json` | Mod → Host | 最新的 `ackSeq` 和按序号、动作名匹配的执行结果 |

Host 约每 120 毫秒轮询，空闲时每 1.5 秒刷新心跳，正常关闭时写离线快照。Mod 约每 50 毫秒轮询。Host 主动离线、快照时间超过 5 秒或明显超前时，Mod 清除旧字幕和状态，跳过旧动作。文件短暂不可读时，Mod 只在最近一次有效心跳的时限内沿用状态。

## 工作台与回执

- `studio.live` 区分 `unavailable`、`connecting`、`ready` 和 `error`。`hostOnline` 表示本地进程在线，`studio.audioEnabled` 表示本机音频桥已启动。仅文字输入会阻止上传麦克风音频，仍可能播放语音回复。
- 按住说话时，Mod 约每 500 毫秒刷新 `pttPressed`。Host 在长请求期间仍轮询松键状态，按键快照超过 2.5 秒即停止放行 PTT 输入。
- 在一次按住说话期间，Live 的静音下行帧不切断转写。Host 暂存首个客户端委托，等到松键至少 1100 毫秒且最近 240 毫秒未收到新转写后再下发，重复委托不会重复写入。下次按键、模式切换或断线会丢弃尚未下发的委托。该窗口无法保证极迟的改口生效，结果不明时请先核对游戏状态。
- Studio 一次只提交一个 `textPromptNonce`。仅当 `studio.textPromptAck` 匹配、`textPromptResult` 为 `accepted` 且原稿未变化时才清稿。`accepted` 表示 Host 已受理，游戏可能仍在处理。不可用、失败、断线或 30 秒未确认时保留草稿。若游戏可能已处理，先核对游戏状态再重试。
- `textPrompt`、`pttPressed` 与预览动画不写入长期设置。发送期间文本会出现在本机 IPC，启用记忆时部分已受理的对话可能写入 Host 的记忆库。
- 清空记忆需在 5 秒内再次确认。Host 按 `clearMemoryNonce` 清除本地长期记忆，持久化后写 `studio.clearMemoryAck`。离线请求在下次握手前处理，在线清除触发 Live 会话重建。清除范围限于本地长期记忆库。
- 游戏动作的序号从当前毫秒时间与已读回执的下一序号中取较大值。超时或撤销会移出队列，但无法撤回游戏已经执行的动作。离线模拟使用 `simulated` 标记，不投递假动作。
- `hud.captionPrimary` 显示摩羯台词，`captionSecondary` 显示玩家输入。兼容字段 `bilingualCaptions` 控制两者的显示，不进行翻译。关闭字幕仍显示连接徽标。

## 代理范围与隐私

默认 `direct` 直连。游戏中的代理配置作用于由 `ProxyController` 管理的 Decisions HTTP 和 Live WebSocket。代理变更会重建 Live 连接。Pi Agent 的模型运行时独立管理网络，不能从工作台徽标推断其路由。

| 选择 | 行为 |
| --- | --- |
| 直连 | 使用默认官方端点，不设置自定义代理地址 |
| 系统代理 | Windows 读取当前用户 Internet Settings 的 `ProxyEnable`、`ProxyServer`、`ProxyOverride`。macOS 读取 `scutil --proxy`。缺失时尝试进程代理环境变量，仍无可用配置则显示系统直连 |
| 自定义代理 | 在 Studio 的「代理」页填写 HTTP 或 HTTPS 地址，例如 `http://127.0.0.1:7890`。不接受路径、查询参数或片段。点击「应用代理」前保留原线路，Host 拒绝时通过 `proxyRejected` 提示 |

`proxySummary` 只发布 `DIRECT`、`SYSTEM`、`SYSTEM (DIRECT)` 或 `CUSTOM`。界面默认遮挡地址，切换页签或关闭工作台会重新隐藏。地址及其中的凭据仍会以明文保存于本机 `data/settings.json` 与 `ipc/mod-settings.json`。共享诊断时避免上传这两个文件。

## 当前世界与回执

CET 在加载和观察到玩家进入或退出世界时更新 `modSession`，并通过遥测发布。Host 读取有效的当前会话后才允许写入。旧遥测只读，请同时升级两端。每条指令携带 Host 会话、世界会话、独立命令 ID、序号、动作与到期时间。Host 按五项身份信息匹配回执，CET 在执行前检查当前世界、有效期及已处理序号。跨存档隔离依赖 CET 观察到玩家离开或重新挂载。

`submitted` 仅表示已提交。余额、生命、通缉和发放装备的库存数量通过游戏接口回读后才标为 `verified`。明确拒绝为 `failed`，超时或回读未确认是 `unknown`，请核对游戏状态，切勿自动补发。离线演示标为 `simulated`。队列清理不能撤销已在游戏中执行的动作。

降级期间快捷动作须完整匹配。清通缉、回血、叫车和发装备等支持用「再」「然后」连接，最多四步。比如「清通缉再给刀」逐条核验，第一步失败或结果未知就跳过后续动作。未确认的金额单独追问。

### 复合委托的执行限制

`lua_exec.args` 新增可选布尔值 `nonlethal` 和 `separateTransfer`，由 Host 根据本轮委托设置，Pi 工具参数不能覆盖。任一限制启用时，脚本通过 `capri.*` 调用游戏功能，沙箱遮蔽直接的 `Game` 入口。前者禁止黑墙脉冲、对应致死效果及把敌人生命值设为零，后者禁止脚本划款或把欧金作为物品发放。请同步更新 Host 与 Mod，旧版 Mod 不执行新增限制。

复合指令只有在包含一笔明确转账时才拆出金额。Pi 收到剩余指令，Host 收到本轮动作工具成功回执并核对会话、存档与开关后才单独提交转账。复合委托没有跨动作事务，部分执行后无法回滚，结果不明时请核对现场。

### 战术预案

独立 IPC 动作 `tactical_preset` 只接受 `preset` 为 `scout` 或 `escape`，可选的 `previewId` 必须是本次预览命令的 UUID。未带 ID 时 Mod 只扫描并暂存一组目标身份、会话、开关和过期时间。确认时先消费授权，再按当前战局重新筛选和比对身份。没有给 Pi 或 MCP 新增工具，预案不接收脚本。Host 和 Mod 分别限时 15 秒。Mod 会话计数文件 `ipc/world-epoch` 属于本机状态，发包不带出。
