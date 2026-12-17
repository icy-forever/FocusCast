import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordingRequest } from '../../shared/recording';
import type { ScreenCapture, ScreenCaptureResult, StartResult } from '../capture/screenCapture';
import { PROJECT_REFS, projectPaths } from '../project/layout';
import { createRecordingClock } from './clock';
import { createRecordingController, type RecordingControllerDeps } from './controller';

const request: RecordingRequest = {
  source: { kind: 'region', rect: { x: -320, y: 0, width: 640, height: 360 } },
  fps: 60, countdown: 3, keyboard: false,
  av: { systemAudio: false, mic: { enabled: false, deviceId: null }, webcam: { enabled: false, deviceId: null } },
};
const dir = '/synthetic/recording';
const prepared = { projectId: '4d3b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f', dir, paths: projectPaths(dir), refs: PROJECT_REFS };
const rawClock = () => BigInt(Date.now()) * 1_000_000n;
const video: ScreenCaptureResult = {
  screenPath: prepared.paths.screen, manifestPath: 'test-screen.json', segmentPaths: [],
  manifest: { version: 1, sourceKind: 'region', backend: 'ddagrab', fps: 60, width: 640, height: 360,
    encoder: 'libx264', captureRect: request.source.kind === 'region' ? request.source.rect : null,
    runs: [], screen: 'screen.mp4', endedReason: 'stopped' },
};
const recorded = [
  { type: 'header', version: 1, capture: { kind: 'region', rect: video.manifest.captureRect }, dpiScale: 1, keyboard: false },
  { type: 'down', t: 0.92, button: 'left', x: 0.6, y: 0.4, outside: false },
].map((item) => JSON.stringify(item)).join('\n') + '\n';

function fixture(overrides: Partial<RecordingControllerDeps> = {}) {
  const store = { create: vi.fn().mockResolvedValue(prepared), finalize: vi.fn().mockResolvedValue({ ok: true }), discard: vi.fn().mockResolvedValue(undefined) };
  const capture = {
    start: vi.fn().mockImplementation(async (): Promise<StartResult> => ({
      backend: 'ddagrab', encoder: 'libx264', startupMs: 0, width: 640, height: 360,
      captureRect: video.manifest.captureRect, firstFrameHrNs: rawClock(),
    })),
    pause: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockImplementation(async () => rawClock()),
    stop: vi.fn().mockResolvedValue(video),
    state: vi.fn<ScreenCapture['state']>().mockReturnValue('recording'),
  };
  const hook = { start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue({ eventCount: 1, polledMoveCount: 0 }) };
  const av = { prepare: vi.fn().mockResolvedValue({ tracks: [], warnings: [], failures: [] }),
    start: vi.fn(), stop: vi.fn().mockResolvedValue({ tracks: [], warnings: [] }), pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() };
  const fs = { readLog: vi.fn().mockResolvedValue(recorded), writeLog: vi.fn().mockResolvedValue(undefined) };
  let sourceEnded: ((msg: string) => void) | undefined;
  let free = 30_000_000_000;
  const deps: RecordingControllerDeps = {
    store, av, clock: () => createRecordingClock(rawClock),
    resolve: async () => ({ source: { kind: 'region', rect: { x: -320, y: 0, width: 640, height: 360 } }, title: 'synthetic' }),
    freeSpace: async () => free,
    screen: async (_clock, ended) => { sourceEnded = ended; return capture; }, input: () => hook,
    ...fs, ...overrides,
  };
  return { controller: createRecordingController(deps), capture, hook, store, av, fs,
    closeSource: () => sourceEnded?.('来源已关闭'), setDisk: (bytes: number) => { free = bytes; },
  };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.useRealTimers(); });

