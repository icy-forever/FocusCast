# FocusCast 工作台视觉改版

对应 [Issue #1](https://github.com/icy-forever/FocusCast/issues/1)。这次保留 FocusCast 名称，使用几何取景器作为标记，前端换成安静的石墨面板和低饱和绿。亮文档和暗编辑器都应该比应用边框更醒目；录制警示保留独立的颜色和文字。

- 首页把画面来源和录制设置放在一起，打开工程放在顶部。选中来源只强调边框，不改变缩略图颜色。
- 剪辑页优先让预览占宽，时间轴保持满宽；导出、预设、摄像头和标注放入右侧设置栏。窄窗口会按预览、时间轴、设置的顺序排列。时间码使用等宽数字，时间轴旁直接提示常用键。
- 可见产品名来自 `package.json` 的 `productName`；共用标记和窗口底色。工程目录、文件名、项目样式、快捷键行为、采集和导出逻辑不因改名而变动。
- 不下载字体或外部图像，不调整用户素材的明暗和颜色。原有项目画面、背景和效果仍按原样渲染。

## 复测

构建后运行独立的 Electron 视觉测试。它用程序生成的浅色文档和深色编辑器视频，不读取本地屏幕，也不启用真实输入或音视频探针。测试核对实际预览和设置的相对尺寸、预览时间定位、深浅内容切换时的界面色、窗口变窄后的顺序。需要能解码 SVG 的 FFmpeg，例如带 librsvg 的构建。

```sh
npm run build
FOCUSCAST_WORKBENCH_SMOKE=1 npm test -- src/main/project/workbench.smoke.test.ts
```

可加设 `FOCUSCAST_WORKBENCH_SCREENSHOTS` 为绝对输出目录，导出实际 Electron 窗口上的四张合成样图。无头 Linux 的隔离验证环境若禁止 Chromium 再开嵌套沙盒，可以仅在测试命令中设置 `FOCUSCAST_SMOKE_NO_SANDBOX=1`。正常运行不要关闭沙盒。

继续按 [Windows 真机验收表](windows-acceptance.md) 核查真实显示器、窗口缩放、录制控制条及性能。本视觉测试不证明这些已在 Windows 验证。
