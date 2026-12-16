---
version: alpha
name: FocusCast • 落点
description: A 版评审提案。录制条像一件实体设备，剪辑工作面退到画面之外。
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
    height: 70px
    width: 114px
    rounded: 11px
  device-menu:
    backgroundColor: "#252622"
    textColor: "{colors.fg-0}"
    width: 324px
    rounded: "{rounded.lg}"
  inspector:
    backgroundColor: "{colors.bg-1}"
    textColor: "{colors.fg-0}"
    width: 296px
---

# FocusCast · 落点 / A

> 评审稿，非正式主题。结构参考 [Google Labs DESIGN.md 规范](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)。变量描述的是本目录的 [离线样机](index.html)，不覆盖主应用。

## Overview

把第一次动作做得像按下相机快门，把第一次纠错做得像在时间尺上找回一个点。默认只需要选来源、录制、看效果、导出。参数在需要纠正画面时才出现。

- **录制**：看见大圆键就知道从哪开始。窗口留给内容，四条隐私通道各自显示开关。切换来源不开始录制。
- **剪辑**：左边选工具和镜头风格，右边改参数，真正占据视线的是中间的画面。时间轴横跨底部，不作第二个侧栏。橙色小点是可以跳回的四个操作。
- **纠错**：先点一个操作，再调倍率或水平构图。片段中的滑块改整段镜头，并非已实现逐点击独立关键帧；停在输入处时镜头不追着每个字晃。
- **取舍**：常规窗口能同时比较三个风格，窄窗收起风格缩略栏；多保留一行时间轴，就少一行右侧参数。第一次试用不应靠猜：界面顶端的八个入口和 H 是评审工具，不属于产品。

## Colors

录制圆心、当前工具和点击刻度共用朱橙；真正要求用户确认的按钮是纸白底深字。亮红圆点加「录制中」代表状态，不兼任销毁操作。暂停换成另一种形状与文字，停止使用方块。危险动作必须写出后果并二次确认，警告或错误同时给出下一步。

与 [主应用 tokens.css](../../../src/ui/theme/tokens.css) 一一对照，**仅供选型**。若 A 入选，由正式样式表管理值，不同时维护第二套运行时主题。

| 语义 | 现行 CSS 变量 | 基线 → A |
|---|---|---|
| 底层、面板、抬高面、选中面 | `--bg-0…3` | 101315 / 171B1D / 22272A / 2E3538 → 131412 / 1B1C19 / 262724 / 32332E |
| 画布衬底 | `--mat` | 0A0C0D → 0B0C0B |
| 主文、说明、次要文 | `--fg-0…2` | F2F4F2 / B1BCBA / 9AA7A5 → F5F3EB / C2C2B8 / A19F96 |
| 分隔、强边缘 | `--line`、`--line-strong` | 30373A / 525D60 → 343630 / 55564D |
| 操作定位、悬停 | `--accent`、`--accent-hover` | ABE0B1 / C2EAC5 → FF6838 / FF855D |
| 录制、正常、警告 | `--rec`、`--ok`、`--warn` | F48E7E / 9ED5AE / F0C789 → FF5241 / BCD7A8 / FFCB77 |
| 键盘焦点 | `--focus` | CBEFBD → FFD284 |
| 新语义 | action、on-action、off、danger | 纸白主动作与颜色标记分开；off 和 danger 为保留语义，当前样机以禁用透明度和重录确认演示 |

桌面演示图、浅色网页、深色代码、波形、几何图形都是本地合成内容；演示图上的太阳不是自动加到用户画面上的装饰。工具色板不参与内容调色。

## Typography

正文 13 px，面板标题 15 px，时码 12 px。中文以常规和半粗形成两级，不用细灰中文作主要操作；拉丁标题允许紧排，但不把这套字距套到中文。UI 按 Inter → Segoe UI Variable → Segoe UI → Microsoft YaHei UI → Noto Sans CJK SC → sans-serif 回退，时码按 DM Mono → Cascadia Mono → Consolas → monospace 回退，数字等宽。这里的字体名都是本机候选，不下载、不打包字体。正式实现可合入 `--font-ui`、`--font-mono`。

