import { describe, expect, it } from 'vitest';
import {
  createRendererApi,
  INVOKE_CHANNELS,
  noArgs,
  registerInvokeHandlers,
  type IpcMainLike,
} from './ipc';

interface TestEvent {
  readonly trusted: boolean;
}

type Listener = (event: TestEvent, ...args: unknown[]) => unknown;

/** Minimal in-memory transport with ipcMain's handle/invoke semantics. */
function createTransport() {
  const listeners = new Map<string, Listener>();
  const ipcMain: IpcMainLike<TestEvent> = {
    handle: (channel, listener) => {
      listeners.set(channel, listener);
    },
    removeHandler: (channel) => {
      listeners.delete(channel);
    },
  };
  const call = async (channel: string, event: TestEvent, ...args: unknown[]) => {
    const listener = listeners.get(channel);
    if (!listener) throw new Error(`No handler registered for '${channel}'`);
    return listener(event, ...args);
  };
  return { ipcMain, listeners, call };
}

const notUsedHere = (): never => {
  throw new Error('Channel not exercised by this test');
};

function registerVersionHandler(transport: ReturnType<typeof createTransport>) {
  return registerInvokeHandlers(
    transport.ipcMain,
    {
      'app:getVersion': { parseArgs: noArgs, handle: () => '1.2.3' },
      'capture:getCapabilities': {
        parseArgs: noArgs,
        handle: () => ({
          ffmpegPath: 'ffmpeg.exe',
          ffmpegVersion: '9.1',
          gfxcapture: true,
          ddagrab: true,
          uiohook: true,
        }),
      },
      'capture:listSources': { parseArgs: noArgs, handle: () => [] },
      'capture:pickRegion': {
        parseArgs: () => [{ aspect: 'free' }],
        handle: () => null,
      },
      'capture:regionPicked': {
        parseArgs: () => [{ x: 0, y: 0, width: 1, height: 1 }],
        handle: () => undefined,
      },
      'capture:regionCancelled': { parseArgs: noArgs, handle: () => undefined },
      'av:openPrivacySettings': { parseArgs: notUsedHere, handle: notUsedHere },
      'avrec:nextCommand': { parseArgs: noArgs, handle: notUsedHere },
      'home:projects': { parseArgs: noArgs, handle: notUsedHere },
      'home:open': { parseArgs: notUsedHere, handle: notUsedHere },
      'home:thumb': { parseArgs: notUsedHere, handle: notUsedHere },
      'home:recover': { parseArgs: notUsedHere, handle: notUsedHere },
      'home:trashRecording': { parseArgs: notUsedHere, handle: notUsedHere },
      'preset:list': { parseArgs: noArgs, handle: notUsedHere },
      'preset:mutate': { parseArgs: notUsedHere, handle: notUsedHere },
      'preset:import': { parseArgs: noArgs, handle: notUsedHere },
      'preset:export': { parseArgs: notUsedHere, handle: notUsedHere },
      'export:start': { parseArgs: notUsedHere, handle: notUsedHere },
      'export:status': { parseArgs: noArgs, handle: notUsedHere },
      'export:cancel': { parseArgs: noArgs, handle: notUsedHere },
      'export:openResult': { parseArgs: notUsedHere, handle: notUsedHere },
      'export:workerInit': { parseArgs: noArgs, handle: notUsedHere },
      'export:workerFrame': { parseArgs: notUsedHere, handle: notUsedHere },
      'export:workerDone': { parseArgs: notUsedHere, handle: notUsedHere },
      'avrec:clockPing': { parseArgs: noArgs, handle: notUsedHere },
      'avrec:post': { parseArgs: notUsedHere, handle: notUsedHere },
      // Project channels are covered by src/main/project/ipcHandlers.test.ts.
      'project:chooseBackground': { parseArgs: notUsedHere, handle: notUsedHere },
      'project:backgroundBytes': { parseArgs: notUsedHere, handle: notUsedHere },
      'project:preview': { parseArgs: notUsedHere, handle: notUsedHere },
      'recording:state': { parseArgs: noArgs, handle: notUsedHere },
      'recording:start': { parseArgs: notUsedHere, handle: notUsedHere },
      'recording:arm': { parseArgs: notUsedHere, handle: notUsedHere },
      'recording:shortcuts': { parseArgs: notUsedHere, handle: notUsedHere },
      'recording:overlayDrag': { parseArgs: notUsedHere, handle: () => undefined },
      'recording:command': { parseArgs: notUsedHere, handle: notUsedHere },
      'project:update': { parseArgs: notUsedHere, handle: () => ({ ok: true }) },
      'project:flush': { parseArgs: notUsedHere, handle: () => ({ ok: true }) },
      'project:close': { parseArgs: notUsedHere, handle: () => ({ ok: true }) },
      'project:openPath': {
        parseArgs: notUsedHere,
        handle: () => ({ ok: false, reason: 'not_found', errors: [] }),
      },
      'project:openDialog': { parseArgs: notUsedHere, handle: () => null },
      'project:relinkMedia': {
        parseArgs: notUsedHere,
        handle: () => ({ ok: false, reason: 'unknown_pending', errors: [] }),
      },
      'project:dropMissingTrack': {
        parseArgs: notUsedHere,
        handle: () => ({ ok: false, reason: 'unknown_pending', errors: [] }),
      },
      'project:finishOpen': {
        parseArgs: notUsedHere,
        handle: () => ({ ok: false, reason: 'not_found', errors: [] }),
      },
      'project:cancelOpen': { parseArgs: notUsedHere, handle: () => undefined },
    },
    (event) => event.trusted,
  );
}

describe('registerInvokeHandlers', () => {
  it('registers exactly the contract channels and removes them on dispose', () => {
    const transport = createTransport();
    const dispose = registerVersionHandler(transport);
    expect([...transport.listeners.keys()]).toEqual(Object.keys(INVOKE_CHANNELS));
    dispose();
    expect(transport.listeners.size).toBe(0);
  });

  it('answers trusted calls with valid arguments', async () => {
    const transport = createTransport();
    registerVersionHandler(transport);
    await expect(transport.call('app:getVersion', { trusted: true })).resolves.toBe('1.2.3');
  });

  it('rejects untrusted senders and unexpected arguments', async () => {
    const transport = createTransport();
    registerVersionHandler(transport);
    await expect(transport.call('app:getVersion', { trusted: false })).rejects.toThrow(/untrusted/);
    await expect(transport.call('app:getVersion', { trusted: true }, 'extra')).rejects.toThrow(
      /Expected no arguments/,
    );
  });
});

describe('createRendererApi', () => {
  it('forwards allowlisted channels and refuses everything else', async () => {
    const calls: string[] = [];
    const api = createRendererApi({
      invoke: async (channel) => {
        calls.push(channel);
        return 'ok';
      },
    });

    await expect(api.invoke('app:getVersion')).resolves.toBe('ok');

    const untypedInvoke = api.invoke as (channel: string) => Promise<unknown>;
    await expect(untypedInvoke('fs:readFile')).rejects.toThrow(/not allowed/);
    await expect(untypedInvoke('__proto__')).rejects.toThrow(/not allowed/);

    expect(calls).toEqual(['app:getVersion']);
  });
});
