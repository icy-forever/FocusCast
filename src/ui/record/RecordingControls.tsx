import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import type { PrivacySettingsKind } from '../../shared/avCapture';
import type { ProjectOpenSuccess } from '../../shared/project';
import { DEFAULT_RECORDING_SHORTCUTS, type RecordingCommand, type RecordingRequest, type RecordingShortcuts, type RecordingStatus } from '../../shared/recording';
import { AvSettingsPreview } from './AvSettingsPreview';
import { RecorderPopover } from './RecorderPopover';
import { SourcePicker, type SourceSelection, type SourceTab } from './SourcePicker';
import { useDockPosition } from './useDockPosition';
import './RecordingControls.css';

const initial: RecordingStatus = { phase: 'idle', duration: 0, warnings: [], remaining: 0 };
const idle = (status: RecordingStatus) => ['idle', 'saved', 'error'].includes(status.phase);

function useRecordingStatus() {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(() => {
    let active = true;
    let pending = false;
    const tick = () => {
      if (pending) return;
      pending = true;
      const before = serial.current;
      void window.api.invoke('recording:state').then((current) => {
        if (active && before === serial.current) setStatus(current);
      }, () => undefined).finally(() => { pending = false; });
    };
    tick();
    const timer = window.setInterval(tick, 160);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const dispatch = useCallback(async (action: Promise<RecordingStatus>) => {
    const current = ++serial.current;
    setError('');
    try {
      const next = await action;
      if (serial.current === current) setStatus(next);
    } catch {
      if (serial.current === current) setError('录制控制没有响应，请稍后重试。');
    }
  }, []);
  const command = useCallback((a: RecordingCommand) => dispatch(window.api.invoke('recording:command', a)), [dispatch]);
  return { status, error, dispatch, command };
}

type IconName = 'monitor' | 'window' | 'region' | 'mic' | 'sound' | 'camera' | 'keyboard' | 'flag' | 'restart' | 'stop' | 'pause' | 'resume' | 'chevron';
const glyphs: Record<IconName, ReactNode> = {
  monitor: <><rect x="2" y="3" width="12" height="8" rx="1" /><path d="M5 14h6m-3-3v3" /></>,
  window: <><rect x="2" y="3" width="12" height="10" rx="1" /><path d="M2 6h12" /></>,
  region: <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4" />,
  mic: <><rect x="6" y="2" width="4" height="8" rx="2" /><path d="M4 8a4 4 0 0 0 8 0m-4 4v2m-2 0h4" /></>,
  sound: <path d="M7 3 3 6H1.5v4H3l4 3V3zm3 3a3 3 0 0 1 0 4m2-6a6 6 0 0 1 0 8" />,
  camera: <><rect x="2" y="4" width="8" height="8" rx="1" /><path d="m10 7 4-2.5v7L10 9" /></>,
  keyboard: <><rect x="1.5" y="3.5" width="13" height="9" rx="1" /><path d="M4 6h.5m2 0H7m2 0h.5m2 0h.5M4 9h.5m2 0h5.5" /></>,
  flag: <path d="M3 14V2h9L10 5l2 3H3" />,
  restart: <path d="M2 3v4h4M2.4 7A5.5 5.5 0 1 1 4 12.3" />,
  stop: <rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor" stroke="none" />,
  pause: <path d="M6 3v10m4-10v10" strokeWidth="2.5" />,
  resume: <path d="m5 3 8 5-8 5z" fill="currentColor" stroke="none" />,
  chevron: <path d="m5 6.5 3 3 3-3" />,
};
function Icon({ name }: { readonly name: IconName }) {
  return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">{glyphs[name]}</svg>;
}

function clock(time: number): string {
  const centis = Math.floor(Math.max(0, time) * 100);
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(Math.floor(centis / 6000)) + ':' + pad(Math.floor(centis / 100) % 60) + '.' + pad(centis % 100);
}

function Controls({ status, command, overlay = false }: {
  readonly status: RecordingStatus; readonly command: (a: RecordingCommand) => Promise<void>; readonly overlay?: boolean;
}) {
  const [confirm, setConfirm] = useState<'discard' | 'restart' | null>(null);
  const { phase } = status;
  useEffect(() => { if (phase !== 'paused' && phase !== 'recording') setConfirm(null); }, [phase]);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const undoConfirm = () => {
    setConfirm(null);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  };
  if (phase === 'countdown' || phase === 'preparing') return (
    <div className="rec-live" role="group" aria-label="等待录制">
      <span className="rec-live__clock"><span className="rec-signal" aria-hidden="true" />
        <strong role="status">{phase === 'countdown' && status.remaining > 0 ? status.remaining + ' 秒后开始' : '正在准备录制…'}</strong>
      </span>
      <button type="button" onClick={() => void command('cancel')}>取消</button>
    </div>
  );
  if (phase === 'stopping') return <div className="rec-live" role="status">正在写入录制文件…</div>;
  if (phase !== 'recording' && phase !== 'paused') return null;
  if (confirm) return (
    <div className="rec-live" role="group" aria-label="确认放弃本次录制" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.preventDefault(); undoConfirm(); }
    }}>
      <strong>{confirm === 'restart' ? '放弃这段并重新开始？' : '放弃这段录制？'}</strong>
      <button type="button" onClick={undoConfirm}>返回</button>
      <button type="button" data-danger="true" onClick={() => { void command(confirm); setConfirm(null); }}>确认</button>
    </div>
  );
  const paused = phase === 'paused';
  return (
    <div className="rec-live" data-paused={paused} role="group" aria-label="录制中控制台">
      <div className="rec-live__clock" title={overlay ? '拖动握柄、时钟或留白可移动浮窗' : undefined}>
        {overlay && <i className="rec-live__grip" aria-hidden="true" />}
        {paused ? <Icon name="pause" /> : <span className="rec-signal" aria-hidden="true" />}
        <strong role="status" className="rec-live__state">{paused ? '已暂停' : '录制中'}</strong>
        <output aria-label="录制时长" className="rec-time" aria-live="off">{clock(status.duration)}</output>
      </div>
      <button type="button" onClick={() => void command(paused ? 'resume' : 'pause')}><Icon name={paused ? 'resume' : 'pause'} />{paused ? '继续' : '暂停'}</button>
      <button type="button" aria-label="添加人工标记" disabled={paused} onClick={() => void command('mark')}
        title={paused ? '暂停时不能新增标记' : '在剪辑时间轴留下旗标'}><Icon name="flag" />标记
        <output aria-label="人工标记数量" aria-live="polite" className="rec-live__count">{String(status.markerCount ?? 0).padStart(2, '0')}</output>
      </button>
      <button type="button" ref={returnFocus} onClick={() => setConfirm('restart')}><Icon name="restart" />重录</button>
      <button type="button" onClick={() => setConfirm('discard')}>放弃</button>
      <button type="button" data-danger="true" onClick={() => void command('stop')}><Icon name="stop" />{overlay ? '停止' : '停止并保存'}</button>
    </div>
  );
}

