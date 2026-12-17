# 实时指针 · #22 / #27

先播放，再拖预览下方的「光标大小」。画面立刻试新值，松手才算改一次。确定范围保持 0.5–4.0×，默认值仍是 1.5×。Shift 微调，Enter、双击滑轨或点数值可精确输入；右键复位。拖动时按 Esc 或离开窗口，显示回到最后确认值；没有改动就不写历史。改变后按一次 Ctrl+Z 撤销，Ctrl+Shift+Z 重做。

这一阶段**只接入共用的数值控件及其实时路径**。不换品牌/主题，不增加新皮肤；未修改录制、包名、项目格式、数据路径、IPC 协议和导出编码器。

## 路径与边界

```
现有数字框 → 界面失焦 → 完整工程提交 → 场景重建 → 播放资源重新绑定
新控件拖动 → 临时数字 → 帧合并 → 旧解码器 + 旧场景 + 光标大小 → WebGL
      松手 → 校验 → 一条 HistoryManager 历史 → 原 “project:update” 串行保存
      导出 → 丢弃未确认草稿 → 等到最新保存成功 → 主进程冻结确认过的工程
```

- `EditableNumber` 只管理控件局部、指针捕获和草稿。移动是相对增量，Shift 切换只改变灵敏度；不动的指针不会把旧的小数值自动舍入。精确值超界时保留原值，可以直接修正。
- 输入的播放头、已确认工程和手势草稿不共用一个 React 状态。播放中只更新时码、播放头和依赖当前时间的少数界面；控件不用随着视频逐帧重建。未选区或两端固定时不订阅选区变化。单改大小不重算轨迹或运镜；改平滑度、时间映射及其它结构仍按既有路径处理。
- `ProjectScene.frameAt` 将大小乘进原来的按压曲线，热点、运动和效果不变。预览和离屏导出共同调用这条绘制路径，区别是导出只取被确认的快照。降预览分辨率时没有剔除任何绘制层，也不会降导出分辨率。新的降级检测既看一帧提交的 JS 开销，也看实际帧回调间距；刻意慢放不按卡顿计。
- 保存失败保留当前画面与历史，可「重试保存」；未保存时阻止导出。退出工程仍使用原有关闭保护。

## 同机对照

**环境。** 2026-12-17，Debian 13 云端 x64、AMD EPYC 9V74（容器可见 9 逻辑核）、无硬件渲染设备，Electron 45.6.1 / Chromium 156.0.8078.129、Node 24.24 / FFmpeg 7.1.6、ANGLE SwiftShader、DPR 1。每组同机同素材各运行一次；新旧仅使用同样的临时测量钩子，不给发布包加探针。两条合成源均为 1920×1080/30 fps H.264、同一色条和 440 Hz 音轨，8 秒有 1 段镜头和 200 条移动；10 分钟有 100 段镜头和 15,000 条移动。窗口尺寸是 Electron 内容区 CSS 像素。

**编辑结果。** 原版没有滑块，单列数字框失焦基线，不等同于拖动。延迟从页面捕获到对应参数的第一帧 WebGL 绘制调用返回（不是显示器点亮）；P50/P95 按从小到大取对应秩。新路径逐样本等待正确绘制，为免达到短片末尾，单次连拖的采样预算为播放时间 4.25 s，实际样本数如下。进首页测冷进程到首页可交互；首帧从真实「打开工程」入口计时，包含载盘、轨迹准备、解码和首个绘制完成的观察开销。

| 素材 / 视口 | 路径 | 延迟样本 | P50 / P95 / 最大值（ms） | 进首页 / 打开至首帧（ms） | 场景 / 轨迹 / 镜头 / 合成 / 播放 / 音轨 / GL 请求重建 |
| --- | --- | ---: | ---: | ---: | --- |
| 8 s / 1440×900 | 旧数字框失焦 | 12 | 363.9 / 412.4 / 412.4 | 268 / 860.8 | 各 12 次 |
| 8 s / 1440×900 | 拖动草稿 | 12 | 84.3 / 156.4 / 156.4 | 318 / 1018.1 | 各 0 次 |
| 600 s / 960×600 | 旧数字框失焦 | 12 | 432.2 / 555.1 / 555.1 | 285 / 965.4 | 各 12 次 |
| 600 s / 960×600 | 拖动草稿 | 9 | 78.2 / 282.8 / 282.8 | 237 / 835.7 | 各 0 次 |

