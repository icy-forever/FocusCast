# FocusCast 开发指引

## 接手任务

1. 从 [Kiro 任务清单](.kiro/specs/focusee-screen-recorder/tasks.md) 定位任务，结合文末的依赖图检查前置工作。`[-]` 表示进行中，先读已有实现和测试，避免重复开发。
2. 按任务的 Requirements 编号查阅[验收标准](.kiro/specs/focusee-screen-recorder/requirements.md)，再对照[设计文档](.kiro/specs/focusee-screen-recorder/design.md)和现有接口。规格描述的是目标功能，实际进度以代码和验证结果为准。
3. 在原任务清单中更新进度。记录执行过的测试和仍需真机验证的项目。保留原任务编号和依赖关系。

## 云端验证

无桌面环境可先用 Node.js 24 和 npm 11 运行以下命令。跳过安装脚本可避免下载 Electron 桌面程序，适合纯算法和类型检查。

```sh
npm ci --ignore-scripts
npm run typecheck
npm test -- src/domain src/render src/shared
```

例如，任务 6.9 的镜头运动与缩放过渡可以从 [目标层](src/domain/camera/target.ts)、[现有测试](src/domain/camera/target.test.ts)和[镜头模型](.kiro/specs/focusee-screen-recorder/model.smt2) 入手。领域层保持纯 TypeScript，不引入 Electron、React 或 Node.js 运行时接口。

## Windows 验证

涉及真实窗口、屏幕、输入设备或录音录像时，按 [README](README.md) 在 Windows x64 上完整安装依赖、获取 FFmpeg，再执行 `npm test` 和 `npm run build`。单独验证改动涉及的交互流程。跳过的硬件测试要明确说明。

默认保持 `FOCUSCAST_INPUT_PROBE` 和 `FOCUSCAST_AV_PROBE` 未设置。前者会控制真实键鼠，后者会录制音频和摄像头。不要提交录制素材、输入日志或 Kiro 本机会话历史。
