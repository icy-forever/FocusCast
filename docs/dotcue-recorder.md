# Dotcue 录制台 · #23 开发验收

录制台不替用户猜要录哪一路。先选屏幕、窗或区域，确认后仍要按录制。麦克风、系统声音、摄像头、键盘记录四路配置默认关闭。设备菜单在按钮外浮动，不挪动录制台。打开时可以用方向键、Enter、Esc；按 Esc 返回原按钮。设备预览独立于录制，只有点「试一下设备」才请求设备，关闭菜单会终止预览。

- 录制台标准布局 814 × 92 CSS px，可拖动左侧握柄临时移动；焦点在握柄时可按方向键移动，Home 归位。设备弹层用当前窗口坐标定位，上方足够时向上，否则向下；两边都不够时择多的一边并允许滚动。设备清单只读取本机元数据，长名称截断但保留完整标题，所选设备消失时不改录其他设备。
- 录制中另开最高 596 × 78 DIP 的非激活小窗；每次会话独立尝试排除，只有原生排除成功才显示。兼容性失败时不会显示黑块版本。主窗口和现有快捷键仍可控制；真实排除与前台焦点需要 Windows 实测。
- 点「标记」或按默认 Ctrl+Alt+Shift+M，共用同一受校验录制命令。倒计时、暂停、停止期间不接受新标记。原始快照用共享源时间（秒、入库取至毫秒），等时标记也有独立 ID。标记不是键鼠日志，不参与自动运镜或绘制，只在剪辑中定位。全局标记键可更改、留空关闭；新默认键冲突时不牺牲已可用的录制与暂停快捷键。
- 停止后遇到工程文件写入失败，保留录制素材和已经构造的工程快照，可在录制台重试，无须重新录制。目录内的独立 `recording-markers.jsonl` 只含主动添加的时间、ID 和标签。断录仅在原始视频与采集时码能核对时恢复对应标记；没有完整时码时保留日志并提示，不把旗标放在错误时刻。

## 工程兼容

`manualMarkers` 是可选的本地元数据。读没有该字段的 v1/v2 工程时不新建字段，现有 v1 迁移和备份规则不变。无标记的新录制继续写原字段。较旧的严格 v2 解析器可能拒绝含新字段的工程；如要回退，保留原工程，另复制一份工程再去掉副本的 `manualMarkers`。对齐日志不替代工程文件，也不会参与导出。只有标记命令与保存重试在已有录制 IPC 通道内增量扩展，基础数据目录及 IPC 通道名未改。

## 复测

使用同样的已锁依赖、Node.js 24、npm 11 和 FFmpeg 开发环境。始终保持真实输入与 A/V 探针未设置。以下脚本用正式 Electron 产品界面、真实控制器及工程存储；媒体和设备、原生排除结果、快捷键端口、时钟均为合成或可控，不连接本机设备。

```sh
npm run build
npm test -- src/main/recording src/main/project/catalog.test.ts src/domain/model/manualMarkers.test.ts src/ui/record/popoverGeometry.test.ts
FOCUSCAST_RECOVERY_SMOKE=1 npm test -- src/main/project/catalog.test.ts
FOCUSCAST_RECORDER_SMOKE=1 npm test -- src/main/recording/recorder.smoke.test.ts
```

可设置 `FOCUSCAST_RECORDER_SCREENSHOTS` 为证据目录。Linux 云端不能运行嵌套 Chromium 沙箱时，仅对隔离的合成脚本设 `FOCUSCAST_SMOKE_NO_SANDBOX=1`，不要在正常使用中这么启动。`FOCUSCAST_RECORDER_SCALE=1.5` 是 Chromium 强制比例，不等于系统 DPI。实际 Windows 验收至少覆盖两档窗口、100%/150%、负坐标副屏、三种来源、30/60 fps、真实 A/V 设备与拖边、热键占用、实际排除后成片无窗口/黑块/残影、麦克风/摄像头拔插、写入故障和 10 分钟录制的停止到可播放时间。避免真实个人窗口和输入记录；只用合成景和测试设备。
