import { useEffect, useState } from 'react';
import type { ProjectModel } from '../../domain/model';
import { applyPreset } from '../../domain/presets';
import type { PresetList, PresetResult } from '../../shared/presets';

export function PresetPanel({ project, onEdit }: { readonly project: ProjectModel; readonly onEdit: (p: ProjectModel) => void }) {
  const [list, setList] = useState<PresetList>({ presets: [], defaultId: null });
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const item = list.presets.find((p) => p.id === selected) ?? list.presets[0];
  function run(f: () => Promise<PresetResult>, label?: string): void {
    setBusy(true); setNotice('');
    void f().then((r) => {
      if (r.ok) { setList(r.list); if (label) setNotice(label); }
      else setNotice(r.message);
    }, () => setNotice('操作未完成，请稍后重试。')).finally(() => setBusy(false));
  }
  useEffect(() => { run(() => window.api.invoke('preset:list')); }, []);
  return <details className="overlay-editor preset-panel" onToggle={(e) => {
    // Cursor Studio and this panel share one library, not two separately saved lists.
    if (e.currentTarget.open) run(() => window.api.invoke('preset:list'));
  }}>
    <summary>样式预设</summary>
    <div className="overlay-editor__row">
      <label>选择预设 <select aria-label="选择预设" value={item?.id ?? ''} onChange={(e) => setSelected(e.currentTarget.value)}>
        {list.presets.map((p) => <option key={p.id} value={p.id}>{p.name}{p.builtin ? '（内置）' : ''}{p.id === list.defaultId ? ' ★' : ''}</option>)}
      </select></label>
      <button type="button" disabled={busy || !item} onClick={() => { if (item) { onEdit(applyPreset(project, item)); setNotice('已应用样式；不改变任何时间轴。'); } }}>应用样式</button>
      <button type="button" disabled={busy || !item} onClick={() => { if (item) run(() => window.api.invoke('preset:mutate',
        { type: 'default', id: list.defaultId === item.id ? null : item.id }), list.defaultId === item.id ? '已清除默认样式。' : '新录制将使用这个样式。'); }}>
        {item && list.defaultId === item.id ? '清除默认' : '设为录制默认'}
      </button>
      <button type="button" disabled={busy || !item} onClick={() => { if (item) run(() => window.api.invoke('preset:export', item.id)); }}>导出 JSON</button>
      <button type="button" disabled={busy} onClick={() => run(() => window.api.invoke('preset:import'))}>导入 JSON</button>
    </div>
    <div className="overlay-editor__row">
      <label>名称 <input type="text" aria-label="预设名称" placeholder="如：答辩录屏" value={name} maxLength={80} onChange={(e) => setName(e.currentTarget.value)} /></label>
      <button type="button" disabled={busy || !name.trim()} onClick={() => run(() => window.api.invoke('preset:mutate',
        { type: 'save', name: name.trim(), style: project.style }), '已保存当前样式。')}>保存当前样式</button>
      <button type="button" disabled={busy || !item || item.builtin || !name.trim()} onClick={() => { if (item) run(() => window.api.invoke('preset:mutate',
        { type: 'rename', id: item.id, name: name.trim() }), '已重命名。'); }}>重命名</button>
      <button type="button" disabled={busy || !item || item.builtin} onClick={() => { if (item) run(() => window.api.invoke('preset:mutate',
        { type: 'delete', id: item.id }), '已删除自定义预设。'); }}>删除预设</button>
    </div>
    {notice && <small role="status">{notice}</small>}
  </details>;
}
