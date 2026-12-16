import { useEffect, useMemo, useRef, useState } from 'react';
import type { PrivacySettingsKind } from '../../shared/avCapture';
import type { ProjectOpenSuccess } from '../../shared/project';
import type { RecordingCommand, RecordingRequest, RecordingShortcuts, RecordingStatus } from '../../shared/recording';
import type { SourceSelection } from './SourcePicker';
import { AvSettingsPreview } from './AvSettingsPreview';
import './RecordingControls.css';

const initial: RecordingStatus = { phase: 'idle', duration: 0, warnings: [], remaining: 0 };
const idle = (status: RecordingStatus) => ['idle', 'saved', 'error'].includes(status.phase);

function useRecordingStatus() {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState('');
  const serial = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    let active = true;
    const tick = () => {
      if (pending.current) return;
      pending.current = true;
      const before = serial.current;
      window.api.invoke('recording:state').then((current) => {
        if (active && before === serial.current) setStatus(current);
      }, () => undefined).finally(() => { pending.current = false; });
    };
    tick();
    const timer = window.setInterval(tick, 160);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const dispatch = async (action: Promise<RecordingStatus>) => {
    const current = ++serial.current;
    setError('');
    try {
      const next = await action;
      if (serial.current === current) setStatus(next);
    } catch {
      if (serial.current === current) setError('录制控制没有响应，请稍后重试。');
    }
  };
  return { status, error, dispatch, command: (command: RecordingCommand) => dispatch(window.api.invoke('recording:command', command)) };
}

