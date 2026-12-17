import { useEffect, useRef, useState } from 'react';
import type { ExportOptions, ExportStatus } from '../../shared/export';

type MP4 = Extract<ExportOptions, { format: 'mp4' }>;
type GIF = Extract<ExportOptions, { format: 'gif' }>;

export function ExportPanel({ duration, runExport, expanded }: { readonly expanded?: boolean; readonly duration: number; readonly runExport: (choice: ExportOptions) => Promise<ExportStatus | null> }) {
  const [format, setFormat] = useState<'mp4' | 'gif'>('mp4');
  const [resolution, setResolution] = useState<MP4['shortEdge']>(1080);
  const [fps, setFps] = useState<MP4['fps']>(30);
  const [quality, setQuality] = useState<MP4['quality']>('high');
  const [gifFps, setGifFps] = useState<GIF['fps']>(15);
  const [width, setWidth] = useState(720);
  const [muteSpeed, setMuteSpeed] = useState(false);
  const [status, setStatus] = useState<ExportStatus>({ phase: 'idle', progress: 0 });
  const [issue, setIssue] = useState('');
  const [choosing, setChoosing] = useState(false);
  const latest = useRef(0);
  const busy = ['preparing', 'rendering', 'encoding'].includes(status.phase);

  useEffect(() => {
    if (!busy) return;
    let active = true;
    const poll = () => {
      const id = ++latest.current;
      void window.api.invoke('export:status').then((s) => { if (active && id === latest.current) setStatus(s); }, () => undefined);
    };
    const timer = window.setInterval(poll, 250);
    return () => { active = false; window.clearInterval(timer); };
  }, [busy]);

  async function start(): Promise<void> {
    setChoosing(true);
    setIssue('');
    try {
      const choice: ExportOptions = format === 'mp4'
        ? { format, shortEdge: resolution, fps, quality, muteSpeed }
        : { format, width: Math.max(320, Math.min(1920, Math.round(width))), fps: gifFps };
      const result = await runExport(choice);
      if (result === null) { setIssue('有编辑尚未保存，请重试保存后导出。'); return; }
      setStatus(result);
    } catch {
      setIssue('导出请求未完成，请检查工程和本机媒体组件。');
    } finally { setChoosing(false); }
  }

  return <details className="export-panel" open={expanded}>
    <summary>导出成片</summary>
    <div className="timeline__actions export-panel__choices">
      <label>格式 <select aria-label="导出格式" value={format} onChange={(e) => setFormat(e.currentTarget.value === 'gif' ? 'gif' : 'mp4')}>
        <option value="mp4">MP4</option><option value="gif">GIF</option>
      </select></label>
      {format === 'mp4' ? <>
        <label>分辨率（短边） <select value={resolution} onChange={(e) => setResolution(Number(e.currentTarget.value) as MP4['shortEdge'])}>
          {[720, 1080, 1440, 2160].map((n) => <option value={n} key={n}>{n}p</option>)}
        </select></label>
        <label>帧率 <select value={fps} onChange={(e) => setFps(e.currentTarget.value === '60' ? 60 : 30)}>
          <option value={30}>30 fps</option><option value={60}>60 fps</option>
        </select></label>
        <label>画质 <select value={quality} onChange={(e) => setQuality(e.currentTarget.value as MP4['quality'])}>
          <option value="standard">标准</option><option value="high">高</option><option value="veryhigh">极高</option>
        </select></label>
        <label className="export-panel__flag"><input type="checkbox" checked={muteSpeed} onChange={(e) => setMuteSpeed(e.currentTarget.checked)} />变速段静音</label>
      </> : <>
        <label>宽度 <input type="number" min={320} max={1920} value={width} onChange={(e) => setWidth(e.currentTarget.valueAsNumber || 320)} /></label>
        <label>帧率 <select value={gifFps} onChange={(e) => setGifFps(Number(e.currentTarget.value) as GIF['fps'])}>
          {[10, 15, 20, 25].map((n) => <option value={n} key={n}>{n} fps</option>)}
        </select></label>
      </>}
    </div>
    <div className="export-panel__actions">
      <button className="export-panel__save" type="button" onClick={() => void start()} disabled={busy || choosing || duration <= 0}>{choosing ? '准备中…' : '保存导出…'}</button>
      {busy && <button type="button" onClick={() => void window.api.invoke('export:cancel').then(setStatus)}>取消导出</button>}
    </div>
    {format === 'gif' && width * width * 0.16 * gifFps * duration > 50_000_000 &&
      <p className="timeline__notice">GIF 可能超过 50 MB；优先降低宽度、帧率或缩短成片。</p>}
    {busy && <div className="timeline__actions" role="status">
      <progress max={1} value={status.progress} /><span>{Math.round(status.progress * 100)}%</span>
      {status.secondsLeft !== undefined && <span>约剩 {Math.ceil(status.secondsLeft)} 秒</span>}
      {status.message && <span>{status.message}</span>}
    </div>}
    {(issue || status.phase === 'error') && <p role="alert">{issue || status.message}</p>}
    {status.phase === 'cancelled' && <p role="status">已取消导出。</p>}
    {status.phase === 'done' && <div className="timeline__actions">
      <p role="status">已导出 {status.path?.split(/[\\/]/).at(-1)}（{((status.bytes ?? 0) / 1_000_000).toFixed(1)} MB）</p>
      <button type="button" onClick={() => void window.api.invoke('export:openResult', false)}>打开文件</button>
      <button type="button" onClick={() => void window.api.invoke('export:openResult', true)}>打开所在文件夹</button>
    </div>}
  </details>;
}
