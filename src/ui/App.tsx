import { useEffect, useState } from 'react';
import { BRAND } from '../shared/brand';
import { BrandLockup } from './BrandLockup';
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
      <header className="bench-bar">
        <BrandLockup />
        <span className="bench-context">{BRAND.studioLabel}</span>
        <div className="bench-actions">
          <div className="home__status" data-state={version.status} role="status">
            <span className="home__status-dot" aria-hidden="true" />
            <span className="tnum">{versionLabel(version)}</span>
          </div>
          {!recording && <OpenProjectEntry onOpened={setOpened} />}
        </div>
      </header>

      <div className="home__body">
        <section className="home__intro" aria-labelledby="home-title">
          <div>
            <h1 id="home-title">新建录制</h1>
            <p>先选录制来源，再设定声音和画面。</p>
          </div>
          <span className="bench-label" data-live={recording}>{recording ? '录制进行中' : '本地录制'}</span>
        </section>
        <div className="home__desk">
          <section className="home__module home__source" aria-labelledby="desk-source">
            <div className="home__module-label"><span className="bench-label">01</span><h2 id="desk-source">画面来源</h2></div>
            <SourcePicker onSelectionChange={setSelected} />
          </section>
          <section className="home__module home__settings" aria-labelledby="desk-record">
            <div className="home__module-label"><span className="bench-label">02</span><h2 id="desk-record">录制设置</h2></div>
            <RecordingControls selection={selected} captureReady={captureReady} onBusy={setRecording}
              onFinished={(project, notices, devices) => { setRecording(false); setRecordNotices(notices); setPrivacy(devices); setOpened(project); }} />
          </section>
        </div>

        {!recording && <RecentProjects onOpened={(project, notice) => { setRecordNotices(notice ? [notice] : []); setOpened(project); }} />}
        <footer className="home__footer">
          <p className="home__caps" data-tone={capabilities.tone} title={capabilities.detail} role="status">
            <span className="home__caps-dot" aria-hidden="true" /><span>{capabilities.label}</span>
          </p>
          <p>素材只保存在本机</p>
        </footer>
      </div>
    </main>
  );
}
