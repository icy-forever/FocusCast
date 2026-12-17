# Dotcue · 落点｜#21 验收

**评审品牌已进入正式 Electron 应用。** 此分支只改品牌与用户可见的文件建议名。录制器和工作台重排分别由 #23、#24 交付。左边是主分支 b4f6d86，右边是本分支正式程序在云端实际运行的截图，不是 #20 的网页设计稿。

![改前和改后的实际录制台，同为 1440 × 900](home-a-b.webp)

![前后使用同一浅色文档及深色编辑器，两个尺寸](studio-a-b.webp)

![从正式主进程 ICO 资源解出的 16、24、32 像素预检](icon-matrix.webp)

[录制控制路由（模拟状态，实际 Electron）](recording-route.webp) · [检查键盘焦点](keyboard-focus.webp) · [运行时视觉规范](../../DESIGN.md)

## 验过什么

| 项目 | 方法与结果 |
| --- | --- |
| 标题和资源 | 主窗口初始和页面标题都是「Dotcue · 落点」；渲染器载入简化图和矢量字标。构建产物有 ICO 与 PNG，Electron 能解码 256 px PNG，ICO 包含 16/24/32/48/64/128/256 px。无头系统对改前和改后的窗口在构造回调中都返回黑色；页面绘制后，原生背景与 CSS 同为 `#131412`。Windows 冷启动仍需现场检查。 |
| 两档窗口，界面不入片 | 同一 4 秒合成项目，Linux Electron 45 与 SwiftShader；1440 × 900、960 × 600 CSS px；另用 Chromium 参数强制 DPR 1.5。品牌改前改后同一时间的 1920 × 1080 RGBA 摘要一致：浅页 `1321710479`，暗 IDE `-1681914646`。扣除左右黑边，16:9 可见成片约 **636 × 358、430 × 242 CSS px**，本项不改变布局。强制浏览器比例不代替 Windows 系统 DPI 验收。 |
| 数据和输出 | Electron 内部应用名和隔离的用户数据路径未变；从原来的 `Videos/FocusCast/Projects` 路径找回合成断录工程。成片建议名为 `Dotcue.mp4`、`Dotcue.gif`，预设 JSON 往返的建议名为 `Dotcue-preset.json`；自选路径和已有文件不改。实测预览和编码前抽样画面、两种成片格式及取消清理。 |
| 录制路由 | 用合成 IPC 状态，实际 Electron 480 × 148 录制浮窗显示 02:03，模拟暂停后出现「继续」。未触发捕捉权限、真实设备或系统浮窗排除。 |
| 回归 | 构建含四套类型检查通过；默认 **765 项通过、13 项条件跳过**。窗口烟测 DPR 1 / 1.5 通过。全开可选预览烟测首跑在按键遮罩撤销后像素比较失败；基线全开、品牌专注测试、最终品牌完整复跑均通过。保留首跑差异，尚未定位原因。 |

## 复测

~~~sh
npm run build
npm test -- --maxWorkers=2
FOCUSCAST_WORKBENCH_SMOKE=1 npm test -- src/main/project/workbench.smoke.test.ts
FOCUSCAST_WORKBENCH_SMOKE=1 FOCUSCAST_WORKBENCH_SCALE=1.5 npm test -- src/main/project/workbench.smoke.test.ts
FOCUSCAST_PREVIEW_SMOKE=1 FOCUSCAST_SMOKE_EXPORT=1 FOCUSCAST_SMOKE_OVERLAYS=1 FOCUSCAST_SMOKE_PRESETS=1 FOCUSCAST_SMOKE_CATALOG=1 FOCUSCAST_SMOKE_ASSET=1 FOCUSCAST_SMOKE_SPLIT=1 FOCUSCAST_SMOKE_OFFLINE=1 npm test -- src/main/project/preview.smoke.test.ts --maxWorkers=1
~~~

Linux 无头验证使用 FFmpeg 7.1 与隔离的 `FOCUSCAST_SMOKE_NO_SANDBOX=1` 测试开关；正式运行不关闭沙盒。两个真实设备探针始终关闭。录制来源、内容和设备状态均为合成数据。

按 [#27](https://github.com/icy-forever/FocusCast/issues/27) 继续核对 Windows 任务栏、系统菜单/关于面板、100%/150% 系统缩放、多屏、白闪和浮条排除采集。
