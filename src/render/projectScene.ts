import { buildCameraTrajectory } from '../domain/camera/trajectory';
import { buildCursorTrack } from '../domain/cursorTrack';
import type { InputEvent } from '../domain/input/events';
import { clampViewport, computeLayout, layoutInputFromProject, type Layout } from '../domain/layout';
import type { DeepReadonly, ProjectModel } from '../domain/model';
import { buildPointerEffects } from '../domain/pointerEffects';
import { framePointerStyle, type PointerStyle } from '../domain/pointerAppearance';
import { annotationsAt, buildKeyTrack, buildWebcamTrack } from '../domain/overlays';
import { createTimeMapper } from '../domain/timeMapper';
import { deepClone } from '../domain/util/clone';
import type { FrameContext, RenderQuality } from './types';

const REFERENCE_SHORT_EDGE = 1080;

/** Snapshot-derived frame state shared by the player and offscreen export. No decoder or clock. */
export function buildProjectScene(snapshot: DeepReadonly<ProjectModel>, events: readonly InputEvent[],
  recordedKeys: readonly Extract<InputEvent, { type: 'key' }>[] = []) {
  const project = deepClone(snapshot) as ProjectModel;
  const layoutInput = layoutInputFromProject(project);
  const layouts = new Map<number, Layout>();
  function atResolution(shortEdge: number) {
    let layout = layouts.get(shortEdge);
    if (!layout) {
      layout = computeLayout(layoutInput, shortEdge);
      layouts.set(shortEdge, layout);
    }
    return layout;
  }
  const time = createTimeMapper(project.duration, project.cutRanges, project.speedRanges);
  const cursor = buildCursorTrack(events, {
    frameSize: project.sourceFrame, duration: project.duration, smoothing: project.style.cursor.smoothing,
  });
  const baseLayout = atResolution(REFERENCE_SHORT_EDGE);
  const camera = buildCameraTrajectory(project, cursor, baseLayout);
  const pointer = buildPointerEffects(events, cursor, {
    style: project.style, crop: project.crop, croppedSize: baseLayout.sourceSize, segments: project.zoomSegments, time,
  });
  const keystroke = buildKeyTrack(recordedKeys, time, project.keystrokeHideRanges, project.style.keystroke);
  const webcamTrack = buildWebcamTrack(Boolean(project.media.webcam), project.layoutSegments, project.style.webcam);
  return {
    time, camera, cursor, pointer,
    // Late-bound paint parameters never rebuild timelines, pointer/camera tracks or playback.
    // Export omits this override and uses only the confirmed immutable snapshot. A number
    // remains shorthand for size (task #22 and existing callers).
    frameAt(sourceTime: number, shortEdge: number, quality: RenderQuality, paint?: number | PointerStyle): FrameContext {
      const base = atResolution(shortEdge);
      const view = camera.viewportAt(sourceTime);
      const webcam = webcamTrack(sourceTime, base.canvas.width, base.canvas.height, view.scale);
      const split = webcam?.split ?? 0;
      const screenArea = base.canvas.width * (1 - 0.5 * split);
      const old = base.contentRect;
      const ratio = Math.min(1, screenArea / old.w);
      const layout = split === 0 ? base : { ...base,
        contentRect: { x: base.contentRect.x * (1 - split) + (screenArea - old.w * ratio) * split / 2,
          y: (base.canvas.height - old.h * ratio) / 2, w: old.w * ratio, h: old.h * ratio },
        cornerRadiusPx: base.cornerRadiusPx * ratio,
      };
      const baseStyle = framePointerStyle(project.style, paint);
      const style = split === 0 ? baseStyle : { ...baseStyle, zoomMode: 'content' as const };
      return {
        layout, quality, style, crop: project.crop, sourceFrame: project.sourceFrame,
        viewport: clampViewport(view, layout, style.zoomMode),
        cameraVelocity: camera.velocityAt(sourceTime),
        playbackSpeed: time.speedAt(sourceTime),
        pointer: pointer.at(sourceTime, baseStyle), annotations: annotationsAt(project.annotations, sourceTime),
        keys: keystroke(sourceTime), webcam,
      };
    },
  };
}

export type ProjectScene = ReturnType<typeof buildProjectScene>;
