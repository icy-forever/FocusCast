export interface NumericRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface NumberGesture {
  readonly start: number;
  readonly lastX: number;
  readonly raw: number;
  readonly value: number;
}

const clamp = (x: number, r: NumericRange) => Math.min(r.max, Math.max(r.min, x));

export function numberGesture(value: number, x: number): NumberGesture {
  return { start: value, lastX: x, raw: value, value };
}

/** Integrate relative deltas so holding or releasing Shift mid-drag never teleports the thumb. */
export function dragNumber(g: NumberGesture, clientX: number, trackWidth: number, fine: boolean, r: NumericRange): NumberGesture {
  if (!(trackWidth > 0) || clientX === g.lastX) return g;
  const delta = (clientX - g.lastX) / trackWidth * (r.max - r.min) * (fine ? 0.1 : 1);
  const raw = clamp(g.raw + delta, r);
  // Quantize relative to start, not the origin of the range. Old 3.437× values round-trip.
  const steps = Math.round((raw - g.start) / r.step + 1e-9);
  const value = clamp(steps === 0 ? g.start : Number((g.start + steps * r.step).toPrecision(14)), r);
  return { ...g, lastX: clientX, raw, value: raw === r.min || raw === r.max ? raw : value };
}

export function keyNumber(value: number, key: string, fine: boolean, r: NumericRange): number | undefined {
  if (key === 'Home') return r.min;
  if (key === 'End') return r.max;
  const direction = key === 'ArrowLeft' || key === 'ArrowDown' || key === 'PageDown' ? -1
    : key === 'ArrowRight' || key === 'ArrowUp' || key === 'PageUp' ? 1 : 0;
  if (!direction) return undefined;
  const count = key.startsWith('Page') ? 100 : fine ? 1 : 10;
  return clamp(Number((value + direction * count * r.step).toPrecision(14)), r);
}
