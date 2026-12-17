---
name: Dotcue · 落点
variant: review
colors:
  bg-0: "#131412"
  bg-1: "#1B1C19"
  bg-2: "#262724"
  bg-3: "#32332E"
  mat: "#0B0C0B"
  line: "#343630"
  line-strong: "#55564D"
  fg-0: "#F5F3EB"
  fg-1: "#C2C2B8"
  fg-2: "#A19F96"
  accent: "#FF6838"
  accent-hover: "#FF855D"
  on-accent: "#24140D"
  action: "#F0EEE6"
  action-hover: "#FFFDF5"
  on-action: "#1B1B18"
  rec: "#FF5241"
  ok: "#BCD7A8"
  warn: "#FFCB77"
  danger: "#FF776B"
  focus: "#FFD284"
  off: "#898A80"
typography:
  body:
    fontFamily: Segoe UI Variable
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  time:
    fontFamily: Cascadia Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
layout:
  spacing: 4px
  controlRadius: 6px
  panelRadius: 14px
motion:
  press: 75ms
  hover: 90ms
---

# Dotcue · 落点

项目的第一步是录下操作，第二步是看清发生了什么，最后才是改镜头。工具在操作时明确，在播放时退后。采用 [#20 第二轮的形与色](https://github.com/icy-forever/FocusCast/tree/7b80c00135c6c1173eb45e1f6eee4bbe40fdb5c9/docs/design-concepts/a-aperture)，而不是移植它的独立 HTML 或模拟状态。样机保留原状，正式工作台用自己的 React 与 Electron 组件。

## 品牌和稳定标识

[brand.ts](src/shared/brand.ts) 驱动当前评审版的窗口标题、字标和提出的导出文件名。窗口、关于面板和菜单角色分开。主窗口的 Windows 资源是多尺寸 ICO，Linux 用同一 ICO 的 256 px 位图，菜单角色和 Electron 的应用标识不变。独立的区域选择浮层保留透明底。录制控制路由用带「录制控制台」后缀的标题；其系统浮条尺寸、排除采集和状态显示在录制阶段验证。

产品显示为 **Dotcue · 落点**，仓库、包名 `focuscast`、Electron `productName: FocusCast`、原应用标识、`Videos/FocusCast/Projects`、用户数据、最近工程、旧预设、录制临时路径、协议和 IPC 协议名都不改。播放器和导出器不读界面的主题色；成片底色由每份工程的样式决定。没有更名发行、安装包或签名改动。

[品牌资源](src/shared/brand-assets)保留圆盘原矢量、16/24 px 简化版、深浅底单色、手绘字标和 ICO。它们与 #20 原件一致，按本项目 GPL-3.0-only 分发。PNG 取同一 ICO 的 256 px 图层，供运行时回退，不从界面截图反推。16/24 px 保留加宽的负空间与指针尖端，32 px 以上保留指针腿。品牌组件将字标的矢量用纸白呈现，不依赖已安装字库；读屏使用完整产品名。不要引入在线字体、图标或未经核查的名称结论。

## 颜色和触感

[运行时 CSS](src/ui/theme/tokens.css) 是唯一运行时数值来源；上面的键对应同名 `--*` 变量，增加新语义时同时维护这里。背景从 `bg-0` 到 `bg-3` 只升几阶亮度，最暗的 `mat` 给成片边框。焦点金色，元信息用 `fg-2`，时码用等宽数字。倒角沿用 4 px 网格及 6/10/14/20 px，避免每控件都包圆。

| 状态 | 选什么 | 不选什么 |
|---|---|---|
| 有待确认的主动作 | `action` 的纸白底与 `on-action` 暗字，用于确认和导出，悬停用 `action-hover`；旧布局仍使用强调底的入口由对应阶段逐步迁移。 | 整屏高亮主按钮。 |
| 选中与聚焦 | `accent` 表示落点、活动对象和选中；必要时加轮廓、位置或选中文字。Tab 焦点用 `focus`，不随鼠标悬停丢失。 | 用橙色既表示选中又表示危险。 |
| 录制与危险 | 录制对应朱红圆点与「录制中」，暂停用金色双竖线和文字；危险操作优先方形、明确说明、必要时二次确认。 | 只靠红与绿区分动作。 |
| 按下与禁用 | 75 ms 内按下，90 ms 内反馈，少量内陷；禁用保持原位，用 `off` 或禁用透明度，还说明解除条件。 | 位移改变点击目标，或只给灰色但仍响应。 |
| 加载、失败、恢复 | 原位显示准备、编码与完成；出错明确对象和下一步，保留原工作和可操作的重试；硬件不可用时明确路径。 | 隐藏失败，或清除用户工作后弹一句笼统提示。 |
| 窄窗与减少动效 | 窄窗保住画面、播放和时间轴，先收说明再收浮层；系统减少动效时取消装饰过渡，音视频播放不受干预。 | 静默改成片尺寸，或缩小全部内容。 |

## 落点、时间与内容

录制圆键、时间标尺的自动点击刻度、指针热点使用同一视觉语法，也必须从形状上可区分。人工标记独立于自动点击。暂停、停止、重录与放弃表意独立。排版先保证亮文档和暗 IDE 的可读性；图片容器、缩略图、最终合成不蒙品牌滤镜。媒体和权限状态用本地实际数据，演示只用明确标注的合成信号。

保留 `BRAND.studioLabel` 与 `BRAND.editorLabel`。窗口标题变更不影响 ID、数据根或 IPC。正式入口、工作台、录制浮条、编辑器与指针的验收统一见 [Windows 验收记录](docs/windows-acceptance.md) 和 [#27](https://github.com/icy-forever/FocusCast/issues/27)。仍需在 Windows 100% / 150%、多屏和负坐标检查任务栏小图、冷启动、浮条排除和系统菜单。云端证据只验证各项实际跑过的路径。
