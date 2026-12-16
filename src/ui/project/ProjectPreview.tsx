import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createHistory } from '../../domain/history';
import { canvasToSource, clampViewport, sourceToCanvas, visibleSourceRect } from '../../domain/layout';
import { parseProject, type ProjectModel } from '../../domain/model';
import { TimelineEditor } from './TimelineEditor';
import { ExportPanel } from './ExportPanel';
import { createScreenTiming } from '../../domain/screenTiming';
import type { ProjectOpenSuccess } from '../../shared/project';
import type { ProjectPreviewSource } from '../../shared/preview';
import { buildProjectScene, type ProjectScene } from '../../render/projectScene';
import { createCompositor } from '../../render';
import { createPreviewAudio } from './previewAudio';
import { createPreviewTransport, type PreviewTransport } from './previewTransport';
import './ProjectPreview.css';

interface Props {
  readonly opened: ProjectOpenSuccess;
  readonly onHome: () => void;
  readonly notices?: readonly string[];
}

type LoadState =
  | { readonly type: 'loading' }
  | { readonly type: 'ready'; readonly source: ProjectPreviewSource }
  | { readonly type: 'error'; readonly message: string };

function stamp(total: number): string {
  const centis = Math.floor(Math.max(0, total) * 100);
  const min = Math.floor(centis / 6000);
  const seconds = Math.floor(centis / 100) % 60;
  return `${min}:${String(seconds).padStart(2, '0')}.${String(centis % 100).padStart(2, '0')}`;
}

export function ProjectPreview({ opened, onHome, notices }: Props) {
  const [load, setLoad] = useState<LoadState>({ type: 'loading' });
  const [closeError, setCloseError] = useState('');
  const [closing, setClosing] = useState(false);
  const history = useRef(createHistory(opened.project));
  const [project, setProject] = useState(opened.project);
  const [saveError, setSaveError] = useState('');
  const pendingSave = useRef<Promise<void>>(Promise.resolve());
  const unsaved = useRef(false);
  const scene = useMemo(() => load.type === 'ready' ? buildProjectScene(project, load.source.events) : null, [project, load]);

  const push = (next: ProjectModel) => {
    setProject(next);
    unsaved.current = true;
    pendingSave.current = pendingSave.current.then(async () => {
      const result = await window.api.invoke('project:update', opened.projectId, next);
      unsaved.current = !result.ok;
      setSaveError(result.ok ? '' : result.errors[0]?.message ?? '此次编辑尚未保存。');
    }).catch(() => { unsaved.current = true; setSaveError('此次编辑尚未保存。'); });
  };
  const edit = (next: ProjectModel) => {
    const validated = parseProject(next);
    if (!validated.ok) { setSaveError(validated.errors[0]?.message ?? '编辑参数无效。'); return; }
    if (history.current.commit(validated.project)) push(history.current.read());
  };
  const step = (action: 'undo' | 'redo') => {
    if (history.current[action]()) push(history.current.read());
  };

  useEffect(() => {
    let active = true;
    window.api.invoke('project:preview', opened.projectId).then((result) => {
      if (!active) return;
      if (!result.ok) setLoad({ type: 'error', message: result.message });
      else {
        const { source } = result;
        setLoad({ type: 'ready', source });
      }
    }).catch(() => {
      if (active) setLoad({ type: 'error', message: '无法准备工程预览。' });
    });
    return () => { active = false; };
  }, [opened]);

  const beforeExport = async (): Promise<boolean> => {
    await pendingSave.current;
    return !unsaved.current;
  };

  const close = async () => {
    setClosing(true);
    setCloseError('');
    try {
      const exportState = await window.api.invoke('export:status');
      if (['preparing', 'rendering', 'encoding'].includes(exportState.phase)) {
        setCloseError('还有导出在运行，等完成或取消后再关闭工程。'); return;
      }
      await pendingSave.current;
      if (unsaved.current) {
        const retry = await window.api.invoke('project:update', opened.projectId, history.current.read());
        if (!retry.ok) { setCloseError('有编辑尚未保存，未关闭工程。'); return; }
      }
      const result = await window.api.invoke('project:close', opened.projectId);
      if (result.ok) onHome();
      else setCloseError('暂时不能关闭。确认工程已保存后重试。');
    } catch {
      setCloseError('关闭工程失败，请重试。');
    } finally {
      setClosing(false);
    }
  };

  return (
    <main className="project-preview">
      <header className="project-preview__top">
        <button type="button" onClick={() => void close()} disabled={closing}>返回首页</button>
        <div>
          <h1>{opened.dir.split(/[\\/]/).filter(Boolean).at(-1) ?? '工程预览'}</h1>
          <p>FocusCast · 播放预览</p>
        </div>
      </header>
      {(closeError || saveError) && <p role="alert" className="project-preview__notice">{closeError || saveError}</p>}
      {notices?.map((notice, i) => <p key={i} role="status" className="project-preview__notice">{notice}</p>)}
      {load.type === 'loading' && <p role="status" className="project-preview__notice">正在准备视频和镜头轨迹…</p>}
      {load.type === 'error' && <p role="alert" className="project-preview__notice">{load.message}</p>}
      {load.type === 'ready' && scene && <PreviewSurface project={project} source={load.source} scene={scene}
        canUndo={history.current.canUndo} canRedo={history.current.canRedo} onEdit={edit}
        onUndo={() => step('undo')} onRedo={() => step('redo')} projectId={opened.projectId} beforeExport={beforeExport} />}
    </main>
  );
}

