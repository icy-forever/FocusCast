import { useEffect, useState } from 'react';
import type { ProjectOpenSuccess } from '../../shared/project';
import type { HomeProject, ProjectHomeState } from '../../shared/projectHome';
import { OpenProjectErrors, type OpenProjectFailure } from './OpenProjectErrors';
import './OpenProjectErrors.css';

const when = (ms: number) => new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function stamp(t: number): string {
  const total = Math.max(0, Math.round(t));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function Card({ info, open, disabled }: { readonly info: HomeProject; readonly open: () => void; readonly disabled: boolean }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (disabled) return;
    const timer = window.setTimeout(() => void window.api.invoke('home:thumb', info.id).then((x) => { if (active) setThumb(x); }, () => undefined), 20);
    return () => { active = false; clearTimeout(timer); };
  }, [info.id, info.modifiedAt, disabled]);
  return <button type="button" className="recent-projects__card" onClick={open} disabled={disabled}>
    {thumb ? <img src={thumb} alt="" /> : <span className="recent-projects__placeholder" aria-hidden="true">▣</span>}
    <strong>{info.name}</strong><small>{stamp(info.duration)} · {when(info.modifiedAt)}</small>
  </button>;
}

export function RecentProjects({ onOpened }: { readonly onOpened: (x: ProjectOpenSuccess, message?: string) => void }) {
  const [data, setData] = useState<ProjectHomeState>({ recent: [], recover: [] });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<OpenProjectFailure | null>(null);
  const [notice, setNotice] = useState('');
  const refresh = () => window.api.invoke('home:projects').then(setData, () => setNotice('未能读取最近工程。'));
  useEffect(() => { void refresh(); }, []);
  const submit = (job: () => Promise<void>) => {
    setBusy(true); setNotice('');
    void job().catch(() => setNotice('操作未完成，请重试。')).finally(() => setBusy(false));
  };
  if (!data.recent.length && !data.recover.length && !failure && !notice) return null;
  return <section className="recent-projects" aria-label="最近工程与恢复">
    {notice && <p role="status">{notice}</p>}
    {data.recover.length > 0 && <div className="recent-projects__recover">
      <h2>有未保存的录制</h2><p>可恢复已写完的屏幕画面，原始分段和其他轨道仍保留在本机。</p>
      {data.recover.map((r) => <div key={r.id} className="recent-projects__recover-row">
        <strong>{r.name}</strong><small>{r.segments} 段 · {when(r.modifiedAt)}</small>
        <button type="button" disabled={busy} onClick={() => submit(async () => {
          const result = await window.api.invoke('home:recover', r.id);
          if (!result.ok) { setNotice(result.message); await refresh(); return; }
          if (result.opened.ok) onOpened(result.opened, ['已恢复屏幕画面。其它媒体和输入日志仍留在本机，没有重新对齐或附加。', result.markerNotice].filter(Boolean).join(''));
          else setFailure(result.opened);
        })}>恢复屏幕画面</button>
        <button type="button" disabled={busy} onClick={() => submit(async () => {
          const trashed = await window.api.invoke('home:trashRecording', r.id);
          if (trashed) { setNotice('已移入回收站。'); await refresh(); }
        })}>移入回收站…</button>
      </div>)}
    </div>}
    {data.recent.length > 0 && <><h2>最近工程</h2><div className="recent-projects__grid">
      {data.recent.map((x) => <Card key={x.id} info={x} disabled={busy} open={() => submit(async () => {
        const result = await window.api.invoke('home:open', x.id);
        if (result.ok) onOpened(result); else setFailure(result);
      })} />)}
    </div></>}
    {failure && <OpenProjectErrors result={failure} onClose={() => setFailure(null)} onOpened={onOpened} />}
  </section>;
}
