# Requirements Document

## Introduction

本项目是一个桌面录屏与自动后期工具，目标是复刻 FocuSee 的核心体验：用户正常录屏，软件根据录制时记录的鼠标和键盘数据，自动生成镜头缩放、平滑跟随、光标美化、点击动效和画面包装，输出接近大厂产品宣传片观感的演示视频。

技术栈为 Electron + TypeScript + React。第一版优先支持 Windows 10（1903 及以上）和 Windows 11，架构上为以后支持 macOS 保留扩展点。应用完全离线运行。

第一版不包含以下功能：AI 字幕、自动删除口头禅和静音、AI 降噪、提词器、云端分享链接、摄像头抠像。

## Glossary

- **App**：整个桌面应用。
- **Recorder**：录制模块，负责采集屏幕画面、音频和摄像头画面。
- **Input_Logger**：输入事件记录器，负责在录制期间记录鼠标、键盘和光标形状。
- **Input_Event_Log**：Input_Logger 输出的事件日志。
- **Project**：一次录制产生的工程，包含原始媒体文件、Input_Event_Log 和全部编辑数据。
- **Project_Store**：工程的保存、加载和迁移模块。
- **Source_Frame**：原始录屏画面的坐标系，单位为录制区域的物理像素，原点在左上角。
- **Source_Time**：原始录制时间轴上的时间，从录制开始计时，暂停期间不计入。时间轴上的所有编辑项（缩放段、标注、布局段等）都以 Source_Time 存储。
- **Output_Time**：经过剪切和变速之后成片中的时间。
- **Time_Mapper**：负责 Source_Time 与 Output_Time 之间换算的模块。
- **Canvas**：输出画面，尺寸由画幅和导出分辨率决定。
- **Content_Rect**：Canvas 中放置屏幕画面的矩形，即扣除内边距后按屏幕原始宽高比居中的区域。
- **Viewport**：镜头视口，由中心点和缩放倍率决定。倍率为 1.0 时显示完整画面，倍率为 s 时显示的内容宽高为完整画面的 1/s。
- **Zoom_Segment**：缩放段，包含 Source_Time 区间、倍率、焦点模式、焦点、进入时长、退出时长、缓动曲线和来源标记（自动或手动）。
- **Focus_Mode**：缩放段的焦点模式，取值为"跟随光标"或"固定点"。
- **Dead_Zone**：Viewport 中央的一块区域，光标在其中移动时镜头目标点不变。
- **Auto_Zoom_Generator**：根据点击事件自动生成 Zoom_Segment 的模块。
- **Camera_Engine**：镜头引擎，计算每一帧的 Viewport。
- **Cursor_Renderer**：后期绘制光标及点击效果的模块。
- **Compositor**：合成器，把背景、屏幕画面、光标、效果、摄像头、标注和按键显示合成为一帧 Canvas。
- **Webcam_Overlay**：摄像头画面的合成层。
- **Layout_Segment**：摄像头布局段，指定一段 Source_Time 区间内的摄像头布局。
- **Keystroke_Overlay**：在画面上显示按键组合的合成层。
- **Annotation**：标注，包括文字、箭头、矩形框和模糊/马赛克区域。
- **Cut_Range**：剪切区间，被剪切的 Source_Time 区间不出现在成片中。
- **Speed_Range**：变速区间，指定一段 Source_Time 区间的播放速度。
- **Timeline_Editor**：多轨时间轴编辑器。
- **Preview_Player**：实时预览播放器。
- **History_Manager**：撤销和重做管理模块。
- **Style**：画面风格设置的集合，内容见需求 24。
- **Preset**：保存下来的 Style。
- **Preset_Manager**：预设管理模块。
- **Exporter**：导出模块。

## Requirements

### Requirement 1: 录制来源选择

**User Story:** 作为录制者，我想选择录全屏、单个窗口或自定义区域，以便只录需要展示的内容。

#### Acceptance Criteria

1. THE Recorder SHALL 列出所有已连接的显示器和所有可见的顶层窗口作为录制来源，每个来源附带缩略图和名称。
2. WHEN 用户选择区域录制, THE Recorder SHALL 显示一个可拖动、可调整大小的选框，并实时显示选框的像素宽高。
3. THE Recorder SHALL 为区域选框提供 16:9、9:16、1:1、4:3 和自由比例五种比例锁定选项。
4. WHEN 用户选择窗口录制且被录窗口在录制中移动或改变大小, THE Recorder SHALL 继续只采集该窗口的内容。
5. THE Recorder SHALL 以显示器的物理像素分辨率采集画面，并在系统缩放比例为 100% 到 300% 时保持鼠标坐标与画面像素对齐。
6. THE Recorder SHALL 支持 30 fps 和 60 fps 两种采集帧率，默认 60 fps。
7. THE Recorder SHALL 采集不含系统鼠标指针的屏幕画面，光标由 Cursor_Renderer 在后期绘制。
8. THE Recorder SHALL 不把 App 自身的录制控制条和倒计时窗口采集进画面。

### Requirement 2: 音频与摄像头采集

