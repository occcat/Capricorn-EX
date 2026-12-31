# 摩羯正面立绘与动画

![工作台 HUD 页面和摩羯说话状态](assets/studio-portrait.png)

上图在 macOS 上由 LuaJIT 2.1、插件 Lua 和 Dear ImGui 1.91.1-docking 本地渲染。背景、音量和对话用于演示。实机字体与游戏背景可能不同。

## 使用与修复

- 在 **Capricorn-EX Studio → HUD** 点击任意状态，预览从下次绘制开始，持续 4 秒。隐藏 HUD 时也可预览，结束后恢复原设置。
- 在原生设置中点击「循环预览摩羯全息动画」可顺序切换。两个入口共用[九种状态](../README.md#摩羯的九种全息动画状态)，跳过已禁用的多眼或黑墙特效。
- 若只见字幕，请检查 `bin/x64/plugins/cyber_engine_tweaks/mods/CapricornEX/assets/capri.png`。从当前插件包恢复此文件，再在工作台的 HUD 页面点击「重新加载立绘」。图片加载失败时仅记录一次错误，字幕与设置仍可用。

## 始终面对玩家

[立绘](../mod/assets/capri.png)由用户提供的单帧画面去背景并补齐截断的碎片，保留红发、绿框蓝瞳、三角笑和独立悬浮的闪电。原始截图不随插件分发。贴图为 1254 × 1254 的 8 位 RGBA PNG，换图时需要同时校准采样矩形和眼口坐标。

[界面](../mod/modules/hud.lua)决定停靠位置、字幕和预览状态。[动画模块](../mod/modules/portrait.lua)在屏幕空间绘制主体、左右红色碎片和左侧绿色闪电。各层沿原图的透明间隙取样。绿色闪电折弯处的相邻区域使用相同位移，避免拉断轮廓。所有区域只作二维平移和等比缩放。两轴纹理坐标从小到大，镜头、玩家朝向和视场角都不参与计算。

每种动作都有按秒记录的高度和碎片间距关键帧。切换状态时从当前姿态过渡，眼睛和嘴跟随主体。说话时使用 Host 已发送的音量，起音与收音的平滑时间常数分别为 42 和 140 毫秒。口型表示声音强弱，不区分音素。多眼、警戒线与黑墙数据流保留中央的脸，特效不会转动立绘或摇晃全屏。

第一次显示时从 Mod 本地路径读取一张贴图，在缩放改变时更新绘制尺寸，关闭插件时释放纹理。对应 CET 接口见 [Lua 沙箱中的 LoadTexture](https://github.com/maximegmd/CyberEngineTweaks/blob/v1.38.0/src/scripting/LuaSandbox.cpp#L287-L304) 和 [Image、纹理尺寸与释放接口](https://github.com/maximegmd/CyberEngineTweaks/blob/v1.38.0/src/scripting/Texture.cpp#L9-L21)。

## 验收

1. 在 `host/` 运行 `npm run typecheck` 和 `npm test`。[动画回归](../host/test/portrait-animation.test.ts)在真实 LuaJIT 回调上检查四角、四个玩家朝向和九种状态。对同一时刻的绘制结果比较贴图位置、比例和正向采样，另测不同帧率、语音包络、特效开关和资源恢复。
2. [布局回归](../host/test/cet-ui.test.ts)覆盖 5 种分辨率、4 个停靠角、3 档缩放，以及中英文和长字幕。无头仿真器读取 PNG 元数据并记录绘制参数，不调用显卡。
3. Windows 实机验收时，依次预览九态，在第一人称和载具镜头中各转一圈，检查脸部方向、碎片透明边缘、状态切换与中文台词。切换 0.6 和 1.6 倍缩放，再关闭字幕和两种特殊效果。最后重载 CET 脚本确认贴图恢复。
