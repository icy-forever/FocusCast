import { describe, expect, it, vi } from 'vitest';
import type { RecordingController } from './controller';
import type { RecordingRequest, RecordingStatus } from '../../shared/recording';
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
    expect([...f.bindings.keys()]).toEqual(['Ctrl+Shift+R', 'Ctrl+Shift+P']);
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
});
