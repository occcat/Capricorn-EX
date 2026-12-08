# 并行 Worktree 开发、盲测迭代与 PR 交付闭环细则

本文档作为 [`AGENTS.md`](../AGENTS.md) 的渐进式补充文档，规定 Capricorn-EX 仓库的标准分支隔离、小里程碑提交、Sub Agent 并行盲测与 A/B 验证、全中文五要素 PR 交付及无残留清理流程。

## 1. 主工作区隔离、`.gitignore` 检查与英文分支查重

1. **主目录保持干净 `main`**：确保 `.worktree/` 已写入 `.gitignore`，项目根目录始终停留在干净的最新 `main`（`git fetch origin --prune && git pull --ff-only origin main`），以便其他方案随时并行推进。
2. **全英文分支命名与三重查重**：
   - 工作分支统一采用全英文小写短横线格式：`$USER/<capability-slug>`（挂载于 `.worktree/<capability-slug>`），严禁在分支名中使用中文或空白字符。
   - 创建前必须同时校验本地分支（`refs/heads/`）、远端分支（`refs/remotes/origin/`）及 `git worktree list`，确保无任何重名冲突后再执行 `git worktree add -b "$USER/<slug>" ".worktree/<slug>" origin/main`。

## 2. 小里程碑独立提交与中文多行 Conventional Commits

- 每一个小 milestone 必须在当前工作分支上提交独立 Commit，禁止将多个里程碑合并为单次大提交。
- 首行格式为 `type(scope): 中文简明摘要`，首行后空一行再写尽量详细的中文多行正文；**正文只包括对改动内容的描述以及做出该改动的理由**，不包含客套话、流水账或额外签名。

## 3. 并行 Sub Agent 协作、无头 CET 盲测迭代与 A/B Test

- **代码实现 Sub Agent**：使用 `Neon xhigh`（`magpie/cursor/gemini-4-neon@1m#xhigh`），可按无文件交集的模块边界多开并行开发。
- **盲测 Sub Agent**：使用 `Hydrogen xhigh`（`magpie/cursor/gemini-4-hydrogen@1m#xhigh`），在禁用宿主本地文件/Shell 工具、仅挂载 Capricorn-EX Game MCP 服务的零先验隔离目录中多开并行执行盲测，底层直连独立无头 `LuaJIT 2.1` CET 仿真器校验真实 RED4 世界状态。
- **数据驱动迭代与 A/B 验证**：根据盲测轨迹中的工具报错、额外重试轮次与 API 误用持续优化 MCP Tools Schema 与 `Skill Over MCP`，并通过 Baseline（A 组）对优化版（B 组）的并行 A/B Test 验证直至零卡点。

## 4. 全中文五要素 PR、直接合并与零残留清理

1. 完成全量门禁与盲测验证后推送工作分支：`git push -u origin "$USER/<slug>"`。
2. 创建指向 `main` 的 Pull Request（或 GitLab MR），使用中文完整贴上**实现方案、测试方案、测试过程、测试结果、测试结论**五个部分，随后直接合并。
3. 核验工作分支提交已真实进入 `origin/main` 后，彻底移除对应的 `.worktree/<slug>`、本地分支与远端工作分支（不触碰其他并行在途分支），最后在项目主目录的本地 `main` 上执行 `git pull --ff-only origin main` 同步最新状态。
4. 若需求涉及多个独立项目（仓库），每个项目均独立、完整地按上述全流程执行。
