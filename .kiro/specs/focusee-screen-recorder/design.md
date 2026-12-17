# Design Document

## Overview

本设计描述一个 Windows 桌面录屏与自动后期工具，用 Electron + TypeScript + React 实现。核心价值在于：用户只需正常录屏，软件记录鼠标和键盘事件，随后由一条确定性的渲染管线自动生成镜头缩放、平滑跟随、光标美化、点击动效和画面包装，产出接近产品宣传片观感的演示视频。

设计围绕四个关键决策展开：

1. **原始素材 + 事件日志的分离存储。** 录制阶段只采集不含系统光标的屏幕画面、音频、摄像头，以及一份结构化的输入事件日志（Input_Event_Log）。所有"效果"（缩放、光标、点击波纹等）都在后期由事件日志重新计算，而不是烧录进原始画面。这让用户可以在录制后任意调整效果，也是"自动后期"的基础。

2. **确定性的渲染管线。** 给定工程数据和一个 Source_Time，渲染出的帧是唯一确定的，与访问顺序（顺序播放还是随机跳转）无关。这既满足需求 7.9/22.1，也让预览和导出共用同一套合成代码，保证"所见即所得"。

3. **预览与导出共用 Compositor。** 用 WebGL (via `regl`/原生 WebGL2) 在离屏画布上合成每一帧。预览时渲染到屏幕 canvas，导出时逐帧读回像素喂给 FFmpeg。两条路径调用同一个 `renderFrame(projectSnapshot, outputTime)`，差异仅来自视频编码。

4. **原生采集 + FFmpeg 编码。** 屏幕采集走 FFmpeg 的 `gfxcapture` 滤镜（Windows Graphics Capture），它支持 `capture_cursor=0` 来采集不含光标的画面，这是后期替换光标的前提，也是整个方案最关键的技术依赖。全局鼠标/键盘钩子走一个 Node 原生插件（`uiohook-napi`）。

### 技术选型与理由

| 关注点 | 选型 | 理由 / 备选 |
|---|---|---|
| 应用框架 | Electron (主进程 Node + 渲染进程 Chromium) | 跨平台、Chromium 渲染一致性、生态成熟。备选 Tauri 因 WKWebView/WebView2 差异与缺少现成采集能力被否。 |
| UI | React + TypeScript + Zustand | 编辑器状态复杂，Zustand 做可序列化的单一 store，天然适配撤销/重做与自动保存。 |
| 屏幕采集 | FFmpeg `gfxcapture` (WGC)，回退 `ddagrab` (DXGI) | WGC 支持按 hwnd/hmonitor 选择、`capture_cursor=0`、裁剪、GPU 零拷贝。ddagrab 用于不支持 WGC 的环境（region 采集用 offset/video_size）。 |
| 输入钩子 | `uiohook-napi` 原生模块 | 全局鼠标/键盘/滚轮钩子，App 不在前台也生效（满足需求 3.5）。 |
| 合成渲染 | WebGL2（离屏）+ 自写 shader | 需要动态模糊、聚光灯、圆角、阴影、缩放变换，GPU 合成才能达到预览 30fps 和导出速度。 |
| 编码/混音 | 打包的 `ffmpeg.exe`，经 `child_process` 调用 | H.264/AAC/GIF、硬件编码（NVENC/QSV/AMF）、音频变速与混音。 |
| 工程存储 | 文件系统目录 + `project.json` | 媒体是大文件，不适合塞进单一容器；JSON 便于迁移与排错。 |

### 进程模型

```mermaid
graph TB
  subgraph Main["主进程 (Node)"]
    RC[RecordingController]
    CAP[CaptureService<br/>ffmpeg gfxcapture]
    HOOK[InputHookService<br/>uiohook-napi]
    PS[ProjectStore]
    EXP[ExportService<br/>ffmpeg encode]
    GSK[GlobalShortcuts]
  end
  subgraph Renderer["渲染进程 (Chromium)"]
    UI[React UI / Zustand Store]
    TL[TimelineEditor]
    PV[PreviewPlayer]
    COMP[Compositor<br/>WebGL2]
    CE[CameraEngine]
    CR[CursorRenderer]
    TM[TimeMapper]
    AZ[AutoZoomGenerator]
    HM[HistoryManager]
    PM[PresetManager]
  end
  UI <-->|IPC| RC
  RC --> CAP
  RC --> HOOK
  RC --> PS
  UI --> PS
  UI -->|export job| EXP
  GSK -->|hotkey events| RC
  PV --> COMP
  COMP --> CE
  COMP --> CR
  CE --> TM
  EXP <-->|frame pixels via shared buffer| COMP
```

