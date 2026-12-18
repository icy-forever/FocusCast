# Dotcue · 落点：整合验收

这是 **icy-forever/FocusCast 的评审分支**，不是发布，也不替代 Windows 真机签收。正式应用、测试和证据只用离线、自制的合成素材；未连接维护者电脑，没有采集真实输入、麦克风、系统声音或摄像头。

新版见 [同一 PR 的 Windows 问题修复与第二轮控件验收](../dotcue-follow-up/README.md)。下文保留原整合评审基线。

## 一次拉取

```sh
git clone --branch integration/dotcue-night-review https://github.com/icy-forever/FocusCast.git
cd FocusCast
git rev-parse HEAD
npm ci
npm run fetch:ffmpeg
npm run build
npm start
```

Windows x64 推荐 Node.js 24 / npm 11；已安装项目所需 FFmpeg 的环境可按 [README](../../README.md) 跳过下载。Linux 云端以现有 Electron 和本机 FFmpeg 跑正式合成流程，不能把它当作原生录制支持。开发改动可用 `npm run dev`。基线 main：`b4f6d867d84c90c1ce825077fcdcbf94edcd1e1a`。整合 SHA 以 PR 的 head 和上述命令为准。

**评审顺序：** [#28 保存与实时编辑](https://github.com/icy-forever/FocusCast/pull/28)（main）→ [#31 Studio](https://github.com/icy-forever/FocusCast/pull/31)（#28 分支）；[#30 品牌](https://github.com/icy-forever/FocusCast/pull/30)、[#32 录制](https://github.com/icy-forever/FocusCast/pull/32)、[#29 实验](https://github.com/icy-forever/FocusCast/pull/29) 可独立评审；[#33 指针](https://github.com/icy-forever/FocusCast/pull/33) 依赖 #28。整合接线另外处理了工作台和指针的实时草稿、人工标记回跳、已有导出及测试接口。所有 PR 都保留 Draft，不关闭 Issue。

## 先看正式界面

[连帧演示：从选来源到导出](workflow.gif) · [录制台](recorder.webp) · [设备菜单（窄窗）](device-960.webp) · [录制中浮窗](floating.webp) · [密集标记回跳](markers.webp) · [指针工作室](pointer.webp) · [导出完成](export.webp)

连帧来自实际 Electron 操作时的截图，不是样机，也不是帧率演示。录制使用测试适配器模拟系统访问、录制时钟和排除结果；它驱动实际控制器、IPC、原生浮窗与工程落盘，并把同一工程送进正式编辑器及 FFmpeg。窗口截图媒体均为三种自制合成内容。

| Electron 内容区 | 浅色网页 | 深色 IDE | 普通桌面 |
| --- | --- | --- | --- |
| 1440 × 900 | [截图](wide-light.webp) | [截图](wide-ide.webp) | [截图](wide-desktop.webp) |
| 960 × 600 | [截图](compact-light.webp) | [截图](compact-ide.webp) | [截图](compact-desktop.webp) |

同机同媒体的 #24 对照：可见 16:9 成片从 640 × 360 到约 1065 × 599（1440 × 900），从 434 × 244 到约 596 × 335（960 × 600）。整页不再滚动，轨道有独立空间。整合版完整 DOM 度量和边沿定位记录在 [workflow.json](workflow.json)，系统模拟 DPR 1 与强制 1.5 分开。Windows 原生 DPI 不是强制 DPR。

## 全部开放项

| Issue | 本轮实现 | 结果、证据 | 尚需复核 |
| --- | --- | --- | --- |
| [#1](https://github.com/icy-forever/FocusCast/issues/1) | 去卡片化工作台、摄影器材式录制按钮、连续暖黑和纸白；朱橙贯穿形状/录制/点击 | **云端通过**：三种合成画面、两档尺寸，上方实际截图 | 视觉验收最终由维护者决定；硬件任务栏见 #21 |
| [#17](https://github.com/icy-forever/FocusCast/issues/17) | 录制、镜头、指针与成片使用同一工程；#20 保留独立设计参考 | **部分通过**：合成全链真实运行，含失败恢复；[操作与时间证据](workflow.json) | 真实 Windows 全链、操控手感和持续性能 |
| [#21](https://github.com/icy-forever/FocusCast/issues/21) | 正式显示名 Dotcue · 落点，负空间图标、暖黑主题及安全底色，保留原包/路径/IPC | **部分通过**：[品牌接入证据](../dotcue-brand-review/README.md)、深浅底、小图标与不改原有画面像素；新工程才采用中性底 | Windows 任务栏真实 100% / 150% 与多显示器 |
| [#22](https://github.com/icy-forever/FocusCast/issues/22) | 大小及外观热编辑、确认才进历史、真实写盘屏障、事务锁 | **部分通过**：[两条保存故障红绿](../realtime-pointer.md)，松手一条、取消零条；合成看见草稿时不建新 GL／音轨 | 云端性能不替代参考硬件 200 ms、30 fps 与 ≤40 ms |
| [#23](https://github.com/icy-forever/FocusCast/issues/23) | 来源、设备、锚定菜单、真实状态驱动浮窗、暂停时钟与持久化标记；失败可重试 | **部分通过**：合成窗口选定，菜单和浮窗实图，暂停 2.5 s 不越过，写盘故障恢复后主应用加载同一项目 | 系统采集、焦点、实际快捷键争用、音频/相机热插拔、排除失败在真正 Windows |
| [#24](https://github.com/icy-forever/FocusCast/issues/24) | 场景居中、可收工具栏、实时轨道、修剪/变速、直接定焦、标记可逆映射，恢复与导出 | **云端通过**：[同机改前改后](../studio-layout.md)；8 倍速实际播放跟随、手动脱离再找回；三连旗标中选 8.584 s 不换工具；3.035 s 片尾锚点在云端实测 0 CSS px 偏差 | Windows 输入法、设备缩放与手动编辑手感 |
| [#25](https://github.com/icy-forever/FocusCast/issues/25) | 保留既有皮肤，新增落针与取景环；热点试用和绘制参数，与阶段、预设、重开和真实渲染共享模型 | **部分通过**：[指针实测](../cursor-studio.md)与[整合说明](../cursor-studio/INTEGRATION.md)；试用草稿不改变轨迹，主画布真实尺寸/颜色草稿；跨工程预设与同帧导出 | 真实 Windows DPI、系统主题位图与硬件手感；已知合成整帧边界复测在链接中 |
| [#26](https://github.com/icy-forever/FocusCast/issues/26) | 操作地图和候选运镜隔离实验，不替换产品默认 | **合成实验通过**：[可复现实测与交互](../experiments/dotcue-26/README.md)。地图 8/8 合法定位、3/3 不确定不跳；候选对照减少不必要镜头，依赖明确连续场景信号，默认暂不启用 | 真人查找用时与真实画面连续性信号，不能从现有日志推断窗口语义 |
| [#27](https://github.com/icy-forever/FocusCast/issues/27) | 单测、构建、两档视口、缩放、失败恢复、同帧导出和同机性能记录 | **部分通过**：下方合成验收与原始聚合可复现；既有 [Windows 表](../windows-acceptance.md) 保留 | 真机参考指标、实际权限拒绝／捕获排除、硬件编码回退、显存、长录制与设备同步 |

### 工程与回退

新版读取原 FocusCast 工程，项目根、包名、IPC 标识和 GPL-3.0-only 均不变，成片默认建议名变为 Dotcue。现有样式和预设不会改底；只有新建、没有用户样式的项目用中性底。新增人工标记、指针可选字段不是对旧编辑器的前向兼容承诺：旧版严格模型可能打不开包含新字段的工程。试用前建议用工程完整副本。回退用原版与原始工程副本，不要在唯一一份工程中删字段或用旧版覆盖。

## 最终复测

在仓库根目录。Windows 上不要加 `FOCUSCAST_SMOKE_NO_SANDBOX`；Linux 测试环境确实不能启动自身沙箱时单独给测试进程加 `FOCUSCAST_SMOKE_NO_SANDBOX=1`。系统/测试 FFmpeg 可按 README 指定。以下采集输入、媒体探针保持未设置。

```sh
npm run typecheck
npm run build
npm test -- --maxWorkers=2
FOCUSCAST_WORKBENCH_SMOKE=1 FOCUSCAST_STUDIO_MARKS=1 npm test -- src/main/project/workbench.smoke.test.ts --maxWorkers=1
FOCUSCAST_WORKBENCH_SMOKE=1 FOCUSCAST_STUDIO_MARKS=1 FOCUSCAST_WORKBENCH_SCALE=1.5 npm test -- src/main/project/workbench.smoke.test.ts --maxWorkers=1
FOCUSCAST_RECORDER_SMOKE=1 FOCUSCAST_INTEGRATED_CHAIN=1 npm test -- src/main/recording/recorder.smoke.test.ts --maxWorkers=1
FOCUSCAST_POINTER_SMOKE=1 FOCUSCAST_SAVE_FAULTS=1 npm test -- src/main/project/pointer.smoke.test.ts --maxWorkers=1
FOCUSCAST_CURSOR_STUDIO_SMOKE=1 npm test -- src/main/project/cursorStudio.smoke.test.ts --maxWorkers=1
FOCUSCAST_PREVIEW_SMOKE=1 FOCUSCAST_SMOKE_EXPORT=1 FOCUSCAST_SMOKE_OVERLAYS=1 FOCUSCAST_SMOKE_PRESETS=1 FOCUSCAST_SMOKE_CATALOG=1 FOCUSCAST_SMOKE_ASSET=1 FOCUSCAST_SMOKE_SPLIT=1 FOCUSCAST_SMOKE_OFFLINE=1 npm test -- src/main/project/preview.smoke.test.ts --maxWorkers=1
```

| 项目 | 结果 |
| --- | --- |
| 四组类型检查和正常打包 | 通过（最后的工具与文档提交不替换生产构建） |
| 默认 Vitest | 通过：815 通过，17 条条件测试默认跳过 |
| 录制→落盘→编辑→MP4/GIF 全链 | 通过：1 passed (1) |
| 正式工作台两档三素材、标记与播放头 | 通过：1 passed (1) |
| 同一工作台，强制 DPR 1.5 | 通过：1 passed (1) |
| 最终指针工作室/主画布/预设 | 通过：1 passed (1) |
| 保存故障与实时编辑短片/长片 | 通过：2 passed (2) |
| 原预览、恢复、叠加、预设、背景、拆分、连续导出、离线 | 通过：1 passed (1) |

GitHub 干净检出并应用本分支的锁文件修复后，云端普通 `npm ci` 安装 111 个包、打包均通过，不借用既有 `node_modules`。原锁文件的 ARM 可选依赖缺版本，安装会报 `Invalid Version`，现补齐同版发布元数据，未升级依赖。npm 11 提示 `koffi` / `uiohook-napi` 的 install scripts 尚未显式批准；没有改动脚本批准设置、尝试真实钩子或做 Windows 全新安装。

真实链路对按要求隐私关闭的录制片段导出 H.264 MP4 和 GIF，目标时长 0.850 s，全解码。MP4 现有封装会带合成静音 AAC，实测解码 PCM 全零，不代表实际录了一路设备。指针或合成叠加的编码前 RGBA 对照按同分辨率、同成片时间比较；不要求有损编码后的像素保持相同。测试监控实际 Electron 会话，不声称所有操作系统网络调用均已监测。

### 性能与限制

同机实测：Linux x64、9 个可见逻辑处理器、Electron 45.6.1 / Chromium 156，软件 SwiftShader，无可用物理显存读数。合成源 1920×1080、每秒 30 帧；8 秒/600 秒工程分别测 1440×900/960×600。启动是进首页；首帧从打开工程到确认第一帧。交互从页面事件到第一帧正确的 WebGL 调用返回，不含系统设备、GPU 显示或屏幕点亮。基线只有数字框，按失焦提交比较；是两种不同的操作。试用区渲染不计进正式播放器的画面或 GL 资源。播放统计只用各模式约 2.4 秒的采样，丢帧来自 Chromium 解码统计；音画差为临时软件媒体时钟差，不是听觉验收。RSS 为进程之和，可能重复计算共享页。均不视作 Windows 真机成绩。

| 片长与操作 | 首页 / 首帧 ms | n | P50 / P95 / max ms | 重建：场景 / 轨迹 / 镜头 / 合成 / 播放 / 音轨 / GL |
| --- | ---: | ---: | ---: | --- |
| 8 s / 1440×900 · 旧数字框失焦 | 436 / 1375.9 | 12 | 365.3 / 557.5 / 557.5 | 12 / 12 / 12 / 12 / 12 / 12 / 12 |
| 8 s / 1440×900 · 新滑块拖动 | 288 / 1527 | 12 | 152.1 / 229.5 / 229.5 | 0 / 0 / 0 / 0 / 0 / 0 / 0 |
| 600 s / 960×600 · 旧数字框失焦 | 254 / 804.3 | 12 | 364.2 / 493.4 / 493.4 | 12 / 12 / 12 / 12 / 12 / 12 / 12 |
| 600 s / 960×600 · 新滑块拖动 | 272 / 1356.4 | 12 | 97.3 / 141.5 / 141.5 | 0 / 0 / 0 / 0 / 0 / 0 / 0 |

| 测试 | 播放采样 ms | 合成 fps / 解码掉帧 | 待机 / 播放 CPU % | 待机 / 播放 RSS MiB | 媒体时钟差 n / P50 / max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8 s / 1440×900 · 旧数字框失焦 | 2453.9 | 3.26 / 23 | 8.41 / 76.65 | 736.91 / 795.96 | 4 / 349.86 / 366.5 |
| 8 s / 1440×900 · 新滑块拖动 | 2513.7 | 3.58 / 33 | 18.16 / 76.62 | 771.2 / 800.66 | 6 / 190.06 / 427.3 |
| 600 s / 960×600 · 旧数字框失焦 | 2406.8 | 3.32 / 42 | 9.71 / 77.89 | 806.47 / 889.68 | 2 / 65.55 / 101.49 |
| 600 s / 960×600 · 新滑块拖动 | 2513.7 | 2.78 / 38 | 16.17 / 75.99 | 821.52 / 863.02 | 6 / 319.41 / 538.96 |

[原始聚合指标与取消、撤销、提交次数](performance.json) · [在独立工作副本复测的方法](../realtime-pointer.md#复测)。

短片实测拖动 P95 为 **229.5 ms**，仍超过 200 ms；长片同条件 12 次的 P95 为 **141.5 ms**，这里只能算这一组的结果。两组均未达到 30 fps，音画和显存不能按已过处理。

另一个量的边界：[指针试用](../cursor-studio/INTEGRATION.md) 的软件图形单轮 P95 约 1009/1145 ms，是侧栏试用画面，不是上表的正式播放器，更不是硬件屏幕响应。首次某个整帧散列失配在同夹具诊断和两次旧 GOP 走查未重现；保留事实和复测，不声称已找到根因。强制慢帧可以下降预览分辨率但不降导出质量；云端长短样本均不足以证明 Windows 参考门槛，参考硬件至少 30 fps、真实同步和显存仍待验。

### 明早先验什么

1. Windows 准备好依赖后，先用一份**合成工程**检查 960×600 与 1440×900 的时间轴、菜单和手势；另用系统自身 100% / 150% 与多屏边缘检查。硬件可用时再自行录一段无敏感内容的素材，同时检查录制浮窗没有被合进去。
2. 先在 10 分钟工程拖指针、暂停时 Esc、播放中松手并撤销。参考硬件实测正确画面 ≤200 ms、至少 30 fps、音画偏差 ≤40 ms。显示器端到端延迟与媒体时钟差不能混用。
3. 选一段镜头、画面直接改焦点，导出并检查预览、重开和编码结果。08.584 s 密集标记应能点中中间项；测试末尾旗心不因标签避让而移动。

**三个直白答案。** 第一次打开有清楚的录制入口；是否能真的录下来仍取决于 Windows 后端和权限。现在拖动走正式编辑路径，松手一笔、Esc 放弃、撤销一笔；软件图形的长片手感仍未过所有阈值。隐去字标，朱橙圆键、指针倾向的落点和时间旗标用了同一套符号；是否足够有记忆点，留给真机与实际使用判断。
