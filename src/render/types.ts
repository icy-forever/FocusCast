/**
 * Public types of the compositor. `FrameContext` is pure data computed by the domain layer for one
 * output frame; the compositor turns it plus the decoded screen frame into pixels. Later tasks add
 * fields here (cursor, click effects, motion blur, spotlight, webcam, annotations, keystrokes).
 */
import type { Viewport } from '../domain/camera/types';
import type { CameraVelocity } from '../domain/camera/trajectory';
import type { AnnotationDraw, KeyBubble, WebcamDraw } from '../domain/overlays';
import type { PointerDrawStates } from '../domain/pointerEffects';
import type { Layout, Size } from '../domain/layout';
import type { Crop, DeepReadonly, Style } from '../domain/model';

/** A decoded screen frame: HTMLVideoElement, VideoFrame, ImageBitmap, canvas, ImageData, … */
export type FrameSource = TexImageSource;

/** 'preview' may use cheaper filtering; 'export' always uses the full-quality path. */
export type RenderQuality = 'preview' | 'export';

export interface FrameContext {
  /** `computeLayout` result; the canvas is resized to `layout.canvas` when it differs. */
  readonly layout: DeepReadonly<Layout>;
  /** Camera viewport, already clamped with `clampViewport` for `style.zoomMode`. */
  readonly viewport: Readonly<Viewport>;
  readonly style: DeepReadonly<Style>;
  /** Crop of the captured frame; the compositor samples only the remaining Source_Frame. */
  readonly crop: Readonly<Crop>;
  /** Captured frame size before crop (`ProjectModel.sourceFrame`). */
  readonly sourceFrame: Readonly<Size>;
  readonly quality: RenderQuality;
  readonly cameraVelocity?: CameraVelocity;
  readonly playbackSpeed?: number;
  readonly pointer?: PointerDrawStates;
  readonly annotations?: readonly AnnotationDraw[];
  readonly keys?: KeyBubble | null;
  readonly webcam?: WebcamDraw | null;
}

export interface Compositor {
  /** Sets the drawing-buffer size (= `layout.canvas`). `render` also does this when needed. */
  resize(width: number, height: number): void;
  /**
   * Draws one output frame. A null frame (or a video without a decoded picture yet) draws a neutral
   * placeholder inside Content_Rect. Does nothing while the WebGL context is lost.
   */
  render(frame: FrameSource | null, ctx: FrameContext, webcam?: FrameSource | null): void;
  /**
   * Registers an image for `background.type === 'image'`; `key` is the background's `path`. The
   * caller loads the image (the compositor does no I/O). Replacing a key re-uploads it.
   */
  setImageAsset(key: string, image: TexImageSource): void;
  removeImageAsset(key: string): void;
  /**
   * RGBA8 pixels of the last rendered frame, rows top-down. Call right after `render` in the same
   * task, or create the compositor with `preserveDrawingBuffer`.
   */
  readPixels(): Uint8Array;
  /** True while the context is lost; rendering resumes by itself after it is restored. */
  readonly contextLost: boolean;
  dispose(): void;
}
