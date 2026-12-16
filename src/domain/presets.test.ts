import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createDefaultProject, createDefaultStyle } from './model';
import { applyPreset, BUILTIN_PRESETS, changePresetLibrary, emptyPresetLibrary, parsePreset, PresetLibrarySchema, serializePreset } from './presets';

describe('independent style presets', () => {
  it('provides six read-only styles and never changes separate tracks', () => {
    expect(BUILTIN_PRESETS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(BUILTIN_PRESETS.map((p) => p.id)).size).toBe(BUILTIN_PRESETS.length);
    expect(Object.isFrozen(BUILTIN_PRESETS[0]?.style.frame)).toBe(true);
    const library = emptyPresetLibrary();
    const id = BUILTIN_PRESETS[0]!.id;
    expect(changePresetLibrary(library, { type: 'delete', id }, () => 'x').ok).toBe(false);
    expect(changePresetLibrary(library, { type: 'rename', id, name: 'mine' }, () => 'x').ok).toBe(false);
    const project = createDefaultProject({ duration: 12, media: { screen: 'screen.mp4' },
      inputLogRef: 'events.jsonl', sourceFrame: { width: 1920, height: 1080 } });
    project.cutRanges.push({ id: 'cut', start: 2, end: 3 });
    project.layoutSegments.push({ id: 'layout', layout: 'split', start: 3, end: 7 });
    const applied = applyPreset(project, BUILTIN_PRESETS[4]!);
    expect(applied.style.aspect).toBe('9:16');
    expect(applied.style).not.toBe(BUILTIN_PRESETS[4]!.style);
    expect({ ...applied, style: project.style }).toEqual(project);
    expect(applied.cutRanges).toBe(project.cutRanges);
    expect(applied.layoutSegments).toBe(project.layoutSegments);
  });

  it('round-trips the entire Style and custom id across valid generated presets', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 50 }),
      fc.array(fc.integer({ min: 0, max: 15 }), { minLength: 6, maxLength: 6 }).map((digits) => digits.map((n) => n.toString(16)).join('')),
      fc.boolean(), (i, n, rgb, light) => {
        const style = createDefaultStyle();
        style.aspect = (['16:9', '9:16', '1:1', '4:3', 'original'] as const)[i % 5]!;
        style.frame.padding = n / 1000;
        style.background = { type: 'solid', color: `#${rgb}` };
        style.keystroke.theme = light ? 'light' : 'dark';
        const original = { id: `test-${i}`, name: `预设 ${i}`, builtin: false, style };
        const parsed = parsePreset(serializePreset(original));
        expect(parsed).toEqual({ ok: true, preset: original });
        const result = changePresetLibrary(emptyPresetLibrary(), { type: 'import', preset: original }, () => 'unused');
        expect(result.ok).toBe(true);
        if (result.ok) expect(PresetLibrarySchema.parse(result.library).custom).toEqual([original]);
      }), { numRuns: 100, seed: 4014 });
  });

  it('rejects invalid changes without mutating saved values and clears a deleted default', () => {
    const picked = { type: 'save', name: '风格', style: createDefaultStyle() } as const;
    const saved = changePresetLibrary(emptyPresetLibrary(), picked, () => 'owned');
    if (!saved.ok) throw Error(saved.message);
    const assigned = changePresetLibrary(saved.library, { type: 'default', id: 'owned' }, () => 'x');
    if (!assigned.ok) throw Error(assigned.message);
    expect(parsePreset('{"style":23}').ok).toBe(false);
    expect(changePresetLibrary(assigned.library, { type: 'save', name: 'new', style: picked.style }, () => 'owned').ok).toBe(false);
    expect(assigned.library.defaultId).toBe('owned');
    const removed = changePresetLibrary(assigned.library, { type: 'delete', id: 'owned' }, () => 'x');
    expect(removed).toEqual({ ok: true, library: emptyPresetLibrary() });
  });
});