**User Story:** 作为录制者，我想同时录系统声音、麦克风和摄像头，以便在演示中加入讲解和真人画面。

#### Acceptance Criteria

1. THE Recorder SHALL 允许用户分别开关系统声音、麦克风和摄像头，并从设备列表中选择具体的麦克风和摄像头。
2. WHILE 录制设置界面处于打开状态, THE Recorder SHALL 实时显示麦克风音量电平和摄像头预览画面。
3. THE Recorder SHALL 把系统声音、麦克风和摄像头分别保存为独立的轨道文件。
4. THE Recorder SHALL 使所有轨道与屏幕画面使用同一个 Source_Time 时钟，任意两条轨道在同一时刻的偏差不超过 50 毫秒。
5. WHERE 摄像头设备支持, THE Recorder SHALL 以不低于 1280×720、30 fps 的规格采集摄像头画面。
6. IF 所选麦克风或摄像头在录制过程中断开, THEN THE Recorder SHALL 继续录制其余轨道，在断开期间为该轨道填充静音或黑帧，并在录制结束后提示用户哪条轨道在哪段时间断开。

### Requirement 3: 录制控制

**User Story:** 作为录制者，我想方便地开始、暂停和停止录制，以便录制过程不打断我的演示。

#### Acceptance Criteria

1. WHEN 用户点击开始录制, THE Recorder SHALL 显示倒计时，倒计时结束后开始采集。倒计时可设为 0、3、5、10 秒，默认 3 秒。
2. WHILE 倒计时进行中, THE Recorder SHALL 允许用户取消录制，取消后不生成任何文件。
3. WHILE 录制进行中, THE Recorder SHALL 显示一个悬浮控制条，包含已录制时长、暂停/继续、停止、重新开始和放弃按钮。
4. WHEN 用户暂停录制, THE Recorder SHALL 停止写入所有轨道和输入事件，暂停时长不计入 Source_Time。
5. THE App SHALL 提供可自定义的全局快捷键，默认 Ctrl+Shift+R 开始/停止录制、Ctrl+Shift+P 暂停/继续录制，App 窗口不在前台时快捷键也生效。
6. IF 用户设置的快捷键已被系统或其他程序注册, THEN THE App SHALL 拒绝该设置并提示快捷键冲突。
7. WHEN 用户停止录制, THE Recorder SHALL 在 5 秒内完成文件写入（以 10 分钟录制为基准），创建 Project 并打开编辑界面。
8. WHEN 用户点击放弃并确认, THE Recorder SHALL 删除本次录制产生的全部文件。

### Requirement 4: 输入事件记录

**User Story:** 作为录制者，我想让软件在录制时记下我的鼠标和键盘操作，以便后期自动生成镜头和光标效果。

#### Acceptance Criteria

1. WHILE 录制进行中, THE Input_Logger SHALL 以不低于 60 Hz 的频率记录鼠标位置，鼠标静止时不重复记录相同位置。
2. THE Input_Logger SHALL 记录每次鼠标按下和抬起事件，包括按键（左键、右键、中键）、位置和 Source_Time。
3. THE Input_Logger SHALL 记录每次滚轮事件，包括方向、滚动量、位置和 Source_Time。
4. THE Input_Logger SHALL 记录光标形状类型的变化，至少区分箭头、文本 I 形、手形、调整大小和等待五类。
5. IF 平台无法提供当前光标形状, THEN THE Input_Logger SHALL 把该时刻的光标形状记为箭头。
6. WHERE 键盘记录已开启, THE Input_Logger SHALL 记录每次按键的按下和抬起事件，包括键码、Source_Time 和当时按住的修饰键（Ctrl、Alt、Shift、Win）。
7. WHERE 键盘记录已关闭, THE Input_Logger SHALL 不记录任何键盘事件。
8. THE Input_Logger SHALL 把所有事件坐标转换为 Source_Frame 坐标；录制区域外的事件保留换算后的坐标（可以为负数或超出宽高）并标记为"区域外"。
9. THE Input_Logger SHALL 与 Recorder 使用同一个 Source_Time 时钟，事件时间戳与对应画面帧的偏差不超过 1 帧时长。
10. WHEN 窗口录制中被录窗口移动或改变大小, THE Input_Logger SHALL 记录窗口边界的变化，使事件坐标始终相对于窗口当时的位置。

### Requirement 5: 工程存储

**User Story:** 作为编辑者，我想让每次录制和编辑都自动保存成工程，以便随时关闭软件后接着编辑。

#### Acceptance Criteria