合成逻辑（CameraEngine/CursorRenderer/Compositor/TimeMapper）放在渲染进程，因为预览需要它们且必须用 GPU。导出时，主进程的 ExportService 驱动一个隐藏的渲染进程（offscreen）逐帧渲染并把像素通过共享内存传回，再管线输出给 ffmpeg。这保证预览与导出用的是同一份代码（满足需求 22.1）。

## Architecture

### 分层

- **采集层 (Main)**：CaptureService、InputHookService、RecordingController、GlobalShortcuts。只负责产出原始素材和事件日志。
- **领域层 (Renderer，纯 TS，无 DOM/GL 依赖)**：TimeMapper、CameraEngine 的运动求解、AutoZoomGenerator、segment/track 的编辑算法、ProjectModel、HistoryManager、PresetManager。这一层是纯函数 + 可序列化数据，便于做属性测试（见测试策略）。
- **渲染层 (Renderer，依赖 GL)**：Compositor、CursorRenderer 的绘制、各 overlay 的绘制。输入是领域层算出的"每帧绘制指令"，输出是像素。
- **呈现层 (Renderer，React)**：时间轴、属性面板、预览控件、设置、首页。通过 Zustand store 读写领域层数据。
- **导出层 (Main + offscreen Renderer)**：ExportService 编排，复用渲染层。

领域层与渲染层的边界很关键：CameraEngine 对任意 `t` 算出 `Viewport{cx, cy, scale}`，CursorRenderer 对任意 `t` 算出 `CursorDrawState{x, y, tilt, scale, alpha, shape, clickEffects[]}`，这些都是纯数据。Compositor 只是把这些数据加上原始帧画成像素。因此"画面"完全由数据决定，可重现、可测试。

### 关键数据流

录制：`CaptureService → screen.mp4 / audio tracks / webcam.mp4`，`InputHookService → events.jsonl`，停止后 `RecordingController → ProjectStore.create()`。

编辑：`UI 操作 → HistoryManager 记一步 → 改 ProjectModel → 触发自动保存(防抖2s) + 预览重渲`。

预览某一帧：`outputTime → TimeMapper.toSource(t) → sourceTime → CameraEngine.viewportAt(sourceTime) + CursorRenderer.stateAt(sourceTime) + 各 overlay.at(sourceTime) → Compositor.render(decodedFrame, drawState) → canvas`。

## Components and Interfaces

### 坐标系与时间模型

统一约定，贯穿全系统：

- **Source_Frame**：裁剪后的原始屏幕画面坐标系，单位物理像素，原点左上。所有时间轴编辑项（Zoom_Segment、Annotation 焦点、点击位置）都以 Source_Frame 的**归一化坐标** `[0,1]×[0,1]` 存储，乘以当前 Source_Frame 宽高得到像素。归一化保证不同裁剪/分辨率下语义一致（需求 15.6）。
- **Canvas**：输出画面，尺寸 = 导出分辨率。Content_Rect 在 Canvas 内按内边距和屏幕宽高比居中。
- **Source_Time**：录制时钟，暂停不计。单调。所有编辑项按 Source_Time 存。
- **Output_Time**：成片时间，受 Cut/Speed 影响。时间轴刻度用 Output_Time。
- **坐标变换链**：`Source_Frame(px) → [Viewport 缩放平移] → Content_Rect 内坐标 → [内边距/画幅] → Canvas(px)`。点击波纹等"锚定在画面内容上"的效果走完整条链；按键提示、固定文字锚定在 Canvas 上，跳过 Viewport 变换。

