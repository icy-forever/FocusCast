import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject, type CSSProperties } from 'react';
import type { EditorCloseGuard } from '../../shared/nativeClose';
import type { NumberEditorHandle } from '../controls/EditableNumber';
import { CursorStudio } from './CursorStudio';
import { applyPointerStylePatch, pickPointerStyle, type PointerStyle, type PointerStylePatch } from '../../domain/pointerAppearance';
import { deepEqual } from '../../domain/util/deepEqual';
import { createConfirmedSaves } from './confirmedSaves';
import { nextSceneSnapshot } from './editorSnapshots';
import { createEditorClock, useEditorTime, type EditorClock } from './editorClock';
import type { ExportOptions, ExportStatus } from '../../shared/export';
import { BRAND } from '../../shared/brand';
import { BrandLockup } from '../BrandLockup';
import type { PrivacySettingsKind } from '../../shared/avCapture';
import { PrivacyLinks } from '../record/RecordingControls';
import { createHistory } from '../../domain/history';
import { canvasToSource, clampViewport, sourceToCanvas, visibleSourceRect } from '../../domain/layout';
import { parseProject, type ProjectModel, type Style, type ZoomSegment } from '../../domain/model';
import { TimelineEditor } from './TimelineEditor';
import { StudioGlyph } from './TimelineZoom';
import { ExportPanel } from './ExportPanel';
import { OverlayControls } from './OverlayControls';
import { PresetPanel } from './PresetPanel';
import { InspectorGrip, StudioRail, toolTitle, type StudioTool, type StudioUtility } from './studioTools';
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
  readonly nativeGuard: RefObject<EditorCloseGuard | null>;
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

