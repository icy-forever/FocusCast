import { appendFile, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { appendRecordingMarker, readRecordingMarkers } from './markerJournal';

it('persists synthetic flags independently and salvages complete rows after a torn row', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marker-journal-'));
  try {
    const a = { id: 'one', label: '标记 01', t: 1.239 };
    const b = { id: 'two', label: '标记 02', t: 1.239 };
    await appendRecordingMarker(dir, a);
    await appendFile(join(dir, 'recording-markers.jsonl'), '{"id":"interrupted"\n');
    await appendRecordingMarker(dir, b);
    await appendRecordingMarker(dir, a); // do not duplicate a stable project mark on reread
    expect(await readRecordingMarkers(dir)).toEqual([a, b]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.runIf(process.platform !== 'win32')('does not read or write through a journal symlink', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'marker-journal-link-'));
  try {
    const target = join(dir, 'independent.txt');
    await writeFile(target, 'unmodified');
    await symlink(target, join(dir, 'recording-markers.jsonl'));
    await expect(appendRecordingMarker(dir, { id: 'one', label: 'mark', t: 1 })).rejects.toThrow();
    expect(await readRecordingMarkers(dir)).toEqual([]);
    expect(await readFile(target, 'utf8')).toBe('unmodified');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
