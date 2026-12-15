/**
 * Input_Event_Log file format (`events.jsonl`) and its parser.
 *
 * JSON Lines, UTF-8, one object per line, every line terminated by "\n":
 *   line 1:  {"type":"header","version":1,"capture":{...},"dpiScale":1,"keyboard":false}
 *   line 2+: InputEvent objects (src/domain/input/events.ts) in non-decreasing `t` order;
 *            events with equal `t` keep the order in which they happened.
 *
 * Event fields:
 *   - `t`: Source_Time in seconds (pauses excluded), rounded to 1 µs.
 *   - `x`, `y`: capture space, i.e. normalized to the full captured frame before crop, rounded to
 *     6 decimals. Values outside [0, 1) are kept and flagged `outside: true` (Requirement 4.8).
 *     For window capture they are relative to the window rect in effect at `t`.
 *   - wheel `dx`/`dy`: wheel notches (1 = WHEEL_DELTA = 120 units). Positive `dy` scrolls down,
 *     positive `dx` scrolls right.
 *   - key `code`: names from ./keycodes.ts. Only present when the header says `keyboard: true`.
 *   - windowRect `x`/`y`/`w`/`h`: the captured window area in physical virtual-desktop px.
 *
 * The writer flushes every 250 ms, so after a crash the last line may be cut off; the parser
 * reports that as `truncated` instead of an error.
 */
import { z } from 'zod';
import type { CursorShape, InputEvent, MouseButton } from '../../domain/input/events';
import type { Rect } from '../../domain/coords';

export const EVENT_LOG_VERSION = 1;

export type EventLogCapture =
  | { readonly kind: 'monitor' | 'region'; readonly rect: Rect }
  | { readonly kind: 'window'; readonly hwnd: string; readonly initialRect: Rect };

export interface EventLogHeader {
  readonly type: 'header';
  readonly version: number;
  /** The captured area at start, physical virtual-desktop px. */
  readonly capture: EventLogCapture;
  /** Multiplier from hook units to physical px used when the log was written (1 on Windows). */
  readonly dpiScale: number;
  /** Whether keyboard recording was enabled (Requirements 4.6, 4.7). */
  readonly keyboard: boolean;
}

export function createEventLogHeader(capture: EventLogCapture, dpiScale: number, keyboard: boolean): EventLogHeader {
  return { type: 'header', version: EVENT_LOG_VERSION, capture, dpiScale, keyboard };
}

/** One JSONL line (without the newline). */
export function serializeLogLine(value: EventLogHeader | InputEvent): string {
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

const finite = z.number().refine(Number.isFinite, 'must be a finite number');
const time = finite.refine((v) => v >= 0, 'must be >= 0');
const positive = finite.refine((v) => v > 0, 'must be > 0');

const RectSchema = z.object({ x: finite, y: finite, width: positive, height: positive });

const HeaderSchema = z.object({
  type: z.literal('header'),
  version: z.number().int().positive(),
  capture: z.discriminatedUnion('kind', [
    z.object({ kind: z.enum(['monitor', 'region']), rect: RectSchema }),
    z.object({ kind: z.literal('window'), hwnd: z.string().regex(/^\d+$/), initialRect: RectSchema }),
  ]),
  dpiScale: positive,
  keyboard: z.boolean(),
});

const buttons = z.enum(['left', 'right', 'middle'] satisfies MouseButton[]);
const shapes = z.enum(['arrow', 'ibeam', 'hand', 'resize', 'wait'] satisfies CursorShape[]);

const EventSchema = z.discriminatedUnion('type', [
  z.object({ t: time, type: z.literal('move'), x: finite, y: finite, outside: z.boolean() }),
  z.object({ t: time, type: z.enum(['down', 'up']), button: buttons, x: finite, y: finite, outside: z.boolean() }),
  z.object({ t: time, type: z.literal('wheel'), dx: finite, dy: finite, x: finite, y: finite, outside: z.boolean() }),
  z.object({ t: time, type: z.literal('cursorShape'), shape: shapes }),
  z.object({
    t: time,
    type: z.literal('key'),
    action: z.enum(['down', 'up']),
    code: z.string().min(1),
    mods: z.object({ ctrl: z.boolean(), alt: z.boolean(), shift: z.boolean(), meta: z.boolean() }),
  }),
  z.object({ t: time, type: z.literal('windowRect'), x: finite, y: finite, w: positive, h: positive }),
]);

// ---------------------------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------------------------

export interface EventLogParseError {
  /** 1-based line number. */
  readonly line: number;
  readonly kind: 'syntax' | 'schema' | 'header' | 'version' | 'order';
  readonly message: string;
}

export interface ParsedEventLog {
  /** Null when line 1 is missing or is not a valid header. */
  readonly header: EventLogHeader | null;
  /** Valid events sorted by `t` (stable). Invalid lines are skipped and listed in `errors`. */
  readonly events: InputEvent[];
  readonly errors: EventLogParseError[];
  /** True when the last line had no newline and could not be parsed (writer interrupted). */
  readonly truncated: boolean;
}

/**
 * Parses an events.jsonl file. Never throws. Blank lines are ignored; CRLF and a UTF-8 BOM are
 * accepted. A version newer than EVENT_LOG_VERSION is reported as a `version` error, and the
 * events are still parsed best-effort.
 */
export function parseEventLog(text: string): ParsedEventLog {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = source.split('\n');
  const endsWithNewline = source.endsWith('\n');
  if (endsWithNewline) lines.pop();

  const errors: EventLogParseError[] = [];
  const events: InputEvent[] = [];
  let header: EventLogHeader | null = null;
  let truncated = false;
  let outOfOrderLine: number | null = null;
  let lastT = -Infinity;

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === '') return;
    const isLast = index === lines.length - 1;

    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      if (isLast && !endsWithNewline) {
        truncated = true;
      } else {
        errors.push({ line: lineNo, kind: 'syntax', message: describe(error) });
      }
      return;
    }

    if (lineNo === 1 && isRecord(value) && value['type'] === 'header') {
      const parsed = HeaderSchema.safeParse(value);
      if (!parsed.success) {
        errors.push({ line: lineNo, kind: 'header', message: formatIssues(parsed.error) });
        return;
      }
      header = parsed.data;
      if (parsed.data.version > EVENT_LOG_VERSION) {
        errors.push({
          line: lineNo,
          kind: 'version',
          message: `event log version ${parsed.data.version} is newer than supported version ${EVENT_LOG_VERSION}`,
        });
      }
      return;
    }
    if (lineNo === 1) {
      errors.push({ line: lineNo, kind: 'header', message: 'line 1 is not an event log header' });
    }

    const parsed = EventSchema.safeParse(value);
    if (!parsed.success) {
      // A cut-off line is never complete JSON, so a schema error is a real error even at the end.
      errors.push({ line: lineNo, kind: 'schema', message: formatIssues(parsed.error) });
      return;
    }
    const event = parsed.data as InputEvent;
    if (event.t < lastT && outOfOrderLine === null) outOfOrderLine = lineNo;
    lastT = Math.max(lastT, event.t);
    events.push(event);
  });

  if (outOfOrderLine !== null) {
    errors.push({ line: outOfOrderLine, kind: 'order', message: 'events are not in time order; they were sorted' });
    // Array.prototype.sort is stable, so equal timestamps keep file order.
    events.sort((a, b) => a.t - b.t);
  }

  return { header, events, errors, truncated };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
