// Experimental runner only; intentionally not imported by the application.
import { writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { buildCandidate, buildCurrent, compareMap, evidence, locate, measure, time } from '../../docs/experiments/dotcue-26/experiment';
import { boundaries, duration, events, tasks } from '../../docs/experiments/dotcue-26/fixture';

describe('#26 creation experiments (synthetic and off by default)', () => {
  it('orders same-position events and lands on the exact source instant under 2× and cuts', () => {
    const result = locate({ x: .37, y: .34 }, 4.55);
    expect(result.entries.map(x => x.id)).toEqual(['option-1', 'option-2', 'option-3']);
    for (const entry of result.entries) expect(time.toSource(entry.output)).toBeCloseTo(entry.t, 12);
    expect(time.toOutput(6.22)).toBeNull();
    expect(locate({ x: .37, y: .34 }, 6.6).entries).toEqual([]);
  });
  it('refuses stale overlay after scroll, uncertain surface, geometry-only change and old editor return', () => {
    const p = { x: .37, y: .34 };
    expect(locate(p, 5.45).state).toBe('uncertain');
    expect(locate(p, 7.87).state).toBe('uncertain');
    expect(locate(p, 4.55, []).state).toBe('uncertain');
    expect(locate(p, 8.03, boundaries.slice(0, 5)).state).toBe('uncertain');
    expect(locate(p, 6.84, boundaries.slice(0, 2), events).state).toBe('uncertain'); // wheel veto independent of hints
    expect(locate({ x: .83, y: .18 }, 10.91).entries.map(v => v.id)).toEqual(['return']);
    expect(tasks.map(compareMap).filter(t => t.naiveWrong).length).toBeGreaterThanOrEqual(3);
  });
  it('keeps the original baseline immutable, preserves manual segment, resets at switches and is order independent', () => {
    const current = buildCurrent(), snapshot = JSON.stringify(current.zoomSegments);
    const candidate = buildCandidate(current);
    const ts = [1.27, 6.88, 2.57, 8.07, 4.17, 12.22];
    const originalOrder = ts.map(candidate.view);
    expect([...ts].reverse().map(candidate.view).reverse()).toEqual(originalOrder);
    expect(candidate.view(8.05).scale).toBe(1);
    expect(candidate.view(10.2).scale).toBe(1);
    expect(candidate.view(5.45).scale).toBe(1);
    expect(current.zoomSegments.find(s => s.id === 'manual-hold')?.origin).toBe('manual');
    for (let i = 0; i <= 87; i++) {
      const t = 11.35 + i / 60;
      expect(candidate.view(t)).toEqual(current.view(t));
    }
    expect(JSON.stringify(current.zoomSegments)).toBe(snapshot);
    expect(buildCandidate(current, []).view(2)).toEqual(current.view(2));
    expect(buildCandidate(current, []).view(11.8)).toEqual(current.view(11.8));
  });
  it('measures goals, not just snapshots; viewport limits and unavoidable failure are reported', () => {
    const result = evidence();
    for (const v of result.variants) {
      expect(v.sampled).toHaveLength(duration * 60);
      expect(v.byGoal.every(x => x.frames > 0 && x.missed <= x.frames)).toBe(true);
      expect(v.sampled.every(p => Number.isFinite(p.cx) && Number.isFinite(p.cy) && p.scale >= 1 && p.scale <= 5)).toBe(true);
    }
    const current = result.variants[1]!, candidate = result.variants[2]!;
    expect(current.byGoal.find(g => g.id === 'drag')!.missed).toBeGreaterThan(0);
    expect(candidate.byGoal.find(g => g.id === 'drag')!.missed).toBeLessThan(current.byGoal.find(g => g.id === 'drag')!.missed);
    expect(candidate.spuriousFrames).toBeLessThan(current.spuriousFrames);
  });
  it('produces machine-readable evidence on explicit opt-in', () => {
    const outputPath = process.env.DOTCUE26_EVIDENCE;
    if (!outputPath) return;
    const data = evidence();
    function bench(fn: () => unknown, count: number, inner = 1) {
      for (let i = 0; i < 10; i++) fn();
      const ms = Array.from({ length: count }, () => {
        const start = performance.now();
        for (let j = 0; j < inner; j++) fn();
        return (performance.now() - start) / inner;
      }).sort((a, b) => a - b);
      return { count, operationsPerSample: inner, p50Ms: ms[Math.ceil(count * .5) - 1], p95Ms: ms[Math.ceil(count * .95) - 1] };
    }
    const baseline = buildCurrent();
    const candidate = buildCandidate(baseline);
    const result = {
      environment: { node: process.version, platform: process.platform, release: release(), cpu: cpus()[0]?.model },
      latency: {
        mapAndTimelineAllTasks: bench(() => tasks.map(compareMap), 60, 100),
        currentTrajectoryBuild: bench(buildCurrent, 60),
        candidatePlanAfterBaseline: bench(() => buildCandidate(baseline), 60),
        candidateIncludingBaseline: bench(() => buildCandidate(buildCurrent()), 60),
        current840FrameScore: bench(() => measure(baseline.view), 60),
        candidate840FrameScore: bench(() => measure(candidate.view), 60),
      },
      ...data,
    };
    writeFileSync(outputPath, JSON.stringify(result));
    expect(result.map.length).toBe(tasks.length);
  });
});