DPI 对齐（需求 1.5）：采集时记录 `captureOrigin{x,y}`（录制区域在虚拟桌面的位置，物理像素）和 `dpiScale`。InputHookService 拿到的是逻辑坐标，`sourcePx = (hookPos - captureOrigin_logical) * dpiScale`。窗口录制时 `captureOrigin` 随窗口移动更新（需求 4.10）。

### CaptureService（主进程）

职责：按来源拼 ffmpeg 命令，采集不含光标的屏幕、音频、摄像头，分段写盘。

```ts
interface CaptureSource {
  kind: 'monitor' | 'window' | 'region';
  hmonitor?: number; hwnd?: number;        // WGC 句柄选择
  region?: { x: number; y: number; w: number; h: number }; // region 用 ddagrab
  fps: 30 | 60;
}
interface AudioConfig { systemAudio: boolean; micDeviceId?: string; }
interface WebcamConfig { enabled: boolean; deviceId?: string; width: number; height: number; }

interface CaptureService {
  listSources(): Promise<SourceInfo[]>;        // 显示器 + 顶层窗口 + 缩略图
  start(src: CaptureSource, a: AudioConfig, w: WebcamConfig, outDir: string): Promise<void>;
  pause(): void; resume(): void;
  stop(): Promise<CaptureArtifacts>;           // 返回各轨文件路径与时间元数据
}
```

命令构造要点：
- 显示器/窗口：`gfxcapture=hmonitor=…` 或 `hwnd=…`，**`capture_cursor=0`**（去系统光标），`max_framerate=60`，后接 `fps=60`（WGC 不保证稳定帧率，用 fps 滤镜补/丢帧，配合 `dup_frames`）。
- 区域：WGC 不直接支持任意区域，用 `ddagrab=offset_x:offset_y:video_size`，`draw_mouse=0`。
- 窗口移动跟随（需求 1.4）：WGC 按 hwnd 采集天然跟随窗口；同时 InputHookService 轮询窗口 rect 记入事件日志。
- 分段写盘（需求 27.3）：输出 `-f segment -segment_time 5`，崩溃最多丢 5 秒。
- 音频：系统声音用 WASAPI loopback（`-f dshow` + 虚拟设备，或 ffmpeg 的 `audio=…`），麦克风单独一路 `-f dshow`，各写独立文件（需求 2.3）。
- 排除 App 自身窗口（需求 1.8）：录制控制条设为分层穿透窗口并用 `WDA_EXCLUDEFROMCAPTURE` 标记，使其不被 WGC 采集。

### InputHookService（主进程）

```ts
type InputEvent =
  | { t: number; type: 'move'; x: number; y: number }
  | { t: number; type: 'down'|'up'; button: 'left'|'right'|'middle'; x: number; y: number }
  | { t: number; type: 'wheel'; dx: number; dy: number; x: number; y: number }
  | { t: number; type: 'cursorShape'; shape: CursorShape }
  | { t: number; type: 'key'; action: 'down'|'up'; code: string; mods: Mods }   // 仅当键盘记录开启
  | { t: number; type: 'windowRect'; x: number; y: number; w: number; h: number };

type CursorShape = 'arrow'|'ibeam'|'hand'|'resize'|'wait';
```

- `t` 来自与 CaptureService 共享的单调时钟（`performance.now()` 基准，暂停时冻结），保证与画面帧偏差 < 1 帧（需求 4.9）。
- move 采样 ≥60Hz，去重相同位置（需求 4.1）。
- 光标形状用 `GetCursorInfo`/`GetIconInfo` 轮询（~30Hz）分类；取不到记 arrow（需求 4.5）。
- 事件以 JSONL 追加写入 `events.jsonl`，边录边落盘（可恢复）。
- 坐标在写入时即转为 Source_Frame 归一化坐标 + 区域外标记（需求 4.8）。

### ProjectModel（领域层，可序列化）

