import type { PointerEvent as Pointer } from 'react';

export type StudioTool = 'view' | 'camera' | 'pointer' | 'overlay' | 'audio';
export type StudioUtility = 'export' | 'presets' | undefined;

const tools: readonly { id: StudioTool; name: string; glyph: string }[] = [
  { id: 'view', name: '画面', glyph: 'M3 5h18v14H3zM3 15l5-5 5 5 2-2 6 5' },
  { id: 'camera', name: '镜头', glyph: 'M3 7h4l2-3h6l2 3h4v13H3zM8 13a4 4 0 1 0 8 0 4 4 0 0 0-8 0z' },
  { id: 'pointer', name: '指针', glyph: 'M5 3l13 10-7 .4-3 6.6z' },
  { id: 'overlay', name: '标注', glyph: 'M4 4h16v12H9l-5 4zM8 8h8m-8 4h5' },
  { id: 'audio', name: '音频', glyph: 'M3 10v4m4-7v10m5-13v16m5-13v10m4-7v4' },
] as const;
export const toolTitle = (tool: StudioTool): string => tools.find((item) => item.id === tool)?.name ?? '工具';

export function StudioRail({ tool, panel, onPick }: {
  tool: StudioTool; panel: boolean; onPick: (tool: StudioTool) => void;
}) {
  return <nav className="studio-rail" aria-label="剪辑工具">
    {tools.map(({ id, name, glyph }) => <button type="button" key={id} aria-pressed={tool === id && panel}
      aria-controls="studio-inspector" onClick={() => onPick(id)}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45"
        strokeLinecap="round" strokeLinejoin="round"><path d={glyph} /></svg><span>{name}</span>
    </button>)}
  </nav>;
}

const min = 244, max = 382;
export function InspectorGrip({ size, onSize }: { size: number; onSize: (width: number) => void }) {
  const clamp = (width: number) => onSize(Math.max(min, Math.min(max, width)));
  const move = (event: Pointer<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const outer = event.currentTarget.closest('.project-preview__workspace')?.getBoundingClientRect();
    if (outer) clamp(outer.right - event.clientX);
  };
  return <div className="studio-inspector__grip" tabIndex={0} role="separator" aria-orientation="vertical"
    aria-label="调整属性栏宽度" aria-valuemin={min} aria-valuemax={max} aria-valuenow={size}
    onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); } }}
    onPointerMove={move}
    onKeyDown={(e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.stopPropagation(); e.preventDefault(); clamp(size + (e.key === 'ArrowLeft' ? 12 : -12));
    }} />;
}
