import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CaptureCapabilities, CaptureSourceKind } from '../../shared/capture';
import { probeUiohook } from '../input/uiohookProbe';
import {
  createCapabilitiesCache,
  parseFfmpegVersion,
  parseFilterList,
  probeCaptureCapabilities,
  resolveFfmpegPath,
  selectCaptureBackend,
} from './capabilities';

/** Excerpt of `ffmpeg -hide_banner -filters` from the bundled FFmpeg 9.1 build (CRLF, as on Windows). */
const FILTERS_WITH_CAPTURE = [
  'Filters:',
  '  T.. = Timeline support',
  '  .S. = Slice threading',
  '  A = Audio input/output',
  '  V = Video input/output',
  '  N = Dynamic number and/or type of input/output',
  '  | = Source or sink filter',
  '  ------',
  ' TS aap               AA->A      Apply Affine Projection algorithm to first audio stream.',
  ' .. abench            A->A       Benchmark part of a filtergraph.',
  ' .S acrossover        A->N       Split audio into per-bands streams.',
  ' .. amix              N->A       Audio mixing.',
  ' .. anullsink         A->|       Do absolutely nothing with the input audio.',
  ' .. hwupload_cuda     V->V       Upload a system memory frame to a CUDA device.',
  ' .. ddagrab           |->V       Grab Windows Desktop images using Desktop Duplication API',
  ' .. gfxcapture        |->V       Capture graphics/screen content as a video source',
  ' .. nullsrc           |->V       Null video source, return unprocessed video frames.',
  '',
].join('\r\n');

/** Same table from a build without the Windows capture filters (e.g. a Linux build). */
const FILTERS_WITHOUT_CAPTURE = FILTERS_WITH_CAPTURE.split('\r\n')
  .filter((line) => !/ddagrab|gfxcapture/.test(line))
  .join('\n');

const VERSION_OUTPUT = [
  'ffmpeg version 9.1-essentials_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers',
  'built with gcc 15.2.0 (Rev8, Built by MSYS2 project)',
  '',
].join('\r\n');

const fakeHook = async () => ({ loaded: true });

describe('parseFilterList', () => {
  it('lists every filter row and none of the legend lines', () => {
    const names = parseFilterList(FILTERS_WITH_CAPTURE);
    expect([...names].sort()).toEqual(
      [
        'aap',
        'abench',
        'acrossover',
        'amix',
        'anullsink',
        'ddagrab',
        'gfxcapture',
        'hwupload_cuda',
        'nullsrc',
      ].sort(),
    );
  });

  it('reports the capture filters as missing when the build lacks them', () => {
    const names = parseFilterList(FILTERS_WITHOUT_CAPTURE);
    expect(names.has('gfxcapture')).toBe(false);
    expect(names.has('ddagrab')).toBe(false);
    expect(names.has('nullsrc')).toBe(true);
  });

  it('accepts the 3-character flag column of older FFmpeg releases', () => {
    const names = parseFilterList(' ..C ddagrab           |->V       Grab Windows Desktop images\n');
    expect(names).toEqual(new Set(['ddagrab']));
  });

  it('returns an empty set for empty or unrelated output', () => {
    expect(parseFilterList('').size).toBe(0);
    expect(parseFilterList('Unrecognized option \'filters\'.').size).toBe(0);
  });
});

describe('parseFfmpegVersion', () => {
  it('reads the version token from the first line', () => {
    expect(parseFfmpegVersion(VERSION_OUTPUT)).toBe('9.1-essentials_build-www.gyan.dev');
  });

  it('returns an empty string when the output is not ffmpeg -version', () => {
    expect(parseFfmpegVersion('something else')).toBe('');
  });
});

describe('selectCaptureBackend', () => {
  const kinds: readonly CaptureSourceKind[] = ['monitor', 'window', 'region'];
  const cases: ReadonlyArray<{
    gfxcapture: boolean;
    ddagrab: boolean;
    expected: Record<CaptureSourceKind, string | null>;
  }> = [
    {
      gfxcapture: true,
      ddagrab: true,
      expected: { monitor: 'gfxcapture', window: 'gfxcapture', region: 'ddagrab' },
    },
    {
      gfxcapture: false,
      ddagrab: true,
      expected: { monitor: 'ddagrab', window: null, region: 'ddagrab' },
    },
    {
      gfxcapture: true,
      ddagrab: false,
      expected: { monitor: 'gfxcapture', window: 'gfxcapture', region: null },
    },
    { gfxcapture: false, ddagrab: false, expected: { monitor: null, window: null, region: null } },
  ];

  for (const { gfxcapture, ddagrab, expected } of cases) {
    for (const kind of kinds) {
      it(`gfxcapture=${gfxcapture} ddagrab=${ddagrab}: ${kind} → ${expected[kind]}`, () => {
        expect(selectCaptureBackend({ gfxcapture, ddagrab }, kind)).toBe(expected[kind]);
      });
    }
  }
});