export function ProjectPreview({ opened, onHome, nativeGuard, notices, privacy = [] }: Props) {
  const [load, setLoad] = useState<LoadState>({ type: 'loading' });
  const [closeError, setCloseError] = useState('');
  const [closing, setClosing] = useState(false);
  const [utility, setUtility] = useState<StudioUtility>();
  const [history] = useState(() => createHistory(opened.project));
  const confirmed = useRef(opened.project);
  const [snapshots, setSnapshots] = useState({ project: opened.project, sceneInputs: opened.project });
  const { project, sceneInputs } = snapshots;
  const [saveError, setSaveError] = useState('');
  const [savePending, setSavePending] = useState(false);
  const slider = useRef<NumberEditorHandle>(null);
  const transaction = useRef(false);
  const [locked, setLocked] = useState(false);
  const [saves] = useState(() => createConfirmedSaves(async (snapshot: ProjectModel) => {
    const result = await window.api.invoke('project:update', opened.projectId, snapshot);
    return result.ok ? undefined : result.errors[0]?.message ?? '此次编辑尚未保存。';
  }, async () => {
    const result = await window.api.invoke('project:flush', opened.projectId);
    return result.ok ? undefined : '工程尚未写入磁盘。确认目录可写后重试保存。';
  }, (error) => { setSaveError(error); setSavePending(false); }));
  useEffect(() => saves.cancelScheduled, [saves]);
  const scene = useMemo(() => load.type === 'ready' ? buildProjectScene(sceneInputs, load.source.events, load.source.keys) : null, [sceneInputs, load]);
  const readStyle = useCallback(() => confirmed.current.style, []);

  const push = (next: ProjectModel) => {
    confirmed.current = next;
    setSavePending(true);
    setCloseError('');
    setSnapshots((old) => ({ project: next, sceneInputs: nextSceneSnapshot(old.sceneInputs, next, true) }));
    void saves.enqueue(next);
  };
  const edit = (next: ProjectModel) => {
    if (transaction.current) return;
    const validated = parseProject(next);
    if (!validated.ok) { setSaveError(validated.errors[0]?.message ?? '编辑参数无效。'); return; }
    if (history.commit(validated.project)) push(history.read());
  };
  const editPointer = (patch: PointerStylePatch) => {
    const current = confirmed.current;
    const style = applyPointerStylePatch(current.style,patch);
    if (!deepEqual(style,current.style)) edit({ ...current, style });
  };
  const step = (action: 'undo' | 'redo') => {
    if (transaction.current || slider.current?.cancel()) return;
    if (history[action]()) push(history.read());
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

  function beginTransaction(): boolean {
    if (transaction.current) return false;
    transaction.current = true;
    slider.current?.cancel();
    setLocked(true);
    return true;
  }
  function endTransaction(): void {
    transaction.current = false;
    setLocked(false);
  }
  const nativeOwnsLock = useRef(false);
  useLayoutEffect(() => {
    nativeGuard.current = {
      async prepare() {
        if (!nativeOwnsLock.current && !beginTransaction()) return 'busy';
        nativeOwnsLock.current = true;
        // Retain and retry the renderer's own confirmed snapshot, not the possibly older
        // main-process value. This also covers an update that was queued or rejected at IPC.
        if (await saves.retry(confirmed.current)) return 'ready';
        setCloseError('还有修改未保存，已保留在编辑台。');
        return 'unsaved';
      },
      release() {
        if (!nativeOwnsLock.current) return;
        nativeOwnsLock.current = false;
        endTransaction();
      },
    };
    return () => { nativeGuard.current = null; };
  }, [nativeGuard, saves]);

  async function runExport(choice: ExportOptions): Promise<ExportStatus | null> {
    if (!beginTransaction()) return null;
    try {
      if (!await saves.settled()) return null;
      // The main process snapshots the saved project before showing its system save dialog.
      return await window.api.invoke('export:start', opened.projectId, choice);
    } finally { endTransaction(); }
  }
  async function retrySave(): Promise<void> {
    if (!beginTransaction()) return;
    try { if (await saves.retry(confirmed.current)) setCloseError(''); } finally { endTransaction(); }
  }
  const close = async () => {
    if (!beginTransaction()) return;
    setClosing(true);
    setCloseError('');
    try {
      const exportState = await window.api.invoke('export:status');
      if (['preparing', 'rendering', 'encoding'].includes(exportState.phase)) {
        setCloseError('还有导出在运行，等完成或取消后再关闭工程。'); return;
      }
      if (!await saves.settled()) { setCloseError('有编辑尚未保存，未关闭工程。'); return; }
      const result = await window.api.invoke('project:close', opened.projectId);
      if (result.ok) onHome();
      else {
        if (result.reason === 'write_failed') setSaveError('工程尚未写入磁盘。确认目录可写后重试保存。');
        setCloseError('暂时不能关闭。确认工程已保存后重试。');
      }
    } catch {
      setCloseError('关闭工程失败，请重试。');
    } finally {
      setClosing(false);
      endTransaction();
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
        <div className="studio-header-actions">
          <span className="studio-save-state" data-error={Boolean(saveError)} role="status">
            {saveError ? '未保存' : savePending || locked ? '写盘中…' : '已保存'}
          </span>
          <button type="button" onClick={() => step('undo')} disabled={locked || !history.canUndo} title="Ctrl+Z">撤销</button>
          <button type="button" onClick={() => step('redo')} disabled={locked || !history.canRedo} title="Ctrl+Shift+Z">重做</button>
          <button type="button" aria-expanded={utility === 'presets'} aria-controls="studio-presets" disabled={locked}
            onClick={() => setUtility(utility === 'presets' ? undefined : 'presets')}>预设</button>
          <button type="button" onClick={() => void close()} disabled={closing || locked}>返回首页</button>
          <button type="button" className="studio-header-export" aria-expanded={utility === 'export'} aria-controls="studio-export"
            disabled={locked || !scene} onClick={() => setUtility(utility === 'export' ? undefined : 'export')}>导出</button>
        </div>
      </header>
      {(closeError || saveError) && <div className="project-preview__notice project-preview__status">
        <span role="alert">{closeError || saveError}</span>
        {saveError && <button type="button" onClick={() => void retrySave()} disabled={locked}>重试保存</button>}
      </div>}
      <PrivacyLinks devices={privacy} />
      {notices?.map((notice, i) => <p key={i} role="status" className="project-preview__notice">{notice}</p>)}
      {load.type === 'loading' && <p role="status" className="project-preview__notice">正在准备视频和镜头轨迹…</p>}
      {load.type === 'error' && <p role="alert" className="project-preview__notice">{load.message}</p>}
      {locked && <p className="project-preview__notice project-preview__status" role="status">正在确认工程保存，编辑暂不可用。</p>}
      {load.type === 'ready' && scene && <fieldset className="project-preview__interaction" disabled={locked} inert={locked} aria-busy={locked} aria-label="编辑工作台">
        <PreviewSurface project={project} sceneInputs={sceneInputs} source={load.source} scene={scene}
        sliderRef={slider} locked={locked} readStyle={readStyle} onPointerStyle={editPointer}
        utility={utility} onUtility={setUtility} onEdit={edit}
        onUndo={() => step('undo')} onRedo={() => step('redo')} projectId={opened.projectId} runExport={runExport} />
      </fieldset>}
    </main>
  );
}

interface SurfaceProps {
  readonly project: ProjectModel;
  readonly sceneInputs: ProjectModel;
  readonly sliderRef: RefObject<NumberEditorHandle | null>;
  readonly locked: boolean;
  readonly readStyle: () => Style;
  readonly onPointerStyle: (patch: PointerStylePatch) => void;
  readonly onEdit: (next: ProjectModel) => void;
  readonly projectId: string;
  readonly runExport: (choice: ExportOptions) => Promise<ExportStatus | null>;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly utility: StudioUtility;
  readonly onUtility: (next: StudioUtility) => void;
  readonly source: ProjectPreviewSource;
  readonly scene: ProjectScene;
}

function PreviewSurface({ project, sceneInputs, source, scene, utility, onUtility, onEdit, onUndo, onRedo,
  projectId, runExport, readStyle, onPointerStyle, sliderRef, locked }: SurfaceProps) {
  const screen = useRef<HTMLVideoElement>(null);
  const secondary = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const transport = useRef<PreviewTransport | null>(null);
  const [clock] = useState(createEditorClock);
  const draftAppearance = useRef<PointerStylePatch | undefined>(undefined);
  const redrawEditor = useRef<(() => void) | undefined>(undefined);
  const previewPointer = useCallback((patch: PointerStylePatch | undefined) => {
    draftAppearance.current = patch;
    redrawEditor.current?.();
  }, []);
  const readPointer = useCallback(() => {
    return pickPointerStyle(applyPointerStylePatch(readStyle(),draftAppearance.current));
  },[readStyle]);
  useEffect(() => { redrawEditor.current?.(); }, [project.style.cursor,project.style.clickEffect]);
  const priorTime = useRef(scene.time);
  const [focus, setFocus] = useState<string | null>(null);
  const [focusDraft, setFocusDraft] = useState<{ x: number; y: number }>();
  const [annotationPick, setAnnotationPick] = useState<string | null>(null);
  const [cameraPick, setCameraPick] = useState(false);
  const [imageNotice, setImageNotice] = useState('');
  const latestProject = useRef(project); latestProject.current = project;
  const [playing, setPlaying] = useState(false);
  const [fullView, setFullView] = useState<'native' | 'window'>();
  const fullRequest = useRef(0);
  useEffect(() => {
    const changed = () => setFullView(document.fullscreenElement === surface.current ? 'native' : undefined);
    document.addEventListener('fullscreenchange',changed);
    return () => document.removeEventListener('fullscreenchange',changed);
  }, []);
  const [quality, setQuality] = useState(1080);
  const [error, setError] = useState('');
  const [tool, setTool] = useState<StudioTool>('camera');
  const [panel, setPanel] = useState(() => !window.matchMedia('(max-width: 1080px)').matches);
  const [panelWidth, setPanelWidth] = useState(276);
  const [inspector, setInspector] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (utility) document.querySelector<HTMLElement>(`#studio-${utility} summary`)?.focus({preventScroll:true});
  }, [utility]);
  const total = scene.time.totalOutput();
  const lensCurve = useMemo(() => Array.from({ length: 97 }, (_, i) => {
    const t = scene.time.toSource(total * i / 96);
    return scene.frameAt(t, 480, 'export').viewport.scale;
  }), [scene, total]);
  // These references come from the structural snapshot, not from cloning the cursor-size edit.
  const mix = sceneInputs.audio;
  const sound = sceneInputs.style.clickEffect.sound;
  const imageRef = sceneInputs.style.background.type === 'image' ? sceneInputs.style.background.path : undefined;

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
      sound, scene.pointer.clickedBetween);
      const anchor = priorTime.current.toSource(clock.get());
      const initialOutput = scene.time.toOutput(anchor) ?? scene.time.pieces().find((p) => p.sourceStart >= anchor)?.outputStart ?? scene.time.totalOutput();
      priorTime.current = scene.time;
      setPlaying(false);
      setQuality(1080);
      let disposed = false;
      let currentFrame: {t: number; q: number} | undefined;
      let drawnPointer: PointerStyle | undefined;
      let queuedFrame: number | undefined;
      const redraw = () => {
        if (!currentFrame || disposed || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        const { t, q } = currentFrame;
        const pointer = readPointer();
        const ctx = scene.frameAt(t, q, 'export', pointer);
        const picture = webcam?.at(t, !video.paused && !video.seeking, video.playbackRate) ?? null;
        compositor.render(video, ctx, picture);
        drawnPointer = compositor.contextLost ? undefined : pointer;
        target.dataset['sourceTime'] = String(t);
        target.dataset['webcamReady'] = String(Boolean(picture));
      };
      redrawEditor.current = () => {
        if (queuedFrame !== undefined) return;
        queuedFrame = requestAnimationFrame(() => {
          queuedFrame = undefined;
          // A decoder callback that already drew this value satisfies the live edit.
          if (drawnPointer === undefined || !deepEqual(readPointer(),drawnPointer)) redraw();
        });
      };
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
        timing: createScreenTiming(source.screenTiming), initialOutput, sourceFps: source.fps,
        draw: (t, q) => {
          currentFrame = { t, q }; redraw();
        },
        onTime: clock.set, onPlayback: setPlaying, onError: setError, onQuality: setQuality,
      });
      transport.current = playback;
      dispose = () => {
        disposed = true;
        if (queuedFrame !== undefined) cancelAnimationFrame(queuedFrame);
        redrawEditor.current = undefined;
        imageBitmap?.close();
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
  }, [scene, source, mix, projectId, imageRef, sound, clock, readPointer]);

  function chooseBackground(): void {
    void window.api.invoke('project:chooseBackground', projectId).then((result) => {
      if (!result.ok) { if (result.reason !== 'cancelled') setImageNotice(result.message); return; }
      const current = latestProject.current;
      onEdit({ ...current, style: { ...current.style, background: { type: 'image', path: result.ref, blur: 0 } } });
    }, () => setImageNotice('无法打开本地图片选择窗口。'));
  }

  const toggle = () => playing ? transport.current?.pause() : transport.current?.play();
  const fullscreen = async () => {
    const request = ++fullRequest.current;
    if (fullView === 'window') { setFullView(undefined); return; }
    if (document.fullscreenElement) { await document.exitFullscreen().catch(() => undefined); return; }
    const element=surface.current;
    if (!element) return;
    // Non-interactive display servers can leave the native promise unresolved.
    const fallback = () => {
      if (request===fullRequest.current && element.isConnected && !document.fullscreenElement) setFullView('window');
    };
    if (!document.fullscreenEnabled || !element.requestFullscreen) { fallback(); return; }
    const deadline = window.setTimeout(fallback,500);
    try { await element.requestFullscreen(); fallback(); }
    catch { fallback(); }
    finally { window.clearTimeout(deadline); }
  };
  const disabled = total === 0 || error.length > 0;

  const activeShot = project.zoomSegments.find((shot) => shot.id === focus);
  const picked = project.annotations.find((a) => a.id === annotationPick);
  const norm = (v: number) => Math.min(1, Math.max(0, v));
  function coordinates(event: PointerEvent<HTMLCanvasElement>) {
    if (!activeShot && !picked && !cameraPick) return;
    const ctx = scene.frameAt(scene.time.toSource(clock.get()), quality, 'export');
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
    <div className="project-preview__workspace" data-panel={panel} style={{ '--studio-inspector': `${panelWidth}px` } as CSSProperties}
      onKeyDown={(event) => {
        const target = event.target;
        const text = (target instanceof HTMLInputElement && target.type !== 'range') || target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);
        if (!event.defaultPrevented && !text && (event.ctrlKey || event.metaKey) && ['z','y'].includes(event.key.toLowerCase())) {
          event.preventDefault();
          if (event.shiftKey || event.key.toLowerCase() === 'y') onRedo(); else onUndo();
          return;
        }
        if (event.key === 'Escape') {
          if (fullView === 'window') { setFullView(undefined); return; }
          if (utility) { onUtility(undefined); return; }
          setCameraPick(false); setAnnotationPick(null); setFocus(null); setFocusDraft(undefined);
        }
        if (event.code === 'Space' && event.target === surface.current && !disabled) {
          event.preventDefault();
          toggle();
        }
      }}>
    <StudioRail tool={tool} panel={panel} onPick={(next) => {
      setPanel(next !== tool || !panel);
      setTool(next);
    }} />
    <div className="project-preview__workbench" data-window-fill={fullView === 'window'} ref={surface} tabIndex={0} aria-label="播放预览">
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
        {activeShot && <FocusGuide shot={activeShot} focusDraft={focusDraft} clock={clock} scene={scene} quality={quality} />}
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
        <div className="project-preview__play-group">
          <button type="button" className="project-preview__play" disabled={disabled} onClick={toggle} title={playing ? '暂停' : '播放'}>
            <StudioGlyph name={playing ? 'pause' : 'play'} /><span className="project-preview__sr">{playing ? '暂停' : '播放'}</span>
          </button>
          <PlaybackTime clock={clock} total={total} />
        </div>
        <SeekControls clock={clock} total={total} disabled={disabled} seek={(t) => transport.current?.seek(t)} />
        <span className="project-preview__tier" aria-label="合成短边">{quality}px</span>
        <button type="button" className="project-preview__full" onClick={() => void fullscreen()}
          title={fullView ? '退出全屏' : '全屏'}><StudioGlyph name="full" /><span className="project-preview__sr">{fullView ? '退出全屏' : '全屏'}</span></button>
      </div>
    </div>
    <TimelineEditor project={project} time={scene.time} fps={source.fps ?? 30} clock={clock} events={source.events}
      systemWaveform={source.systemWaveform} micWaveform={source.micWaveform}
      inspector={inspector} tool={tool} film={source.screen} playing={playing} lensCurve={lensCurve} selectedFocus={focus} onFocus={(id) => { setFocusDraft(undefined); setFocus(id); if (id) canvas.current?.focus({preventScroll:true}); }} onSeek={(t) => transport.current?.seek(t)}
      onBackground={chooseBackground} onPlay={toggle} onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />
    <aside className="project-preview__inspector" id="studio-inspector" aria-label="属性" hidden={!panel}>
      <InspectorGrip size={panelWidth} onSize={setPanelWidth} />
      <header className="project-preview__inspector-heading">
        <strong>{tool === 'pointer' ? '指针工作室' : toolTitle(tool)}</strong><button type="button" aria-label="收起属性" onClick={() => setPanel(false)}>收起</button>
      </header>
      <div className="studio-inspector__body">
        <section className="project-preview__live-edit" aria-label="实时指针" hidden={tool !== 'pointer'}>
          <CursorStudio style={project.style} disabled={locked} editorRef={sliderRef}
            onPreview={previewPointer} onCommit={onPointerStyle} />
        </section>
        <div ref={setInspector} />
        <div hidden={tool !== 'overlay'}>
      <OverlayControls project={project} time={scene.time} clock={clock} hasCamera={Boolean(source.webcam)}
      hasKeys={Boolean(source.keys)} onEdit={onEdit} onPick={(id) => { setCameraPick(false); setFocus(null); setAnnotationPick(id); surface.current?.focus(); }}
      onCameraPick={() => { setFocus(null); setAnnotationPick(null); setCameraPick(true); surface.current?.focus(); }}
      onSeek={(t) => transport.current?.seek(t)} />
        </div>
      </div>
    </aside>
    <div className="studio-utilities">
      <div id="studio-export" className="studio-utility" data-active={utility === 'export'}>
        <ExportPanel duration={total} runExport={runExport} expanded={utility === 'export'} />
      </div>
      <div id="studio-presets" className="studio-utility" data-active={utility === 'presets'}>
        <PresetPanel project={project} onEdit={onEdit} expanded={utility === 'presets'} />
      </div>
    </div>
    </div>
  );
}