/** Keep pointer capture on the non-button rail even when the window moves under the pointer. */
function useFloatingDrag() {
  const pointer = useRef<number | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const [moving, setMoving] = useState(false);
  const send = (phase: 'begin' | 'move' | 'end') => { void window.api.invoke('recording:overlayDrag',phase).catch(() => undefined); };
  const end = (id: number) => {
    if (pointer.current !== id) return;
    pointer.current = undefined;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setMoving(false);
    send('end');
  };
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    if (pointer.current !== undefined) send('end');
  }, []);
  return {
    'data-dragging': moving,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || pointer.current !== undefined || (event.target as Element).closest('button, a, input, select, [role=button]')) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current = event.pointerId;
      setMoving(true);
      send('begin');
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (pointer.current !== event.pointerId || frame.current !== undefined) return;
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) { end(event.pointerId); return; }
      frame.current = requestAnimationFrame(() => { frame.current = undefined; if (pointer.current !== undefined) send('move'); });
    },
    onPointerUp(event: PointerEvent<HTMLElement>) { end(event.pointerId); },
    onPointerCancel(event: PointerEvent<HTMLElement>) { end(event.pointerId); },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) { end(event.pointerId); },
  };
}

/** Separate native window; the real controller never assumes this window can be displayed. */
export function RecordingControlsOverlay() {
  const { status, command, error } = useRecordingStatus();
  const drag = useFloatingDrag();
  return <main className="recording-controls recording-controls--overlay" {...drag}>
    <Controls status={status} command={command} overlay />
    {error && <p role="alert" className="rec-overlay-error">{error}</p>}
  </main>;
}

