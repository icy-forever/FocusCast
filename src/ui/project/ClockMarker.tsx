import { useEditorTime, type EditorClock } from './editorClock';

export function ClockMarker({ clock, total, className }: { clock: EditorClock; total: number; className: string }) {
  const time = useEditorTime(clock);
  const opacity = total > 0 ? Math.min(1, Math.max(0, time / total)) : 0;
  return <span className={className} style={{ left: `${opacity * 100}%` }} />;
}