```ts
interface ProjectModel {
  formatVersion: number; // v2 adds non-destructive videoSplits; v1 is migrated with a backup
  media: { screen: string; audioSystem?: string; audioMic?: string; webcam?: string; };
  sourceFrame: { width: number; height: number };   // 裁剪后
  crop: { top: number; bottom: number; left: number; right: number }; // 归一化
  duration: number;                                  // Source 总时长(s)
  inputLogRef: string;                               // events.jsonl
  manualMarkers?: { id: string; t: number; label: string }[]; // 原始 Source_Time(s)，不属于自动点击
  zoomSegments: ZoomSegment[];
  cutRanges: CutRange[];
  speedRanges: SpeedRange[];
  annotations: Annotation[];
  layoutSegments: LayoutSegment[];
  keystrokeHideRanges: Range[];
  audio: { systemVolume: number; micVolume: number; systemMuted: boolean; micMuted: boolean };
  style: Style;                                      // 见 Style
  canvas: { aspect: '16:9'|'9:16'|'1:1'|'4:3'|'original' };
}

interface ZoomSegment {
  id: string; start: number; end: number;            // Source_Time
  scale: number;                                     // 1.1..5.0
  focusMode: 'follow'|'fixed'; focus?: { x: number; y: number }; // 归一化,仅 fixed
  enter: number; exit: number;                       // 秒
  easing: 'linear'|'easeInOut'|'easeOut'|'spring';
  origin: 'auto'|'manual';
}
interface CutRange { id: string; start: number; end: number; }
interface SpeedRange { id: string; start: number; end: number; speed: number; } // 0.25..8
interface Range { start: number; end: number; }
```

`Style` 聚合所有风格设置（需求 24.1）：background、padding、cornerRadius、shadow、zoomMode(`whole`|`content`)、cursor（smoothing/size/style/tilt/idleHide/motionBlur）、clickEffect、spotlight、cameraFollow（speed/stiffness/damping/deadZone）、autoZoom（mergeGap/preRoll/postRoll/defaultScale）、motionBlur、webcamStyle、keystrokeStyle。全部用归一化/比例值存储（需求 15.6）。

### TimeMapper（领域层，纯函数）

把 Cut/Speed 编译成一张分段线性映射表，供 Source↔Output 互转。

```ts
interface TimeMapper {
  build(duration: number, cuts: CutRange[], speeds: SpeedRange[]): void;
  toOutput(sourceT: number): number | null;   // 落在 Cut 内返回 null
  toSource(outputT: number): number;
  totalOutput(): number;
  isCut(sourceT: number): boolean;
}
```

构造：先按 Cut 把 `[0,duration]` 切成保留区间；每个保留区间再按 Speed 细分，每小段的 output 长度 = `len/speed`。累加得到分段线性函数。`toSource` 在保留区间上严格单调（需求 20.5），round-trip 误差来自浮点，< 1ms（需求 20.6）。Cut 与 Speed 重叠时 Cut 优先（需求 20.4）。

### AutoZoomGenerator（领域层，纯函数）

```ts
function generateAutoZoom(clicks: Click[], params: AutoZoomParams, duration: number): ZoomSegment[];
function regenerate(existing: ZoomSegment[], clicks: Click[], params, duration): ZoomSegment[];
```

算法：
1. 过滤：去掉区域外点击；把 300ms 内的连击折叠为一次（需求 6.6）。
2. 分组：按时间排序，相邻间隔 ≤ `mergeGap`(默认2.5s) 归一组（需求 6.2）。
3. 成段：`start = clamp(firstClick - preRoll, 0, duration)`，`end = clamp(lastClick + postRoll, 0, duration)`，`scale = defaultScale`，`focusMode='follow'`，`origin='auto'`（需求 6.3/6.4）。
4. 去重叠：扩展后相邻段重叠则合并（需求 6.5），保证排序且不重叠。
5. 重生成（需求 6.7/6.8）：保留所有 `manual` 段；新 auto 段减去与 manual 段重叠的部分，裁剪后 < 0.5s 丢弃。

### CameraEngine（领域层运动求解，确定性）

核心是对每个 Source_Time 求 `Viewport{cx, cy, scale}`，cx/cy 为 Source_Frame 归一化中心。

