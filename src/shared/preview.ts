import type { ScreenRunTiming } from '../domain/screenTiming';
import type { InputEvent } from '../domain/input/events';

export const PREVIEW_MEDIA_SCHEME = 'focuscast-media';
export const PREVIEW_MEDIA_ORIGIN = `${PREVIEW_MEDIA_SCHEME}://local`;

export type PreviewTrack = 'screen' | 'audioSystem' | 'audioMic' | 'webcam';
export type PreviewInputEvent = Exclude<InputEvent, { type: 'key' | 'windowRect' }>;

export interface TrackWaveform { readonly duration: number; readonly peaks: readonly number[] }

export interface ProjectPreviewSource {
  readonly screen: string;
  readonly audioSystem?: string;
  readonly audioMic?: string;
  readonly webcam?: string;
  readonly events: readonly PreviewInputEvent[];
  readonly screenTiming?: readonly ScreenRunTiming[];
  readonly systemWaveform?: TrackWaveform;
  readonly micWaveform?: TrackWaveform;
  readonly notice?: string;
}

export type ProjectPreviewResult =
  | { readonly ok: true; readonly source: ProjectPreviewSource }
  | { readonly ok: false; readonly message: string };

export function previewTrackUrl(projectId: string, key: PreviewTrack): string {
  return `${PREVIEW_MEDIA_ORIGIN}/${projectId}/${key}`;
}