interface SurfaceProps {
  readonly project: ProjectModel;
  readonly onEdit: (next: ProjectModel) => void;
  readonly projectId: string;
  readonly beforeExport: () => Promise<boolean>;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly source: ProjectPreviewSource;
  readonly scene: ProjectScene;
}

function PreviewSurface({ project, source, scene, canUndo, canRedo, onEdit, onUndo, onRedo, projectId, beforeExport }: SurfaceProps) {
  const screen = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const transport = useRef<PreviewTransport | null>(null);
  const [time, setTime] = useState(0);
  const playhead = useRef(0);
  const priorTime = useRef(scene.time);
  const [focus, setFocus] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [quality, setQuality] = useState(1080);
  const [error, setError] = useState('');
  const total = scene.time.totalOutput();
  const mix = project.audio;

  useEffect(() => {
    if (!screen.current || !canvas.current) return;
    const video = screen.current;
    const target = canvas.current;
    let dispose: (() => void) | undefined;
    try {
      const compositor = createCompositor(target);
      const mixEngine = createPreviewAudio([
        { url: source.audioSystem, volume: mix.systemVolume, muted: mix.systemMuted },
        { url: source.audioMic, volume: mix.micVolume, muted: mix.micMuted },
      ].flatMap(({ url, ...settings }) => url ? [{ url, ...settings }] : []),
      project.style.clickEffect.sound, scene.pointer.clickedBetween);
      const anchor = priorTime.current.toSource(playhead.current);
      const initialOutput = scene.time.toOutput(anchor) ?? scene.time.pieces().find((p) => p.sourceStart >= anchor)?.outputStart ?? scene.time.totalOutput();
      priorTime.current = scene.time;
      setPlaying(false);
      const playback = createPreviewTransport({
        video, audio: mixEngine.tracks, sound: mixEngine.scheduler, time: scene.time,
        timing: createScreenTiming(source.screenTiming), initialOutput,
        draw: (t, q) => {
          compositor.render(video, scene.frameAt(t, q, 'export'));
          target.dataset['sourceTime'] = String(t);
        },
        onTime: (t) => { playhead.current = t; setTime(t); }, onPlayback: setPlaying, onError: setError, onQuality: setQuality,
      });
      transport.current = playback;
      dispose = () => { playback.dispose(); mixEngine.dispose(); compositor.dispose(); };
    } catch {
      setError('无法启动 WebGL 2 合成。请检查显卡与驱动是否支持。');
    }
    return () => {
      transport.current = null;
      dispose?.();
    };
  }, [scene, source, mix, project.style.clickEffect.sound]);

  const toggle = () => playing ? transport.current?.pause() : transport.current?.play();
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await surface.current?.requestFullscreen();
    } catch {
      setError('当前窗口无法进入全屏。');
    }
  };
  const disabled = total === 0 || error.length > 0;

  const activeShot = project.zoomSegments.find((shot) => shot.id === focus);
  const ctx = activeShot ? scene.frameAt(scene.time.toSource(time), quality, 'export') : undefined;
  const box = activeShot && ctx ? (() => {
    const view = clampViewport({ cx: activeShot.focus?.x ?? 0.5, cy: activeShot.focus?.y ?? 0.5, scale: activeShot.scale }, ctx.layout, ctx.style.zoomMode);
    const rect = visibleSourceRect(view, ctx.layout, ctx.style.zoomMode);
    const a = sourceToCanvas(rect, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    const b = sourceToCanvas({ x: rect.x + rect.w, y: rect.y + rect.h }, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
  })() : undefined;

  function pickFocus(event: MouseEvent<HTMLCanvasElement>): void {
    if (!activeShot || !ctx) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const { width, height } = ctx.layout.canvas;
    const scale = Math.min(rect.width / width, rect.height / height);
    if (scale <= 0) return;
    const x = (event.clientX - rect.left - (rect.width - width * scale) / 2) / scale;
    const y = (event.clientY - rect.top - (rect.height - height * scale) / 2) / scale;
    if (x < 0 || x > width || y < 0 || y > height) return;
    const point = canvasToSource({ x, y }, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    const norm = (v: number) => Math.min(1, Math.max(0, v));
    onEdit({ ...project, zoomSegments: project.zoomSegments.map((shot) => shot.id === activeShot.id ? {
      ...shot, focusMode: 'fixed', focus: { x: norm(point.x), y: norm(point.y) }, origin: 'manual',
    } : shot) });
    setFocus(null);
  }

  return (
    <div className="project-preview__workspace">
    <div className="project-preview__workbench" ref={surface}
      onKeyDown={(event) => {
        if (event.code === 'Space' && event.target === event.currentTarget && !disabled) {
          event.preventDefault();
          toggle();
        }
      }}
      tabIndex={0} aria-label="播放预览">
      <div className="project-preview__stage">
        <canvas ref={canvas} aria-label="合成预览画面" data-pick={Boolean(activeShot)} onClick={pickFocus} />
        {ctx && box && <svg className="project-preview__focus" viewBox={`0 0 ${ctx.layout.canvas.width} ${ctx.layout.canvas.height}`} aria-hidden="true">
          <rect {...box} fill="none" stroke="#c4a9ff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg>}
        <video className="project-preview__decoder" aria-hidden="true" preload="auto" crossOrigin="anonymous" src={source.screen} muted playsInline ref={screen} />
      </div>
      {source.notice && <p role="status" className="project-preview__notice">{source.notice}</p>}
      {total === 0 && <p role="status" className="project-preview__notice">所有素材均被剪切，暂无可播放的画面。</p>}
      {error && <p role="alert" className="project-preview__notice">{error}</p>}
      <div className="project-preview__transport">
        <button type="button" disabled={disabled} onClick={toggle}>{playing ? '暂停' : '播放'}</button>
        <label className="project-preview__seek">
          <span className="project-preview__sr">播放位置</span>
          <input type="range" min={0} max={total} step="any" value={Math.min(time, total)}
            disabled={disabled} aria-valuetext={stamp(time)}
            onChange={(event) => transport.current?.seek(event.currentTarget.valueAsNumber)} />
        </label>
        <output className="project-preview__time">{stamp(time)} / {stamp(total)}</output>
        <span className="project-preview__tier" aria-label="合成短边">{quality}px</span>
        <button type="button" onClick={() => void fullscreen()}>全屏</button>
      </div>
    </div>
    <TimelineEditor project={project} time={scene.time} output={Math.min(time, total)} events={source.events}
      systemWaveform={source.systemWaveform} micWaveform={source.micWaveform}
      canUndo={canUndo} canRedo={canRedo} selectedFocus={focus} onFocus={setFocus} onSeek={(t) => transport.current?.seek(t)}
      onPlay={toggle} onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />
    <ExportPanel projectId={projectId} duration={total} beforeStart={beforeExport} />
    </div>
  );
}