**确定性要求（需求 7.9）**：弹簧是有状态的积分器，但为保证"任意跳转 = 顺序播放"，引擎以固定步长（如 4ms）从上一个**关键时刻**（段边界）起积分到目标时刻，并对 (segmentsHash, t) 做缓存。因为每个 Zoom_Segment 的起点状态是确定的（进入前恒为 scale=1、center=画面中心，或由"段间衔接"规则确定），从段起点到任意 t 的积分结果唯一。实现用一个按 Source_Time 预计算的采样轨迹（如每 4ms 一个样本 + 线性插值），一次算好整条相机轨迹，查询即插值，天然顺序无关且快速。

求解分两层：
- **目标层（期望 Viewport）**：
  - 不在任何段内 → `scale=1, center=(.5,.5)`（需求 7.2）。
  - follow 段内 → `scale=段scale`，目标 center = 平滑后光标位置，但受 Dead_Zone 约束：光标在当前 Viewport 中心 ±deadZone 半区内则 center 不动（需求 7.4/7.10）。竖屏填充模式下段外也横向跟随（需求 16.3）。
  - fixed 段内 → center = 段 focus（需求 7.5）。
  - 进入/退出 scale 插值见下。
- **运动层（平滑）**：对目标层用临界阻尼弹簧积分，得到实际 Viewport。三档预设（慢/中/快）取临界或过阻尼参数，保证无过冲（需求 7.8）。自定义可调 stiffness/damping。
- **缩放过渡（需求 8）**：非衔接段进入时 scale 从 1→段scale 按 easing 在 `enter` 秒内插值，center 从进入瞬时位置→目标；退出对称，在段末完成。相邻段间隔 ≤1s 时不回 1.0，直接段间插值（需求 8.5）。`enter+exit > 段长` 时按比例压缩（需求 8.6）。过渡时长按 Source_Time 计，受 Speed 影响（需求 8.8）。
- **边界夹取（需求 7.6）**：算出 Viewport 后夹取 center，使可见矩形 `[cx±0.5/scale, cy±0.5/scale]` 不越界。whole 模式夹到 Canvas 场景，content 模式夹到 Source_Frame。

输出还带上"镜头速度"（平移速度、缩放速度）供动态模糊使用。

### CursorRenderer（领域层状态 + 渲染层绘制）

```ts
interface CursorDrawState {
  x: number; y: number;        // Source_Frame 归一化（平滑后）
  scale: number; tilt: number; alpha: number;
  shape: CursorShape; visible: boolean;
  clicks: ClickEffect[];       // 当前时刻活跃的点击效果
}
```

- 平滑（需求 11.2/11.3）：对 move 轨迹做参数可调的低通/弹簧平滑，但**强制通过约束**——在每个 mousedown 时刻把平滑曲线钉到真实点击位置（1px 内）。实现用"分段 Catmull-Rom + 在点击点插入硬约束结点"，或平滑后对点击邻域做位置修正。
- 大小随镜头 scale 放大（需求 11.4）；按下缩到 85% 再恢复（需求 11.8）。
- 倾斜随水平速度，停止 0.3s 回正（需求 12.1/12.2）。
- 闲置隐藏/淡入（需求 12.3/12.4）；区域外不画（需求 11.7）。
- 点击效果：波纹/实心圆，锚定 Source_Frame（需求 13.4），时长按 Output_Time（需求 13.3），落在 Cut 内不触发（需求 13.6）。

### Compositor（渲染层，WebGL2）

单一入口，预览与导出共用（需求 22.1）：

```ts
interface Compositor {
  render(frame: DecodedFrame, ctx: FrameContext): void; // 画到当前 GL target
}
interface FrameContext {
  viewport: Viewport; cursor: CursorDrawState;
  spotlight?: SpotlightState; motionBlur: MotionBlurState;
  webcam?: WebcamDrawState; annotations: AnnotationDraw[];
  keystroke?: KeystrokeDraw; style: Style; canvasSize: {w:number;h:number};
}
```

合成顺序（从底到顶）：背景（纯色/渐变/壁纸/图片，可模糊）→ 阴影 → Content_Rect（圆角裁剪内）里按 Viewport 变换 + 动态模糊绘制屏幕帧 → 聚光灯压暗 → 点击效果 → 光标 → 摄像头层 → 标注（含打码，打码在其时间区间内对 Source 区域做高斯/马赛克）→ 按键提示（锚定 Canvas）。