新滑轨每次样本手势：拖动新增 0 条历史、0 次保存；松手确定 1 条历史、1 次保存；单次撤销再保存 1 次。对照每组 12 次数字失焦则分别提交及重建 12 次，第一次使播放中止。下表是各一次路径样本；保存等待不是像素延迟。

| 素材 | 松手前末值已绘出 | 撤销（ms） | Esc / 失焦 / pointercancel / 捕获丢失（ms） |
| --- | --- | ---: | ---: |
| 8 s / 1440×900 | 是 | 111 | 18.1 / 76.2 / 23.6 / 42.5 |
| 600 s / 960×600 | 是 | 72.6 | 27.9 / 32.1 / 32 / 38.7 |

**播放与资源。** 播放是约 2.4 s 的短采样窗，绘制是合成函数返回次数；解码总帧/掉帧用 `getVideoPlaybackQuality`，口径不同。播放的音画差由两路媒体的时钟差估算，不是听到/看到的同步结果。CPU 为 Electron 进程 `percentCPUUsage` 求和，内存为 Linux 可见进程 RSS 求和（共享页可能重复）；没有可用硬件显存，未测。窗口尺寸不同仅跨素材分类，同一行对照组使用相同视口与源码依赖。

| 素材 · 路径 | 播放采样（ms） | 绘制数 / fps | 解码掉帧 / 帧总数 | 待机 / 播放 CPU (%) | 待机 / 播放 RSS (MiB) | 音画时钟差：n / 中位 / 最大（ms） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 8 s / 1440×900 · 旧数字框失焦 | 2408.1 | 8 / 3.32 | 35 / 71 | 8.46 / 81.16 | 736.24 / 816.22 | 4 / 56.46 / 81.95 |
| 8 s / 1440×900 · 拖动草稿 | 2666.4 | 9 / 3.38 | 43 / 92 | 9.8 / 75.92 | 734.68 / 800.96 | 4 / 275.64 / 283.76 |
| 600 s / 960×600 · 旧数字框失焦 | 2439.3 | 6 / 2.46 | 16 / 75 | 9.2 / 71.15 | 799.68 / 857.13 | 4 / 88.79 / 342.01 |
| 600 s / 960×600 · 拖动草稿 | 2584.5 | 8 / 3.1 | 29 / 76 | 9.24 / 73.59 | 800.07 / 883.06 | 4 / 279.06 / 404.2 |

**门槛。** 本轮短片拖动的最大值在 200 ms 内，10 分钟工程的慢样本超过 200 ms。云端两档播放未达到 30 fps，时钟差也有超过 40 ms 的样本；这不能证明 Windows 参考配置通过或失败。长片独立注入持续慢帧，预览从 1080 降至 720 短边，原来的指针仍绘制；单位测试继续覆盖 480 档，演示中的强制降级不计入常规性能统计。150 组手势属性样本覆盖数值范围；另外在裁剪、跟随运镜及按压响应的固定场景里验证了热点几何误差 ≤1 个源像素，未验证真实 Windows 缩放及触控板/显示器的实际偏差。

### 可复看的操作与回归

| 正式 Electron 编辑器 · 仅合成 | 确认值 3.625×，保存重开后 | 临时拖动态 |
| --- | --- | --- |
| 1440×900 · 8 秒 | [编辑器](realtime-pointer/short-editor.webp) | [拖动时](realtime-pointer/short-size.webp) |
| 960×600 · 10 分钟 | [编辑器](realtime-pointer/long-editor.webp) | [拖动时](realtime-pointer/long-size.webp) |

