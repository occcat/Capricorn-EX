# AGENTS.md

- 默认分支为 `main`。所有特性分支与工作树均基于 `origin/main` 创建，PR 目标分支指向 `main`，默认与 `origin/main` 进行差异对比。
- 保持单向运行时依赖边界：`schema` → `proxy / memory / codex` → `decisions / tools / mcp / agent` → `live / orchestrator / cli`。`mod/`（CET Lua 插件）仅通过强类型 JSON IPC 契约与 `host/` 通信，严禁反向耦合。
- 全链路模型与语音接口**仅接入 OpenAI 官方 API**（GPT-Live、Decisions API 与 OpenAI 模型驱动的 Pi Agent），不得引入第三方专有推理端点。
- **严禁向 Pi Agent 或 MCP 暴露任何真实宿主机系统 Tools API**（如 `bash`、`read`、`write`、`edit`、`grep`、`find`、`ls` 或外部进程执行）；所有工具仅限《赛博朋克 2077》游戏世界内操作，并由启动期安全熔断断言强制守护。
- `AGENTS.md` 需要保证内容精炼、分段明确和始终贯彻落实渐进式披露原则，细节放到 `./docs` 里的 Markdown 文档里做维护（架构分层见 [`docs/architecture.md`](docs/architecture.md)，IPC 与系统代理见 [`docs/protocol-and-proxy.md`](docs/protocol-and-proxy.md)，分级测试见 [`docs/testing.md`](docs/testing.md)，Nexus Mods 发布见 [`docs/nexus-publishing.md`](docs/nexus-publishing.md)）。

## 分支与 Milestone 规范

- 对于每一个小 milestone 都需要在各自的分支上提交 Commit，验证通过后再合入 `main`。
- 分支命名采用最多三个英文单词的短横线连接形式（如 `repo-foundation`、`proxy-and-isolation`、`cet-mod-hud`），不使用 `/` 斜杠或 `feat/`、`fix/` 等类型前缀。

## Commit 与 PR 规范

- 提交 Commit 并按照 Conventional Commits 规范（尽量详细并且强制多行，只包括对改动内容的描述以及理由）填写中文 message，标题格式为 `type(scope): 中文摘要`。
- 合法 `type` 为 `feat`、`fix`、`docs`、`chore`、`refactor`、`test`；`scope` 为可选的单一模块名（如 `repo`、`core`、`proxy`、`decisions`、`agent`、`mcp`、`mod`、`live`、`release`），不使用逗号拼接多模块。
- Commit 多行正文只阐述**本次具体改动了什么**以及**为什么要这样设计的理由**，不堆砌测试流水账或无关套话。

## 代码风格指南

### 通用原则

- 除非具备明确的复用价值或独立边界语义，否则保持逻辑内聚在单一函数内，不要预先拆分一次性辅助函数。
- 在拥有数据的系统边界（IPC 文件解析、OpenAI Decisions 响应、设置同步、工具入参）用 Schema 一次性完成未知数据校验并向内传递强类型值，不在内部调用链重复编写防御性的 `typeof` 与属性存在性检查。
- 尽量减少 `try`/`catch` 的滥用，仅在真正的 I/O 与外部协议边界捕获并转换为结构化状态。
- 禁止使用 `any` 类型；充分利用 TypeScript 类型推断，仅在模块导出签名或语义需要时显式标注类型。
- 优先使用函数式数组方法（`flatMap`、`filter`、`map`）配合类型守卫，减少可变循环状态。
- 仅使用一次的中间值直接内联，减少冗余局部变量。

### 解构与属性访问

避免无意义的解构赋值，优先使用点号访问以保留上下文语义（如使用 `state.player.health` 而非 `const { health } = state.player`）。

### 模块导入

- 禁止给导入重命名起别名（不使用 `import { foo as bar }`），除非出现不可避免的第三方同名类型冲突。
- 禁止星号全量导入（不使用 `import * as Foo`）与行内类型位置的 `import("...")` 引用。
- 重量级可选运行时模块在需要它的分支作用域顶部使用动态导入按需加载。

### 变量与控制流

- 优先使用 `const` 与三元表达式，避免 `let` 重新赋值。
- 避免 `else` 分支，优先使用早返回（Early Return）让主路径自上而下直读；复杂校验分支将支撑细节下沉到主导出函数下方的局部具名辅助函数中。

## 测试架构与验证

- 做测试架构的时候，需要考虑到测试的时间、代价成本，并做分级的测试计划（完整细则见 [`docs/testing.md`](docs/testing.md)）：
  - **L1 极速纯逻辑单测（默认必跑，亚秒级、零网络、零 API 成本）**：覆盖 Schema 校验、零系统工具安全熔断、人设泄漏脱敏网关、系统代理解析与记忆检索评分。
  - **L2 本地回环集成测试（默认必跑，秒级、零付费 Token）**：通过本地临时 IPC 目录与受控回环 WebSocket/HTTP 桩服务验证 `host ↔ CET mod` 协议、代理热切换及 Game MCP 完整闭环，测试真实生产实现而非复制业务逻辑。
  - **L3 线上 OpenAI 与 2077 实机冒烟测试（按需手动触发）**：仅在配置真实 `OPENAI_API_KEY` 或挂载 Windows 游戏电脑《赛博朋克 2077》环境时显式执行，避免日常开发与 CI 产生高昂语音 Token 消耗与长等待。
- 在 `host/` 目录执行 `npm run typecheck` 与 `npm test` 作为每次 Milestone 提交前的标准门禁。
