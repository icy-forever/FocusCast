import { useEffect, useState } from 'react';
import type { PrivacySettingsKind } from '../shared/avCapture';
import type { CaptureCapabilities } from '../shared/capture';
import type { ProjectOpenSuccess } from '../shared/project';
import { ProjectPreview } from './project/ProjectPreview';
import { OpenProjectEntry } from './project/OpenProjectEntry';
import { RecentProjects } from './project/RecentProjects';
import { SourcePicker, type SourceSelection } from './record/SourcePicker';
import { RecordingControls } from './record/RecordingControls';
import './App.css';

type VersionState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly version: string }
  | { readonly status: 'error' };

/** Reads the app version over the typed `app:getVersion` IPC channel. */
function useAppVersion(): VersionState {
  const [state, setState] = useState<VersionState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    window.api.invoke('app:getVersion').then(
      (version) => {
        if (active) setState({ status: 'ready', version });
      },
      (error: unknown) => {
        console.error('Failed to read the app version', error);
        if (active) setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return state;
}

function versionLabel(state: VersionState): string {
  switch (state.status) {
    case 'loading':
      return '正在连接…';
    case 'ready':
      return `v${state.version}`;
    case 'error':
      return '无法读取版本信息';
  }
}

type CapabilitiesState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly capabilities: CaptureCapabilities }
  | { readonly status: 'error' };

/** Reads the cached startup self-check over `capture:getCapabilities`. */
function useCaptureCapabilities(): CapabilitiesState {
  const [state, setState] = useState<CapabilitiesState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    window.api.invoke('capture:getCapabilities').then(
      (capabilities) => {
        if (active) setState({ status: 'ready', capabilities });
      },
      (error: unknown) => {
        console.error('Failed to read capture capabilities', error);
        if (active) setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return state;
}

/** "9.1-essentials_build-www.gyan.dev" → "9.1"; other formats are shown unchanged. */
function shortFfmpegVersion(version: string): string {
  return /^n?(\d+(?:\.\d+)*)/.exec(version)?.[1] ?? version;
}

const mark = (available: boolean): string => (available ? '✓' : '✕');

function capabilitiesView(state: CapabilitiesState): {
  readonly tone: 'pending' | 'ok' | 'warn';
  readonly label: string;
  readonly detail?: string;
} {
  if (state.status === 'loading') return { tone: 'pending', label: '正在检查采集组件…' };
  if (state.status === 'error') return { tone: 'warn', label: '无法读取采集组件状态' };

  const caps = state.capabilities;
  const hook = `输入钩子 ${mark(caps.uiohook)}`;
  const detail = [caps.ffmpegPath, caps.error, caps.uiohookError].filter(Boolean).join('\n');
  if (caps.error) return { tone: 'warn', label: `${caps.error} · ${hook}`, detail };

  const label = [
    `FFmpeg ${shortFfmpegVersion(caps.ffmpegVersion)}`,
    `gfxcapture ${mark(caps.gfxcapture)}`,
    `ddagrab ${mark(caps.ddagrab)}`,
    hook,
  ].join(' · ');
  const complete = caps.gfxcapture && caps.ddagrab && caps.uiohook;
  return { tone: complete ? 'ok' : 'warn', label, detail };
}

/** Viewfinder brackets settling onto a focus point: the auto-zoom idea in one glyph. */
function FocusMark() {
  return (
    <svg className="home__mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <g className="home__mark-frame">
        <path d="M6 16V9a3 3 0 0 1 3-3h7" />
        <path d="M32 6h7a3 3 0 0 1 3 3v7" />
        <path d="M42 32v7a3 3 0 0 1-3 3h-7" />
        <path d="M16 42H9a3 3 0 0 1-3-3v-7" />
      </g>
      <circle className="home__mark-halo" cx="24" cy="24" r="9" />
      <circle className="home__mark-dot" cx="24" cy="24" r="4" />
    </svg>
  );
}

export function App() {
  const [opened, setOpened] = useState<ProjectOpenSuccess | null>(null);
  const [selected, setSelected] = useState<SourceSelection | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordNotices, setRecordNotices] = useState<readonly string[]>([]);
  const [privacy, setPrivacy] = useState<readonly PrivacySettingsKind[]>([]);
  const version = useAppVersion();
  const capture = useCaptureCapabilities();
  const capabilities = capabilitiesView(capture);
  const captureReady = capture.status === 'ready' && (capture.capabilities.gfxcapture || capture.capabilities.ddagrab);
  if (opened) return <ProjectPreview key={opened.projectId} opened={opened} notices={recordNotices} privacy={privacy} onHome={() => {
    setRecordNotices([]); setPrivacy([]);
    setOpened(null);
  }} />;

  return (
    <main className="home">
      <div className="home__backdrop" aria-hidden="true" />

      <section className="home__hero" aria-labelledby="home-title">
        <FocusMark />
        <h1 id="home-title" className="home__title">
          FocusCast
        </h1>
        <p className="home__tagline">正常录屏，自动生成镜头缩放、光标美化和画面包装。</p>
      </section>

      <SourcePicker onSelectionChange={setSelected} />
      <RecordingControls selection={selected} captureReady={captureReady} onBusy={setRecording}
        onFinished={(project, notices, devices) => { setRecording(false); setRecordNotices(notices); setPrivacy(devices); setOpened(project); }} />

      {!recording && <RecentProjects onOpened={(project, notice) => { setRecordNotices(notice ? [notice] : []); setOpened(project); }} />}
      <footer className="home__footer">
        <div className="home__status" data-state={version.status} role="status">
          <span className="home__status-dot" aria-hidden="true" />
          <span className="tnum">{versionLabel(version)}</span>
        </div>
        <p
          className="home__caps"
          data-tone={capabilities.tone}
          title={capabilities.detail}
          role="status"
        >
          <span className="home__caps-dot" aria-hidden="true" />
          <span>{capabilities.label}</span>
        </p>
        {!recording && <OpenProjectEntry onOpened={setOpened} />}
      </footer>
    </main>
  );
}
