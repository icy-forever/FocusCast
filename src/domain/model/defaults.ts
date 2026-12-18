import { CURSOR_SIZE } from './cursorSize';
import { deepClone, deepFreeze, type DeepReadonly } from '../util/clone';
import {
  CURRENT_FORMAT_VERSION,
  type AudioMix,
  type CameraFollow,
  type FollowSpeed,
  type ProjectMedia,
  type ProjectModel,
  type SourceFrameSize,
  type SpringParams,
  type Style,
} from './schema';

/** Critically damped spring for unit mass: no overshoot after a step (Requirement 7.8). */
function criticallyDamped(stiffness: number): SpringParams {
  return { stiffness, damping: 2 * Math.sqrt(stiffness) };
}

/** Slow / medium / fast follow presets (Requirement 7.7). */
export const FOLLOW_SPEED_PRESETS: DeepReadonly<Record<Exclude<FollowSpeed, 'custom'>, SpringParams>> =
  deepFreeze({
    slow: criticallyDamped(40),
    medium: criticallyDamped(90),
    fast: criticallyDamped(180),
  });

/** Spring parameters for the camera: the preset for the chosen speed, or the custom values. */
export function resolveSpring(follow: DeepReadonly<Pick<CameraFollow, 'speed' | 'custom'>>): SpringParams {
  const spring = follow.speed === 'custom' ? follow.custom : FOLLOW_SPEED_PRESETS[follow.speed];
  return { stiffness: spring.stiffness, damping: spring.damping };
}

/** Returns a fresh, mutable copy of the default Style. */
export function createDefaultStyle(): Style {
  return {
    aspect: '16:9',
    zoomMode: 'whole',
    background: {
      type: 'gradient',
      angle: 140,
      stops: [
        { color: '#1B1340', pos: 0 },
        { color: '#5B3FD6', pos: 0.5 },
        { color: '#E77FB8', pos: 1 },
      ],
      blur: 0,
    },
    frame: {
      padding: 0.08,
      cornerRadius: 0.02,
      shadow: { blur: 0.04, opacity: 0.45, offsetX: 0, offsetY: 0.012 },
    },
    cursor: {
      hidden: false,
      style: 'macos',
      size: CURSOR_SIZE.initial,
      smoothing: 60,
      tilt: { enabled: true, maxDeg: 15 },
      idleHide: { enabled: true, seconds: 3 },
      motionBlur: true,
    },
    clickEffect: {
      style: 'ripple',
      leftColor: '#FFFFFFE6',
      rightColor: '#7C5CFFE6',
      duration: 0.4,
      sound: { enabled: false, id: 'soft', volume: 0.6 },
    },
    spotlight: { enabled: false, radius: 0.18, opacity: 0.6, feather: 0.5, scope: 'zoomOnly' },
    cameraFollow: {
      speed: 'medium',
      custom: { stiffness: 90, damping: 19 },
      deadZone: 0.5,
      portraitFill: false,
    },
    autoZoom: {
      enabled: true,
      mergeGap: 2.5,
      preRoll: 0.5,
      postRoll: 2.0,
      defaultScale: 2.0,
      enter: 0.6,
      exit: 0.6,
      easing: 'easeInOut',
    },
    motionBlur: { enabled: true, intensity: 0.5 },
    webcam: {
      position: 'bottomRight',
      customPos: null,
      size: 0.2,
      shape: 'circle',
      border: { width: 0.004, color: '#FFFFFF' },
      shadow: true,
      mirror: true,
      shrinkOnZoom: true,
    },
    keystroke: { enabled: true, mode: 'shortcuts', position: 'bottomCenter', theme: 'dark', size: 1.0 },
  };
}

/** Default Style, frozen. Use `createDefaultStyle()` when a mutable copy is needed. */
export const DEFAULT_STYLE: DeepReadonly<Style> = deepFreeze(createDefaultStyle());

/** Default audio mix: both tracks at 100%, unmuted. */
export const DEFAULT_AUDIO: DeepReadonly<AudioMix> = deepFreeze({
  systemVolume: 1,
  micVolume: 1,
  systemMuted: false,
  micMuted: false,
});

export interface NewProjectParams {
  media: DeepReadonly<ProjectMedia>;
  /** Captured frame size in physical pixels, before crop. */
  sourceFrame: DeepReadonly<SourceFrameSize>;
  /** Total Source_Time length in seconds. */
  duration: number;
  inputLogRef: string;
  /** Optional saved preset. New projects without a preset use a neutral matte. */
  style?: DeepReadonly<Style>;
}

/**
 * A new project with empty tracks, no crop and the given (or default) Style. The result passes
 * `parseProject` when the parameters are valid, and shares no objects with them.
 */
export function createDefaultProject(params: NewProjectParams): ProjectModel {
  const style = params.style === undefined
    ? { ...createDefaultStyle(), background: { type: 'solid' as const, color: '#262421' } }
    : (deepClone(params.style) as Style);
  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    media: deepClone(params.media) as ProjectMedia,
    sourceFrame: { width: params.sourceFrame.width, height: params.sourceFrame.height },
    crop: { top: 0, bottom: 0, left: 0, right: 0 },
    duration: params.duration,
    inputLogRef: params.inputLogRef,
    zoomSegments: [],
    cutRanges: [],
    videoSplits: [],
    speedRanges: [],
    annotations: [],
    layoutSegments: [],
    keystrokeHideRanges: [],
    audio: { ...DEFAULT_AUDIO },
    style,
  };
}
