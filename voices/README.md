# 摩羯（Capri）本地声纹与原版参考音频目录

本目录由 Windows 游戏电脑进程内 `onnxruntime-node`（优先启用 **DirectML** 硬件加速，自动兼容 AMD / NVIDIA / Intel 显卡与 CPU 回退）驱动，零外部常驻进程：

1. **首次下载本机 OpenVoice V2 ONNX 权重（约 160 MB，MIT 许可）**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File ..\scripts\download-voice-models.ps1
   ```
2. **开箱即用三套摩羯少女声纹**：
   - `capri_zh`（默认）：摩羯·中配灵动少女声纹
   - `capri_jp`：摩羯·日版古贺葵风元气少女声纹
   - `capri_en`：摩羯·英版 Brittany Lauda 风叛逆少女声纹
3. **一键导入任意《边缘行者 2》原版摩羯台词干声（`custom` 模式）**：
   - 准备一段 **10–30 秒** 无背景音乐的原版摩羯纯净对白（支持 `.wav` / `.mp3` / `.flac`）：
     - 直接把音频文件拖拽到 `..\scripts\enroll-voice.cmd` 图标上松手；或将其命名为 `capri-reference.wav` 放入本目录。
   - 在游戏内 **Mods -> Capricorn-EX -> 原版摩羯声纹与记忆** 中将声纹克隆切到 **「自定义原版干声 (voices/)」** 即可免重启热生效。