1. WHEN 录制结束, THE Project_Store SHALL 在一个独立的工程目录中保存屏幕视频、各音频轨道、摄像头视频、Input_Event_Log 和工程文件 project.json。
2. WHEN 工程数据发生变化, THE Project_Store SHALL 在最后一次变化后 2 秒内自动保存工程文件。
3. THE Project_Store SHALL 先写入临时文件再替换原文件，保证写入中断时原工程文件保持完好。
4. WHEN 用户打开工程, THE Project_Store SHALL 恢复全部编辑数据，包括 Zoom_Segment、Cut_Range、Speed_Range、Style、Layout_Segment、Annotation、按键显示隐藏区间和音轨音量。
5. THE Project_Store SHALL 保证往返一致：把工程数据保存后再加载，得到的数据与保存前相等。
6. THE Project_Store SHALL 在工程文件中写入格式版本号。
7. WHEN 用户打开旧格式版本的工程, THE Project_Store SHALL 把工程自动迁移到当前版本，并保留迁移前的文件备份。
8. IF 工程文件的格式版本高于 App 支持的版本, THEN THE Project_Store SHALL 拒绝打开该工程并提示用户升级 App。
9. IF 工程引用的媒体文件缺失, THEN THE Project_Store SHALL 列出缺失的文件，并允许用户重新指定文件位置。
10. IF 工程文件无法解析, THEN THE Project_Store SHALL 显示出错位置，并且不修改原文件。
11. THE App SHALL 在首页显示最近打开的 20 个工程，每项显示缩略图、成片时长和最后修改时间。

### Requirement 6: 自动缩放

**User Story:** 作为录制者，我想让软件在我点击的地方自动放大，以便不用手动打关键帧就能得到重点突出的视频。

#### Acceptance Criteria

1. WHEN 录制结束并创建 Project, THE Auto_Zoom_Generator SHALL 根据 Input_Event_Log 中的左键点击事件生成 Zoom_Segment，并把来源标记设为"自动"。
2. THE Auto_Zoom_Generator SHALL 把相邻间隔不超过合并间隔的点击归入同一个 Zoom_Segment。合并间隔默认 2.5 秒，可在 0.5 到 10 秒之间调整。
3. THE Auto_Zoom_Generator SHALL 把每个 Zoom_Segment 的开始时间设为段内第一次点击时间减去提前量（默认 0.5 秒），结束时间设为段内最后一次点击时间加上停留时长（默认 2.0 秒），并把结果限制在 0 到录制总时长之间。
4. THE Auto_Zoom_Generator SHALL 把生成的 Zoom_Segment 倍率设为默认倍率（默认 2.0），Focus_Mode 设为"跟随光标"。
5. THE Auto_Zoom_Generator SHALL 保证生成的 Zoom_Segment 按开始时间排序且时间区间互不重叠；两个段在扩展提前量和停留时长后重叠时，合并为一个段。
6. THE Auto_Zoom_Generator SHALL 把双击和三击视为一次点击，并忽略标记为"区域外"的点击。
7. WHEN 用户执行"重新生成自动缩放", THE Auto_Zoom_Generator SHALL 只替换来源为"自动"的段，保留所有来源为"手动"的段，并删去新生成段与手动段重叠的部分。
8. IF 新生成的段在删去重叠部分后时长小于 0.5 秒, THEN THE Auto_Zoom_Generator SHALL 丢弃该段。
9. WHERE 自动缩放已关闭, THE Auto_Zoom_Generator SHALL 不生成任何 Zoom_Segment。

### Requirement 7: 镜头跟随

**User Story:** 作为观众，我想让放大后的镜头平稳地跟着光标走，以便始终看清操作位置又不会头晕。

#### Acceptance Criteria

1. THE Camera_Engine SHALL 为每个 Source_Time 计算一个 Viewport；每个输出帧使用其对应 Source_Time 的 Viewport。
2. WHILE 当前时刻不在任何 Zoom_Segment 内，且不处于按需求 8.5 衔接的两个相邻 Zoom_Segment 之间的间隔内, THE Camera_Engine SHALL 使用倍率 1.0、中心为画面中心的 Viewport。
3. WHILE 当前时刻处于 Focus_Mode 为"跟随光标"的 Zoom_Segment 内, THE Camera_Engine SHALL 以弹簧阻尼运动把 Viewport 中心移向目标点，目标点为 Cursor_Renderer 平滑后的光标位置。
4. WHILE 光标位于 Viewport 的 Dead_Zone 内, THE Camera_Engine SHALL 保持目标点不变。Dead_Zone 默认为 Viewport 宽高的 50%，可在 0% 到 90% 之间调整。
5. WHILE 当前时刻处于 Focus_Mode 为"固定点"的 Zoom_Segment 内, THE Camera_Engine SHALL 把 Viewport 中心移到该段的焦点。
6. THE Camera_Engine SHALL 限制镜头位置，使任何一帧的可见区域都不超出可缩放内容的边界：内容内缩放模式下为 Source_Frame，整体缩放模式下为整个 Canvas 场景。
7. THE Camera_Engine SHALL 提供慢、中、快三档跟随速度，并允许自定义弹簧的刚度和阻尼。
8. WHILE 使用默认的三档跟随速度, THE Camera_Engine SHALL 使 Viewport 中心不越过目标点（无过冲）。
9. THE Camera_Engine SHALL 保持确定性：相同的工程数据和相同的 Source_Time 得到相同的 Viewport，结果与预览是顺序播放还是任意跳转无关。
10. WHILE 光标静止且镜头已收敛, THE Camera_Engine SHALL 保持 Viewport 静止，相邻帧的中心位移小于 0.1 个 Source_Frame 像素。

