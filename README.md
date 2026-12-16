# FocusCast

FocusCast 是一款开发中的 Windows 离线录屏工具。它的目标是让你按平常的节奏演示操作，录完再根据鼠标点击自动放大关键区域，平滑光标轨迹，并调整画面背景和边距。

**当前版本为 0.1.0 开发预览。** 首页可以选择显示器、窗口或自定义区域，也可以打开已有工程。首页已接入 Windows 录制控制与保存后进入预览。可从已保存的工程播放、拖动定位和全屏。已接入基础时间轴编辑。可离线导出 MP4 或 GIF；可编辑摄像头布局、按键显示和打码。Windows 实际设备与长项目性能仍待验收。

## 从源码运行

本地验证环境为 Windows x64、Node.js 24 和 npm 11。在项目根目录执行以下命令。

```powershell
npm ci
npm run fetch:ffmpeg
npm run dev
```

首次安装需要联网获取依赖和 Electron。第二条命令会下载指定版本的 FFmpeg，校验压缩包的 SHA-256，再将 FFmpeg 和 FFprobe 放到 `resources/ffmpeg/`。这两个可执行文件不随源码分发。

启动后，首页底部会显示 FFmpeg 版本、`gfxcapture`、`ddagrab` 和输入钩子的检测结果。想看画面合成效果，可以在开发服务器输出的本地地址后加上 `#/dev/compositor`。这个页面使用模拟画面，可调节背景、圆角、边距和缩放。

## 开发进度

| 模块 | 已有实现 | 接下来要做 |
| --- | --- | --- |
| 录制 | 来源选择、倒计时、暂停/继续/停止、按键记录选项、快捷键、保存并预览 | 验证多屏、真实设备同步和控制条排除，见 [Windows 验收记录](docs/windows-acceptance.md) |
| 工程 | 校验、迁移、自动保存、媒体重定位、最近 20 个工程、未结束录制按完整片段恢复 | Windows 掉电/真实文件锁及恢复多设备轨对齐 |
| 镜头 | 点击生成缩放、保留手动片段、平滑镜头/光标和直接衔接；接入工程预览 | 用 Windows 真实录制素材核验观感和音画同步 |
| 画面 | WebGL 2 画面、光标、点击波纹、聚光灯、运镜模糊；支持按剪切和速度轨预览 | Windows 摄像头设备同步验证 |
| 编辑 | 运镜段拖动、无损分割（S）、区间剪切与恢复、变速、波形、画幅与风格、撤销/重做 | 完善轨道直接拖拽与可访问性 |
| 叠加 | 摄像头四种布局、按键可隐藏、文字/箭头/框/打码及预览定位 | 复杂长工程与真机验收 |
| 预设 | 6 种内置样式、保存/改名/删除、JSON 导入导出、设置新录制默认；仅改变风格 | 用户图片可以导入工程，但不随预设 JSON 打包 |
| 导出 | MP4（H.264 + AAC）与 GIF；复用预览合成器，支持进度、取消、回退软件编码 | Windows 硬件编码及长工程实测 |

## 测试与构建

```powershell
npm test
npm run build
npm start
```

`npm run build` 会先做类型检查，再生成 `out/` 下的应用文件。`npm start` 用于预览构建结果，不会生成 Windows 安装包。

录制的系统声音、麦克风、摄像头与按键记录默认关闭。请显式选用需要的设备，推荐在无敏感内容的测试桌面上录制。

合成工程的 Electron 预览烟测默认关闭。构建后，在准备好 FFmpeg 的机器上设 `FOCUSCAST_PREVIEW_SMOKE=1` 再运行 `npm test -- src/main/project/preview.smoke.test.ts`。它校验打开工程、解码、拖动前后像素一致、跨剪切点、倍速、暂停与编辑。加设 `FOCUSCAST_SMOKE_EXPORT=1` 时，还会用 FFprobe 检查 MP4 和 GIF、核对编码前像素并验证取消清理。加设 `FOCUSCAST_SMOKE_OVERLAYS=1` 时，使用合成第二视频和合成快捷键检验四类叠加层。加设 `FOCUSCAST_SMOKE_PRESETS=1` 时检验样式应用、撤销与实际 JSON 文件往返。加设 `FOCUSCAST_SMOKE_CATALOG=1` 可从首页恢复合成的断录并重开最近工程。加设 `FOCUSCAST_SMOKE_ASSET=1` 则用合成 PNG 验证本地背景与预览/导出复用。加设 `FOCUSCAST_SMOKE_SPLIT=1` 验证读取旧版工程、保留旧文件备份、实际分割/剪切和重开。不采集桌面、鼠标、音频或摄像头。需要时用 `FOCUSCAST_SMOKE_FFMPEG` 指定 FFmpeg 路径，用 `FOCUSCAST_SMOKE_FFPROBE` 指定 FFprobe 路径。

`FOCUSCAST_SMOKE_OFFLINE=1` 在合成流程记录会话是否尝试发出外部请求。真机验收参见 [Windows 验收表](docs/windows-acceptance.md)。

默认测试不会运行真实键鼠操作探针。调试采集模块时，请使用无敏感内容的测试环境。输入事件日志 `events.jsonl` 可能包含按键和鼠标操作，提交问题时请先检查日志、录屏、音频和摄像头素材。

[工作台视觉与复测说明](docs/workbench-ui.md)记录了浅色文档、深色编辑器和紧凑窗口的验收方法。

## 开发文档

Kiro 的原始规格保存在 [`.kiro/specs/focusee-screen-recorder/`](.kiro/specs/focusee-screen-recorder/) 下。目录沿用早期名称，应用名为 FocusCast。

- [需求与验收标准](.kiro/specs/focusee-screen-recorder/requirements.md)
- [架构与接口设计](.kiro/specs/focusee-screen-recorder/design.md)
- [任务进度与依赖关系](.kiro/specs/focusee-screen-recorder/tasks.md)
- [镜头行为的形式化模型](.kiro/specs/focusee-screen-recorder/model.smt2)

在云端继续开发时，可以先读 [AGENTS.md](AGENTS.md)，了解哪些测试不需要 Windows 桌面。

## 源码导航

- [主进程](src/main/)负责设备采集、输入事件、工程存储和权限检查。
- [领域逻辑](src/domain/)处理时间映射、[自动缩放](src/domain/autoZoom.ts)、光标轨迹和画面布局。
- [渲染器](src/render/)负责 WebGL 2 画面合成。
- [界面](src/ui/)使用 React，通过[预加载脚本](src/preload/)和[共享 IPC 接口](src/shared/ipc.ts)与主进程通信。

## 许可证

FocusCast 源码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方依赖和单独下载的 FFmpeg 使用各自的许可证。