- 动态模糊（需求 10）：根据 viewport 平移/缩放速度做方向性模糊 shader；相邻帧 viewport 相同则跳过（强度0=关闭）。
- 圆角用 SDF 在 fragment shader 裁剪；阴影预渲染一张带模糊的 quad。
- 整体 vs 内容内缩放（需求 15.7）：whole 模式把"背景+边框+画面"整体当作场景再套 Viewport；content 模式只对 Content_Rect 内套 Viewport。

### WebcamOverlay / KeystrokeOverlay / Annotations

- WebcamOverlay：按 LayoutSegment 选布局（hidden/pip/fullscreen/split），0.4s 过渡（需求 17.4）；形状裁切、镜像、边框阴影；缩放时自动缩小 60%（需求 17.6）。
- KeystrokeOverlay：按模式过滤/合并按键，末次按键后保持 1.5s（Output_Time）淡出，固定在 Canvas，隐藏区间内不显示（需求 18）。
- Annotations：文字/箭头/框默认锚 Source_Frame 可随镜头，文字可改锚 Canvas；0.2s 淡入淡出；打码始终锚 Source_Frame 且逐帧全覆盖（需求 19）。

### PreviewPlayer（渲染层）

- 驱动：解码 screen.mp4（`<video>` 或 WebCodecs `VideoDecoder`）→ 对当前 outputTime 取 `toSource` → seek 到对应源帧 → 组装 FrameContext → Compositor.render → canvas。
- 降级（需求 22.3）：掉帧时降低内部渲染分辨率（保留全部效果），导出不受影响。
- 参数改动 200ms 内重渲当前帧（需求 22.5）；音画偏差 <40ms（需求 22.4）。

### ExportService（主进程 + offscreen 渲染）

```ts
interface ExportJob {
  format: 'mp4'|'gif';
  resolution: 720|1080|1440|2160;   // Canvas 短边
  fps: 30|60; quality: 'standard'|'high'|'veryhigh';
  gif?: { fps:10|15|20|25; width:number };
  outPath: string;
}
interface ExportService {
  start(snapshot: ProjectModel, job: ExportJob): ExportHandle;  // 用快照，隔离后续编辑(需求25.8)
}
```

流程：拍工程快照 → 预检磁盘空间（需求 25.9）→ offscreen 渲染进程逐帧（outputTime 步进 1/fps）用 Compositor 渲染 → `gl.readPixels` → 通过共享内存/管道喂 ffmpeg `rawvideo` stdin → ffmpeg 叠加变速混音后的音频（系统+麦克+点击音效，按音量，变速保音调 `atempo`，剪切点 10ms 淡入淡出）→ 编码 H.264/AAC（硬件优先 NVENC/QSV/AMF，回退 libx264）。GIF 走 `palettegen/paletteuse` 两遍，循环播放。进度每秒更新、可取消（需求 25.6/25.7/26.4）。

### 领域对象关系

```mermaid
classDiagram
  ProjectModel "1" --> "*" ZoomSegment
  ProjectModel "1" --> "*" CutRange
  ProjectModel "1" --> "*" SpeedRange
  ProjectModel "1" --> "*" Annotation
  ProjectModel "1" --> "*" LayoutSegment
  ProjectModel "1" --> "1" Style
  Style "1" --> "1" Background
  Style "1" --> "1" CursorStyle
  CameraEngine ..> ZoomSegment : reads
  CameraEngine ..> TimeMapper : uses
  CursorRenderer ..> InputEventLog : reads
  Compositor ..> CameraEngine : viewport
  Compositor ..> CursorRenderer : cursor state
  TimeMapper ..> CutRange : reads
  TimeMapper ..> SpeedRange : reads
```

## Data Models

### 工程目录结构

```
<project>/
  project.json            # ProjectModel，带 formatVersion
  media/
    screen.mp4            # 分段录制后合并/或 screen_%03d.mp4
    audio_system.wav
    audio_mic.wav
    webcam.mp4
  events.jsonl           # Input_Event_Log
  recording-markers.jsonl # 仅包含主动打标的恢复日志（自动点击不写入）
  thumbnail.png
  backups/               # 迁移/恢复备份
```

