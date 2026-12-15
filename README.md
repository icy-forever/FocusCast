# FocusCast

FocusCast 是一款开发中的 Windows 离线录屏工具。它的目标是让你按平常的节奏演示操作，录完再根据鼠标点击自动放大关键区域，平滑光标轨迹，并调整画面背景和边距。

**当前版本为 0.1.0 开发预览。** 首页可以选择显示器、窗口或自定义区域，也可以打开已有工程。选好来源后还不能从首页启动录制，时间轴编辑和成片导出也尚未接入。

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
| 录制 | 来源选择、屏幕与音视频采集模块、输入事件记录 | 串起开始、暂停、停止和保存工程的流程 |
| 工程 | 数据校验、迁移、自动保存和媒体重定位 | 录制结束后直接打开新工程 |
| 镜头 | 按点击生成缩放片段，重新生成时保留手动片段，平滑光标轨迹 | 把镜头运动接入播放预览 |
| 画面 | WebGL 2 合成器及独立调试页面 | 接入真实录屏、时间轴编辑和视频导出 |

## 测试与构建

```powershell
npm test
npm run build
npm start
```

`npm run build` 会先做类型检查，再生成 `out/` 下的应用文件。`npm start` 用于预览构建结果，不会生成 Windows 安装包。

默认测试不会运行真实键鼠操作探针。调试采集模块时，请使用无敏感内容的测试环境。输入事件日志 `events.jsonl` 可能包含按键和鼠标操作，提交问题时请先检查日志、录屏、音频和摄像头素材。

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
