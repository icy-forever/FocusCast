
# Dotcue · 落点 / 第二轮

**像按快门一样开始录制，沿时间轴找回刚才那一刻，再把出片交给镜头。** 这次只保留 A 的暖黑器材、纸白文字和朱橙落点，把常用动作做短，把被占用的画面还回来。

[下载独立 HTML](index.html) · [设计规范](DESIGN.md) · [操作与验证清单](VALIDATION.md) · [任务栏图标（ICO）](icons/dotcue.ico) · [原设计 PR #20](https://github.com/icy-forever/FocusCast/pull/20)

![Dotcue：1089 × 613 预览，右侧镜头面板和底部五条轨道](review/studio.webp)

**不安装就能试。** 在 [index.html](index.html) 的 GitHub 文件页点 **Download raw file**，将文件保存为 `index.html`，用桌面 Edge 或 Chrome 打开。HTML 单文件离线可用，不需要安装 FocusCast，不连接麦克风、摄像头、真实窗口或键盘记录。顶部是评审导航，数字 1–8 直达对应场景，H 隐藏或显示。

## 这样试，比翻完八张图快

1. **录制台上选「窗口」。** 确认一幅合成画面；拖动左边的点阵把手，再开「麦克风」。浮条保持原位，你能读到四路设备各自的「已开 / 已关」。把窗拖到上沿，再打开菜单看它向下弹。
2. **录制、打标、暂停、继续再打标。** 两次打标之间可暂停一会，暂停不计时间。停止进剪辑，点最下方的旗子回跳；密集标记可以在时间轴工具栏点「标记」逐个选。圆点是合成点击、旗子是手动标记、按 S 的白线是切点。
3. **停在一次操作，改画面再换指针。** 预设只临时展开；在镜头面板点击画面可定焦，拖动改构图。切到「指针」后点时间轴不会跳回别的面板。试原创「落针」和「取景环」，在热点区点按，再边播边拖大小，按 Ctrl+Z 回滚整次动作。
4. **保存、换一个样式、再打开。** 顶栏保存下载样机 JSON；打开这份文件，片长、位置、标记、切点和样式都回来。按「导出」可真实下载 PNG 或无声 WebM。短片编码时保持窗口在前台。

![实际操作截图串联：选设备、暂停、人工标记与构图、指针试用、保存和导出](review/workflow.webp)

这组动图由浏览器实操拍成；[同一条四步镜头动图](review/motion.webp) 则由渲染器按 8 fps 取样：设置 → 选项 → 输入 → 返回。录制停得早时不会新增不存在的点击；想看完整合成片，点录制台状态行的文件夹图标。

## 看图

| 设计 | 录制 |
|---|---|
| [Dotcue 字标、深浅底与 16/24/32 px](review/brand.webp) | [92 px 录制台](review/recorder.webp) · [聚焦与按下](review/pressed.webp) |
| [窗口选择器](review/picker.webp) | [打开麦克风](review/devices.webp) · [录制浮窗](review/recording.webp) |
| [剪辑工作台](review/studio.webp) | [指针工作室](review/pointer.webp) · [导出](review/export.webp) |

![上 1440×900，下 960×600；从左到右浅色网页、深色 IDE、普通桌面](review/matrix.webp)

| 桌面视窗 | 浅色网页 | 深色 IDE | 普通桌面 |
|---|---|---|---|
| 1440 × 900 | [网页](review/web-1440.webp) | [IDE](review/ide-1440.webp) | [桌面](review/desktop-1440.webp) |
| 960 × 600 | [网页](review/web-960.webp) | [IDE](review/ide-960.webp) | [桌面](review/desktop-960.webp) |

[全彩图形](icons/dotcue.svg) · [小尺寸修形](icons/dotcue-small.svg) · [深色单色](icons/dotcue-mono.svg) · [反白单色](icons/dotcue-mono-light.svg) · [独立字标](icons/dotcue-wordmark.svg)。这些都是本样机绘制的素材；任务栏为尺寸示意，未安装到 Windows。第一轮的设计可在[旧提交](https://github.com/icy-forever/FocusCast/tree/0f69f07133a42affafa30f4840cd0b94e25ab827/docs/design-concepts/a-aperture)查看。

## 真的做了什么

- **可操作**：录制控制台和菜单锚定、主动计时与人工标记、播放和定位、焦点与构图、试用热点、样式与参数、手势撤销、样式记忆、保存重开、PNG/WebM 下载。
- **仍在模拟**：窗口、设备、波形和 8 秒动作，区域仅是入口，切点不实际裁剪媒体。没有对真实 Windows 采集、任务栏、多屏、长工程或正式 MP4/GIF 作验证结论。
- 只在本目录迭代，不修改正式名称、包名、工程格式、数据目录、IPC、主题或 Kiro 状态。“安装图标”链接是原件，**不是安装程序**。