- 自动保存：写 `project.json.tmp` 再 rename 覆盖，防半截文件（需求 5.3）。
- 版本迁移：`migrate(v_from → v_to)` 链式迁移，迁移前整目录快照到 `backups/`（需求 5.7）。高版本拒开（需求 5.8）。
- 媒体缺失：加载时校验引用，缺失则列出并允许重指向（需求 5.9）。

### 人工录制标记（#23/#24）

打标按钮和可改快捷键走同一个校验后的录制命令。主进程在收到动作时采共享单调时钟，只在录制中接受，以秒存入工程、录入精度为毫秒；暂停期间不新增。相邻旗标可以同一时间，有各自稳定 ID。剪辑用 TimeMapper 暂时隐藏被剪去的旗标并映射变速，不修改原始时间。标记不参与镜头生成、媒体合成或渲染输出。旧项目没有字段时保持原样，不生成空迁移。恢复日志只有 ID/源时间/简短标签；分段失去可验证对齐时保留日志，不猜测旗标位置。

### Preset

Preset = `{ id, name, builtin: boolean, style: Style }`。内置只读（需求 24.3），可导出/导入 JSON（round-trip 相等，需求 24.5），可设默认（需求 24.7）。应用 Preset 只改 `project.style`，不碰时间轴项（需求 24.4）。

### HistoryManager

维护 `past[]` / `future[]`，每项是工程数据的不可变快照（或反向补丁）。拖动从 down 到 up 合并为一步（需求 23.5）；执行新操作清空 future（需求 23.4）；至少 100 步（需求 23.2）；关闭工程清空（需求 23.6）。撤销/重做保证精确还原（需求 23.3），通过"状态相等"验证。

## Error Handling

| 场景 | 处理 | 需求 |
|---|---|---|
| 磁盘 < 2GB | 录制前警告 | 27.1 |
| 录制中磁盘 < 500MB | 自动停止并保存已录内容 | 27.2 |
| 崩溃/断电 | 分段落盘，最多丢 5s；启动检测残留录制，提示恢复/删除 | 27.3/27.4 |
| 麦克风/摄像头权限被拒 | 提示 + 打开系统隐私设置入口，允许仅录屏 | 27.5 |
| 屏幕采集无法启动 | 显示原因，不建空工程 | 27.6 |
| 设备录制中断开 | 该轨填静音/黑帧，结束后报告时段 | 2.6 |
| 快捷键冲突 | 拒绝设置并提示 | 3.6 |
| 工程文件损坏 | 显示出错位置，不改原文件 | 5.10 |
| 导出磁盘不足 | 开始前提示 | 25.9 |
| 导出出错 | 显示原因并删半成品 | 25.10 |
| 导出 GIF 预估 > 50MB | 提示降帧率/宽度/时长 | 26.3 |
| 日志隐私 | 错误日志不含按键内容；不联网传任何录制/事件/工程数据 | 27.7/27.8 |

## Testing Strategy

领域层是纯函数 + 可序列化数据，用 **property-based testing**（fast-check）作为主力，辅以示例测试；渲染层用快照/像素对比；采集与性能用集成/基准测试。

- **属性测试（领域层）**：TimeMapper、AutoZoomGenerator、CameraEngine 轨迹、CursorRenderer 约束、ProjectStore round-trip、Preset round-trip、HistoryManager、坐标变换。见下方 Correctness Properties。
- **示例测试**：工程版本迁移（每个已知旧版本一例）、各错误分支。
- **渲染一致性**：对固定工程 + 固定 outputTime，比较 PreviewPlayer 与 ExportService 的 offscreen 帧像素（忽略编码），断言逐像素一致（需求 22.1）。Compositor 各效果用参考图快照。
- **集成/基准**：轨道同步 <50ms（需求 2.4）、停止写盘 <5s（需求 3.7）、参考硬件预览 ≥30fps（需求 22.2）、无网络流量（需求 27.8）——在真实或半真实环境测，不纳入属性测试。
- **确定性**：对 CameraEngine 用随机时间访问序列 vs 顺序访问，断言每个 t 的 Viewport 相等。