function clock(time: number): string {
  const seconds = Math.max(0, Math.floor(time));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function Controls({ status, command }: { readonly status: RecordingStatus; readonly command: (a: RecordingCommand) => Promise<void> }) {
  const [confirm, setConfirm] = useState<'discard' | 'restart' | null>(null);
  const { phase } = status;
  useEffect(() => { if (phase !== 'paused' && phase !== 'recording') setConfirm(null); }, [phase]);

  if (phase === 'countdown' || phase === 'preparing') return (
    <div className="recording-controls__bar" role="status">
      <strong>{phase === 'countdown' && status.remaining > 0 ? `${status.remaining} 秒后开始` : '正在准备录制…'}</strong>
      <button type="button" onClick={() => void command('cancel')}>取消</button>
    </div>
  );
  if (phase === 'stopping') return <p role="status">正在写入录制文件…</p>;
  if (phase !== 'recording' && phase !== 'paused') return null;
  if (confirm) return (
    <div className="recording-controls__bar" role="group" aria-label="确认放弃本次录制">
      <strong>{confirm === 'restart' ? '放弃这段并重新开始？' : '放弃这段录制？'}</strong>
      <button type="button" onClick={() => { void command(confirm); setConfirm(null); }}>确认</button>
      <button type="button" onClick={() => setConfirm(null)}>返回</button>
    </div>
  );
  return (
    <div className="recording-controls__bar">
      <output aria-label="录制时长" className="recording-controls__clock">{clock(status.duration)}</output>
      <button type="button" onClick={() => void command(phase === 'recording' ? 'pause' : 'resume')}>{phase === 'recording' ? '暂停' : '继续'}</button>
      <button type="button" className="recording-controls__primary" onClick={() => void command('stop')}>停止并保存</button>
      <button type="button" onClick={() => setConfirm('restart')}>重录</button>
      <button type="button" onClick={() => setConfirm('discard')}>放弃</button>
    </div>
  );
}

/** A separate, capture-excluded window polls only the same small controller state. */
export function RecordingControlsOverlay() {
  const { status, command, error } = useRecordingStatus();
  return <main className="recording-controls recording-controls--overlay"><Controls status={status} command={command} />
    {error && <p role="alert">{error}</p>}
  </main>;
}

export function PrivacyLinks({ devices }: { readonly devices: readonly PrivacySettingsKind[] }) {
  const [error, setError] = useState('');
  if (!devices.length) return null;
  return <div role="status" aria-label="录制设备权限">
    <span>系统没有允许使用部分设备。屏幕录像不受影响。</span>
    {devices.map((kind) => <button type="button" key={kind} onClick={() => {
      void window.api.invoke('av:openPrivacySettings', kind).catch(() => setError('无法打开系统设置。可从 Windows 设置搜索“隐私”。'));
    }}>打开{kind === 'microphone' ? '麦克风' : '摄像头'}隐私设置</button>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

interface Props {
  readonly selection: SourceSelection | null;
  readonly captureReady: boolean;
  readonly onFinished: (project: ProjectOpenSuccess, warnings: readonly string[], devices: readonly PrivacySettingsKind[]) => void;
  readonly onBusy: (busy: boolean) => void;
}

export function RecordingControls({ selection, captureReady, onFinished, onBusy }: Props) {
  const { status, command, dispatch, error } = useRecordingStatus();
  const [fps, setFps] = useState<30 | 60>(60);
  const [countdown, setCountdown] = useState<0 | 3 | 5 | 10>(3);
  const [keyboard, setKeyboard] = useState(false);
  const [systemAudio, setSystemAudio] = useState(false);
  const [mic, setMic] = useState(false);
  const [webcam, setWebcam] = useState(false);
  const [micId, setMicId] = useState('');
  const [camId, setCamId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [hotkeys, setHotkeys] = useState<RecordingShortcuts>({ record: 'Ctrl+Shift+R', pause: 'Ctrl+Shift+P' });
  const [hotkeyNotice, setHotkeyNotice] = useState('');
  const refreshDevices = () => {
    void navigator.mediaDevices?.enumerateDevices().then(setDevices, () => undefined);
  };
  const delivered = useRef<string | undefined>(undefined);
  const busy = !idle(status);
  useEffect(() => { onBusy(busy); }, [onBusy, busy]);
  useEffect(() => {
    const save = status.project;
    if (status.phase !== 'saved' || !save || save.projectId === delivered.current) return;
    delivered.current = save.projectId;
    void command('clear');
    onFinished(save, status.warnings, status.permissions ?? []);
  }, [status, onFinished, command]);

  const request = useMemo((): RecordingRequest | null => {
    if (!selection || !captureReady) return null;
    const source: RecordingRequest['source'] = selection.kind === 'region'
      ? { kind: 'region', rect: selection.rect }
      : { kind: selection.kind, id: selection.source.id };
    return { source, fps, countdown, keyboard,
      av: { systemAudio, mic: { enabled: mic, deviceId: micId || null }, webcam: { enabled: webcam, deviceId: camId || null } } };
  }, [selection, captureReady, fps, countdown, keyboard, systemAudio, mic, micId, webcam, camId]);

  useEffect(() => {
    void window.api.invoke('recording:arm', request).catch(() => undefined);
    return () => { void window.api.invoke('recording:arm', null).catch(() => undefined); };
  }, [request]);

  const loadKeys = (value?: RecordingShortcuts) => {
    const promise = value ? window.api.invoke('recording:shortcuts', value) : window.api.invoke('recording:shortcuts');
    void promise.then((result) => {
      setHotkeys(result.shortcuts);
      setHotkeyNotice(result.notice ?? (result.active ? '快捷键已启用。' : '快捷键未启用；仅支持 Windows，或当前按键已被占用。'));
    }, () => setHotkeyNotice('无法保存快捷键。'));
  };
  const start = (): void => {
    if (!request || busy) return;
    void dispatch(window.api.invoke('recording:start', request));
  };

  return (
    <section className="recording-controls" aria-label="录制控制">
      {!busy && <div className="recording-controls__settings">
        <label>帧率 <select value={fps} onChange={(e) => setFps(e.currentTarget.value === '30' ? 30 : 60)}>
          <option value={60}>60 fps</option><option value={30}>30 fps</option>
        </select></label>
        <label>倒计时 <select value={countdown} onChange={(e) => setCountdown(Number(e.currentTarget.value) as typeof countdown)}>
          <option value={0}>不开启</option><option value={3}>3 秒</option><option value={5}>5 秒</option><option value={10}>10 秒</option>
        </select></label>
        <label><input type="checkbox" checked={keyboard} onChange={(e) => setKeyboard(e.currentTarget.checked)} />记录按键（默认关闭）</label>
        <button type="button" className="recording-controls__primary" onClick={start} disabled={!selection || !captureReady}>开始录制</button>
      </div>}
      {!busy && <details className="recording-controls__devices" onToggle={(e) => { if (e.currentTarget.open) refreshDevices(); }}>
        <summary>音频和摄像头（默认关闭）</summary>
        <div className="recording-controls__settings">
          <label><input type="checkbox" checked={systemAudio} onChange={(e) => setSystemAudio(e.currentTarget.checked)} />系统声音</label>
          <label><input type="checkbox" checked={mic} onChange={(e) => setMic(e.currentTarget.checked)} />麦克风</label>
          {mic && <label>设备 <select aria-label="麦克风设备" value={micId} onChange={(e) => setMicId(e.currentTarget.value)}>
            <option value="">系统默认</option>{devices.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
              .map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `麦克风 ${i + 1}`}</option>)}
          </select></label>}
          <label><input type="checkbox" checked={webcam} onChange={(e) => setWebcam(e.currentTarget.checked)} />摄像头</label>
          {webcam && <label>设备 <select aria-label="摄像头设备" value={camId} onChange={(e) => setCamId(e.currentTarget.value)}>
            <option value="">系统默认</option>{devices.filter((d) => d.kind === 'videoinput' && d.deviceId)
              .map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `摄像头 ${i + 1}`}</option>)}
          </select></label>}
        </div>
        <AvSettingsPreview mic={mic} camera={webcam} micId={micId} cameraId={camId} />
      </details>}
      {!busy && <details onToggle={(e) => { if (e.currentTarget.open) loadKeys(); }}>
        <summary>全局快捷键</summary>
        <div className="recording-controls__settings">
          <label>开始/停止 <input type="text" value={hotkeys.record} onChange={(e) => setHotkeys({ ...hotkeys, record: e.currentTarget.value })} /></label>
          <label>暂停/继续 <input type="text" value={hotkeys.pause} onChange={(e) => setHotkeys({ ...hotkeys, pause: e.currentTarget.value })} /></label>
          <button type="button" onClick={() => loadKeys(hotkeys)}>应用</button>
        </div>
        {hotkeyNotice && <p role="status">{hotkeyNotice}</p>}
      </details>}
      <Controls status={status} command={command} />
      <PrivacyLinks devices={status.permissions ?? []} />
      {status.warnings.map((warning, i) => <p key={i} role="status">{warning}</p>)}
      {(status.problem || error) && <p role="alert">{status.problem ?? error}</p>}
      {!captureReady && <p>采集组件未就绪；已有工程仍可打开预览。</p>}
    </section>
  );
}
