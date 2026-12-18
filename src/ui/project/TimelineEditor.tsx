import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as Pointer } from 'react';
import { createPortal } from 'react-dom';
import { trimSourceAt, type TrimEdge } from '../../domain/videoTrim';
import { splitVideo, videoClips, type VideoClip } from '../../domain/videoClips';
import type { TimeMapper } from '../../domain/timeMapper';
import {
  addCut, addCutFromOutputSelection, insertSpeedFromOutputSelection, removeSpeedRange, restoreCut, setTrimEnd, setTrimStart, SPEED_PRESETS,
} from '../../domain/ranges';
import { addManualZoom, changeZoomSpan, snapTimelineTime, timelineSpan, type ZoomEditMode } from '../../domain/zoomEdits';
import { regenerateAutoZoom, type Click } from '../../domain/autoZoom';
import { captureToSource } from '../../domain/coords';
import type { ProjectModel, ZoomSegment } from '../../domain/model';
import type { PreviewInputEvent, TrackWaveform } from '../../shared/preview';
import { StyleControls } from './StyleControls';
import { VideoStrip } from './VideoStrip';
import type { StudioTool } from './studioTools';
import { followScroll, groupMarks, visibleMarks } from './timelineNavigators';
import { ClockMarker } from './ClockMarker';
import { useEditorTime, type EditorClock } from './editorClock';
import { StudioGlyph, TimelineZoom } from './TimelineZoom';
import './TimelineEditor.css';

export interface TimelineProps {
  readonly project: ProjectModel;
  readonly time: TimeMapper;
  readonly fps: number;
  readonly clock: EditorClock;
  readonly events: readonly PreviewInputEvent[];
  readonly systemWaveform?: TrackWaveform;
  readonly micWaveform?: TrackWaveform;
  readonly inspector: HTMLDivElement | null;
  readonly tool: StudioTool;
  readonly film: string;
  readonly playing: boolean;
  readonly lensCurve: readonly number[];
  readonly selectedFocus: string | null;
  readonly onFocus: (id: string | null) => void;
  readonly onSeek: (t: number) => void;
  readonly onPlay: () => void;
  readonly onBackground: () => void;
  readonly onEdit: (next: ProjectModel) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}

interface Drag {
  readonly id: string;
  readonly mode: ZoomEditMode;
  readonly startClientX: number;
  readonly from: ZoomSegment;
  readonly out: number;
  readonly pixelsPerSecond: number;
  next: ZoomSegment[];
  moved: boolean;
}

