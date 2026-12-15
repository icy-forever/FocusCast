// Runs in a sandboxed renderer with context isolation. Only `window.api` crosses the bridge:
// a typed `invoke` that refuses any channel outside the INVOKE_CHANNELS allowlist. Never expose
// ipcRenderer itself or IPC event objects.
import { contextBridge, ipcRenderer } from 'electron';
import { createRendererApi } from '../shared/ipc';

contextBridge.exposeInMainWorld('api', createRendererApi(ipcRenderer));
