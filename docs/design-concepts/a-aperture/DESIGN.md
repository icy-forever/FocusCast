---
version: alpha
name: Dotcue • 落点
description: 第二轮离线样机。精简实体录制台，剪辑工具退到画面之外。
colors:
  bg-0: "#131412"
  bg-1: "#1B1C19"
  bg-2: "#262724"
  bg-3: "#32332E"
  mat: "#0B0C0B"
  fg-0: "#F5F3EB"
  fg-1: "#C2C2B8"
  fg-2: "#A19F96"
  line: "#343630"
  line-strong: "#55564D"
  accent: "#FF6838"
  accent-hover: "#FF855D"
  action: "#F0EEE6"
  on-action: "#1B1B18"
  rec: "#FF5241"
  ok: "#BCD7A8"
  warn: "#FFCB77"
  focus: "#FFD284"
  off: "#898A80"
  danger: "#FF776B"
typography:
  body:
    fontFamily: Segoe UI
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  panel:
    fontFamily: Segoe UI
    fontSize: 15px
    fontWeight: 650
    lineHeight: 1.5
  time:
    fontFamily: Cascadia Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
rounded:
  sm: 6px
  md: 10px
  lg: 14px
  device: 21px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
motion:
  press:
    duration: 75ms
    timingFunction: ease
  hover:
    duration: 90ms
    timingFunction: ease
  record-key:
    duration: 100ms
    timingFunction: ease
components:
  action-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    rounded: "{rounded.sm}"
    height: 32px
  record-key:
    textColor: "{colors.fg-0}"
    height: 58px
    width: 89px
    rounded: 10px
  device-menu:
    backgroundColor: "#252622"
    textColor: "{colors.fg-0}"
    width: 302px
    rounded: "{rounded.lg}"
  inspector:
    backgroundColor: "{colors.bg-1}"
    textColor: "{colors.fg-0}"
    width: 263px
---

# Dotcue · 落点

第二轮评审样机，**Every click, a camera cue.** 按圆键开始，点圆点回到操作，拖一下修好指针。产品不是把所有控件铺开，而是录制前少做决定，修正时仍给足精度。

## Overview

