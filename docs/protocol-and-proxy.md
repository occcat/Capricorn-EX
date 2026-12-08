# 本地 IPC 契约与系统代理热切换协议

## 1. CET 沙箱内原子文件 IPC（`mod/ipc/`）

Cyber Engine Tweaks v1.38+ 的 Lua 沙箱仅允许读写当前 Mod 目录下的相对路径文件。`host/` 自动定位 `<Cyberpunk 2077>/bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/ipc/` 并通过原子临时文件重命名交换数据：

| 文件名 | 写入方 → 读取方 | 更新频率 / 语义 |
| :--- | :--- | :--- |
| `telemetry.json` | `mod` → `host` | 2Hz 节流写入玩家生命、坐标、区域、战斗/通缉状态、当前武器与载具快照，以及边沿事件列表 |
| `mod-settings.json` | `mod` → `host` | 玩家在 2077 游戏内设置页修改代理模式、拾音方式、音色或主动吐槽频率时立即写入 |
| `host-to-mod.json` | `host` → `mod` | 携带单调递增 `seq` 的动作指令队列与实时 HUD 状态（当前动画、音频包络 `audioLevel`、双语字幕） |
| `mod-ack.json` | `mod` → `host` | 回传已执行的最新 `ackSeq` 与每条游戏动作的结构化执行结果 |

## 2. 游戏内代理模式与「一键跟随系统代理」

Mod 设置页提供三种网络代理模式，**出厂默认为 `direct`（直连，不做任何默认端口配置）**：

1. **`direct`（默认直连）**：所有 OpenAI HTTPS 与 `wss://` 请求直接连接官方端点，忽略环境变量中的残留代理。
2. **`system`（一键跟随系统代理）**：
   - **Windows**：实时读取注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 中的 `ProxyEnable`、`ProxyServer` 与 `ProxyOverride`（支持 `127.0.0.1:7890`、`http=127.0.0.1:7890;https=127.0.0.1:7890` 等常见格式，自动补全 `http://` 协议头），未开启注册表系统代理时回退读取进程环境变量 `HTTPS_PROXY` / `HTTP_PROXY`。
   - **macOS（开发机联调）**：解析 `scutil --proxy` 的 `HTTPEnable` / `HTTPSEnable` 与对应端口，回退读取环境变量。
3. **`custom`（自定义代理）**：使用用户在设置中显式填写的 `http://host:port` 代理地址。

当 `mod-settings.json` 中的代理配置发生变更时，`ProxyController` 立即重新解析目标代理 URL 并原子替换 HTTP `CONNECT` Agent，后续所有 Decisions 请求、Pi Agent 请求及重连/新建的 GPT-Live WebSocket 均自动走新代理通道，无需重启游戏。
