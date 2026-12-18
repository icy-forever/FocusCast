import type { AvCaptureConfig, PrivacySettingsKind } from './avCapture';
import type { Rect } from './capture';
import type { ProjectOpenSuccess } from './project';

/** Renderer identifies an offered source; raw HWND/monitor identifiers stay in main. */
export type RecordingSource =
  | { readonly kind: 'monitor' | 'window'; readonly id: string }
  | { readonly kind: 'region'; readonly rect: Rect };

export interface RecordingRequest {
  readonly source: RecordingSource;
  readonly fps: 30 | 60;
  readonly countdown: 0 | 3 | 5 | 10;
  readonly keyboard: boolean;
  readonly av: AvCaptureConfig;
}

export type OverlayDragPhase = 'begin' | 'move' | 'end';

export type RecordingCommand = 'cancel' | 'pause' | 'resume' | 'stop' | 'mark' | 'retry-save' | 'restart' | 'discard' | 'clear';
export type RecordingPhase = 'idle' | 'countdown' | 'preparing' | 'recording' | 'paused' | 'stopping' | 'saved' | 'error';

export interface RecordingStatus {
  readonly phase: RecordingPhase;
  readonly remaining: number;
  readonly duration: number;
  readonly warnings: readonly string[];
  readonly permissions?: readonly PrivacySettingsKind[];
  readonly problem?: string;
  readonly markerCount?: number;
  /** Process-local generation; fast restart must open a fresh exclusion-checked overlay. */
  readonly sessionId?: number;
  readonly canRetrySave?: boolean;
  readonly project?: ProjectOpenSuccess;
}

export interface RecordingShortcuts {
  readonly record: string;
  readonly pause: string;
  /** Undefined in older configs; an empty string opts out. */
  readonly mark?: string;
}
export const DEFAULT_RECORDING_SHORTCUTS = { record: 'Ctrl+Shift+R', pause: 'Ctrl+Shift+P', mark: 'Ctrl+Alt+Shift+M' } as const;
export interface ShortcutSettings {
  readonly shortcuts: RecordingShortcuts;
  readonly active: boolean;
  readonly markActive?: boolean;
  readonly notice?: string;
}