### Requirement 8: 缩放过渡

**User Story:** 作为观众，我想让镜头放大和缩小的过程顺滑自然，以便画面有专业宣传片的运镜感。

#### Acceptance Criteria

1. WHEN 当前时刻进入一个不与前一段按需求 8.5 衔接的 Zoom_Segment, THE Camera_Engine SHALL 从段开始时刻起，在进入时长内把倍率从 1.0 过渡到段倍率，同时把 Viewport 中心从当前位置过渡到段的目标点。进入时长默认 0.6 秒，可在 0.1 到 2.0 秒之间调整。
2. WHEN 当前时刻进入一个不与后一段按需求 8.5 衔接的 Zoom_Segment 的退出阶段, THE Camera_Engine SHALL 在退出时长内把倍率过渡回 1.0、把 Viewport 中心过渡回画面中心，并在段结束时刻完成过渡。退出时长默认 0.6 秒，可在 0.1 到 2.0 秒之间调整。
3. THE Camera_Engine SHALL 为每个 Zoom_Segment 提供线性、缓入缓出、缓出和平滑弹性四种缓动曲线，默认缓入缓出。
4. WHILE 使用线性、缓入缓出或缓出曲线的过渡进行中, THE Camera_Engine SHALL 使倍率单调变化。
5. WHEN 两个相邻 Zoom_Segment 之间的间隔不超过 1.0 秒, THE Camera_Engine SHALL 从前一段的倍率和中心直接过渡到后一段的倍率和目标点，中途不回到倍率 1.0。
6. IF Zoom_Segment 的时长小于进入时长与退出时长之和, THEN THE Camera_Engine SHALL 按比例缩短进入时长和退出时长，使两者之和等于段时长。
7. THE Camera_Engine SHALL 使倍率和 Viewport 中心随 Source_Time 连续变化，只在 Cut_Range 的剪切点处允许跳变。
8. THE Camera_Engine SHALL 按 Source_Time 计算过渡时长，处于 Speed_Range 内的过渡随画面一起变速。

### Requirement 9: 手动缩放段编辑

**User Story:** 作为编辑者，我想手动添加和调整缩放段，以便修正自动缩放的结果或放大我想强调的区域。

#### Acceptance Criteria

1. WHEN 用户在缩放轨道上执行"添加缩放", THE Timeline_Editor SHALL 在播放头位置添加一个时长 3 秒、倍率 2.0、Focus_Mode 为"跟随光标"、来源为"手动"的 Zoom_Segment。
2. IF 播放头位置到下一个 Zoom_Segment 之间的空间不足 3 秒, THEN THE Timeline_Editor SHALL 使用可用空间作为段时长；可用空间小于 0.5 秒时拒绝添加并提示原因。
3. THE Timeline_Editor SHALL 支持拖动 Zoom_Segment 改变位置、拖动段的左右边缘改变开始或结束时间，以及删除段。
4. THE Timeline_Editor SHALL 保证 Zoom_Segment 时长不小于 0.5 秒，并在拖动时阻止段与相邻段重叠，段边缘碰到相邻段边缘时停止移动。
5. THE Timeline_Editor SHALL 允许为每个 Zoom_Segment 设置倍率（1.1 到 5.0，步长 0.1）、Focus_Mode、进入时长、退出时长和缓动曲线。
6. WHEN 用户把 Focus_Mode 设为"固定点"并在预览画面上点击或拖动焦点框, THE Timeline_Editor SHALL 把该位置设为段的焦点，并在预览上显示该倍率下的 Viewport 范围框。
7. WHEN 用户修改来源为"自动"的 Zoom_Segment, THE Timeline_Editor SHALL 把该段的来源改为"手动"。
8. THE Timeline_Editor SHALL 支持同时选中多个 Zoom_Segment，并批量修改倍率、进入时长、退出时长和缓动曲线。

### Requirement 10: 动态模糊

**User Story:** 作为观众，我想在镜头快速移动时看到轻微的动态模糊，以便运镜看起来像真实摄像机拍出来的。

#### Acceptance Criteria

1. WHERE 镜头动态模糊已开启, THE Compositor SHALL 根据当前帧镜头的平移速度和缩放速度对屏幕画面施加方向性模糊，模糊程度与速度成正比。
2. WHILE 相邻两帧的 Viewport 倍率和中心都相同, THE Compositor SHALL 不对屏幕画面施加模糊。
3. THE Compositor SHALL 提供 0% 到 100% 的动态模糊强度，默认 50%；强度为 0% 时效果等同关闭。
4. WHERE 光标动态模糊已开启, THE Cursor_Renderer SHALL 根据光标移动速度对光标施加方向性模糊。

### Requirement 11: 光标平滑与外观

**User Story:** 作为观众，我想看到移动平滑、尺寸醒目的光标，以便轻松跟上演示者的操作。

#### Acceptance Criteria

