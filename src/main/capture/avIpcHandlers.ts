import type { IpcMainInvokeEvent } from 'electron';
import { parseAvRecorderMessage, parsePrivacySettingsKind, PRIVACY_SETTINGS_URIS } from '../../shared/avCapture';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import type { AvCaptureService } from './avCapture';

type AvChannels = 'av:openPrivacySettings' | 'avrec:nextCommand' | 'avrec:clockPing' | 'avrec:post';

export interface AvIpcDeps {
  readonly avCapture: Pick<AvCaptureService, 'isRecorder' | 'nextCommand' | 'clockPingMs' | 'post'>;
  /** shell.openExternal; only ever called with one of PRIVACY_SETTINGS_URIS. */
  readonly openExternal: (uri: string) => Promise<void>;
}

/** Handlers for the audio/webcam channels. `avrec:*` accept only the hidden recorder window. */
export function createAvInvokeHandlers(deps: AvIpcDeps): Pick<InvokeHandlerMap<IpcMainInvokeEvent>, AvChannels> {
  const requireRecorder = (event: IpcMainInvokeEvent): void => {
    if (!deps.avCapture.isRecorder(event.sender)) throw new Error('Only the recorder window may use avrec:* channels');
  };
  return {
    'av:openPrivacySettings': {
      parseArgs: (args) => {
        if (args.length !== 1) throw new TypeError('Expected one argument');
        return [parsePrivacySettingsKind(args[0])];
      },
      handle: (_event, kind) => deps.openExternal(PRIVACY_SETTINGS_URIS[kind]),
    },
    'avrec:nextCommand': {
      parseArgs: noArgs,
      handle: (event) => {
        requireRecorder(event);
        return deps.avCapture.nextCommand(event.sender);
      },
    },
    'avrec:clockPing': {
      parseArgs: noArgs,
      handle: (event) => {
        requireRecorder(event);
        return deps.avCapture.clockPingMs();
      },
    },
    'avrec:post': {
      parseArgs: (args) => {
        if (args.length !== 1) throw new TypeError('Expected one argument');
        return [parseAvRecorderMessage(args[0])];
      },
      handle: (event, message) => {
        requireRecorder(event);
        deps.avCapture.post(event.sender, message);
      },
    },
  };
}