1. 打开合成项目并播放，拖动「光标大小」；确认播放不停、松手只新增一条历史。撤销一次，然后分别用 Esc、失焦、`pointercancel`、丢失捕获取消草稿，松手不会二次确认。
2. 用双击或 Enter 精输大于 2.8× 的值（本次 3.625×），右键复位、撤销/重做、Shift+方向键，然后模拟写入失败并重试。关闭重开，原地暂停像素相同。
3. 保持未确认草稿时触发导出：确认产物使用 3.625×。每种格式在成片第 0、4、8 帧对照编码前 RGBA 散列，MP4 与 GIF 各 3 帧与 1920×1080 同时间暂停预览相同（有损压缩和调色板量化后不要求同散列）。MP4 实际为 H.264/AAC；两种格式均通过 FFprobe 与完整解码；取消无残留。整个合成验收流程无会话外部请求。

原始聚合指标：[measurement.json](realtime-pointer/measurement.json)。此表补充 [#27 阶段清单](https://github.com/icy-forever/FocusCast/issues/27)，不把云端合成工程当作 Windows 验收。

### 兼容与验证方法

- [既有 Windows 验收表](windows-acceptance.md)继续使用。Windows 100% / 150% 与 Linux CSS 像素不等价；默认不启用 `FOCUSCAST_INPUT_PROBE` 或 `FOCUSCAST_AV_PROBE`。所有新增素材在使用时生成，不从本机屏幕或设备采集。
- 命令与重现方法见下文。Linux SwiftShader 的合成耗时和时钟差不能替代参考硬件的 30 fps 或实际音画输出同步。人工鼠标到显示器发光的延迟、硬件显存、多屏 DPI / 负坐标、真实录制与硬编回退仍待实机。
- 关联 [#22](https://github.com/icy-forever/FocusCast/issues/22)、[总路线图 #17](https://github.com/icy-forever/FocusCast/issues/17)、[验收 #27](https://github.com/icy-forever/FocusCast/issues/27)。设计依据为 [#20 第二轮](https://github.com/icy-forever/FocusCast/blob/7b80c00135c6c1173eb45e1f6eee4bbe40fdb5c9/docs/design-concepts/a-aperture/DESIGN.md)，不是设备或性能证据。

### 复测

```sh
npm run typecheck
npm test
npm run build
FOCUSCAST_PREVIEW_SMOKE=1 FOCUSCAST_SMOKE_EXPORT=1 FOCUSCAST_SMOKE_OFFLINE=1 npm test -- src/main/project/preview.smoke.test.ts
FOCUSCAST_POINTER_SMOKE=1 npm test -- src/main/project/pointer.smoke.test.ts
```

性能对照需要两个临时源码副本。对基线取 `b4f6d867d84c90c1ce825077fcdcbf94edcd1e1a`；对本分支取目标提交。通过 `git archive` 解包后，复制本分支的 `scripts/{instrument-pointer-smoke,preview-pointer-smoke}.cjs` 和 `src/main/project/pointer.smoke.test.ts` 到基线副本对应目录。使用相同 Node/依赖/FFmpeg。**不在 Git 检出目录安装测量钩子，不发布带钩子的包。**

```sh
touch .focuscast-pointer-probe-copy
node scripts/instrument-pointer-smoke.cjs
npm run build
FOCUSCAST_POINTER_SMOKE=1 FOCUSCAST_POINTER_REPORTS=/path/to/results npm test -- src/main/project/pointer.smoke.test.ts
```

基线一侧另设 `FOCUSCAST_POINTER_BASELINE=1`。如果 Linux 的隔离测试环境不允许 Chromium 再开沙盒，仅在测试命令上加 `FOCUSCAST_SMOKE_NO_SANDBOX=1`，正常运行不要关闭沙盒。FFmpeg/FFprobe 可通过 `FOCUSCAST_SMOKE_FFMPEG` / `FOCUSCAST_SMOKE_FFPROBE` 指路径。脚本只处理匿名的合成素材，写入临时目录后清理。原始截图只显示专用合成工程与界面；测量 JSON 不含文件路径、原始事件或录屏。
