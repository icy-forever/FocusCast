import { useRef, useState, useSyncExternalStore } from 'react';
import { ClockMarker } from './ClockMarker';
import type { EditorClock } from './editorClock';
import type { Annotation, LayoutSegment, ProjectModel, Style, TimeRange, WebcamLayout } from '../../domain/model';
import { snapTimelineTime, timelineSpan } from '../../domain/zoomEdits';
import type { TimeMapper } from '../../domain/timeMapper';

const labels = { hidden: '隐藏', pip: '画中画', fullscreen: '满屏', split: '左右分屏' } as const;
const markLabels = { text: '文字', arrow: '箭头', rect: '矩形框', redact: '打码' } as const;
const cameraPositions = { topLeft: '左上', topRight: '右上', bottomLeft: '左下', bottomRight: '右下', custom: '自定义' } as const;
const keyPositions = { bottomCenter: '下中', bottomLeft: '左下', bottomRight: '右下', topCenter: '上中' } as const;
const shapes = { circle: '圆形', roundedRect: '圆角方形', square: '方形' } as const;
const percent = (n: number) => Math.round(n * 100);
const uuid = () => crypto.randomUUID();

interface Props {
  readonly project: ProjectModel;
  readonly time: TimeMapper;
  readonly clock: EditorClock;
  readonly hasCamera: boolean;
  readonly hasKeys: boolean;
  readonly onEdit: (p: ProjectModel) => void;
  readonly onPick: (id: string) => void;
  readonly onCameraPick: () => void;
  readonly onSeek: (t: number) => void;
}

function EnumPick<T extends string>({ name, value, labels, set }: {
  name: string; value: T; labels: Readonly<Record<T, string>>; set: (t: T) => void;
}) {
  return <label>{name} <select aria-label={name} value={value} onChange={(e) => set(e.currentTarget.value as T)}>
    {(Object.keys(labels) as T[]).map((key) => <option key={key} value={key}>{labels[key]}</option>)}
  </select></label>;
}

function NumberPick({ name, value, min, max, step = .01, set }: {
  name: string; value: number; min: number; max: number; step?: number; set: (n: number) => void;
}) {
  if (max < min) return null;
  return <label>{name} <input aria-label={name} type="number" min={min} max={max} step={step}
    defaultValue={Math.round(value * 10000) / 10000} key={value}
    onBlur={(e) => {
      const n = e.currentTarget.valueAsNumber;
      if (Number.isFinite(n) && n !== value) set(Math.max(min, Math.min(max, n)));
      else e.currentTarget.value = String(Math.round(value * 10000) / 10000);
    }}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>;
}

function Toggle({ name, value, set }: { name: string; value: boolean; set: (x: boolean) => void }) {
  return <label><input type="checkbox" checked={value} onChange={(e) => set(e.currentTarget.checked)} /> {name}</label>;
}

function Bounds({ value, min = 0, max, set }: { value: TimeRange; min?: number; max: number; set: (t: TimeRange) => void }) {
  return <>
    <NumberPick name="源起点（秒）" value={value.start} min={min} max={value.end - .001} set={(n) => set({ ...value, start: n })} />
    <NumberPick name="源终点（秒）" value={value.end} min={value.start + .001} max={max} set={(n) => set({ ...value, end: n })} />
  </>;
}