export function PrivacyLinks({ devices }: { readonly devices: readonly PrivacySettingsKind[] }) {
  const [error, setError] = useState('');
  if (!devices.length) return null;
  return <div className="recording-controls__privacy" role="status" aria-label="录制设备权限">
    <span>系统没有允许使用部分设备。屏幕录像不受影响。</span>
    {devices.map((kind) => <button type="button" key={kind} onClick={() => {
      void window.api.invoke('av:openPrivacySettings', kind).catch(() => setError('无法打开系统设置。可从 Windows 设置搜索“隐私”。'));
    }}>打开{kind === 'microphone' ? '麦克风' : '摄像头'}隐私设置</button>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

type Menu = 'mic' | 'sound' | 'camera' | 'keyboard' | 'timing' | 'shortcuts';
const menus: Record<Menu, string> = { mic: '麦克风', sound: '系统声音', camera: '摄像头', keyboard: '键盘记录', timing: '倒计时', shortcuts: '全局快捷键' };
const sources: ReadonlyArray<{ kind: SourceTab; label: string }> = [
  { kind: 'monitor', label: '显示器' }, { kind: 'window', label: '窗口' }, { kind: 'region', label: '区域' },
];
interface DeviceChoice { readonly enabled: boolean; readonly id: string }
type DeviceList = { readonly status: 'loading' | 'error' } | { readonly status: 'ready'; readonly devices: readonly MediaDeviceInfo[] };
const off: DeviceChoice = { enabled: false, id: '' };

function Options({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <div role="radiogroup" aria-label={label} className="rec-popover__options">{children}</div>;
}

function Option({ name, detail, selected, disabled, onChoose }: {
  readonly name: string; readonly detail?: string; readonly selected: boolean; readonly disabled?: boolean; readonly onChoose: () => void;
}) {
  return <button type="button" role="radio" aria-checked={selected} title={name} aria-label={name}
    disabled={disabled} onClick={onChoose} className="rec-option">
    <span><strong>{name}</strong>{detail && <small>{detail}</small>}</span>
    {selected && <span className="rec-option__check" aria-hidden="true">✓</span>}
  </button>;
}

function AvOptions({ kind, list, selection, change, refresh }: {
  readonly kind: 'mic' | 'camera'; readonly list: DeviceList; readonly selection: DeviceChoice;
  readonly change: (value: DeviceChoice) => void; readonly refresh: () => void;
}) {
  const expected = kind === 'mic' ? 'audioinput' : 'videoinput';
  const all = list.status === 'ready' ? list.devices.filter(({ kind }) => kind === expected) : [];
  const choices = all.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const missing = list.status === 'ready' && selection.enabled &&
    (selection.id ? !choices.some((v) => v.deviceId === selection.id) : all.length === 0);
  return <>
    <Options label={menus[kind] + '录制选项'}>
      <Option name="不录制" detail="此轨道关闭" selected={!selection.enabled} onChoose={() => change(off)} />
      <Option name="系统默认" detail="启用此轨道" selected={selection.enabled && !selection.id && !missing}
        disabled={list.status !== 'ready' || all.length === 0} onChoose={() => change({ enabled: true, id: '' })} />
      {choices.map((d, i) => <Option key={d.deviceId} name={d.label || menus[kind] + ' ' + (i + 1)}
        selected={selection.enabled && selection.id === d.deviceId} onChoose={() => change({ enabled: true, id: d.deviceId })} />)}
    </Options>
    {list.status === 'loading' && <p role="status">正在读取本机设备…</p>}
    {list.status === 'ready' && !all.length && <p role="status">未发现可用设备。可继续只录屏幕。</p>}
    {list.status === 'error' && <><p role="status">无法列出设备，可能没有权限。</p><button type="button" onClick={refresh}>重新检测</button></>}
    {missing && <p role="alert">所选设备已不可用。不会自动改录其他设备，请改选或关闭此轨道。</p>}
    {selection.enabled && !missing && <AvSettingsPreview key={selection.id || 'default'} mic={kind === 'mic'} camera={kind === 'camera'}
      micId={kind === 'mic' ? selection.id : ''} cameraId={kind === 'camera' ? selection.id : ''} />}
  </>;
}

interface Props {
  readonly captureReady: boolean;
  readonly onFinished: (project: ProjectOpenSuccess, warnings: readonly string[], devices: readonly PrivacySettingsKind[]) => void;
  readonly onBusy: (busy: boolean) => void;
}

export function RecordingControls({ captureReady, onFinished, onBusy }: Props) {
  const { status, command, dispatch, error } = useRecordingStatus();
  const [selection, setSelection] = useState<SourceSelection | null>(null);
  const [picker, setPicker] = useState<{ readonly kind: SourceTab; readonly anchor: HTMLButtonElement } | null>(null);
  const [popover, setPopover] = useState<{ readonly kind: Menu; readonly anchor: HTMLButtonElement } | null>(null);
  const [fps, setFps] = useState<30 | 60>(60);
  const [countdown, setCountdown] = useState<0 | 3 | 5 | 10>(3);
  const [keyboard, setKeyboard] = useState(false);
  const [systemAudio, setSystemAudio] = useState(false);
  const [mic, setMic] = useState<DeviceChoice>(off);
  const [camera, setCamera] = useState<DeviceChoice>(off);
  const [deviceList, setDeviceList] = useState<DeviceList>({ status: 'loading' });
  const [hotkeys, setHotkeys] = useState<RecordingShortcuts>(DEFAULT_RECORDING_SHORTCUTS);
  const [hotkeyNotice, setHotkeyNotice] = useState('');
  const deviceGeneration = useRef(0);
  const delivered = useRef<string | undefined>(undefined);
  const dock = useRef<HTMLDivElement>(null);
  const placement = useDockPosition(dock);
  const focusSequence = useRef(0);
  const popupId = useId();

  const busy = !idle(status);
  useEffect(() => { onBusy(busy); }, [onBusy, busy]);
  useEffect(() => {
    if (busy) { setPopover(null); setPicker(null); }
  }, [busy]);

  const refreshDevices = useCallback(() => {
    const request = ++deviceGeneration.current;
    const media = navigator.mediaDevices;
    if (!media) { setDeviceList({ status: 'error' }); return; }
    void media.enumerateDevices().then((devices) => {
      if (request === deviceGeneration.current) setDeviceList({ status: 'ready', devices });
    }, () => {
      if (request === deviceGeneration.current) setDeviceList({ status: 'error' });
    });
  }, []);
  const wantsInventory = popover?.kind === 'mic' || popover?.kind === 'camera' || mic.enabled || camera.enabled;
  useEffect(() => {
    if (!wantsInventory || busy) return;
    const media = navigator.mediaDevices;
    refreshDevices();
    media?.addEventListener('devicechange', refreshDevices);
    return () => { deviceGeneration.current++; media?.removeEventListener('devicechange', refreshDevices); };
  }, [busy, wantsInventory, refreshDevices]);

  useEffect(() => {
    const save = status.project;
    if (status.phase !== 'saved' || !save || save.projectId === delivered.current) return;
    delivered.current = save.projectId;
    void command('clear');
    onFinished(save, status.warnings, status.permissions ?? []);
  }, [status, onFinished, command]);

  const request = useMemo((): RecordingRequest | null => {
    if (!selection || !captureReady || status.canRetrySave) return null;
    const source: RecordingRequest['source'] = selection.kind === 'region'
      ? { kind: 'region', rect: selection.rect }
      : { kind: selection.kind, id: selection.source.id };
    return { source, fps, countdown, keyboard,
      av: { systemAudio, mic: { enabled: mic.enabled, deviceId: mic.id || null }, webcam: { enabled: camera.enabled, deviceId: camera.id || null } } };
  }, [selection, captureReady, status.canRetrySave, fps, countdown, keyboard, systemAudio, mic, camera]);

  useEffect(() => {
    // Do not let a global Start implicitly confirm a picker draft or a device popover.
    void window.api.invoke('recording:arm', picker || popover ? null : request).catch(() => undefined);
    return () => { void window.api.invoke('recording:arm', null).catch(() => undefined); };
  }, [request, picker, popover]);

  const loadKeys = (value?: RecordingShortcuts) => {
    const promise = value ? window.api.invoke('recording:shortcuts', value) : window.api.invoke('recording:shortcuts');
    void promise.then((result) => {
      setHotkeys(result.shortcuts);
      setHotkeyNotice(result.notice ?? (result.active
        ? result.markActive ? '全局快捷键已启用。' : '录制与暂停快捷键已启用；标记快捷键关闭。'
        : '未启用全局快捷键；仅支持 Windows，或当前按键已被占用。'));
    }, () => setHotkeyNotice('无法读取或保存快捷键。'));
  };
  const deferFocus = (anchor: HTMLButtonElement | undefined) => {
    const request = ++focusSequence.current;
    window.requestAnimationFrame(() => {
      if (focusSequence.current === request && anchor?.isConnected) anchor.focus({ preventScroll: true });
    });
  };
  const closePicker = () => {
    const anchor = picker?.anchor;
    setPicker(null);
    deferFocus(anchor);
  };
  const closePopover = (restoreFocus: boolean) => {
    const anchor = popover?.anchor;
    setPopover(null);
    if (restoreFocus) deferFocus(anchor);
  };
  const openPicker = (kind: SourceTab, event: MouseEvent<HTMLButtonElement>) => {
    focusSequence.current++;
    setPicker({ kind, anchor: event.currentTarget });
  };
  const openMenu = (kind: Menu, event: MouseEvent<HTMLButtonElement>) => {
    if (popover?.kind === kind) { closePopover(true); return; }
    focusSequence.current++;
    setPopover({ kind, anchor: event.currentTarget });
    if (kind === 'shortcuts') loadKeys();
  };

  const deviceMissing = (kind: MediaDeviceKind, choice: DeviceChoice) => choice.enabled && deviceList.status === 'ready' &&
    !deviceList.devices.some((d) => d.kind === kind && (!choice.id || d.deviceId === choice.id));
  const sourceLabel = selection?.kind === 'region' ? selection.rect.width + ' × ' + selection.rect.height + ' 物理像素'
    : selection?.source.name ?? '还未选择画面来源';
  const activeMenu = popover?.kind;
  const deviceTriggers = [
    ['mic', mic.enabled, deviceMissing('audioinput', mic)],
    ['sound', systemAudio, false],
    ['camera', camera.enabled, deviceMissing('videoinput', camera)],
    ['keyboard', keyboard, false],
  ] as const;
  return (
    <section className="recording-controls" aria-label="录制控制">
      {!busy && <div className="rec-dock" ref={dock} data-recorder-dock="" style={{
        transform: placement.offset.x || placement.offset.y
          ? 'translate(' + placement.offset.x + 'px, ' + placement.offset.y + 'px)' : undefined,
      }}>
        <div className="rec-dock__sources" role="group" aria-label="画面来源类型">
          <button type="button" className="rec-dock__grip" aria-label="移动录制台"
            title="拖动或用方向键移动录制台，Home 归位" onPointerDown={placement.onPointerDown}
            onPointerMove={placement.onPointerMove} onLostPointerCapture={placement.onLostPointerCapture} onKeyDown={placement.onKeyDown}>
            <span aria-hidden="true">⠿</span>
          </button>
          {sources.map(({ kind, label }) => <button key={kind} type="button" aria-haspopup="dialog"
            aria-pressed={selection?.kind === kind} onClick={(e) => openPicker(kind, e)}>
            <Icon name={kind} />{label}
          </button>)}
        </div>
        <div className="rec-dock__devices" role="group" aria-label="录制轨道">
          {deviceTriggers.map(([kind, on, missing]) => <button key={kind} type="button" data-on={on} data-missing={missing}
            aria-haspopup="dialog" aria-controls={activeMenu === kind ? popupId : undefined} aria-expanded={activeMenu === kind}
            onClick={(e) => openMenu(kind, e)}>
            <Icon name={kind} /><span><strong>{menus[kind]}</strong><small>{missing ? '已断开' : on ? '已开' : '已关'}<Icon name="chevron" /></small></span>
          </button>)}
        </div>
        <div className="rec-dock__utility">
          <span className="rec-dock__source-line" title={sourceLabel}><span aria-hidden="true" data-selected={!!selection} />{sourceLabel}</span>
          <div className="rec-dock__fps" role="group" aria-label="录制帧率">
            <button type="button" aria-pressed={fps === 30} aria-label="30 fps" onClick={() => setFps(30)}>30</button>
            <button type="button" aria-pressed={fps === 60} aria-label="60 fps" onClick={() => setFps(60)}>60</button>
            <span aria-hidden="true">fps</span>
          </div>
          <button type="button" aria-haspopup="dialog" aria-expanded={activeMenu === 'timing'}
            aria-controls={activeMenu === 'timing' ? popupId : undefined} onClick={(e) => openMenu('timing', e)}>
            倒计时 {countdown ? countdown + ' s' : '关'}<Icon name="chevron" />
          </button>
          <button type="button" aria-haspopup="dialog" aria-expanded={activeMenu === 'shortcuts'}
            aria-controls={activeMenu === 'shortcuts' ? popupId : undefined} onClick={(e) => openMenu('shortcuts', e)}>快捷键</button>
        </div>
        <button className="rec-dock__record" type="button" aria-label="开始录制" disabled={!request || !!picker}
          title={!selection ? '先选择显示器、窗口或区域' : !captureReady ? '采集组件未就绪' : status.canRetrySave ? '先处理未保存的录制' : '开始录制'}
          onClick={() => { if (request && !busy && !picker) void dispatch(window.api.invoke('recording:start', request)); }}>
          <span aria-hidden="true" />录制
        </button>
      </div>}
      {picker && !busy && <SourcePicker kind={picker.kind} selected={selection} onClose={closePicker}
        onApply={(source) => { setSelection(source); closePicker(); }} />}
      {popover && dock.current && !busy && <RecorderPopover key={popover.kind} id={popupId} title={menus[popover.kind]}
        anchor={popover.anchor} dock={dock.current} onClose={closePopover}>
        {(popover.kind === 'mic' || popover.kind === 'camera') && <AvOptions
          kind={popover.kind} list={deviceList} selection={popover.kind === 'mic' ? mic : camera}
          change={popover.kind === 'mic' ? setMic : setCamera} refresh={refreshDevices} />}
        {(popover.kind === 'sound' || popover.kind === 'keyboard') && <Options label={menus[popover.kind] + '录制选项'}>
          <Option name="不录制" selected={!(popover.kind === 'sound' ? systemAudio : keyboard)}
            onChoose={() => (popover.kind === 'sound' ? setSystemAudio : setKeyboard)(false)} />
          <Option name="启用记录" detail={popover.kind === 'keyboard' ? '按键会保留在本地工程，可在成片中隐藏。' : '将电脑播放的声音存为独立音轨。'}
            selected={popover.kind === 'sound' ? systemAudio : keyboard}
            onChoose={() => (popover.kind === 'sound' ? setSystemAudio : setKeyboard)(true)} />
        </Options>}
        {popover.kind === 'timing' && <Options label="录制倒计时">
          {([0, 3, 5, 10] as const).map((seconds) => <Option key={seconds} name={seconds ? seconds + ' 秒' : '不倒计时'}
            selected={seconds === countdown} onChoose={() => { setCountdown(seconds); closePopover(true); }} />)}
        </Options>}
        {popover.kind === 'shortcuts' && <form className="rec-shortcuts" onSubmit={(e) => { e.preventDefault(); loadKeys(hotkeys); }}>
          <label>开始 / 停止 <input type="text" value={hotkeys.record} onChange={(e) => setHotkeys({ ...hotkeys, record: e.currentTarget.value })} /></label>
          <label>暂停 / 继续 <input type="text" value={hotkeys.pause} onChange={(e) => setHotkeys({ ...hotkeys, pause: e.currentTarget.value })} /></label>
          <label>人工标记 <input type="text" value={hotkeys.mark ?? ''} placeholder="留空关闭" onChange={(e) => setHotkeys({ ...hotkeys, mark: e.currentTarget.value })} /></label>
          <p>标记键只在录制中添加旗标，不需要开启键盘记录。</p>
          <button type="submit">应用快捷键</button>
          {hotkeyNotice && <p role="status">{hotkeyNotice}</p>}
        </form>}
      </RecorderPopover>}
      <Controls status={status} command={command} />
      <div className="rec-notices">
        {(status.phase === 'recording' || status.phase === 'paused') &&
          <p>如果系统不能安全显示录制浮窗，仍可在这里暂停或停止。</p>}
        <PrivacyLinks devices={status.permissions ?? []} />
        {status.warnings.map((warning, i) => <p key={i} role="status">{warning}</p>)}
        {(status.problem || error) && <p role="alert">{status.problem ?? error}</p>}
        {status.canRetrySave && <div className="rec-recovery">
          <button type="button" onClick={() => void command('retry-save')}>重试保存工程</button>
          <button type="button" onClick={() => void command('clear')}>保留素材，返回录制</button>
        </div>}
        {!captureReady && <p>采集组件未就绪；已有工程仍可打开预览。</p>}
      </div>
    </section>
  );
}