长项目名占弹性空间并省略，保留完整标题；设备名与快捷键在菜单里应能看全，长名称移入或键盘聚焦要能读全。此处只验证合成短设备名，正式长中文和真实快捷键仍需测试。

## Layout & Spacing

采用主应用的 4 px 间距档作为骨架；按键间隙和光学对齐可微调。原型评审使用 CSS 像素，常规 1440 × 900，窄窗 960 × 680。宽度不超过 1230 时移除预设栏、字标和次要格式说明，工具栏收至 64 px，属性区从 296 缩到 274 px。高度不超过 785 时压低顶栏与时间轴，保留播放和定位。右侧参数区可独立滚动、可一键收起。低于 960 × 648 的整体缩放仅为查看样稿，不作为产品最小字号或触控验收。

视觉层次：内容衬底 → 连续工作面 → 设备浮层 → 需确认的对话框。常规按钮沿用 6 px，菜单沿用 14 px，录制台独用 21 px 外角。设备上缘只有一线高光和微颗粒，不需要桌面透明特效。真实多屏锚点、负坐标、遮挡、DPI 与 Windows 任务栏仍归真机验收。

## Components

| 状态 | 在样机上怎么辨认 |
|---|---|
| 常态 / 悬停 / 压下 | 轮廓与文字保持不跳动；悬停提亮，压下沉 1 px，录制圆心收至 80%。 |
| 键盘聚焦 / 选中 | 2 px 金色外圈与 3 px 偏移；选中状态用内表面、勾或底线，不把聚焦当选中。 |
| 禁用 | 透明度降至 42%，真正设置 disabled；没有历史时撤销不可用，暂停时不能打标。 |
| 展开 / 收起 | 设备展开时显示模拟状态；选定或 Esc 收起并回焦。窗口选择临时高亮，确认才采用，取消不开始录制。 |
| 加载 / 导出 | 导出时按钮变成取消，光标参数快照不再改动；显示进度，离开前台中止，完成可继续导出。 |
| 错误 / 恢复 | 参数输入越界不能提交；非法 JSON 保留现值；无 WebM 编码器可改 PNG。系统设备异常和磁盘写入恢复不在本轮。 |

[录制键焦点与按下](review/pressed.webp) · [菜单展开](review/devices.webp) · [窄窗](review/narrow.webp)

## Motion

按压 75 ms、悬停 90 ms、录制键 100 ms，短促且可取消。系统减少动效时关闭 CSS 装饰过渡，不篡改用户主动播放、预览或导出的镜头轨迹。

- **同一镜头**：预先画好四种模拟内容；每帧只计算当前时刻的镜头和指针。0.60–1.10 s 推近，1.10–6.45 s 保持，6.45–7.50 s 拉远。选项在 2.75 s 被点击后短暂停留，用户能确认点中了哪一项。四个点击刻度、播放位置与倍率曲线都由数字生成。
- **一次拖动**：指针按下建立临时值，移动只更新参数、试用画布和预览，不重建播放器；松手提交一次，取消或失焦恢复。方向键按步调整、Shift 拖动微调、双击输入、右键复位。恢复 JSON 后清空当前样机历史，保存格式仅适用于此样机。
- **同一幅图**：同一个绘制函数驱动实时预览、静帧和短片。导出固定已提交值而非临时值，隐藏工具层；原片只作对照。浏览器实时编码受负载约束，不承诺固定帧数，不代表正式 WebGL、FFmpeg 或 Windows 性能。

## Do's and Don'ts

1. 用真实落点引导注意力。不要用装饰性发光、自动乱跳的曲线或多层卡片占据剪辑区。
2. 录制键、指针尖和时间轴共享圆点与方向，不重复铺字标。图标是自绘 SVG 几何路径；任务栏 ICO 从同一原稿生成。没有第三方图标包、外部图片、音效或随包字体。设计文件按仓库许可提供，未作商标可用性结论。
3. 保持 FocusCast。若选定，窗口标题、菜单名、任务栏、导出默认名、预设提示与启动底色应核对 [brand.ts](../../../src/shared/brand.ts)，不动协议、工程目录、IPC 和旧工程。样机单文件离线运行，未导入生产模块。
4. 录制条不申请设备权限，波形只是示意。不要用样机的浏览器截图或导出结果代替生产版验收。图示区域选择、工程库、分割参考线不是完整业务。
