import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createDefaultStyle } from '../../domain/model';
import { createPresetService } from './presets';

it('saves a chosen default, round-trips a JSON file, refuses a conflict and retains corrupt local data', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'focuscast-presets-'));
  try {
    const file = path.join(dir, 'style.json');
    const exchange = path.join(dir, 'exported.json');
    const invalid = path.join(dir, 'invalid.json');
    const store = createPresetService(file);
    const style = createDefaultStyle();
    style.aspect = '9:16';
    const saved = await store.mutate({ type: 'save', name: '测试样式', style });
    if (!saved.ok) throw Error(saved.message);
    const entry = saved.list.presets.find((x) => !x.builtin)!;
    expect((await store.mutate({ type: 'default', id: entry.id })).ok).toBe(true);
    expect(await createPresetService(file).defaultStyle()).toEqual(style);
    expect((await store.exportTo(entry.id, exchange)).ok).toBe(true);
    expect((await store.exportTo(entry.id, exchange)).ok).toBe(false);
    const other = createPresetService(path.join(dir, 'other.json'));
    const imported = await other.importFrom(exchange);
    if (!imported.ok) throw Error(imported.message);
    expect(imported.list.presets.at(-1)).toEqual(entry);
    await writeFile(invalid, '{"look":"a"}');
    expect((await other.importFrom(invalid)).ok).toBe(false);
    expect(await other.list()).toEqual({ ok: true, list: imported.list });
    await writeFile(file, 'malformed original');
    const corrupt = createPresetService(file);
    expect((await corrupt.mutate({ type: 'save', name: 'new', style })).ok).toBe(false);
    expect(await readFile(file, 'utf8')).toBe('malformed original');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
