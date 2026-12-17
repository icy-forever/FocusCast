import { describe, expect, it, vi } from 'vitest';
import type { RecordingController } from './controller';
import { DEFAULT_RECORDING_SHORTCUTS, type RecordingRequest, type RecordingStatus } from '../../shared/recording';
import { createRecordingShortcuts } from './shortcuts';

describe('global recording key bindings', () => {
  function setup() {
    const bindings = new Map<string, () => void>();
    const blocked = new Set<string>();
    const port = {
      register: (s: string, cb: () => void) => { if (blocked.has(s)) return false; bindings.set(s, cb); return true; },
      unregister: (s: string) => bindings.delete(s),
    };
    let state: RecordingStatus = { phase: 'idle', duration: 0, remaining: 0, warnings: [] };
    const controls: RecordingController = {
      status: () => state, shutdown: vi.fn().mockResolvedValue(undefined),
      command: vi.fn().mockResolvedValue(state), start: vi.fn().mockResolvedValue(state),
    };
    return { bindings, blocked, controls, manager: createRecordingShortcuts(port, controls),
      setPhase: (phase: RecordingStatus['phase']) => { state = { ...state, phase }; } };
  }

  it('restores previous bindings when one new key is occupied', async () => {
    const f = setup();
    expect(await f.manager.init()).toMatchObject({ active: true });
    f.blocked.add('Alt+F9');
    const rejected = await f.manager.settings({ record: 'Ctrl+Shift+F8', pause: 'alt+f9' });
    expect(rejected.notice).toContain('Alt+F9');
    expect(rejected.active).toBe(true);
    expect([...f.bindings.keys()]).toEqual(Object.values(DEFAULT_RECORDING_SHORTCUTS));
    expect(await f.manager.settings({ record: 'Ctrl+F1', pause: 'Ctrl+F1' })).toMatchObject({ active: true, notice: expect.any(String) });
    f.manager.dispose();
    expect(f.bindings.size).toBe(0);
  });

  it('does not start anything without an armed source; armed start, pause and stop call the controller', async () => {
    const f = setup();
    await f.manager.init();
    f.bindings.get('Ctrl+Shift+R')?.();
    expect(f.controls.start).not.toHaveBeenCalled();
    const req: RecordingRequest = { source: { kind: 'monitor', id: 'screen:synthetic:0' }, fps: 60, countdown: 3,
      keyboard: false, av: { systemAudio: false, mic: { enabled: false, deviceId: null }, webcam: { enabled: false, deviceId: null } } };
    f.manager.arm(req);
    f.bindings.get('Ctrl+Shift+R')?.();
    expect(f.controls.start).toHaveBeenCalledWith(req);
    f.setPhase('recording');
    f.bindings.get('Ctrl+Shift+P')?.();
    f.bindings.get('Ctrl+Shift+R')?.();
    expect(f.controls.command).toHaveBeenNthCalledWith(1, 'pause');
    expect(f.controls.command).toHaveBeenNthCalledWith(2, 'stop');
  });

  it('only dispatches the modified marker shortcut while recording, and allows explicitly disabling it', async () => {
    const f = setup();
    expect(await f.manager.init()).toMatchObject({ active: true, markActive: true });
    const mark = f.bindings.get(DEFAULT_RECORDING_SHORTCUTS.mark);
    expect(mark).toBeTypeOf('function');
    mark?.();
    f.setPhase('paused');
    mark?.();
    expect(f.controls.command).not.toHaveBeenCalled();
    f.setPhase('recording');
    mark?.();
    expect(f.controls.command).toHaveBeenCalledExactlyOnceWith('mark');
    expect(await f.manager.settings({ ...DEFAULT_RECORDING_SHORTCUTS, mark: '' })).toMatchObject({ active: true, markActive: false });
    expect(f.bindings.has(DEFAULT_RECORDING_SHORTCUTS.mark)).toBe(false);
  });

  it('keeps start/stop when the new default marker shortcut is occupied', async () => {
    const f = setup();
    f.blocked.add(DEFAULT_RECORDING_SHORTCUTS.mark);
    expect(await f.manager.init()).toMatchObject({ active: true, markActive: false, notice: expect.stringContaining(DEFAULT_RECORDING_SHORTCUTS.mark) });
    expect([...f.bindings.keys()]).toEqual([DEFAULT_RECORDING_SHORTCUTS.record, DEFAULT_RECORDING_SHORTCUTS.pause]);
  });

});