保持 [A #20](https://github.com/icy-forever/FocusCast/pull/20) 的暖黑、纸白、朱红橙与器材感。借鉴 [B #18](https://github.com/icy-forever/FocusCast/pull/18) 的独立浮层与紧凑分组，[C #19](https://github.com/icy-forever/FocusCast/pull/19) 的预览优先、rAF 合并更新、固定热点和一次手势一条历史。不取其色板或字标；不沿用点击时间轴后强制切面板、人工标记仅计数的行为。详见 [实现与验证](VALIDATION.md)。

## Colors

暖黑是连续工作面，最暗处留给视频外框。朱橙联系品牌圆心、优先编辑对象和自动点击；纸白底深字留给确认和导出。红圆点与「录制中」、金色双竖线与「已暂停」、停止方块是三种不同轮廓，不只用颜色。人工标记为浅橄榄旗，切点为纸白细线，与自动点击分轨。前景色不得进入视频调色；浅色网页、深色代码和没有壁纸的桌面共用同一规矩。

上方变量是候选。若接入主应用，在 [tokens.css](../../../src/ui/theme/tokens.css) 既有 `--bg-0…3`、`--mat`、`--fg-0…2`、`--line/-strong`、`--rec/ok/warn/focus` 决定值。把纸白 `action/on-action` 与原 `accent` 的选中/点击语义拆开，不在一个产品里维护双套运行时主题。字色、边缘和状态先在暗亮画面上复测。

## Typography

Dotcue 的六个字母以矢量笔画重画。D 拉直背脊，o 用宽圆，t 横笔与 c 的开口给出中段呼吸，u、e 圆端收尾；不靠系统字体换字符串，不再用负字距压紧。圆盘开出负空间，剪切角和指针方向一起指向圆心。16 / 24 px 另画更宽的切口并简化指针腿，32 px 以上保留细节，单色深/浅底不靠外描边。ICO 各尺寸直接光栅化，不从 256 px 下采样。最终任务栏还需要 Windows 真机验收。

常用中文 13 px，紧凑工具说明 11–12 px；时码 11–12 px 等宽。使用 Segoe UI、Microsoft YaHei UI、Noto Sans CJK SC 等本机字体回退；长名可截断但保留 title 或可访问名。无远程字体、图库或真实素材。真设备名称、翻译和更多 DPI 仍需试。

## Layout & Spacing

- **录制**：814 × 92 CSS px；一行来源、四路显式「已开 / 已关」、开始键，状态行才放帧率和合成示例。浮层只依赖按钮、录制台和屏幕边界，不改录制台坐标。上方能装就向上，否则向下；两边都不足则截高可滚。
- **剪辑**：窄工具轨、中央大画面、右侧属性、底部五轨。预设只在点击时临时覆盖，不改变画布尺寸。点击定位只改时间，保留当前工具；只有用户主动点「镜头」才切面板。取景由统一缩放和焦点模型计算，拖动修正受原画边界约束。
- **窄窗**：960 × 600 CSS px 下先去掉说明，收短右栏和时间轴。预览、播放、切点与标记可用，属性可独立滚动、手动收起。低于 880 × 550 的缩放仅让样机可打开，不宣称正式可用。

## Components

| 状态 | 规则 |
|---|---|
| 录制键 | 深石墨机械座与朱橙圆心；悬停提亮，按下缩至 80%，键盘焦点外圈保持清楚。 |
| 设备菜单 | 所属开关文字、勾与模拟电平同步。Esc 回焦触发键、上下键移焦、外点关闭；无真实权限。 |
| 预设与取景 | 先看后选，应用一次记一笔。点击指定画面焦点、拖动平移构图；对焦辅助线不进入成片。 |
| 指针 | **落针**以有墨点的剪切外形呼应品牌；**取景环**保留中心用于标字，四道小短刻度给位置感；经典与圆点为低干扰备选。落针、经典以尖端为热点；圆点、环以圆心为热点。倍率基于样机，不等于系统 DPI。 |
| 参数 | 草稿只影响预览；松手提交一次，同值不入历史。Shift 微调；双击滑轨或点数值精输；右键复位；Esc、失焦、取消捕获放弃。方向键可调，Enter 精输。 |
| 时间轴 | 人工录制标记按主动录制的单调时钟写整数毫秒，暂停不走、不允许打标。超过合成素材 8 秒时末帧停住但时码继续，60 秒自动停止。密集标记的尺上按钮可能重叠，可用「标记」列表逐个回跳。 |
| 保存与导出 | 已提交值检查后冻结，包括嵌套标记。样板 JSON 带片长、位置、标记、切点与样式。WebM/PNG 用同一画面逻辑，取消不下载，无编码器可改 PNG，坏文件保留现值。 |

## Motion

装饰过渡 75–100 ms；系统「减少动效」移除装饰过渡，保留主动播放的样片。默认 0.60–1.10 s 推近，4.05 s 输入保持稳定，6.45–7.50 s 拉远。平滑只改变事件之间的插值，不移动点击时刻和坐标；倾斜来自方向，按压回弹和波纹围绕固定热点运算。试用可停在工作室内操作，不会写入视频。

`pointerdown → draft → requestAnimationFrame → preview`；松手 `checked → Object.freeze → 一条历史`。三种来源和轨迹在初始化预绘一次，样式不会重新生成素材或播放器。样例预览、静帧和短片用同一个 `paint(time, snapshot)`。压缩 WebM 不是无损，也不是生产 FFmpeg。模型保存在本样机；「记住样式」只写用户主动要求的本机样式，若浏览器禁用存储则回退会话。取消后仍可导出。

## Do's and Don'ts

- 选的是 Dotcue 视觉，不是发布改名。GitHub 仓库、正式包名、存储目录、IPC、旧工程格式及 Kiro 状态不动。样机 JSON 与正式工程互不读取。
- 不用真实设备、个人窗口、输入日志、在线字库或图库。图标、字标、内容和轨迹均原创合成，按仓库 GPL-3.0-only 分发。不宣称名称已完成商标审查。
- 不把模拟当系统录屏。正式 WebGL/FFmpeg、Windows 任务栏、跨屏/负坐标、设备热插拔、恢复和长工程仍待验证。