const fmt = (t: number): string => `${t.toFixed(2)} s`;
const id = () => crypto.randomUUID();
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function Waveform({ name, wave, time }: { readonly name: string; readonly wave?: TrackWaveform; readonly time: TimeMapper }) {
  const d = useMemo(() => {
    if (!wave || wave.duration <= 0 || !time.totalOutput()) return '';
    const count = 500;
    const commands: string[] = [];
    for (let i = 0; i < count; i++) {
      const source = time.toSource((i + 0.5) / count * time.totalOutput());
      const peak = wave.peaks[Math.floor(source / wave.duration * wave.peaks.length)] ?? 0;
      const y = Math.round(peak * 12);
      if (y) commands.push(`M${i} ${13 - y}v${2 * y}`);
    }
    return commands.join('');
  }, [wave, time]);
  return <div className="timeline__row timeline__audio">
    <span className="timeline__name">{name}</span>
    {d && <svg viewBox="0 0 500 26" preserveAspectRatio="none" aria-label={`${name}波形`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={0.85} />
    </svg>}
  </div>;
}

export function TimelineEditor(p: TimelineProps) {
  const total = p.time.totalOutput();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [clipId, setClipId] = useState<number>();
  const [speedId, setSpeedId] = useState<string>();
  const [draft, setDraft] = useState<ZoomSegment[]>();
  const [spanStart, setSpanStart] = useState<number>();
  const [spanEnd, setSpanEnd] = useState<number>();
  const [speed, setSpeed] = useState(2);
  const [zoom, setZoom] = useState(1);
  const [rangeOpen,setRangeOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const drag = useRef<Drag | undefined>(undefined);
  const trimDrag = useRef<{ edge: TrimEdge; x: number; from: number; px: number; next?: number } | null>(null);
  const [trimGhost, setTrimGhost] = useState<number>();
  const lane = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const previousScroll = useRef(0);
  const expectedScroll = useRef<number | null>(null);
  const [axisWidth, setAxisWidth] = useState(720);
  const [openedMarks, setOpenedMarks] = useState<string>();
  const markers = p.project.manualMarkers;
  const timelineMarks = useMemo(() => visibleMarks(markers ?? [], p.time), [markers, p.time]);
  const groups = useMemo(() => groupMarks(timelineMarks,total,axisWidth),[timelineMarks,total,axisWidth]);
  const openedGroup = groups.find((group) => group[0]?.id === openedMarks);
  useLayoutEffect(() => {
    // Shrinking 1024× to 1× can clamp scrollLeft during layout. That is not user intent
    // to detach from the playhead. Read the settled scroll before its queued event.
    previousScroll.current=viewport.current?.scrollLeft ?? 0;
    expectedScroll.current=null;
  }, [zoom]);
  useEffect(() => {
    const scroll = viewport.current, axis = lane.current;
    if (!scroll || !axis) return;
    const sync = () => {
      const width = axis.clientWidth;
      if (!following || !width || !total) return;
      const head = axis.offsetLeft + p.clock.get() / total * width;
      const next = followScroll(head, scroll.scrollLeft, scroll.clientWidth, scroll.scrollWidth - scroll.clientWidth);
      if (Math.abs(next - scroll.scrollLeft) > 1) { expectedScroll.current = next; scroll.scrollLeft = next; }
    };
    const resize = new ResizeObserver(() => { setAxisWidth(axis.clientWidth); sync(); });
    resize.observe(axis); resize.observe(scroll); sync();
    const unsubscribe = p.clock.subscribe(sync);
    return () => { resize.disconnect(); unsubscribe(); };
  }, [p.clock, total, zoom, following]);
  const source = () => p.time.toSource(p.clock.get());
  const interval = () => selectedInterval(spanStart, spanEnd, p.clock.get(), total);
  const zooms = draft ?? p.project.zoomSegments;
  const clips = useMemo(() => videoClips(p.project.videoSplits, p.time), [p.project.videoSplits, p.time]);
  const currentClip = clips.find((clip) => clip.start === clipId);
  const chosen = p.project.zoomSegments.find((shot) => shot.id === selection[0]);
  const clickMarks = useMemo(() => p.events.flatMap((e) => {
    if (e.type !== 'down' || e.outside) return [];
    const t = p.time.toOutput(e.t);
    return t === null ? [] : [t];
  }), [p.events, p.time]);
  const atPct = (t: number) => `${total ? clamp(t / total, 0, 1) * 100 : 0}%`;
  const itemStyle = (start: number, end: number): CSSProperties => ({
    left: atPct(start), width: `${total ? Math.max(0, end - start) / total * 100 : 0}%`,
  });

  const edit = (patch: Partial<ProjectModel>) => {
    p.onEdit({ ...p.project, ...patch });
    setNotice('');
  };

  function makeZoom() {
    const shotId = id();
    const added = addManualZoom(p.project.zoomSegments, source(), p.project.duration, shotId);
    if (!added) { setNotice('播放头之后没有至少 0.5 秒的空白，先移动播放头。'); return; }
    edit({ zoomSegments: added });
    setSelection([shotId]);
    setSpeedId(undefined); setClipId(undefined);
  }
  function deleteSelected() {
    if (selection.length > 0) {
      const set = new Set(selection);
      edit({ zoomSegments: p.project.zoomSegments.filter((s) => !set.has(s.id)) });
      setSelection([]);
      p.onFocus(null);
    } else if (currentClip && clips.length > 1) {
      edit({ cutRanges: addCut(p.project.cutRanges, currentClip, p.project.duration, id) });
      setClipId(undefined); p.onSeek(currentClip.visible.start);
    } else if (speedId) {
      edit({ speedRanges: removeSpeedRange(p.project.speedRanges, speedId) });
      setSpeedId(undefined);
    }
  }
  function adjustZoom(fields: Partial<ZoomSegment>) {
    if (!chosen) return;
    const selected = new Set(selection);
    const next = p.project.zoomSegments.map((s) => selected.has(s.id) ? { ...s, ...fields, origin: 'manual' as const } : s);
    edit({ zoomSegments: next });
  }

  function startDrag(event: Pointer<HTMLButtonElement>, shot: ZoomSegment, mode: ZoomEditMode) {
    if (event.button !== 0 || !lane.current || total <= 0) return;
    event.stopPropagation();
    const span = timelineSpan(p.time, shot.start, shot.end);
    if (!span) return;
    const multi = event.shiftKey || event.ctrlKey || event.metaKey;
    setSelection((selected) => multi
      ? selected.includes(shot.id) ? selected.filter((s) => s !== shot.id) : [...selected, shot.id]
      : [shot.id]);
    setSpeedId(undefined); setClipId(undefined);
    if (multi) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: shot.id, mode, from: shot, startClientX: event.clientX, next: p.project.zoomSegments, moved: false,
      out: mode === 'end' ? span.end : span.start, pixelsPerSecond: lane.current.getBoundingClientRect().width / total,
    };
  }

  function shiftDrag(event: Pointer<HTMLButtonElement>) {
    const job = drag.current;
    if (!job || job.pixelsPerSecond < 1) return;
    event.stopPropagation();
    const px = event.clientX - job.startClientX;
    if (Math.abs(px) < 2 && !job.moved) return;
    job.moved = true;
    const nearby = [p.clock.get(), ...clickMarks, ...p.time.cutBoundariesOutput()];
    for (const other of p.project.zoomSegments) {
      if (other.id === job.id) continue;
      const span = timelineSpan(p.time, other.start, other.end);
      if (span) nearby.push(span.start, span.end);
    }
    const target = snapTimelineTime(job.out + px / job.pixelsPerSecond, nearby, job.pixelsPerSecond, event.altKey);
    job.next = changeZoomSpan(p.project.zoomSegments, job.id, job.mode,
      p.time.toSource(clamp(target, 0, total)), p.project.duration);
    setDraft(job.next);
  }

  function finishDrag(cancelled: boolean) {
    const job = drag.current;
    drag.current = undefined;
    setDraft(undefined);
    if (job?.moved && !cancelled) edit({ zoomSegments: job.next });
  }

  function changeTrim(edge: TrimEdge, source: number): void {
    const action = edge === 'start' ? setTrimStart : setTrimEnd;
    edit({ cutRanges: action(p.project.cutRanges, source, p.project.duration) });
  }
  function startTrim(event: Pointer<HTMLButtonElement>, edge: TrimEdge): void {
    if (event.button !== 0 || !lane.current || total <= 0) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    trimDrag.current = { edge, x: event.clientX, from: edge === 'start' ? 0 : total,
      px: lane.current.getBoundingClientRect().width / total };
  }
  function moveTrim(event: Pointer<HTMLButtonElement>): void {
    const d = trimDrag.current;
    if (!d || d.px < 1 || (d.next === undefined && Math.abs(event.clientX - d.x) < 2)) return;
    const t = d.from + (event.clientX - d.x) / d.px;
    const snap = snapTimelineTime(t, [p.clock.get(), ...clickMarks, ...p.time.cutBoundariesOutput()], d.px, event.altKey);
    d.next = trimSourceAt(p.time, d.edge, snap);
    setTrimGhost(clamp(snap, 0, total));
  }
  function finishTrim(commit: boolean): void {
    const d = trimDrag.current;
    trimDrag.current = null;
    setTrimGhost(undefined);
    if (commit && d?.next !== undefined) changeTrim(d.edge, d.next);
  }

  function selectClip(clip: VideoClip): void {
    setClipId(clip.start); setSelection([]); setSpeedId(undefined);
  }
  function split() {
    const next = splitVideo(p.project.videoSplits, p.time, p.clock.get(), p.fps);
    if (!next) { setNotice('分割点应在可见片段内部，并给两边至少留一帧。'); return; }
    edit({ videoSplits: next });
    setClipId(p.time.toSource(p.clock.get())); setSelection([]); setSpeedId(undefined);
  }

  function cut() {
    const chosen = interval();
    if (!chosen) { setNotice('先设区间起点和终点，再剪切。'); return; }
    edit({ cutRanges: addCutFromOutputSelection(p.project, chosen.start, chosen.end, id) });
    setSpanStart(undefined); setSpanEnd(undefined);
    p.onSeek(chosen.start);
  }

  function regen() {
    const edits: Click[] = p.events.flatMap((e) => {
      if (e.type !== 'down' || e.button !== 'left') return [];
      const point = captureToSource(e, p.project.crop);
      return [{ ...point, t: e.t, outside: point.outside || e.outside }];
    });
    const reservedIds = new Set([
      ...p.project.cutRanges, ...p.project.speedRanges, ...p.project.layoutSegments, ...p.project.annotations,
    ].map((r) => r.id));
    edit({ zoomSegments: regenerateAutoZoom(p.project.zoomSegments, edits, p.project.style.autoZoom, p.project.duration, { reservedIds }) });
  }

  const zoomPct = (target: number) => Math.round(target * 100);
  const clipped = ({ start, end }: { start: number; end: number }) => timelineSpan(p.time, start, end);
  const rows = [
    { name: '摄像头', data: p.project.layoutSegments, active: Boolean(p.project.media.webcam) },
    { name: '标注', data: p.project.annotations, active: true },
    { name: '按键', data: p.project.keystrokeHideRanges, active: p.project.style.keystroke.enabled },
  ] as const;

  return <>
    <section className="timeline" aria-label="多轨时间轴" tabIndex={0} onKeyDown={(e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) p.onRedo(); else p.onUndo();
      } else if (key === 'delete') { e.preventDefault(); deleteSelected(); }
      else if (e.code === 'Space' && e.target === e.currentTarget) { e.preventDefault(); p.onPlay(); }
      else if (key === 'arrowleft' || key === 'arrowright') {
        e.preventDefault(); p.onSeek(p.clock.get() + (key === 'arrowleft' ? -1 : 1) / p.fps);
      } else if (key === 's' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); split(); }
    }}>
      <div className="timeline__head">
        <h2>时间轴</h2>
        <div className="bench-shortcuts" aria-label="时间轴快捷键">
          <span><kbd>Space</kbd>播放</span><span><kbd>← →</kbd>逐帧</span>
          <span><kbd>S</kbd>分割</span><span><kbd>Del</kbd>删除</span><span><kbd>Ctrl Z</kbd>撤销</span>
        </div>
      </div>
      <header className="timeline__commands">
        <button type="button" onClick={makeZoom}>添加缩放</button>
        <button type="button" onClick={regen}>重生成自动缩放</button>
        <button type="button" onClick={split} disabled={!total}>在播放头分割视频</button>
        <button type="button" onClick={deleteSelected} disabled={selection.length === 0 && !speedId && (!currentClip || clips.length < 2)}>删除选中项</button>
        <TimelineZoom zoom={zoom} onChange={(factor) => {
          expectedScroll.current = null; setFollowing(true); setZoom(factor);
        }} />
        <button type="button" className="timeline__follow" role="switch" aria-label="跟随播放头" aria-checked={following}
          title={following ? '暂停自动跟随' : '找回播放头并自动跟随'} onClick={() => setFollowing((enabled)=>!enabled)}>
          <i className="studio-switch" aria-hidden="true" />跟随播放头
        </button>
        <button className="timeline__range-toggle" type="button" aria-expanded={rangeOpen} onClick={(e) => {
          const sheet=e.currentTarget.closest('section')?.querySelector('details.timeline__range-sheet');
          if(sheet instanceof HTMLDetailsElement) sheet.open=!sheet.open;
        }}><StudioGlyph name="scissors" />修剪<StudioGlyph name="chevron" /></button>
      </header>
      <div className="timeline__scroll" ref={viewport} data-following={following} onScroll={(e) => {
        const pos = e.currentTarget.scrollLeft;
        if (Math.abs(pos - previousScroll.current) < 1) return;
        previousScroll.current = pos;
        if (expectedScroll.current !== null && Math.abs(pos - expectedScroll.current) < 2) {
          expectedScroll.current = null; return;
        }
        setFollowing(false);
      }}>
        <div className="timeline__lanes" style={{ '--timeline-scale': `${100 * zoom}%` } as CSSProperties} ref={lane}>
          <div className="timeline__row timeline__ruler" onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            p.onSeek(clamp((e.clientX - r.left) / r.width, 0, 1) * total);
          }}>
            <span className="timeline__name">成片时间</span>
            {Array.from({ length: 9 }, (_, i) => <span key={i} style={{ left: atPct(total * i / 8) }} className="timeline__tick">{fmt(total * i / 8)}</span>)}
          </div>
          <div className="timeline__row timeline__video" onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            const r = e.currentTarget.getBoundingClientRect();
            p.onSeek(clamp((e.clientX - r.left) / r.width, 0, 1) * total);
          }}>
            <span className="timeline__name">画面</span>
            <VideoStrip url={p.film} time={p.time} playing={p.playing} />
            {p.project.videoSplits.length > 0 && clips.map((clip, index) => <button type="button"
              key={clip.start} className="timeline__clip" data-selected={clip.start === clipId}
              style={itemStyle(clip.visible.start, clip.visible.end)} aria-label={`选择视频片段 ${index + 1}`}
              onClick={(e) => {
                selectClip(clip);
                if (e.detail === 0) { p.onSeek(clip.visible.start); return; }
                const r = e.currentTarget.getBoundingClientRect();
                p.onSeek(clip.visible.start + clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * (clip.visible.end - clip.visible.start));
              }} />)}
            {total > 0 && (['start','end'] as const).map((edge) => <button type="button" key={edge}
              className="timeline__trim-handle" data-edge={edge} aria-label={edge === 'start' ? '拖动视频开头' : '拖动视频结尾'}
              title={edge === 'start' ? '拖动视频开头；向左恢复' : '拖动视频结尾；向右恢复'}
              onPointerDown={(event) => startTrim(event, edge)} onPointerMove={moveTrim}
              onPointerUp={() => finishTrim(true)} onPointerCancel={() => finishTrim(false)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault(); event.stopPropagation();
                const amount = (event.key === 'ArrowLeft' ? -1 : 1) / p.fps;
                const next = trimSourceAt(p.time, edge, (edge === 'start' ? 0 : total) + amount);
                if (next !== undefined) changeTrim(edge, next);
              }}>{edge === 'start' ? '❯' : '❮'}</button>)}
            {trimGhost !== undefined && <span className="timeline__trim-ghost" style={{ left: atPct(trimGhost) }} />}
            <SelectionSpan clock={p.clock} start={spanStart} end={spanEnd} total={total} />
            {p.time.cuts().map((m, i) => <button key={i} type="button" className="timeline__cut" style={{ left: atPct(m.outputTime) }}
              title={`恢复剪切 ${fmt(m.sourceStart)} 到 ${fmt(m.sourceEnd)}`} onClick={() => edit({ cutRanges: restoreCut(p.project.cutRanges, m) })}>◆</button>)}
          </div>
          <div className="timeline__row">
            <span className="timeline__name">镜头</span>
            {p.lensCurve.length > 1 && <svg className="timeline__curve" viewBox="0 0 1000 24" preserveAspectRatio="none" role="img"
              aria-label="从实际运镜采样的倍率曲线">
              <polyline fill="none" vectorEffect="non-scaling-stroke" points={p.lensCurve.map((v,i) =>
                `${i*1000/(p.lensCurve.length-1)},${22 - 20 * clamp((v-1)/4,0,1)}`).join(' ')} />
            </svg>}
            {zooms.map((s) => {
              const span = clipped(s);
              if (!span) return null;
              return <div key={s.id} className="timeline__item" data-selected={selection.includes(s.id)} data-origin={s.origin} style={itemStyle(span.start, span.end)}>
                {(['start', 'move', 'end'] as const).map((mode) => <button type="button" key={mode}
                  className={mode === 'move' ? 'timeline__shot' : 'timeline__edge'} aria-label={mode === 'start' ? '移动缩放段左边缘' : mode === 'end' ? '移动缩放段右边缘' : `${s.scale} 倍缩放`}
                  onClick={(e) => { if (e.detail === 0) { setSelection([s.id]); setSpeedId(undefined); setClipId(undefined); } }}
                  onPointerDown={(e) => startDrag(e, s, mode)} onPointerMove={shiftDrag}
                  onPointerUp={() => finishDrag(false)} onPointerCancel={() => finishDrag(true)}>{mode === 'move' ? `${s.scale.toFixed(1)}×` : '⋮'}</button>)}
              </div>;
            })}
          </div>
          <div className="timeline__row timeline__speed-lane">
            <span className="timeline__name">变速</span>
            {p.project.speedRanges.map((r) => {
              const span = clipped(r);
              return span && <button key={r.id} type="button" className="timeline__speed" style={itemStyle(span.start, span.end)}
                onClick={() => { setSpeedId(r.id); setSelection([]); setClipId(undefined); }} data-selected={r.id === speedId}>{r.speed}×</button>;
            })}
          </div>
          <div className="timeline__row timeline__marks">
            <span className="timeline__name">标记</span>
            {groups.map((group) => { const anchor = group[0]!; return <button
              type="button" className="timeline__mark" key={anchor.id} style={{ left: atPct(anchor.output) }}
              data-edge={anchor.output > total * .82 ? 'right' : 'left'}
              aria-expanded={group.length > 1 ? openedMarks === anchor.id : undefined}
              aria-label={group.length > 1 ? `${group.length} 个邻近标记，${fmt(anchor.output)}` :
                `${anchor.label}，定位到 ${fmt(anchor.output)}`}
              onClick={() => { if (group.length === 1) p.onSeek(anchor.output); else setOpenedMarks(openedMarks === anchor.id ? undefined : anchor.id); }}>
              <i aria-hidden="true" /><span>{group.length > 1 ? group.length : anchor.label}</span></button>; })}
          </div>
          <div className="timeline__row timeline__clicks">
            <span className="timeline__name">点击</span>
            {clickMarks.map((t,i) => <button type="button" key={i} className="timeline__click" style={{ left:atPct(t) }}
              aria-label={`点击 ${i+1}，定位到 ${fmt(t)}`} onClick={() => p.onSeek(t)} />)}
          </div>
          {rows.map(({ name, data, active }) => <div key={name} className="timeline__row" aria-disabled={!active}>
            <span className="timeline__name">{name}</span>
            {data.map((r, k) => {
              const span = clipped(r);
              return span && <span key={k} className="timeline__info" style={itemStyle(span.start, span.end)} />;
            })}
          </div>)}
          {p.project.media.audioSystem && <Waveform name="系统声音" wave={p.systemWaveform} time={p.time} />}
          {p.project.media.audioMic && <Waveform name="麦克风" wave={p.micWaveform} time={p.time} />}
          <ClockMarker className="timeline__playhead" clock={p.clock} total={total} />
        </div>
      </div>
      {openedGroup && <div className="timeline__mark-chooser" role="group" aria-label="邻近标记">
        {openedGroup.map((mark) => <button type="button" key={mark.id}
          onClick={() => { p.onSeek(mark.output); setOpenedMarks(undefined); }}>{mark.label} · {fmt(mark.output)}</button>)}
        <button type="button" onClick={() => setOpenedMarks(undefined)}>关闭标记列表</button>
      </div>}
      <details className="timeline__range-sheet" onToggle={(e)=>setRangeOpen(e.currentTarget.open)}>
        <summary title="区间选择、剪切、变速与修剪">区间与修剪</summary>
      <div className="timeline__actions timeline__range-tools">
        <button type="button" onClick={() => setSpanStart(p.clock.get())}>区间起点 {spanStart !== undefined ? fmt(spanStart) : ''}</button>
        <button type="button" onClick={() => setSpanEnd(p.clock.get())}>区间终点 {spanEnd !== undefined ? fmt(spanEnd) : ''}</button>
        <RangeAction clock={p.clock} start={spanStart} end={spanEnd} total={total} onClick={cut}>剪掉区间</RangeAction>
        <label>区间倍速 <select value={speed} onChange={(e) => setSpeed(Number(e.currentTarget.value))}>
          {[0.25, 1, ...SPEED_PRESETS].sort((x, y) => x - y).map((s) => <option key={s} value={s}>{s}×</option>)}
        </select></label>
        <RangeAction clock={p.clock} start={spanStart} end={spanEnd} total={total} onClick={() => {
          const chosen = interval();
          if (!chosen) return;
          edit({ speedRanges: insertSpeedFromOutputSelection(p.project, chosen.start, chosen.end, speed, id) });
          setSpanStart(undefined); setSpanEnd(undefined);
        }}>应用倍速</RangeAction>
        <button type="button" onClick={() => edit({ cutRanges: setTrimStart(p.project.cutRanges, source(), p.project.duration) })}>修剪开头</button>
        <button type="button" onClick={() => edit({ cutRanges: setTrimEnd(p.project.cutRanges, source(), p.project.duration) })}>修剪结尾</button>
      </div>
      </details>
      {notice && <p role="status" className="timeline__notice">{notice}</p>}
    </section>
    {p.inspector && createPortal(<>
      <div hidden={p.tool !== 'camera'} className="studio-parameters">
        {!chosen && <p className="studio-parameters__hint">在镜头轨选一段，或添加缩放。点画面定焦，拖动可重构图。</p>}
      {currentClip && currentClip.start > 0 && <fieldset className="timeline__inspector">
        <legend>视频片段（源时间 {fmt(currentClip.start)} 至 {fmt(currentClip.end)}）</legend>
        <button type="button" onClick={() => {
          edit({ videoSplits: p.project.videoSplits.filter((t) => t !== currentClip.start) });
          setClipId(undefined);
        }}>移除片段左侧分割</button>
      </fieldset>}
      {chosen && <fieldset className="timeline__inspector">
        <legend>{selection.length > 1 ? `批量编辑 ${selection.length} 个缩放段` : '缩放段属性'}</legend>
        <label>倍率 <select value={Math.round(chosen.scale * 10) / 10} onChange={(e) => adjustZoom({ scale: Number(e.currentTarget.value) })}>
          {Array.from({ length: 40 }, (_, i) => (i + 11) / 10).map((value) => <option key={value} value={value}>{value.toFixed(1)}×</option>)}
        </select></label>
        <label>焦点 <select value={chosen.focusMode} onChange={(e) => {
          const focusMode = e.currentTarget.value === 'fixed' ? 'fixed' : 'follow';
          adjustZoom({ focusMode, ...(focusMode === 'fixed' ? { focus: chosen.focus ?? { x: 0.5, y: 0.5 } } : {}) });
        }}><option value="follow">跟随光标</option><option value="fixed">固定点</option></select></label>
        {chosen.focusMode === 'fixed' && <button type="button" onClick={() => p.onFocus(p.selectedFocus ? null : chosen.id)}>
          {p.selectedFocus ? '取消选点' : '在预览中设定焦点'}
        </button>}
        <label>进入（秒） <input key={`in${chosen.id}${chosen.enter}`} defaultValue={chosen.enter} min={0.1} max={2} step={0.1} type="number"
          onBlur={(e) => { if (Number.isFinite(e.currentTarget.valueAsNumber)) adjustZoom({ enter: clamp(e.currentTarget.valueAsNumber, 0.1, 2) }); }} /></label>
        <label>退出（秒） <input key={`out${chosen.id}${chosen.exit}`} defaultValue={chosen.exit} min={0.1} max={2} step={0.1} type="number"
          onBlur={(e) => { if (Number.isFinite(e.currentTarget.valueAsNumber)) adjustZoom({ exit: clamp(e.currentTarget.valueAsNumber, 0.1, 2) }); }} /></label>
        <label>缓动 <select value={chosen.easing} onChange={(e) => adjustZoom({ easing: e.currentTarget.value as ZoomSegment['easing'] })}>
          <option value="linear">线性</option><option value="easeInOut">缓入缓出</option><option value="easeOut">缓出</option><option value="spring">平滑弹性</option>
        </select></label>
      </fieldset>}
      </div>
      <div className="studio-parameters" hidden={p.tool !== 'view' && p.tool !== 'audio' && p.tool !== 'camera'}>
      <details className="timeline__inspector studio-context" data-context={p.tool} open>
        <summary>{p.tool === 'audio' ? '声音混合' : p.tool === 'camera' ? '镜头设置' : '画面设置'}</summary>
        {p.tool === 'audio' && !p.project.media.audioSystem && !p.project.media.audioMic &&
          <p className="studio-parameters__hint">这个工程没有录入音轨。</p>}
        <div className="timeline__actions">
          <label data-tool="view">画幅 <select aria-label="画幅" value={p.project.style.aspect} onChange={(e) => edit({ style: {
            ...p.project.style, aspect: e.currentTarget.value as ProjectModel['style']['aspect'],
          } })}>{(['16:9', '9:16', '1:1', '4:3', 'original'] as const).map((option) =>
            <option value={option} key={option}>{option === 'original' ? '原始' : option}</option>,
          )}</select></label>
          <label data-tool="view">缩放对象 <select value={p.project.style.zoomMode} onChange={(e) => edit({ style: {
            ...p.project.style, zoomMode: e.currentTarget.value === 'whole' ? 'whole' : 'content',
          } })}><option value="whole">整个画面</option><option value="content">仅录屏内容</option></select></label>
          <label data-tool="camera">跟随速度 <select value={p.project.style.cameraFollow.speed} onChange={(e) => edit({ style: {
            ...p.project.style, cameraFollow: { ...p.project.style.cameraFollow, speed: e.currentTarget.value as ProjectModel['style']['cameraFollow']['speed'] },
          } })}><option value="slow">慢</option><option value="medium">中</option><option value="fast">快</option><option value="custom">自定义</option></select></label>
          <label data-tool="camera"><input type="checkbox" checked={p.project.style.autoZoom.enabled} onChange={(e) => edit({ style: {
            ...p.project.style, autoZoom: { ...p.project.style.autoZoom, enabled: e.currentTarget.checked },
          } })} />自动缩放</label>
          {(['system', 'mic'] as const).map((track) => {
            const system = track === 'system';
            if (!(system ? p.project.media.audioSystem : p.project.media.audioMic)) return null;
            const volume = system ? 'systemVolume' : 'micVolume';
            const mute = system ? 'systemMuted' : 'micMuted';
            const name = system ? '系统声音' : '麦克风';
            return <span data-tool="audio" className="timeline__actions" key={track}>
              <label>{name}音量 (%) <input type="number" min={0} max={200} step={5} defaultValue={zoomPct(p.project.audio[volume])}
                key={`${volume}/${p.project.audio[volume]}`} onBlur={(e) => {
                  if (Number.isFinite(e.currentTarget.valueAsNumber)) edit({ audio: { ...p.project.audio, [volume]: clamp(e.currentTarget.valueAsNumber / 100, 0, 2) } });
                }} /></label>
              <label><input type="checkbox" checked={p.project.audio[mute]} onChange={(e) => edit({ audio: { ...p.project.audio, [mute]: e.currentTarget.checked } })} />{name}静音</label>
            </span>;
          })}
        </div>
      </details>
      </div>
      <div className="studio-parameters" data-tool={p.tool} hidden={p.tool === 'overlay' || p.tool === 'audio' || p.tool === 'pointer'}>
      <StyleControls style={p.project.style} showCursor={false} chooseBackground={p.onBackground} change={(style) => edit({ style })} />
      </div>
      <div className="studio-parameters" hidden={p.tool !== 'view'}>
      <details className="timeline__inspector"><summary>屏幕裁剪</summary><div className="timeline__actions">
        {(['top','bottom','left','right'] as const).map((side) => <label key={side}>
          {{top:'上边',bottom:'下边',left:'左边',right:'右边'}[side]} (%)
          <input type="number" min={0} max={45} step={1} defaultValue={p.project.crop[side] * 100}
            key={p.project.crop[side]} onBlur={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (Number.isFinite(value)) edit({ crop: { ...p.project.crop, [side]: clamp(value, 0, 45) / 100 } });
          }} />
        </label>)}
      </div></details>
      </div>
    </>, p.inspector)}
  </>;
}

interface SelectionProps {
  readonly clock: EditorClock; readonly start?: number; readonly end?: number; readonly total: number;
}
function selectedInterval(start: number | undefined, end: number | undefined, output: number, total: number) {
  const a = clamp(start ?? output, 0, total);
  const b = clamp(end ?? output, 0, total);
  return Math.abs(a - b) > 1e-6 ? { start: Math.min(a, b), end: Math.max(a, b) } : undefined;
}
function SelectionSpan({ clock, start, end, total }: SelectionProps) {
  const output = useEditorTime(clock, (start === undefined) !== (end === undefined));
  const range = selectedInterval(start, end, output, total);
  if (!range || total <= 0) return null;
  return <span className="timeline__span" style={{ left: `${100 * range.start / total}%`,
    width: `${100 * (range.end - range.start) / total}%` }} />;
}
function RangeAction({ clock, start, end, total, onClick, children }: SelectionProps & { onClick: () => void; children: string }) {
  const output = useEditorTime(clock, (start === undefined) !== (end === undefined));
  return <button type="button" disabled={!selectedInterval(start, end, output, total)} onClick={onClick}>{children}</button>;
}