1. THE Cursor_Renderer SHALL 在后期根据 Input_Event_Log 绘制光标。
2. THE Cursor_Renderer SHALL 提供 0 到 100 的平滑度设置，默认 60；平滑度为 0 时，绘制位置等于记录的原始位置。
3. THE Cursor_Renderer SHALL 保证每次鼠标按下时刻绘制的光标位置与该次点击的原始位置偏差不超过 1 个 Source_Frame 像素。
4. THE Cursor_Renderer SHALL 提供 0.5 到 4.0 倍的光标大小设置，默认 1.5 倍；光标随镜头倍率一起放大。
5. THE Cursor_Renderer SHALL 提供系统原始、macOS 风格、Windows 风格和圆点四种光标样式，并按记录的光标形状类型选择对应图标。
6. THE Cursor_Renderer SHALL 提供隐藏光标的选项。
7. WHILE 光标位于录制区域外, THE Cursor_Renderer SHALL 不绘制光标。
8. WHEN 鼠标按键按下, THE Cursor_Renderer SHALL 在 0.1 秒内把光标缩小到 85%，并在按键抬起后 0.1 秒内恢复原大小。

### Requirement 12: 光标倾斜与闲置隐藏

**User Story:** 作为观众，我想看到有动感的光标，并且光标在不用时自动消失，以便画面更生动也更干净。

#### Acceptance Criteria

1. WHERE 动态倾斜已开启, THE Cursor_Renderer SHALL 按光标水平移动速度使光标向移动方向倾斜，最大倾斜角默认 15°，可在 0° 到 30° 之间调整。
2. WHEN 光标停止移动, THE Cursor_Renderer SHALL 在 0.3 秒内把倾斜角恢复为 0°。
3. WHERE 闲置隐藏已开启, WHEN 光标静止时间超过闲置时长, THE Cursor_Renderer SHALL 在 0.3 秒内把光标淡出。闲置时长默认 3 秒，可在 1 到 10 秒之间调整。
4. WHEN 处于隐藏状态的光标开始移动或发生点击, THE Cursor_Renderer SHALL 在 0.15 秒内把光标淡入。

### Requirement 13: 点击效果

**User Story:** 作为观众，我想在每次点击时看到明显的视觉提示，以便知道演示者点了哪里。

#### Acceptance Criteria

1. WHEN 鼠标按键按下, THE Cursor_Renderer SHALL 在点击位置播放点击效果。效果样式可选波纹扩散、实心高亮圆或无，默认波纹扩散。
2. THE Cursor_Renderer SHALL 允许左键和右键使用不同的效果颜色。
3. THE Cursor_Renderer SHALL 按 Output_Time 计算点击效果时长，默认 0.4 秒，可在 0.2 到 1.0 秒之间调整。
4. THE Cursor_Renderer SHALL 把点击效果锚定在 Source_Frame 坐标上，使效果随镜头移动和缩放并与画面内容对齐。
5. WHERE 点击音效已开启, THE Preview_Player 和 Exporter SHALL 在每次点击对应的 Output_Time 混入点击音效。音效可从至少 3 种内置音效中选择，音量可在 0% 到 100% 之间调整。
6. IF 点击发生在 Cut_Range 内, THEN THE Cursor_Renderer SHALL 不播放该次点击的视觉效果和音效。

### Requirement 14: 聚光灯

**User Story:** 作为观众，我想让光标周围以外的区域变暗，以便注意力集中在操作位置。

#### Acceptance Criteria

1. WHERE 聚光灯已开启, THE Compositor SHALL 压暗屏幕画面中光标周围圆形区域以外的部分。
2. THE Compositor SHALL 允许调整聚光灯半径（Viewport 宽度的 5% 到 40%）、压暗不透明度（0% 到 90%，默认 60%）和边缘羽化程度。
3. THE Compositor SHALL 使聚光灯中心跟随 Cursor_Renderer 绘制的光标位置。
4. THE Compositor SHALL 允许把聚光灯设为全程生效或只在 Zoom_Segment 内生效；在生效与不生效之间切换时用 0.3 秒淡入淡出。
5. WHILE 光标因闲置而隐藏, THE Compositor SHALL 同步淡出聚光灯。

### Requirement 15: 背景与画面包装

**User Story:** 作为编辑者，我想给录屏加上漂亮的背景、圆角和阴影，以便视频看起来像精心制作的宣传素材。

#### Acceptance Criteria

1. THE Compositor SHALL 提供纯色、线性渐变（2 到 5 个色标，角度可调）、内置壁纸（至少 10 张）和用户图片四种背景类型；图片背景按覆盖方式填满 Canvas。
2. THE Compositor SHALL 提供 0% 到 100% 的背景模糊强度。
3. THE Compositor SHALL 提供 0% 到 25% 的内边距（相对 Canvas 短边），并把屏幕画面按原始宽高比放在扣除内边距后的区域中央，形成 Content_Rect。
4. THE Compositor SHALL 提供 Content_Rect 的圆角半径（Content_Rect 短边的 0% 到 10%）和阴影（模糊半径、不透明度、偏移）设置。
5. THE Compositor SHALL 允许分别裁剪屏幕画面的上、下、左、右边缘，裁剪后的画面作为镜头计算和合成使用的 Source_Frame。
6. THE Compositor SHALL 以相对比例保存所有尺寸参数，使不同导出分辨率下的画面布局相同。
7. THE Compositor SHALL 提供两种缩放方式：整体缩放（背景、圆角和阴影与屏幕画面一起放大，默认）和内容内缩放（只放大 Content_Rect 内的画面，背景和边框保持不动）。

