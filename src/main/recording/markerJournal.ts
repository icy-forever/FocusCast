import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { ManualMarkerSchema, MAX_MANUAL_MARKERS, type ManualMarker } from '../../domain/model';

const JOURNAL = 'recording-markers.jsonl';
const MAX_BYTES = 2 * 1024 * 1024;

/** Locally write only user-created flags. The recorder serializes these with each session. */
export async function appendRecordingMarker(dir: string, marker: ManualMarker): Promise<void> {
  const file = join(dir, JOURNAL);
  const handle = await open(file, constants.O_APPEND | constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!(await handle.stat()).isFile() || await realpath(file) !== file) throw new Error('Invalid marker journal file');
    await handle.appendFile(JSON.stringify(marker) + '\n', 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
}

/** Keep later valid flags if a power cut left a partial or otherwise invalid line. */
export async function readRecordingMarkers(dir: string): Promise<ManualMarker[]> {
  const file = join(dir, JOURNAL);
  if (await realpath(file) !== file) return [];
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) return [];
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read({ buffer, length: buffer.length, position: 0 });
    const markers: ManualMarker[] = [];
    const ids = new Set<string>();
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      if (!line.trim()) continue;
      let marker: unknown;
      try { marker = JSON.parse(line); } catch { continue; }
      const parsed = ManualMarkerSchema.safeParse(marker);
      if (!parsed.success || ids.has(parsed.data.id)) continue;
      markers.push(parsed.data);
      ids.add(parsed.data.id);
      if (markers.length === MAX_MANUAL_MARKERS) break;
    }
    return markers.sort((a, b) => a.t - b.t); // stable for truly simultaneous flags
  } finally { await handle.close(); }
}
