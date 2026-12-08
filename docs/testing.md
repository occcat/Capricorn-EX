# 成本感知的分级测试计划

为兼顾日常重构反馈速度、CI 稳定性与 OpenAI 实时语音 API 的计费成本，测试体系划分为三级：

| 级别 | 执行命令 | 目标耗时 | API 成本 | 覆盖范围与边界 |
| :--- | :--- | :--- | :--- | :--- |
| **L1 纯逻辑单测** | `npm test` | 小于 1s | $0（零网络） | Zod/TypeBox 边界 Schema、Windows/macOS 系统代理解析器、人设泄漏净化器、零真实系统工具熔断断言、记忆衰减检索算法、离线图鉴检索 |
| **L2 本地回环集成** | `npm test` | 1s–3s | $0（零外网） | 临时文件系统模拟 CET `ipc/` 队列读写与 `ackSeq` 幂等消费、本地回环 WebSocket 模拟 GPT-Live `session.started` / `delegation` / 音频流、本地 HTTP 桩模拟 `/v1/decisions` 与代理热切换、Game MCP JSON-RPC 2.0 协议闭环 |
| **L3 实机与线上冒烟** | `CAPRICORN_LIVE_SMOKE=1 npm test` | 5s–15s | 按实际 Token 计费 | 仅在显式提供 `OPENAI_API_KEY` 时验证真实 `/v1/decisions` 与 `wss://api.openai.com/v1/live/sessions` 握手，以及在 Windows 游戏电脑验证 CET 目录部署完整性 |

## 编写准则

- 测试真实生产模块，不在测试文件内复制业务正则表达式或协议拼装逻辑。
- 避免污染 `globalThis`；代理探测、环境变量、文件系统路径与时钟均通过显式依赖参数注入。
