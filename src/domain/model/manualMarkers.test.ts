import { describe, expect, it } from 'vitest';
import { createDefaultProject, parseProject } from '../model';
import { fc } from '../../shared/testing/pbt';

const p = () => createDefaultProject({ media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl',
  duration: 600, sourceFrame: { width: 640, height: 360 } });
const flag = (t: number, id = 'manual1') => ({ t, id, label: '标记' });

describe('optional source-time recording markers', () => {
  it('does not insert a field into older projects', () => {
    expect(parseProject(p())).toMatchObject({ ok: true, project: p() });
    expect(p()).not.toHaveProperty('manualMarkers');
  });
  it('accepts endpoints and distinct same-timestamp flags while rejecting corrupt flags', () => {
    expect(parseProject({ ...p(), manualMarkers: [flag(0), flag(0, 'manual2'), flag(600, 'tail')] }).ok).toBe(true);
    for (const markers of [[flag(-.001)], [flag(601)], [flag(Infinity)], [flag(.1), flag(.2)],
      [flag(.2), flag(.1, 'earlier')], [{ ...flag(.1), coord: [3, 4] }]]) {
      expect(parseProject({ ...p(), manualMarkers: markers }).ok).toBe(false);
    }
    const project = p();
    project.cutRanges = [{ start: 0, end: 1, id: 'manual1' }];
    project.manualMarkers = [flag(.1)];
    expect(parseProject(project).ok).toBe(false);
  });
  it('round-trips any sorted valid millisecond timestamps without changing IDs or labels', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 600_000 }), { maxLength: 100 }), (times) => {
      const project = p();
      project.manualMarkers = [...times].sort((a, b) => a - b).map((ms, i) => flag(ms / 1000, 'manual-' + i));
      expect(parseProject(JSON.parse(JSON.stringify(project)))).toEqual({ ok: true, project });
    }));
  });
});