describe('record → project controller without devices', () => {
  it('starts no native capture or files if the countdown is cancelled', async () => {
    const f = fixture();
    expect((await f.controller.start(request)).phase).toBe('countdown');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.controller.status().remaining).toBe(2);
    expect((await f.controller.command('cancel')).phase).toBe('idle');
    await vi.advanceTimersByTimeAsync(12000);
    expect(f.capture.start).not.toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
    expect(f.av.prepare).not.toHaveBeenCalled();
  });

  it('freezes the project clock during pause, only saves selected tracks and generates zoom segments', async () => {
    const f = fixture();
    await f.controller.start(request);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.controller.status().phase).toBe('recording');
    await vi.advanceTimersByTimeAsync(1200);
    expect((await f.controller.command('pause')).duration).toBeCloseTo(1.2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.controller.status().duration).toBeCloseTo(1.2);
    expect((await f.controller.command('resume')).phase).toBe('recording');
    await vi.advanceTimersByTimeAsync(800);
    const saved = await f.controller.command('stop');
    expect(saved.phase).toBe('saved');
    expect(saved.project?.project.duration).toBeCloseTo(2);
    expect(saved.project?.project.media).toEqual({ screen: 'media/screen.mp4' });
    expect(saved.project?.project.zoomSegments[0]).toMatchObject({ start: 0.42000000000000004, end: 2, focusMode: 'follow', origin: 'auto' });
    expect(f.av.prepare).not.toHaveBeenCalled();
    expect(f.store.finalize).toHaveBeenCalledWith(prepared.projectId, saved.project?.project);
  });

  it('does not backdate A/V clocks to frames buffered before start or resume', async () => {
    const f = fixture();
    const buffered = 250_000_000n;
    f.capture.start.mockImplementationOnce(async () => ({
      backend: 'ddagrab', encoder: 'libx264', startupMs: 250, width: 640, height: 360,
      captureRect: video.manifest.captureRect, firstFrameHrNs: rawClock() - buffered,
    }));
    f.capture.resume.mockImplementationOnce(async () => rawClock() - buffered);
    await f.controller.start({ ...request, countdown: 0, av: { ...request.av, systemAudio: true } });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.controller.command('pause')).duration).toBeCloseTo(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.controller.command('resume')).duration).toBeCloseTo(1);
    await vi.advanceTimersByTimeAsync(500);
    expect((await f.controller.command('stop')).project?.project.duration).toBeCloseTo(1.5);
  });

  it('does not finalize a project when starting the capture fails', async () => {
    const f = fixture();
    f.capture.start.mockRejectedValueOnce(new Error('source unavailable'));
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(f.controller.status()).toMatchObject({ phase: 'error', problem: expect.stringContaining('source unavailable') });
    expect(f.store.discard).toHaveBeenCalledWith(prepared.projectId);
    expect(f.store.finalize).not.toHaveBeenCalled();
    expect(f.hook.start).not.toHaveBeenCalled();
  });

  it('saves the available screen if the hook failed, without retaining any raw keystrokes', async () => {
    const f = fixture();
    f.hook.start.mockRejectedValueOnce(new Error('missing native hook'));
    f.fs.readLog.mockRejectedValueOnce(new Error('no input log'));
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(1200);
    const saved = await f.controller.command('stop');
    expect(saved.phase).toBe('saved');
    expect(saved.project?.project.zoomSegments).toEqual([]);
    expect(f.fs.writeLog).toHaveBeenCalledWith(prepared.paths.events, expect.stringContaining('"keyboard":false'));
    expect(saved.warnings.join(' ')).toContain('输入钩子未能启动');
  });

  it('keeps recording the screen when microphone permission is denied and reports webcam dropout times without the device name', async () => {
    const report = vi.fn();
    const f = fixture({ report });
    f.av.prepare.mockResolvedValueOnce({ tracks: [], warnings: [], failures: [{ key: 'audioMic', reason: 'permission' }] });
    f.av.stop.mockResolvedValueOnce({ formatVersion: 1, durationSec: 2, warnings: [], tracks: [{
      key: 'webcam', path: 'synthetic.mp4', label: 'private device label', durationSec: 2, gaps: [{ start: .35, end: .8 }],
    }] });
    await f.controller.start({ ...request, countdown: 0,
      av: { ...request.av, mic: { enabled: true, deviceId: null }, webcam: { enabled: true, deviceId: null } } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.controller.status()).toMatchObject({ phase: 'recording', permissions: ['microphone'] });
    const closed = await f.controller.command('stop');
    expect(closed.phase).toBe('saved');
    expect(closed.project?.project.media).not.toHaveProperty('audioMic');
    expect(closed.warnings.join(' ')).toContain('摄像头掉线：0.35–0.80 秒');
    expect(closed.warnings.join(' ')).not.toContain('private device label');
    expect(report).toHaveBeenCalledWith('capture_device_permission','permission');
    expect(report).toHaveBeenCalledWith('capture_device_lost','detached');
  });

  it('warns before recording and automatically saves when free space falls below 500 MB', async () => {
    const f = fixture();
    f.setDisk(1_700_000_000);
    expect((await f.controller.start({ ...request, countdown: 0 })).warnings.join(' ')).toContain('2 GB');
    await vi.advanceTimersByTimeAsync(500);
    f.setDisk(499_000_000);
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.controller.status()).toMatchObject({ phase: 'saved', warnings: expect.arrayContaining([expect.stringContaining('500 MB')]) });
    expect(f.store.finalize).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed stop recoverable and discards only the explicit recording', async () => {
    const f = fixture();
    f.capture.stop.mockResolvedValueOnce({ ...video, screenPath: null });
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.controller.command('stop')).phase).toBe('error');
    expect(f.store.finalize).not.toHaveBeenCalled();
    expect(f.store.discard).not.toHaveBeenCalled();

    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.controller.command('discard')).phase).toBe('idle');
    expect(f.store.discard).toHaveBeenCalledWith(prepared.projectId);
  });

  it('records source-clock markers at creation, excludes pauses, and permits adjacent flags at equal times', async () => {
    const journalMarker = vi.fn().mockResolvedValue(undefined);
    const f = fixture({ journalMarker });
    expect((await f.controller.command('mark')).markerCount).toBeUndefined();
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.controller.command('mark')).markerCount).toBe(1);
    await f.controller.command('pause');
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await f.controller.command('mark')).markerCount).toBe(1);
    const resume = f.controller.command('resume');
    const latePausedClick = f.controller.command('mark');
    await resume;
    expect((await latePausedClick).markerCount).toBe(1);
    await vi.advanceTimersByTimeAsync(62);
    await Promise.all([f.controller.command('mark'), f.controller.command('mark')]);
    await vi.advanceTimersByTimeAsync(60);
    const saved = await f.controller.command('stop');
    const markers = saved.project?.project.manualMarkers;
    expect(markers?.map(({ t, label }) => ({ t, label }))).toEqual([
      { t: 1, label: '标记 01' }, { t: 1.062, label: '标记 02' }, { t: 1.062, label: '标记 03' },
    ]);
    expect(new Set(markers?.map(({ id }) => id)).size).toBe(3);
    expect(journalMarker.mock.calls.map((call) => call[1])).toEqual(markers);
    expect((await f.controller.command('mark')).markerCount).toBe(3);
    expect(f.store.finalize).toHaveBeenCalledTimes(1);
  });

  it('retains marked material on write failure, retries the same snapshot without reopening capture', async () => {
    const f = fixture({ journalMarker: vi.fn().mockRejectedValue(new Error('disk temporarily locked')) });
    f.store.finalize.mockRejectedValueOnce(new Error('project.json.tmp unavailable'));
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(600);
    const marked = await f.controller.command('mark');
    expect(marked.markerCount).toBe(1);
    expect(marked.warnings).toEqual(expect.arrayContaining([expect.stringContaining('断录恢复')]));
    await vi.advanceTimersByTimeAsync(400);
    expect(await f.controller.command('stop')).toMatchObject({ phase: 'error', canRetrySave: true });
    expect(f.store.discard).not.toHaveBeenCalled();
    expect((await f.controller.start({ ...request, countdown: 0 })).phase).toBe('error');
    const retried = await f.controller.command('retry-save');
    expect(retried.phase).toBe('saved');
    expect(retried.project?.project.manualMarkers).toHaveLength(1);
    expect(f.store.finalize).toHaveBeenCalledTimes(2);
    expect(f.store.finalize.mock.calls[0]).toEqual(f.store.finalize.mock.calls[1]);
    expect(f.capture.start).toHaveBeenCalledTimes(1);
    expect(f.capture.stop).toHaveBeenCalledTimes(1);
  });

  it('discards markers when restarting and does not seed marks into a new session', async () => {
    const f = fixture();
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(200);
    await f.controller.command('mark');
    expect((await f.controller.command('restart')).markerCount).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    const saved = await f.controller.command('stop');
    expect(saved.project?.project).not.toHaveProperty('manualMarkers');
    expect(f.store.discard).toHaveBeenCalledTimes(1);
  });

  it('finalizes on source loss exactly once and gracefully saves on shutdown', async () => {
    const f = fixture();
    await f.controller.start({ ...request, countdown: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    f.closeSource();
    f.closeSource();
    await vi.advanceTimersByTimeAsync(10);
    await f.controller.shutdown();
    expect(f.controller.status().phase).toBe('saved');
    expect(f.store.finalize).toHaveBeenCalledTimes(1);
  });
});