describe('resolveFfmpegPath', () => {
  const location = { appPath: resolve('project'), resourcesPath: resolve('app', 'resources') };

  it('uses resources/ffmpeg under the project root in development', () => {
    expect(resolveFfmpegPath({ ...location, isPackaged: false })).toBe(
      join(location.appPath, 'resources', 'ffmpeg', 'ffmpeg.exe'),
    );
  });

  it('uses <resourcesPath>/ffmpeg when packaged', () => {
    expect(resolveFfmpegPath({ ...location, isPackaged: true })).toBe(
      join(location.resourcesPath, 'ffmpeg', 'ffmpeg.exe'),
    );
  });
});

describe('probeCaptureCapabilities', () => {
  it('reports a missing executable as an error instead of throwing', async () => {
    const ffmpegPath = resolve('does-not-exist', 'ffmpeg.exe');
    const caps = await probeCaptureCapabilities({
      ffmpegPath,
      isPackaged: false,
      probeInputHook: fakeHook,
    });
    expect(caps).toMatchObject({
      ffmpegPath,
      ffmpegVersion: '',
      gfxcapture: false,
      ddagrab: false,
      uiohook: true,
    });
    expect(caps.error).toContain(ffmpegPath);
    expect(caps.error).toContain('npm run fetch:ffmpeg');
    expect(caps.uiohookError).toBeUndefined();
  });

  it('omits the development hint in packaged builds', async () => {
    const caps = await probeCaptureCapabilities({
      ffmpegPath: resolve('does-not-exist', 'ffmpeg.exe'),
      isPackaged: true,
      probeInputHook: fakeHook,
    });
    expect(caps.error).toBeDefined();
    expect(caps.error).not.toContain('npm');
  });

  it('reports an input hook failure separately from capture errors', async () => {
    const caps = await probeCaptureCapabilities({
      ffmpegPath: resolve('does-not-exist', 'ffmpeg.exe'),
      isPackaged: true,
      probeInputHook: async () => {
        throw new Error('boom');
      },
    });
    expect(caps.uiohook).toBe(false);
    expect(caps.uiohookError).toContain('boom');
  });

  const bundledFfmpeg = resolve('resources', 'ffmpeg', 'ffmpeg.exe');
  it.skipIf(process.platform !== 'win32' || !existsSync(bundledFfmpeg))(
    'detects both capture filters in the bundled FFmpeg build',
    async () => {
      const caps = await probeCaptureCapabilities({
        ffmpegPath: bundledFfmpeg,
        isPackaged: false,
        probeInputHook: fakeHook,
      });
      expect(caps.error).toBeUndefined();
      expect(caps.ffmpegVersion).toMatch(/^\d+\.\d+/);
      expect(caps.gfxcapture).toBe(true);
      expect(caps.ddagrab).toBe(true);
    },
    // Allow the probe's own 10 s timeout to report a slow FFmpeg cold start.
    15_000,
  );
});

describe('probeUiohook', () => {
  it.skipIf(process.platform !== 'win32')('loads the uiohook-napi prebuild', async () => {
    await expect(probeUiohook()).resolves.toEqual({ loaded: true });
  });
});

describe('createCapabilitiesCache', () => {
  it('runs the probe once and shares the result', async () => {
    const result: CaptureCapabilities = {
      ffmpegPath: 'ffmpeg.exe',
      ffmpegVersion: '9.1',
      gfxcapture: true,
      ddagrab: true,
      uiohook: true,
    };
    const probe = vi.fn(async () => result);
    const get = createCapabilitiesCache(probe);
    const [a, b] = await Promise.all([get(), get()]);
    expect(await get()).toBe(result);
    expect(a).toBe(result);
    expect(b).toBe(result);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