function SeekControls({ clock, total, disabled, seek }: { clock: EditorClock; total: number;
  disabled: boolean; seek: (time: number) => void }) {
  const time = Math.min(useEditorTime(clock), total);
  return <label className="project-preview__seek">
      <span className="project-preview__sr">播放位置</span>
      <input type="range" min={0} max={total} step="any" value={time} disabled={disabled}
        aria-valuetext={stamp(time)} onChange={(event) => seek(event.currentTarget.valueAsNumber)} />
    </label>;
}

function PlaybackTime({ clock,total }: { clock:EditorClock;total:number }) {
  const time=Math.min(useEditorTime(clock),total);
  return <output className="project-preview__time"><strong>{stamp(time)}</strong><span> / {stamp(total)}</span></output>;
}

function FocusGuide({ shot, focusDraft, clock, scene, quality }: { shot: ZoomSegment; focusDraft?: { x: number; y: number };
  clock: EditorClock; scene: ProjectScene; quality: number }) {
  const time = useEditorTime(clock);
  const ctx = scene.frameAt(scene.time.toSource(time), quality, 'export');
  const view = clampViewport({ cx: focusDraft?.x ?? shot.focus?.x ?? .5, cy: focusDraft?.y ?? shot.focus?.y ?? .5,
    scale: shot.scale }, ctx.layout, ctx.style.zoomMode);
  const rect = visibleSourceRect(view, ctx.layout, ctx.style.zoomMode);
  const a = sourceToCanvas(rect, ctx.viewport, ctx.layout, ctx.style.zoomMode);
  const b = sourceToCanvas({ x: rect.x + rect.w, y: rect.y + rect.h }, ctx.viewport, ctx.layout, ctx.style.zoomMode);
  return <svg className="project-preview__focus" viewBox={`0 0 ${ctx.layout.canvas.width} ${ctx.layout.canvas.height}`} aria-hidden="true">
    <rect x={a.x} y={a.y} width={b.x - a.x} height={b.y - a.y}
      fill="none" stroke="var(--focus)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
  </svg>;
}
