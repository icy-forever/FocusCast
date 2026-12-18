// Runs in a sandboxed renderer with context isolation. Only `window.api` crosses the bridge:
// a typed `invoke` that refuses any channel outside the INVOKE_CHANNELS allowlist. Never expose
// ipcRenderer itself or IPC event objects.
import { contextBridge, ipcRenderer } from 'electron';
import { createRendererApi } from '../shared/ipc';

contextBridge.exposeInMainWorld('api', createRendererApi(ipcRenderer));

import { NATIVE_CLOSE, type CloseCheck, type NativeCloseBridge } from '../shared/nativeClose';

const closeBridge: NativeCloseBridge = {
  watch(prepare, release) {
    const request = (_event: unknown, id: unknown) => {
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return;
      const reply = (value: CloseCheck) => ipcRenderer.send(NATIVE_CLOSE.reply, id, value);
      void Promise.resolve().then(prepare).then(reply, () => reply('unsaved'));
    };
    // Forward no IPC event, sender, or arbitrary payload to the isolated app.
    const resume = () => release();
    ipcRenderer.on(NATIVE_CLOSE.prepare, request);
    ipcRenderer.on(NATIVE_CLOSE.release, resume);
    return () => {
      ipcRenderer.removeListener(NATIVE_CLOSE.prepare, request);
      ipcRenderer.removeListener(NATIVE_CLOSE.release, resume);
    };
  },
};
contextBridge.exposeInMainWorld('nativeClose', closeBridge);