### Requirement 16: 画幅比例

**User Story:** 作为编辑者，我想把同一段录屏输出成不同画幅，以便分别发到横屏和竖屏平台。

#### Acceptance Criteria

1. THE Compositor SHALL 提供 16:9、9:16、1:1、4:3 和原始比例五种画幅，默认 16:9。
2. WHEN 用户切换画幅, THE Compositor SHALL 保留所有时间轴编辑数据，并按新画幅重新排版画面。
3. WHERE 竖屏填充模式已开启且屏幕画面比 Canvas 更宽, THE Camera_Engine SHALL 使用与 Canvas 宽高比相同的 Viewport 填满画面高度，并在 Zoom_Segment 之外也横向跟随光标。

### Requirement 17: 摄像头画中画

**User Story:** 作为录制者，我想把摄像头画面以画中画等布局放进视频，以便观众看到讲解者本人。

#### Acceptance Criteria

1. THE Webcam_Overlay SHALL 提供隐藏、画中画、摄像头全屏和左右分屏四种布局；Project 含摄像头轨道时，默认全程使用画中画布局。
2. THE Timeline_Editor SHALL 允许用户在摄像头轨道上添加、移动、调整和删除 Layout_Segment，每个 Layout_Segment 指定一种布局。
3. THE Webcam_Overlay SHALL 允许设置画中画的位置（四个角预设或自由拖动）、大小（Canvas 短边的 10% 到 40%，默认 20%）、形状（圆形、圆角矩形、正方形）、边框宽度和颜色、阴影以及水平镜像。
4. WHEN 布局发生切换, THE Webcam_Overlay SHALL 用 0.4 秒动画过渡位置和大小。
5. THE Webcam_Overlay SHALL 按所选形状居中裁切摄像头画面，保持原始宽高比，不拉伸画面。
6. WHERE 缩放时自动缩小已开启, WHILE 镜头倍率大于 1.0, THE Webcam_Overlay SHALL 把画中画缩小到设定大小的 60%。
7. IF Project 不含摄像头轨道, THEN THE Timeline_Editor SHALL 禁用摄像头轨道和摄像头相关设置。

### Requirement 18: 按键显示

**User Story:** 作为观众，我想在画面上看到演示者按下的快捷键，以便学会对应的操作。

#### Acceptance Criteria

1. WHERE 按键显示已开启且模式为"仅快捷键", THE Keystroke_Overlay SHALL 显示包含 Ctrl、Alt 或 Win 修饰键的组合键，以及单独按下的 F1 到 F12 和 Esc，显示格式如"Ctrl + Shift + S"。
2. WHERE 按键显示已开启且模式为"全部按键", THE Keystroke_Overlay SHALL 显示所有按键，并把间隔不超过 1 秒的连续可打印字符合并显示在同一个气泡中。
3. THE Keystroke_Overlay SHALL 在最后一次按键后保持显示 1.5 秒（按 Output_Time 计算）再淡出；出现新按键时立即替换当前显示内容。
4. THE Keystroke_Overlay SHALL 提供底部居中（默认）、左下、右下和顶部居中四种位置，以及亮色和暗色两种主题和大小设置。
5. THE Keystroke_Overlay SHALL 固定在 Canvas 上，不随镜头移动或缩放。
6. THE Timeline_Editor SHALL 允许用户指定隐藏按键显示的时间区间，用于避免泄露密码等输入内容。
7. WHILE 当前时刻位于按键显示隐藏区间内, THE Keystroke_Overlay SHALL 不显示任何按键。

### Requirement 19: 标注与打码

**User Story:** 作为编辑者，我想在视频中添加文字、箭头、框选和打码，以便解释重点并遮住敏感信息。

#### Acceptance Criteria

1. THE Timeline_Editor SHALL 提供文字、箭头、矩形框和模糊/马赛克区域四种 Annotation，新建的 Annotation 从播放头位置开始，默认持续 3 秒。
2. THE Compositor SHALL 默认把文字、箭头和矩形框锚定在 Source_Frame 坐标上，使其随镜头移动和缩放；文字 Annotation 可改为固定在 Canvas 上。
3. THE Compositor SHALL 始终把模糊/马赛克区域锚定在 Source_Frame 坐标上，并在其时间区间内的每一帧完全覆盖指定区域。
4. THE Compositor SHALL 让文字、箭头和矩形框在出现和消失时各用 0.2 秒淡入淡出；模糊/马赛克区域不使用淡入淡出。
5. THE Timeline_Editor SHALL 允许用户在预览画面上直接拖动 Annotation 改变位置和大小，并在属性面板中设置颜色、字号、线宽和模糊强度。
6. THE Compositor SHALL 让模糊/马赛克区域提供高斯模糊和马赛克两种样式。

### Requirement 20: 剪切与变速

