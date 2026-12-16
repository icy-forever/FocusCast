import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { BRAND } from '../../shared/brand';
import { BrandLockup } from '../BrandLockup';
import type { PrivacySettingsKind } from '../../shared/avCapture';
import { PrivacyLinks } from '../record/RecordingControls';
import { createHistory } from '../../domain/history';
import { canvasToSource, clampViewport, sourceToCanvas, visibleSourceRect } from '../../domain/layout';
import { parseProject, type ProjectModel } from '../../domain/model';
import { TimelineEditor } from './TimelineEditor';
import { ExportPanel } from './ExportPanel';
import { OverlayControls } from './OverlayControls';
import { PresetPanel } from './PresetPanel';
import { decodeBackground } from './backgroundAsset';
import { createWebcamPreview } from './webcamPreview';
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
  readonly privacy?: readonly PrivacySettingsKind[];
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

export function ProjectPreview({ opened, onHome, notices, privacy = [] }: Props) {
  const [load, setLoad] = useState<LoadState>({ type: 'loading' });
  const [closeError, setCloseError] = useState('');
  const [closing, setClosing] = useState(false);
  const history = useRef(createHistory(opened.project));
  const [project, setProject] = useState(opened.project);
  const [saveError, setSaveError] = useState('');
  const pendingSave = useRef<Promise<void>>(Promise.resolve());
  const unsaved = useRef(false);
  const scene = useMemo(() => load.type === 'ready' ? buildProjectScene(project, load.source.events, load.source.keys) : null, [project, load]);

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
      <header className="bench-bar project-preview__top">
        <BrandLockup />
        <div className="project-preview__identity">
          <div className="bench-label">{BRAND.editorLabel}</div>
          <h1 title={opened.dir.split(/[\\/]/).filter(Boolean).at(-1)}>{opened.dir.split(/[\\/]/).filter(Boolean).at(-1) ?? '工程预览'}</h1>
        </div>
        <button type="button" onClick={() => void close()} disabled={closing}>返回首页</button>
      </header>
      {(closeError || saveError) && <p role="alert" className="project-preview__notice project-preview__status">{closeError || saveError}</p>}
      <PrivacyLinks devices={privacy} />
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
  const secondary = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const transport = useRef<PreviewTransport | null>(null);
  const [time, setTime] = useState(0);
  const playhead = useRef(0);
  const priorTime = useRef(scene.time);
  const [focus, setFocus] = useState<string | null>(null);
  const [focusDraft, setFocusDraft] = useState<{ x: number; y: number }>();
  const [annotationPick, setAnnotationPick] = useState<string | null>(null);
  const [cameraPick, setCameraPick] = useState(false);
  const [imageNotice, setImageNotice] = useState('');
  const latestProject = useRef(project); latestProject.current = project;
  const [playing, setPlaying] = useState(false);
  const [quality, setQuality] = useState(1080);
  const [error, setError] = useState('');
  const total = scene.time.totalOutput();
  const mix = project.audio;
  const imageRef = project.style.background.type === 'image' ? project.style.background.path : undefined;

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
      let currentFrame: {t: number; q: number} | undefined;
      const redraw = () => {
        if (!currentFrame) return;
        const { t, q } = currentFrame;
        const ctx = scene.frameAt(t, q, 'export');
        const picture = webcam?.at(t, !video.paused && !video.seeking, video.playbackRate) ?? null;
        compositor.render(video, ctx, picture);
        target.dataset['sourceTime'] = String(t);
        target.dataset['webcamReady'] = String(Boolean(picture));
      };
      let disposed = false;
      let imageBitmap: ImageBitmap | undefined;
      setImageNotice('');
      target.dataset['backgroundReady'] = 'false';
      if (imageRef) void window.api.invoke('project:backgroundBytes', projectId, imageRef)
        .then(async (asset) => {
          if (!asset) throw new Error('Image missing');
          const bitmap = await decodeBackground(asset);
          if (disposed) { bitmap.close(); return; }
          imageBitmap = bitmap;
          compositor.setImageAsset(imageRef, bitmap);
          redraw(); target.dataset['backgroundReady'] = 'true';
        }).catch(() => { if (!disposed) setImageNotice('此工程找不到图片背景，已用占位背景。可重新选一张本地图片。'); });
      const webcam = secondary.current ? createWebcamPreview(secondary.current, redraw) : undefined;
      const pauseWebcam = () => secondary.current?.pause();
      video.addEventListener('pause', pauseWebcam);
      video.addEventListener('waiting', pauseWebcam);
      const playback = createPreviewTransport({
        video, audio: mixEngine.tracks, sound: mixEngine.scheduler, time: scene.time,
        timing: createScreenTiming(source.screenTiming), initialOutput,
        draw: (t, q) => {
          currentFrame = { t, q }; redraw();
        },
        onTime: (t) => { playhead.current = t; setTime(t); }, onPlayback: setPlaying, onError: setError, onQuality: setQuality,
      });
      transport.current = playback;
      dispose = () => {
        disposed = true; imageBitmap?.close();
        video.removeEventListener('pause', pauseWebcam); video.removeEventListener('waiting', pauseWebcam);
        webcam?.dispose(); playback.dispose(); mixEngine.dispose(); compositor.dispose();
      };
    } catch {
      setError('无法启动 WebGL 2 合成。请检查显卡与驱动是否支持。');
    }
    return () => {
      transport.current = null;
      dispose?.();
    };
  }, [scene, source, mix, projectId, imageRef, project.style.clickEffect.sound]);

  function chooseBackground(): void {
    void window.api.invoke('project:chooseBackground', projectId).then((result) => {
      if (!result.ok) { if (result.reason !== 'cancelled') setImageNotice(result.message); return; }
      const current = latestProject.current;
      onEdit({ ...current, style: { ...current.style, background: { type: 'image', path: result.ref, blur: 0 } } });
    }, () => setImageNotice('无法打开本地图片选择窗口。'));
  }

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
  const picked = project.annotations.find((a) => a.id === annotationPick);
  const ctx = (activeShot || picked || cameraPick) ? scene.frameAt(scene.time.toSource(time), quality, 'export') : undefined;
  const box = activeShot && ctx ? (() => {
    const view = clampViewport({ cx: focusDraft?.x ?? activeShot.focus?.x ?? 0.5, cy: focusDraft?.y ?? activeShot.focus?.y ?? 0.5, scale: activeShot.scale }, ctx.layout, ctx.style.zoomMode);
    const rect = visibleSourceRect(view, ctx.layout, ctx.style.zoomMode);
    const a = sourceToCanvas(rect, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    const b = sourceToCanvas({ x: rect.x + rect.w, y: rect.y + rect.h }, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
  })() : undefined;

  const norm = (v: number) => Math.min(1, Math.max(0, v));
  function coordinates(event: PointerEvent<HTMLCanvasElement>) {
    if ((!activeShot && !picked && !cameraPick) || !ctx) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const { width, height } = ctx.layout.canvas;
    const scale = Math.min(rect.width / width, rect.height / height);
    if (scale <= 0) return;
    const x = (event.clientX - rect.left - (rect.width - width * scale) / 2) / scale;
    const y = (event.clientY - rect.top - (rect.height - height * scale) / 2) / scale;
    if (x < 0 || x > width || y < 0 || y > height) return;
    const point = canvasToSource({ x, y }, ctx.viewport, ctx.layout, ctx.style.zoomMode);
    return { x, y, width, height, point };
  }
  function commitFocus(id: string, point: { x: number; y: number }): void {
    onEdit({ ...project, zoomSegments: project.zoomSegments.map((shot) => shot.id === id ? {
      ...shot, focusMode: 'fixed', focus: { x: norm(point.x), y: norm(point.y) }, origin: 'manual',
    } : shot) });
  }
  function pickFocus(event: PointerEvent<HTMLCanvasElement>): void {
    const position = coordinates(event);
    setFocusDraft(undefined);
    if (!position) return;
    const { x, y, width, height, point } = position;
    if (cameraPick) {
      onEdit({ ...project, style: { ...project.style,
        webcam: { ...project.style.webcam, position: 'custom', customPos: { x: norm(x / width), y: norm(y / height) } } } });
      setCameraPick(false);
      return;
    }
    if (picked) {
      const normalized = picked.anchor === 'canvas' ? { x: x / width, y: y / height } : point;
      const move = picked.kind === 'arrow' ? { ...picked, from: { x: norm(normalized.x), y: norm(normalized.y) },
        to: { x: norm(normalized.x + picked.to.x - picked.from.x), y: norm(normalized.y + picked.to.y - picked.from.y) } }
        : { ...picked, rect: { ...picked.rect, x: Math.min(1 - picked.rect.w, norm(normalized.x)),
          y: Math.min(1 - picked.rect.h, norm(normalized.y)) } };
      onEdit({ ...project, annotations: project.annotations.map((a) => a.id === picked.id ? move : a) });
      setAnnotationPick(null);
      return;
    }
    if (!activeShot) return;
    commitFocus(activeShot.id, point);
    setFocus(null);
  }

  return (
    <div className="project-preview__workspace">
    <div className="project-preview__workbench" ref={surface}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { setCameraPick(false); setAnnotationPick(null); setFocus(null); setFocusDraft(undefined); }
        if (event.code === 'Space' && event.target === event.currentTarget && !disabled) {
          event.preventDefault();
          toggle();
        }
      }}
      tabIndex={0} aria-label="播放预览">
      <div className="project-preview__monitor-bar">
        <span><i className="project-preview__monitor-dot" data-playing={playing} aria-hidden="true" />{playing ? '播放中' : '预览'}</span>
        <span>{project.style.aspect === 'original' ? '原始画幅' : project.style.aspect}</span>
      </div>
      <div className="project-preview__stage">
        <canvas ref={canvas} aria-label="合成预览画面" data-pick={Boolean(activeShot || picked || cameraPick)}
          onPointerDown={(event) => {
            if (event.button === 0 && (activeShot || picked || cameraPick)) event.currentTarget.setPointerCapture(event.pointerId);
          }}
          tabIndex={activeShot ? 0 : -1}
          onKeyDown={(event) => {
            if (!activeShot || picked || cameraPick || !event.key.startsWith('Arrow')) return;
            event.preventDefault();
            const direction: Record<string, readonly [number, number]> = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] };
            const [dx, dy] = direction[event.key] ?? [0,0];
            const step = event.shiftKey ? .05 : .01;
            commitFocus(activeShot.id, { x: (activeShot.focus?.x ?? .5) + (dx ?? 0)*step,
              y: (activeShot.focus?.y ?? .5) + (dy ?? 0)*step });
          }}
          onPointerMove={(event) => {
            if (!activeShot || picked || cameraPick || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const point = coordinates(event)?.point;
            if (point) setFocusDraft({ x: norm(point.x), y: norm(point.y) });
          }}
          onPointerCancel={() => setFocusDraft(undefined)}
          onPointerUp={(event) => { if (event.button === 0) pickFocus(event); }} />
        {ctx && box && <svg className="project-preview__focus" viewBox={`0 0 ${ctx.layout.canvas.width} ${ctx.layout.canvas.height}`} aria-hidden="true">
          <rect {...box} fill="none" stroke="var(--focus)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg>}
        <video className="project-preview__decoder" aria-hidden="true" preload="auto" crossOrigin="anonymous" src={source.screen} muted playsInline ref={screen} />
        {source.webcam && <video className="project-preview__decoder" aria-hidden="true" preload="auto" crossOrigin="anonymous" src={source.webcam} muted playsInline ref={secondary} />}
      </div>
      {activeShot && <p role="status" className="project-preview__notice" data-focus-x={activeShot.focus?.x ?? .5}>
        焦点位置：{Math.round((focusDraft?.x ?? activeShot.focus?.x ?? .5)*100)}%、{Math.round((focusDraft?.y ?? activeShot.focus?.y ?? .5)*100)}%。
        可拖动，或用方向键微调。
      </p>}
      {(picked || cameraPick) && <p role="status" className="project-preview__notice">在预览中拖动到目标位置，Esc 取消。</p>}
      {imageNotice && <p role="status" className="project-preview__notice">{imageNotice}</p>}
      {source.notice && <p role="status" className="project-preview__notice">{source.notice}</p>}
      {total === 0 && <p role="status" className="project-preview__notice">所有素材均被剪切，暂无可播放的画面。</p>}
      {error && <p role="alert" className="project-preview__notice">{error}</p>}
      <div className="project-preview__transport">
        <button type="button" className="project-preview__play" disabled={disabled} onClick={toggle}>{playing ? '暂停' : '播放'}</button>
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
    <TimelineEditor project={project} time={scene.time} fps={source.fps ?? 30} output={Math.min(time, total)} events={source.events}
      systemWaveform={source.systemWaveform} micWaveform={source.micWaveform}
      canUndo={canUndo} canRedo={canRedo} selectedFocus={focus} onFocus={(id) => { setFocusDraft(undefined); setFocus(id); if (id) canvas.current?.focus(); }} onSeek={(t) => transport.current?.seek(t)}
      onBackground={chooseBackground} onPlay={toggle} onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />
    <aside className="project-preview__inspector" aria-label="工程设置">
      <div className="project-preview__inspector-heading"><strong>工程设置</strong><span className="bench-label">OUTPUT</span></div>
      <ExportPanel projectId={projectId} duration={total} beforeStart={beforeExport} />
      <PresetPanel project={project} onEdit={onEdit} />
      <OverlayControls project={project} time={scene.time} output={Math.min(time, total)} hasCamera={Boolean(source.webcam)}
      hasKeys={Boolean(source.keys)} onEdit={onEdit} onPick={(id) => { setCameraPick(false); setFocus(null); setAnnotationPick(id); surface.current?.focus(); }}
      onCameraPick={() => { setFocus(null); setAnnotationPick(null); setCameraPick(true); surface.current?.focus(); }}
      onSeek={(t) => transport.current?.seek(t)} />
    </aside>
    </div>
  );
}
