import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InputEvent } from '../../domain/input/events';
import { createEventLogHeader, EVENT_LOG_VERSION, parseEventLog, serializeLogLine } from './eventLog';
import { createEventLogWriter } from './eventLogWriter';

const header = createEventLogHeader({ kind: 'monitor', rect: { x: 0, y: 0, width: 2560, height: 1440 } }, 1, true);

const sample: InputEvent[] = [
  { t: 0, type: 'cursorShape', shape: 'arrow' },
  { t: 0, type: 'move', x: 0.5, y: 0.5, outside: false },
  { t: 0.012345, type: 'move', x: -0.01, y: 1.2, outside: true },
  { t: 0.5, type: 'down', button: 'left', x: 0.25, y: 0.75, outside: false },
  { t: 0.6, type: 'up', button: 'left', x: 0.25, y: 0.75, outside: false },
  { t: 0.7, type: 'wheel', dx: 0, dy: 2, x: 0.25, y: 0.75, outside: false },
  { t: 0.8, type: 'key', action: 'down', code: 'KeyS', mods: { ctrl: true, alt: false, shift: false, meta: false } },
  { t: 0.9, type: 'windowRect', x: -100, y: 50, w: 800, h: 600 },
];

const toText = (lines: unknown[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join('');

describe('parseEventLog', () => {
  it('parses a header and every event type', () => {
    const result = parseEventLog(toText([header, ...sample]));
    expect(result.errors).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.header).toEqual(header);
    expect(result.events).toEqual(sample);
  });

  it('tolerates a cut-off last line', () => {
    const text = toText([header, ...sample]) + '{"t":1.0,"type":"move","x":0.4';
    const result = parseEventLog(text);
    expect(result.truncated).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.events).toHaveLength(sample.length);
  });

  it('accepts CRLF, a BOM, blank lines and a missing final newline', () => {
    const text = `\uFEFF${JSON.stringify(header)}\r\n\r\n${JSON.stringify(sample[1])}\r\n${JSON.stringify(sample[3])}`;
    const result = parseEventLog(text);
    expect(result.errors).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.events).toEqual([sample[1], sample[3]]);
  });

  it('reports invalid lines with their line numbers and keeps the rest', () => {
    const text = toText([
      header,
      sample[1],
      { t: 1, type: 'move', x: 'a', y: 0, outside: false },
      { t: 1, type: 'teleport' },
      { t: -1, type: 'cursorShape', shape: 'arrow' },
      { t: 1, type: 'cursorShape', shape: 'crosshair' },
      sample[3],
    ]) + 'not json\n';
    const result = parseEventLog(text);
    expect(result.events).toEqual([sample[1], sample[3]]);
    expect(result.errors.map((e) => [e.line, e.kind])).toEqual([
      [3, 'schema'],
      [4, 'schema'],
      [5, 'schema'],
      [6, 'schema'],
      [8, 'syntax'],
    ]);
    expect(result.truncated).toBe(false);
  });

  it('reports a missing or invalid header but still returns events', () => {
    const noHeader = parseEventLog(toText([sample[1]]));
    expect(noHeader.header).toBeNull();
    expect(noHeader.errors[0]).toMatchObject({ line: 1, kind: 'header' });
    expect(noHeader.events).toEqual([sample[1]]);

    const badHeader = parseEventLog(toText([{ type: 'header', version: 1 }, sample[1]]));
    expect(badHeader.header).toBeNull();
    expect(badHeader.errors[0]).toMatchObject({ line: 1, kind: 'header' });
    expect(badHeader.events).toEqual([sample[1]]);
  });

  it('flags a newer format version', () => {
    const result = parseEventLog(toText([{ ...header, version: EVENT_LOG_VERSION + 1 }, sample[1]]));
    expect(result.header?.version).toBe(EVENT_LOG_VERSION + 1);
    expect(result.errors).toEqual([expect.objectContaining({ line: 1, kind: 'version' })]);
    expect(result.events).toEqual([sample[1]]);
  });

  it('sorts out-of-order events stably and says so', () => {
    const a: InputEvent = { t: 1, type: 'move', x: 0.1, y: 0.1, outside: false };
    const b: InputEvent = { t: 0.5, type: 'move', x: 0.2, y: 0.2, outside: false };
    const c: InputEvent = { t: 1, type: 'down', button: 'left', x: 0.1, y: 0.1, outside: false };
    const result = parseEventLog(toText([header, a, b, c]));
    expect(result.events).toEqual([b, a, c]);
    expect(result.errors).toEqual([expect.objectContaining({ line: 3, kind: 'order' })]);
  });

  it('parses a window-capture header', () => {
    const windowHeader = createEventLogHeader(
      { kind: 'window', hwnd: '393726', initialRect: { x: 10, y: 20, width: 800, height: 600 } },
      1,
      false,
    );
    expect(parseEventLog(toText([windowHeader])).header).toEqual(windowHeader);
  });

  it('reads back what serializeLogLine writes', () => {
    const text = [header, ...sample].map((v) => `${serializeLogLine(v)}\n`).join('');
    expect(parseEventLog(text)).toEqual({ header, events: sample, errors: [], truncated: false });
  });
});

describe('createEventLogWriter', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'focuscast-eventlog-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the header at once and events on flush, in order', async () => {
    const path = join(dir, 'events.jsonl');
    const writer = await createEventLogWriter(path, header, { flushIntervalMs: 60_000 });
    expect(parseEventLog(await readFile(path, 'utf8')).header).toEqual(header);
    for (const event of sample) writer.write(event);
    expect(writer.eventCount).toBe(sample.length);
    expect(parseEventLog(await readFile(path, 'utf8')).events).toEqual([]);
    await writer.flush();
    expect(parseEventLog(await readFile(path, 'utf8')).events).toEqual(sample);
    await writer.close();
    const final = parseEventLog(await readFile(path, 'utf8'));
    expect(final.errors).toEqual([]);
    expect(final.events).toEqual(sample);
  });

  it('flushes on its own within the flush interval', async () => {
    const path = join(dir, 'events.jsonl');
    const writer = await createEventLogWriter(path, header, { flushIntervalMs: 20 });
    writer.write(sample[0] as InputEvent);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(parseEventLog(await readFile(path, 'utf8')).events).toEqual([sample[0]]);
    await writer.close();
  });

  it('flushes early when the buffer is full', async () => {
    const path = join(dir, 'events.jsonl');
    const writer = await createEventLogWriter(path, header, { flushIntervalMs: 60_000, maxBufferBytes: 100 });
    for (const event of sample) writer.write(event);
    await writer.flush();
    expect(parseEventLog(await readFile(path, 'utf8')).events).toEqual(sample);
    await writer.close();
  });

  it('ignores writes after close and closes idempotently', async () => {
    const path = join(dir, 'events.jsonl');
    const writer = await createEventLogWriter(path, header);
    writer.write(sample[0] as InputEvent);
    const closing = writer.close();
    expect(writer.close()).toBe(closing);
    await closing;
    writer.write(sample[1] as InputEvent);
    expect(writer.eventCount).toBe(1);
    expect(parseEventLog(await readFile(path, 'utf8')).events).toEqual([sample[0]]);
  });

  it('never overwrites an existing log', async () => {
    const path = join(dir, 'events.jsonl');
    await writeFile(path, 'existing\n');
    await expect(createEventLogWriter(path, header)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(path, 'utf8')).toBe('existing\n');
  });
});
