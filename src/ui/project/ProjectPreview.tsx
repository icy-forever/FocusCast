import { useEffect, useRef, useState } from 'react';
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
  | { readonly type: 'ready'; readonly source: ProjectPreviewSource; readonly scene: ProjectScene }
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

  useEffect(() => {
    let active = true;
    window.api.invoke('project:preview', opened.projectId).then((result) => {
      if (!active) return;
      if (!result.ok) setLoad({ type: 'error', message: result.message });
      else {
        const { source } = result;
        setLoad({ type: 'ready', source, scene: buildProjectScene(opened.project, source.events) });
      }
    }).catch(() => {
      if (active) setLoad({ type: 'error', message: '无法准备工程预览。' });
    });
    return () => { active = false; };
  }, [opened]);

  const close = async () => {
    setClosing(true);
    setCloseError('');
    try {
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
      {closeError && <p role="alert" className="project-preview__notice">{closeError}</p>}
      {notices?.map((notice, i) => <p key={i} role="status" className="project-preview__notice">{notice}</p>)}
      {load.type === 'loading' && <p role="status" className="project-preview__notice">正在准备视频和镜头轨迹…</p>}
      {load.type === 'error' && <p role="alert" className="project-preview__notice">{load.message}</p>}
      {load.type === 'ready' && <PreviewSurface opened={opened} source={load.source} scene={load.scene} />}
    </main>
  );
}

interface SurfaceProps {
  readonly opened: ProjectOpenSuccess;
  readonly source: ProjectPreviewSource;
  readonly scene: ProjectScene;
}

function PreviewSurface({ opened, source, scene }: SurfaceProps) {
  const screen = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const transport = useRef<PreviewTransport | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [quality, setQuality] = useState(1080);
  const [error, setError] = useState('');
  const total = scene.time.totalOutput();
  const mix = opened.project.audio;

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
      opened.project.style.clickEffect.sound, scene.pointer.clickedBetween);
      const playback = createPreviewTransport({
        video, audio: mixEngine.tracks, sound: mixEngine.scheduler, time: scene.time,
        timing: createScreenTiming(source.screenTiming),
        draw: (t, q) => compositor.render(video, scene.frameAt(t, q, 'export')),
        onTime: setTime, onPlayback: setPlaying, onError: setError, onQuality: setQuality,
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
  }, [scene, source, mix, opened.project.style.clickEffect.sound]);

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

  return (
    <div className="project-preview__workbench" ref={surface}
      onKeyDown={(event) => {
        if (event.code === 'Space' && event.target === event.currentTarget && !disabled) {
          event.preventDefault();
          toggle();
        }
      }}
      tabIndex={0} aria-label="播放预览">
      <div className="project-preview__stage">
        <canvas ref={canvas} aria-label="合成预览画面" />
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
  );
}