## Correctness Properties

以下为将用属性测试验证的核心不变量，每条给出被量化的输入域与断言。

### Property 1: 点击分组一致性
对任意点击时间序列与任意 mergeGap，排序后相邻点击间隔 ≤ mergeGap 的必落入同一段，> mergeGap 的必分到不同段。
**Validates: Requirements 6.2**

### Property 2: 缩放段有序且不重叠
对任意点击序列与参数，`generateAutoZoom` 的输出按 start 升序排列，且任意两段的时间区间不重叠。
**Validates: Requirements 6.5**

### Property 3: 重生成保留手动段
对任意 auto/manual 混合的段集合，`regenerate` 后所有 manual 段原样保留；新 auto 段与任一 manual 段不重叠；裁剪后时长 < 0.5s 的 auto 段被丢弃。
**Validates: Requirements 6.7, 6.8**

### Property 4: 相机求解确定性
对任意工程数据与任意时间访问序列（乱序），`viewportAt(t)` 的结果与顺序求值逐 t 完全相等。
**Validates: Requirements 7.9**

### Property 5: 跟随无过冲
在三档预设跟随速度下，对任意目标点阶跃，Viewport 中心沿每个坐标轴朝目标单调逼近，不越过目标。
**Validates: Requirements 7.8**

### Property 6: 视口不越界
对任意段配置与任意 t，可见矩形完全落在对应缩放边界内（whole 模式为 Canvas 场景，content 模式为 Source_Frame）。
**Validates: Requirements 7.6**

### Property 7: 缩放过渡单调
使用线性、缓入缓出或缓出曲线时，进入或退出过渡区间内对缩放因子的采样序列单调。
**Validates: Requirements 8.4**

### Property 8: 进出时长按比例压缩
当段长 < enter+exit 时，压缩后 enter'+exit' 等于段长，且 enter':exit' 等于原 enter:exit。
**Validates: Requirements 8.6**

### Property 9: 时间映射单调与总时长
对任意 Cut/Speed 配置，`toOutput` 在未剪切区间严格单调递增，且 `totalOutput` 等于各未剪切区间长度除以其速度之和。
**Validates: Requirements 20.5**

### Property 10: 时间映射往返一致
对任意未剪切的 sourceT，`toSource(toOutput(t))` 与 t 的误差 < 1ms。
**Validates: Requirements 20.6**

### Property 11: 变速段插入后不重叠
插入任意新 SpeedRange 后，结果集两两不重叠，重叠处以新段为准。
**Validates: Requirements 20.4**

### Property 12: 工程存储往返一致
对任意合法 ProjectModel p，`load(save(p))` 与 p 相等。
**Validates: Requirements 5.5**

### Property 13: 预设往返一致
对任意 Preset，`import(export(preset))` 与原 preset 相等。
**Validates: Requirements 24.5**

### Property 14: 撤销/重做精确还原
对任意编辑操作序列，撤销后工程数据等于该操作前状态，重做后等于该操作后状态。
**Validates: Requirements 23.3**

### Property 15: 光标经过点击位置
对任意输入日志，平滑后的光标曲线在每个 mousedown 时刻与真实点击位置偏差 ≤ 1 个 Source_Frame 像素。
**Validates: Requirements 11.3**

### Property 16: 点击效果锚定
点击效果的 Canvas 位置等于把其 Source_Frame 位置经当前 Viewport 变换后的结果。
**Validates: Requirements 13.4**

### Property 17: 布局分辨率无关
相同相对参数在任意两个不同导出分辨率下产生按比例几何相似的布局。
**Validates: Requirements 15.6**

### Property 18: DPI 坐标对齐
对任意 dpiScale 与 captureOrigin，记录的桌面点击坐标经变换映射到正确的 Source_Frame 像素。
**Validates: Requirements 1.5**

### Property 19: 预览与导出帧一致
对相同工程与相同 outputTime，预览帧与导出帧（编码前）逐像素一致。
**Validates: Requirements 22.1**
