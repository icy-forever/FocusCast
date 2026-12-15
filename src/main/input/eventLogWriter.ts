/**
 * Buffered JSONL writer for events.jsonl (Requirement 27.3: a crash loses at most the last
 * flush interval of input events).
 *
 * Lines are buffered in memory and written in order every `flushIntervalMs` (250 ms), when the
 * buffer exceeds `maxBufferBytes`, and on close. Writes are serialized on one promise chain, so
 * the file always holds a prefix of the written lines. The data is fsync'ed every
 * `syncIntervalMs` (2 s) and on close, which bounds the loss on power failure as well.
 *
 * The file is created with the `wx` flag: an existing events.jsonl is never overwritten.
 * The writer never logs line contents (key codes are private, Requirement 27.7).
 */
import { open, type FileHandle } from 'node:fs/promises';
import type { InputEvent } from '../../domain/input/events';
import { serializeLogLine, type EventLogHeader } from './eventLog';

export interface EventLogWriterOptions {
  readonly flushIntervalMs?: number;
  readonly syncIntervalMs?: number;
  readonly maxBufferBytes?: number;
}

export interface EventLogWriter {
  /** Queues one event. Ignored after close() or after a write error. */
  write(event: InputEvent): void;
  /** Writes all queued lines. Resolves when they are in the file. */
  flush(): Promise<void>;
  /** Flushes, fsyncs and closes the file. Idempotent. Rejects with the first write error, if any. */
  close(): Promise<void>;
  /** Number of events accepted by write(). */
  readonly eventCount: number;
  /** First write error, if any. Later events are dropped once this is set. */
  readonly error: Error | null;
}

const DEFAULTS = { flushIntervalMs: 250, syncIntervalMs: 2000, maxBufferBytes: 256 * 1024 } as const;

/** Creates `path` (must not exist) and writes the header line immediately. */
export async function createEventLogWriter(
  path: string,
  header: EventLogHeader,
  options: EventLogWriterOptions = {},
): Promise<EventLogWriter> {
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULTS.flushIntervalMs;
  const syncIntervalMs = options.syncIntervalMs ?? DEFAULTS.syncIntervalMs;
  const maxBufferBytes = options.maxBufferBytes ?? DEFAULTS.maxBufferBytes;

  const file: FileHandle = await open(path, 'wx');
  try {
    await file.write(`${serializeLogLine(header)}\n`, null, 'utf8');
  } catch (error) {
    await file.close().catch(() => undefined);
    throw error;
  }

  let buffer: string[] = [];
  let bufferedBytes = 0;
  let eventCount = 0;
  let firstError: Error | null = null;
  let closed = false;
  let closing: Promise<void> | null = null;
  let chain: Promise<void> = Promise.resolve();
  let unsynced = false;
  let lastSync = Date.now();

  const fail = (error: unknown) => {
    firstError ??= error instanceof Error ? error : new Error(String(error));
    buffer = [];
    bufferedBytes = 0;
  };

  const flushNow = (): Promise<void> => {
    if (buffer.length === 0 || firstError) return chain;
    const data = buffer.join('');
    buffer = [];
    bufferedBytes = 0;
    chain = chain.then(async () => {
      if (firstError) return;
      try {
        await file.write(data, null, 'utf8');
        unsynced = true;
        if (Date.now() - lastSync >= syncIntervalMs) {
          await file.datasync();
          unsynced = false;
          lastSync = Date.now();
        }
      } catch (error) {
        fail(error);
      }
    });
    return chain;
  };

  const timer = setInterval(() => void flushNow(), flushIntervalMs);
  timer.unref?.();

  return {
    write(event) {
      if (closed || firstError) return;
      const line = `${serializeLogLine(event)}\n`;
      buffer.push(line);
      bufferedBytes += line.length;
      eventCount++;
      if (bufferedBytes >= maxBufferBytes) void flushNow();
    },
    flush: () => flushNow(),
    close() {
      if (closing) return closing;
      closed = true;
      clearInterval(timer);
      closing = (async () => {
        await flushNow();
        try {
          if (unsynced && !firstError) await file.datasync();
        } catch (error) {
          fail(error);
        }
        await file.close().catch((error: unknown) => fail(error));
        if (firstError) throw firstError;
      })();
      return closing;
    },
    get eventCount() {
      return eventCount;
    },
    get error() {
      return firstError;
    },
  };
}