function Rail({ title, times, clock, time, go, move }: {
  readonly title: string; readonly times: readonly { range: TimeRange; name: string }[];
  readonly clock: EditorClock; readonly time: TimeMapper; readonly go: (t: number) => void;
  readonly move: (i: number, sourceDelta: number) => void;
}) {
  const total = time.totalOutput();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; x: number; output: number; density: number; delta?: number } | null>(null);
  const suppressClick = useRef(false);
  const [ghost, setGhost] = useState<{ i: number; px: number }>();
  return <div className="overlay-editor__rail" aria-label={title} ref={rail}>
    {total > 0 && <>
      <ClockMarker className="overlay-editor__playhead" clock={clock} total={total} />
      {times.map(({ range, name }, i) => {
        const span = timelineSpan(time, range.start, range.end);
        return span && <button type="button" key={i} title={`${name}：拖动改位置`} aria-label={`定位到${name}`}
          style={{ left: `${span.start / total * 100}%`, width: `${(span.end - span.start) / total * 100}%`,
            ...(ghost?.i === i ? { transform: `translateX(${ghost.px}px)`, zIndex: 2 } : {}) }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !rail.current) return;
            suppressClick.current = false;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { i, x: event.clientX, density: rail.current.getBoundingClientRect().width / total, output: span.start };
          }}
          onPointerMove={(event) => {
            const job = drag.current;
            if (!job || job.density <= 0 || (job.delta === undefined && Math.abs(event.clientX - job.x) < 2)) return;
            const candidates = [clock.get(), ...time.cutBoundariesOutput(), ...times.flatMap((x,j) => {
              const s = j === i ? null : timelineSpan(time, x.range.start, x.range.end);
              return s ? [s.start,s.end] : [];
            })];
            const target = snapTimelineTime(Math.max(0, Math.min(total, job.output + (event.clientX - job.x) / job.density)),
              candidates, job.density, event.altKey);
            job.delta = time.toSource(target) - time.toSource(job.output);
            setGhost({ i, px: (target - job.output) * job.density });
          }}
          onPointerUp={() => {
            const next = drag.current;
            drag.current = null; setGhost(undefined);
            if (next?.delta !== undefined) { suppressClick.current = true; move(i, next.delta); }
          }}
          onPointerCancel={() => { drag.current = null; setGhost(undefined); }}
          onClick={() => {
            if (suppressClick.current) { suppressClick.current = false; return; }
            go(span.start);
          }}>{name}</button>;
      })}
    </>}
  </div>;
}

function moveSpan(range: TimeRange, delta: number, low: number, high: number): TimeRange {
  const duration = range.end - range.start;
  const start = Math.max(low, Math.min(high - duration, range.start + delta));
  return { start, end: start + duration };
}

