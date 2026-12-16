import type { ProjectModel } from '../domain/model';
import type { BackgroundImage } from './backgroundAssets';
import type { ProjectPreviewSource } from './preview';

export type ExportOptions =
  | { readonly format: 'mp4'; readonly shortEdge: 720 | 1080 | 1440 | 2160; readonly fps: 30 | 60;
      readonly quality: 'standard' | 'high' | 'veryhigh'; readonly muteSpeed: boolean }
  | { readonly format: 'gif'; readonly width: number; readonly fps: 10 | 15 | 20 | 25 };

export const EXPORT_WORKER_HASH = '#/export-worker';

export interface ExportPayload {
  readonly backgroundImage?: BackgroundImage;
  readonly snapshot: ProjectModel;
  readonly source: ProjectPreviewSource;
  readonly shortEdge: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
}

export interface ExportStatus {
  readonly phase: 'idle' | 'preparing' | 'rendering' | 'encoding' | 'done' | 'cancelled' | 'error';
  readonly progress: number;
  readonly secondsLeft?: number;
  readonly message?: string;
  readonly path?: string;
  readonly bytes?: number;
}
