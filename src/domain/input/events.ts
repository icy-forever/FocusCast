// Input event log types. Coordinates are normalized to the full captured frame
// ("capture space", crop NOT applied); convert with src/domain/coords.ts.
// `t` is Source_Time in seconds.
export type MouseButton = 'left' | 'right' | 'middle';
export type CursorShape = 'arrow' | 'ibeam' | 'hand' | 'resize' | 'wait';
export interface Mods { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }
export type InputEvent =
  | { t: number; type: 'move'; x: number; y: number; outside: boolean }
  | { t: number; type: 'down' | 'up'; button: MouseButton; x: number; y: number; outside: boolean }
  | { t: number; type: 'wheel'; dx: number; dy: number; x: number; y: number; outside: boolean }
  | { t: number; type: 'cursorShape'; shape: CursorShape }
  | { t: number; type: 'key'; action: 'down' | 'up'; code: string; mods: Mods }
  | { t: number; type: 'windowRect'; x: number; y: number; w: number; h: number };
