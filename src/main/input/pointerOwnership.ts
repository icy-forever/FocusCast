import type { Point } from '../../domain/coords';
import type { MouseButton } from '../../domain/input/events';

export interface OwnOverlayInput {
  readonly hit: (raw: Point) => boolean;
  readonly dragging: () => boolean;
}

/** Latch a gesture to its start target, not a cached screen rectangle. */
export function createPointerOwnership(owner?: OwnOverlayInput) {
  const overlayDown = new Set<MouseButton>();
  const contentDown = new Set<MouseButton>();
  return {
    button(kind: 'down' | 'up', button: MouseButton, raw: Point, inCaptureTime: boolean): boolean {
      if (!owner) return true;
      if (kind === 'down') {
        const owned = owner.hit(raw) || (button === 'left' && owner.dragging());
        // A new physical down supersedes any missing release; never retain gesture ownership forever.
        overlayDown.delete(button);
        contentDown.delete(button);
        if (owned) overlayDown.add(button);
        else if (inCaptureTime) contentDown.add(button);
        return !owned;
      }
      const excluded = overlayDown.delete(button), content = contentDown.delete(button);
      if (excluded) return false;
      return content || (!owner.dragging() && !owner.hit(raw));
    },
    move(raw: Point): boolean {
      if (!owner) return true;
      if (overlayDown.size || owner.dragging()) return false;
      return contentDown.size > 0 || !owner.hit(raw);
    },
    wheel(raw: Point): boolean {
      return !owner || (!overlayDown.size && !owner.dragging() && !owner.hit(raw));
    },
  };
}
