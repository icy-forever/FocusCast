import { buildCameraTrajectory } from '../domain/camera/trajectory';
import { buildCursorTrack } from '../domain/cursorTrack';
import type { InputEvent } from '../domain/input/events';
import { clampViewport, computeLayout, layoutInputFromProject, type Layout } from '../domain/layout';
import type { DeepReadonly, ProjectModel } from '../domain/model';
import { buildPointerEffects } from '../domain/pointerEffects';
import { createTimeMapper } from '../domain/timeMapper';
import { deepClone } from '../domain/util/clone';
import type { FrameContext, RenderQuality } from './types';

const REFERENCE_SHORT_EDGE = 1080;

/** Snapshot-derived frame state shared by the player and offscreen export. No decoder or clock. */
export function buildProjectScene(snapshot: DeepReadonly<ProjectModel>, events: readonly InputEvent[]) {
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
  return {
    time, camera, cursor, pointer,
    frameAt(sourceTime: number, shortEdge: number, quality: RenderQuality): FrameContext {
      const layout = atResolution(shortEdge);
      return {
        layout, quality, style: project.style, crop: project.crop, sourceFrame: project.sourceFrame,
        viewport: clampViewport(camera.viewportAt(sourceTime), layout, project.style.zoomMode),
        cameraVelocity: camera.velocityAt(sourceTime),
        playbackSpeed: time.speedAt(sourceTime),
        pointer: pointer.at(sourceTime),
      };
    },
  };
}

export type ProjectScene = ReturnType<typeof buildProjectScene>;