**User Story:** 作为编辑者，我想剪掉多余的片段、加速等待的片段，以便成片紧凑。

#### Acceptance Criteria

1. THE Timeline_Editor SHALL 允许用户在视频轨道上选中一段区间并剪切，生成 Cut_Range；Cut_Range 内的内容不出现在成片中。
2. THE Timeline_Editor SHALL 允许用户拖动视频轨道的开头和结尾来修剪成片的起止位置。
3. THE Timeline_Editor SHALL 允许用户为一段区间设置 0.25 倍到 8 倍的播放速度，生成 Speed_Range，并提供 0.5、1.5、2、4、8 倍的快捷选项。
4. THE Timeline_Editor SHALL 保证 Speed_Range 之间互不重叠；新的 Speed_Range 覆盖已有 Speed_Range 的重叠部分。Cut_Range 与 Speed_Range 重叠时，以 Cut_Range 为准。
5. THE Time_Mapper SHALL 提供 Source_Time 到 Output_Time 的映射，该映射在未被剪切的区间内严格单调递增，成片总时长等于每个未剪切区间的长度除以其速度之和。
6. THE Time_Mapper SHALL 保证往返一致：对任何未被剪切的 Source_Time t，先换算为 Output_Time 再换算回 Source_Time，结果与 t 的误差小于 1 毫秒。
7. THE Exporter SHALL 对 Speed_Range 内的音频做同倍率变速并保持音调。
8. WHERE 变速静音已开启, THE Exporter SHALL 把速度不等于 1 的区间静音。
9. THE Exporter SHALL 在每个剪切点两侧各做 10 毫秒的音频淡入淡出，避免爆音。
10. THE Timeline_Editor SHALL 在剪切点显示标记，并允许用户通过该标记恢复被剪切的区间。

### Requirement 21: 时间轴编辑器

**User Story:** 作为编辑者，我想在一条多轨时间轴上看到并调整所有编辑项，以便精确控制成片。

#### Acceptance Criteria

1. THE Timeline_Editor SHALL 显示视频轨道（含剪切和变速）、缩放轨道、摄像头布局轨道、标注轨道、按键显示轨道和各音频轨道的波形，并在视频轨道上标出每次点击的位置。
2. THE Timeline_Editor SHALL 以 Output_Time 作为时间刻度，被剪切的区间不占时间轴长度。
3. WHEN 用户拖动或点击播放头, THE Preview_Player SHALL 在 100 毫秒内显示对应时刻的画面。
4. THE Timeline_Editor SHALL 支持水平缩放，范围从一屏显示全部时长到单帧精度。
5. WHILE 用户拖动编辑项, THE Timeline_Editor SHALL 把边缘吸附到距离 8 个屏幕像素以内的播放头、其他编辑项边缘或点击标记；按住 Alt 时暂停吸附。
6. WHEN 用户选中一个编辑项, THE Timeline_Editor SHALL 在属性面板中显示并允许修改该项的全部参数。
7. THE Timeline_Editor SHALL 支持以下快捷键：空格播放/暂停，Delete 删除选中项，S 在播放头处分割视频，左/右方向键前进或后退一帧，Ctrl+Z 撤销，Ctrl+Shift+Z 重做。
8. THE Timeline_Editor SHALL 允许为每条音频轨道单独设置音量（0% 到 200%）和静音。

### Requirement 22: 实时预览

**User Story:** 作为编辑者，我想实时看到和导出结果一致的预览，以便边调边看。

#### Acceptance Criteria

1. THE Preview_Player 和 Exporter SHALL 使用同一套 Compositor 渲染逻辑；在相同分辨率下，同一 Output_Time 的预览帧和导出帧只允许存在视频编码造成的差异。
2. WHILE 在参考硬件（4 核 CPU、集成显卡、1080p 素材）上播放预览, THE Preview_Player SHALL 保持不低于 30 fps 的帧率。
3. IF 预览帧率低于 30 fps, THEN THE Preview_Player SHALL 降低预览渲染分辨率，并保留全部效果。
4. WHILE 预览播放中, THE Preview_Player SHALL 使音频与画面的偏差不超过 40 毫秒。
5. WHEN 用户修改任何参数, THE Preview_Player SHALL 在 200 毫秒内显示修改后的画面。
6. THE Preview_Player SHALL 提供全屏预览。

### Requirement 23: 撤销与重做

**User Story:** 作为编辑者，我想撤销和重做任何编辑，以便放心尝试不同效果。

#### Acceptance Criteria

1. THE History_Manager SHALL 记录所有修改工程数据的操作，并允许撤销和重做。
2. THE History_Manager SHALL 至少保存最近 100 步操作。
3. THE History_Manager SHALL 保证撤销后的工程数据与该操作执行前完全相等，重做后的工程数据与撤销前完全相等。
4. WHEN 用户在撤销之后执行新的编辑操作, THE History_Manager SHALL 清空重做记录。
5. THE History_Manager SHALL 把一次连续拖动（从按下到抬起）记为一步操作，包括拖动时间轴编辑项和拖动滑块。
6. WHEN 用户关闭工程, THE History_Manager SHALL 清空该工程的撤销和重做记录。

