# Nexus Mods 打包与发布指南

Capricorn-EX 采用与 Cyber Engine Tweaks 一致的 **Nexus Mods（Cyberpunk 2077 分区）** 标准目录结构打包，确保同时兼容 **Vortex**、**Mod Organizer 2** 与**手动解压覆盖**。

## 打包命令

在仓库根目录安装依赖并打包。

```bash
npm --prefix host ci
node scripts/pack-nexus.mjs
```

脚本将在 `dist/` 下产出两个干净的发行包（自动剔除 `.env`、`settings.json`、`ipc/*.json`、本地参考音频/大型 ONNX 权重、会话记忆与一切开发缓存）：

1. `dist/Capricorn-EX-CET-Mod-v0.4.0.zip`
   - 内部顶层路径严格为 `bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/...`，玩家使用 Vortex 安装或解压至《赛博朋克 2077》根目录即可生效。
   - `assets/capri.png` 和 `modules/portrait.lua` 必须来自同一版本。缺少贴图时字幕仍能显示，验收时应在 Studio 的 HUD 页逐一预览九种动作。
2. `dist/Capricorn-EX-Companion-Host-v0.4.0.zip`
   - 随 README 附带[立绘与动画说明](portrait-hud.md)及预览图，方便离线检查安装路径和动画表现。
   - 发行包携带 `host/package-lock.json`，不携带 `node_modules`。解压后在 `Capricorn-EX-Host` 目录使用 Node.js 22.19+ 运行 `node scripts/setup-host.mjs` 或双击 `scripts/setup-host.cmd` 完成基础安装与诊断。基础版省略开发依赖和可选运行库。声纹版另加 `--voice`，再准备模型。安装只在包缺失或直接依赖版本不符时调用 npm ci，重新安装会重建发行目录的 node_modules。诊断中的系统代理只显示来源、启用情况与例外规则数量。
   - 包含编译后的独立宿主程序（内置进程内 DirectML OpenVoice V2 实时声纹克隆器与九态 Relic/黑墙 PCM DSP）、`skills/` 原生 Skill Over MCP 技能手册、`voices/README.md` 零样本原版干声注册指南、`SOUL.md`、`.env.example` 以及 Windows 独立辅助脚本 `start-host.cmd` / `download-voice-models.ps1` / `enroll-voice.cmd` / `preview-voice.cmd`（内置 Steam `libraryfolders.vdf` 与 GOG 注册表游戏路径自动探测，以及免编译 `.NET WinMM` 24kHz 音频桥）。

Nexus Mods 上传页面可直接粘贴 [`docs/nexus-description.bbcode`](nexus-description.bbcode) 中的 BBCode 排版文案。
