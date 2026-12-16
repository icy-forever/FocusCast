import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';
import { gifArgs, makeRawArgs, mixFilter, planExport, tempoFilters } from './ffmpeg';

function project() {
  const p = createDefaultProject({ duration: 7.13, media: { screen: 'media/screen.mp4' },
    inputLogRef: 'events.jsonl', sourceFrame: { width: 1920, height: 1080 } });
  p.style.aspect = '9:16';
  p.cutRanges = [{ id: 'cut', start: 2, end: 4 }];
  p.speedRanges = [{ id: 'fast', start: 4, end: 6, speed: 2 }];
  return p;
}

describe('offline export plan', () => {
  it('uses the short edge, maps cuts and speeds, and rounds duration to within one frame', () => {
    const plan = planExport(project(), { format: 'mp4', shortEdge: 1080, fps: 60, quality: 'high', muteSpeed: false });
    expect(plan.width).toBe(1080);
    expect(plan.height).toBe(1920);
    expect(plan.output).toBeCloseTo(4.13, 10);
    expect(plan.frames).toBe(248);
    expect(plan.frames / plan.fps - plan.output).toBeLessThan(1 / plan.fps);
  });

  it('uses cascaded pitch-preserving filters and only applies fades at actual cuts', () => {
    expect(tempoFilters(0.25)).toEqual(['atempo=0.5', 'atempo=0.5']);
    expect(tempoFilters(8)).toEqual(['atempo=2', 'atempo=2', 'atempo=2']);
    expect(tempoFilters(1)).toEqual([]);
    expect(() => tempoFilters(0)).toThrow(RangeError);
    const p = project();
    const plan = planExport(p, { format: 'mp4', shortEdge: 720, fps: 30, quality: 'standard', muteSpeed: true });
    const text = mixFilter(plan.time.pieces(), p.duration, [{ path: 'local.wav', volume: 1.35 }], true, true);
    expect(text).toContain('volume=1.35');
    expect(text.match(/afade=/g)).toHaveLength(2);
    expect(text).toContain('atempo=2,volume=0');
    expect(text).not.toContain('local.wav');
    expect(text).toContain('[edited][click]');
  });

  it('selects H.264/AAC or a separate looped GIF palette encode without a shell', () => {
    const mp4 = { format: 'mp4', shortEdge: 720, fps: 30, quality: 'high', muteSpeed: false } as const;
    const args = makeRawArgs(planExport(project(), mp4), mp4, 'output.mp4', { encoder: 'libx264', audio: [], filter: 'mix.txt' });
    expect(args).toContain('libx264');
    expect(args).toContain('aac');
    expect(args).toContain('[mixed]');
    expect(args).toContain('pipe:0');
    const gif = gifArgs(480, 'frames.mkv', 'palette.png', 'output.gif');
    expect(gif.palette.join(' ')).toContain('palettegen');
    expect(gif.encode.join(' ')).toContain('paletteuse');
    expect(gif.encode).toContain('-loop');
  });
});