export function OverlayControls({ project: p, time, clock, hasCamera, hasKeys, onEdit, onPick, onCameraPick, onSeek }: Props) {
  const layouts = [...p.layoutSegments].sort((a, b) => a.start - b.start);
  const camera = p.style.webcam;
  const keys = p.style.keystroke;
  const spanAtHead = () => {
    const start = time.toSource(Math.min(clock.get(), time.totalOutput()));
    return { start, end: Math.min(p.duration, start + 3) };
  };
  const canInsert = () => { const r = spanAtHead(); return r.end - r.start >= .001; };
  const changeStyle = <K extends 'webcam' | 'keystroke'>(name: K, patch: Partial<Style[K]>) =>
    onEdit({ ...p, style: { ...p.style, [name]: { ...p.style[name], ...patch } } });
  const writeLayout = (list: LayoutSegment[]) => onEdit({ ...p, layoutSegments: list.sort((a, b) => a.start - b.start) });
  function chooseLayout(layout: WebcamLayout): void {
    const { start, end } = spanAtHead();
    const layoutAt = layouts.findIndex((range) => start >= range.start && start < range.end);
    if (layoutAt >= 0) {
      writeLayout(layouts.map((x, i) => i === layoutAt ? { ...x, layout } : x));
      return;
    }
    const next = layouts.find((x) => x.start > start);
    const right = Math.min(end, next?.start ?? end);
    if (right > start) writeLayout([...p.layoutSegments, { id: uuid(), start, end: right, layout }]);
  }

  function addMark(kind: Annotation['kind']): void {
    const { start, end } = spanAtHead();
    if (end - start < .001) return;
    const common = { id: uuid(), start, end, anchor: 'source' as const };
    const rect = { x: .25, y: .30, w: .30, h: .20 };
    const color = '#ffda61';
    const lineWidth = .005;
    const mark: Annotation = kind === 'text' ? { ...common, kind, rect, text: '重点', color, fontSize: .037 }
      : kind === 'redact' ? { ...common, kind, rect, style: 'mosaic', strength: .85 }
      : kind === 'rect' ? { ...common, kind, rect, color, lineWidth }
      : { ...common, kind, from: { x: .20, y: .3 }, to: { x: .55, y: .5 }, color, lineWidth };
    onEdit({ ...p, annotations: [...p.annotations, mark] });
  }

  return <details className="overlay-editor">
    <summary>摄像头、按键与标注</summary>
    <fieldset disabled={!hasCamera}>
      <legend>摄像头轨</legend>
      {!hasCamera && <small>这个工程没有录到摄像头。</small>}
      <Rail title="摄像头布局时间轴" times={layouts.map((r) => ({ range: r, name: labels[r.layout] }))} time={time} clock={clock} go={onSeek}
        move={(i,d) => writeLayout(layouts.map((r,j) => j === i ? { ...r,
          ...moveSpan(r,d,layouts[i-1]?.end ?? 0,layouts[i+1]?.start ?? p.duration) } : r))} />
      <div className="overlay-editor__row">
        {(Object.keys(labels) as WebcamLayout[]).map((type) => <InsertAtPlayhead clock={clock} key={type} available={canInsert} onClick={() => chooseLayout(type)}>{labels[type]}</InsertAtPlayhead>)}
      </div>
      <div className="overlay-editor__row">
        <EnumPick name="摄像头位置" value={camera.position} labels={cameraPositions}
          set={(position) => changeStyle('webcam', { position, customPos: position === 'custom' ? camera.customPos ?? { x: .8, y: .8 } : null })} />
        {camera.position === 'custom' && (['x','y'] as const).map((axis) => <NumberPick key={axis}
          name={`位置 ${axis}（%）`} min={0} max={100} step={1} value={percent(camera.customPos?.[axis] ?? .8)}
          set={(n) => changeStyle('webcam', { customPos: { ...(camera.customPos ?? { x: .8, y: .8 }), [axis]: n / 100 } })} />)}
        <button type="button" onClick={onCameraPick}>在预览中移动画中画</button>
        <EnumPick name="摄像头形状" value={camera.shape} labels={shapes} set={(shape) => changeStyle('webcam', { shape })} />
        <NumberPick name="大小（%）" value={percent(camera.size)} min={10} max={40} step={1} set={(n) => changeStyle('webcam', { size: n / 100 })} />
        <NumberPick name="边框（%）" value={camera.border.width * 100} min={0} max={5} step={.1}
          set={(n) => changeStyle('webcam', { border: { ...camera.border, width: n / 100 } })} />
        <label>边框颜色 <input type="color" value={camera.border.color.slice(0, 7)}
          onChange={(e) => changeStyle('webcam', { border: { ...camera.border, color: e.currentTarget.value } })} /></label>
        <Toggle name="镜像" value={camera.mirror} set={(mirror) => changeStyle('webcam', { mirror })} />
        <Toggle name="阴影" value={camera.shadow} set={(shadow) => changeStyle('webcam', { shadow })} />
        <Toggle name="缩放时缩小" value={camera.shrinkOnZoom} set={(shrinkOnZoom) => changeStyle('webcam', { shrinkOnZoom })} />
      </div>
      {layouts.map((r, i) => <div className="overlay-editor__row" key={r.id}>
        <strong>{labels[r.layout]}</strong>
        <Bounds value={r} min={layouts[i - 1]?.end} max={layouts[i + 1]?.start ?? p.duration}
          set={(span) => writeLayout(layouts.map((s) => s.id === r.id ? { ...s, ...span } : s))} />
        <button type="button" onClick={() => writeLayout(p.layoutSegments.filter((s) => s.id !== r.id))}>删除布局段</button>
      </div>)}
    </fieldset>
    <fieldset disabled={!hasKeys}>
      <legend>按键轨（仅已录按键）</legend>
      {!hasKeys && <small>只有录制时显式启用按键记录的工程有这条轨道。</small>}
      <Rail title="隐藏按键时间轴" times={p.keystrokeHideRanges.map((r) => ({ range: r, name: '隐藏' }))} time={time} clock={clock} go={onSeek}
        move={(i,d) => onEdit({ ...p, keystrokeHideRanges: p.keystrokeHideRanges.map((r,j) => i === j ? moveSpan(r,d,0,p.duration) : r) })} />
      <div className="overlay-editor__row">
        <Toggle name="显示已录按键" value={keys.enabled} set={(enabled) => changeStyle('keystroke', { enabled })} />
        <EnumPick name="按键模式" value={keys.mode} labels={{ shortcuts: '仅快捷键', all: '全部按键' }} set={(mode) => changeStyle('keystroke', { mode })} />
        <EnumPick name="按键位置" value={keys.position} labels={keyPositions} set={(position) => changeStyle('keystroke', { position })} />
        <EnumPick name="按键主题" value={keys.theme} labels={{ light: '亮色', dark: '暗色' }} set={(theme) => changeStyle('keystroke', { theme })} />
        <NumberPick name="按键大小" value={keys.size} min={.5} max={2} step={.1} set={(size) => changeStyle('keystroke', { size })} />
        <InsertAtPlayhead clock={clock} available={canInsert} onClick={() => onEdit({ ...p, keystrokeHideRanges: [...p.keystrokeHideRanges, spanAtHead()] })}>添加隐藏区间</InsertAtPlayhead>
      </div>
      {p.keystrokeHideRanges.map((r, i) => <div className="overlay-editor__row" key={i}>
        <Bounds value={r} max={p.duration} set={(span) => onEdit({ ...p, keystrokeHideRanges: p.keystrokeHideRanges.map((x, j) => j === i ? span : x) })} />
        <button type="button" onClick={() => onEdit({ ...p, keystrokeHideRanges: p.keystrokeHideRanges.filter((_, j) => i !== j) })}>删除隐藏区</button>
      </div>)}
    </fieldset>
    <fieldset>
      <legend>标注轨</legend>
      <Rail title="标注时间轴" times={p.annotations.map((r) => ({ range: r, name: markLabels[r.kind] }))} time={time} clock={clock} go={onSeek}
        move={(i,d) => onEdit({ ...p, annotations: p.annotations.map((r,j) => i === j ? { ...r, ...moveSpan(r,d,0,p.duration) } : r) })} />
      <div className="overlay-editor__row">
        {(Object.keys(markLabels) as Annotation['kind'][]).map((kind) => <InsertAtPlayhead clock={clock} key={kind} available={canInsert}
          onClick={() => addMark(kind)}>添加{markLabels[kind]}</InsertAtPlayhead>)}
      </div>
      {p.annotations.map((r) => {
        const save = (x: Annotation) => onEdit({ ...p, annotations: p.annotations.map((a) => a.id === r.id ? x : a) });
        const interval = timelineSpan(time, r.start, r.end);
        return <div className="overlay-editor__row" key={r.id}>
          <strong>{markLabels[r.kind]}</strong>
          <Bounds value={r} max={p.duration} set={(span) => save({ ...r, ...span })} />
          <button type="button" onClick={() => { if (interval) onSeek((interval.start + interval.end) / 2); onPick(r.id); }}>在预览中移动</button>
          {r.kind === 'text' && <>
            <label>内容 <input type="text" aria-label="标注内容" defaultValue={r.text} key={r.text}
              onBlur={(e) => { if (e.currentTarget.value !== r.text) save({ ...r, text: e.currentTarget.value.slice(0, 250) }); }} /></label>
            <EnumPick name="标注锚点" value={r.anchor} labels={{ source: '跟随屏幕', canvas: '固定画布' }}
              set={(anchor) => save({ ...r, anchor })} />
            <NumberPick name="文字大小（%）" min={.5} max={25} value={r.fontSize * 100} set={(n) => save({ ...r, fontSize: n / 100 })} />
          </>}
          {r.kind === 'redact' ? <>
            <EnumPick name="打码样式" value={r.style} labels={{ gaussian: '高斯模糊', mosaic: '马赛克' }} set={(style) => save({ ...r, style })} />
            <NumberPick name="打码强度" min={0} max={1} value={r.strength} set={(strength) => save({ ...r, strength })} />
          </> : <label>标注颜色 <input type="color" value={r.color.slice(0, 7)} onChange={(e) => save({ ...r, color: e.currentTarget.value })} /></label>}
          {r.kind !== 'arrow' && (['w','h'] as const).map((d) => <NumberPick key={d} name={d === 'w' ? '标注宽度（%）' : '标注高度（%）'}
            min={1} max={(1 - (d === 'w' ? r.rect.x : r.rect.y)) * 100} value={r.rect[d] * 100} set={(n) => save({ ...r, rect: { ...r.rect, [d]: n / 100 } })} />)}
          {(r.kind === 'arrow' || r.kind === 'rect') && <NumberPick name="线宽（%）" min={.1} max={5} step={.1}
            value={r.lineWidth * 100} set={(n) => save({ ...r, lineWidth: n / 100 })} />}
          <button type="button" onClick={() => onEdit({ ...p, annotations: p.annotations.filter((a) => a.id !== r.id) })}>删除标注</button>
        </div>;
      })}
    </fieldset>
  </details>;
}

function InsertAtPlayhead({ clock, available, onClick, children }:
  { clock: EditorClock; available: () => boolean; onClick: () => void; children: React.ReactNode }) {
  const enabled = useSyncExternalStore(clock.subscribe, available);
  return <button type="button" disabled={!enabled} onClick={onClick}>{children}</button>;
}