### Requirement 24: 样式预设

**User Story:** 作为编辑者，我想把调好的风格保存成预设，以便下一个视频一键套用。

#### Acceptance Criteria

1. THE Preset_Manager SHALL 把以下设置作为一个 Style 保存：背景、内边距、圆角、阴影、画幅、缩放方式、光标设置、点击效果、聚光灯、镜头跟随参数、自动缩放参数、动态模糊、摄像头样式和按键显示样式。
2. THE Preset_Manager SHALL 支持把当前 Style 保存为 Preset，以及应用、重命名和删除 Preset。
3. THE Preset_Manager SHALL 内置至少 6 个 Preset，内置 Preset 不可删除或覆盖。
4. WHEN 用户应用 Preset, THE Preset_Manager SHALL 只修改当前 Project 的 Style，不修改 Zoom_Segment、Cut_Range、Speed_Range、Annotation 和 Layout_Segment。
5. THE Preset_Manager SHALL 支持把 Preset 导出为 JSON 文件和从 JSON 文件导入，导出后再导入得到的 Preset 与原 Preset 相等。
6. IF 导入的文件不是有效的 Preset, THEN THE Preset_Manager SHALL 拒绝导入并说明原因，现有 Preset 保持不变。
7. THE Preset_Manager SHALL 允许把一个 Preset 设为默认，新建的 Project 使用默认 Preset 的 Style。

### Requirement 25: 导出 MP4

**User Story:** 作为编辑者，我想把成片导出成高质量的 MP4，以便发布到各个平台。

#### Acceptance Criteria

1. THE Exporter SHALL 输出 H.264 视频和 AAC 音频的 MP4 文件。
2. THE Exporter SHALL 提供 720p、1080p、1440p 和 2160p 四档分辨率，分辨率数值对应 Canvas 短边（例如 9:16 画幅的 1080p 为 1080×1920）；提供 30 fps 和 60 fps 两档帧率；提供标准、高、极高三档画质。
3. THE Exporter SHALL 使导出视频时长与成片总时长的差不超过 1 帧。
4. THE Exporter SHALL 在硬件编码器（NVENC、Quick Sync 或 AMF）可用时使用硬件编码，不可用时使用软件编码。
5. THE Exporter SHALL 按工程中设置的音量混合系统声音、麦克风和点击音效。
6. WHILE 导出进行中, THE Exporter SHALL 每秒至少更新一次进度百分比和预计剩余时间。
7. WHEN 用户取消导出, THE Exporter SHALL 在 2 秒内停止导出并删除未完成的文件。
8. WHEN 用户开始导出, THE Exporter SHALL 使用当时的工程数据快照，导出期间的编辑不影响本次导出结果。
9. IF 目标磁盘的可用空间小于预估文件大小, THEN THE Exporter SHALL 在开始导出前提示用户。
10. IF 导出过程中发生错误, THEN THE Exporter SHALL 显示错误原因并删除不完整的文件。
11. WHEN 导出完成, THE Exporter SHALL 提供"打开文件"和"打开所在文件夹"两个操作。

### Requirement 26: 导出 GIF

**User Story:** 作为编辑者，我想把短片导出成 GIF，以便放进文档、README 和聊天消息里。

#### Acceptance Criteria

1. THE Exporter SHALL 提供 10、15、20、25 fps 四档 GIF 帧率和 320 到 1920 像素的宽度设置，高度按画幅计算。
2. THE Exporter SHALL 输出无限循环的 GIF，并基于整段画面生成优化调色板。
3. THE Exporter SHALL 在导出 GIF 前估算文件大小；IF 估算大小超过 50 MB, THEN THE Exporter SHALL 提示用户降低帧率、宽度或时长。
4. THE Exporter SHALL 为 GIF 导出提供与 MP4 导出相同的进度显示和取消功能。

### Requirement 27: 异常处理、恢复与隐私

**User Story:** 作为录制者，我想在出现故障时不丢失录制内容，并且我的输入数据不会外泄，以便放心使用。

#### Acceptance Criteria

1. WHEN 用户开始录制, THE Recorder SHALL 检查目标磁盘可用空间，可用空间低于 2 GB 时提示用户。
2. WHILE 录制进行中, IF 目标磁盘可用空间低于 500 MB, THEN THE Recorder SHALL 自动停止录制并保存已录内容。
3. THE Recorder SHALL 以可恢复的格式分段写入录制文件，使 App 崩溃或断电后最多丢失最后 5 秒的内容。
4. WHEN App 启动时检测到未正常结束的录制, THE App SHALL 提示用户恢复为 Project 或删除。
5. IF 麦克风或摄像头的访问权限被系统拒绝, THEN THE App SHALL 提示用户并提供打开系统隐私设置的入口，同时允许只录制屏幕。
6. IF 屏幕采集无法启动, THEN THE Recorder SHALL 显示错误原因，且不创建空的 Project。
7. THE App SHALL 把错误日志写入本地日志文件，日志中不包含任何按键内容。
8. THE App SHALL 不向网络发送任何录制内容、Input_Event_Log 或工程数据。
