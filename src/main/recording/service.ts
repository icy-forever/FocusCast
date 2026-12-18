import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import type { Style } from '../../domain/model';
import type { CaptureCapabilities, SourceInfo } from '../../shared/capture';
import type { AvCaptureService } from '../capture/avCapture';
import { createEncoderSelector, createScreenCapture, type ScreenSource } from '../capture/screenCapture';
import type { OwnOverlayInput } from '../input/pointerOwnership';
import { createInputHookService } from '../input/hook';
import { enumerateDxgiOutputs } from '../native/displayAffinity';
import { getWindowCaptureRect, isIconic, isWindow } from '../native/win32';
import type { ProjectStore } from '../project/store';
import { createRecordingController } from './controller';
import { appendRecordingMarker } from './markerJournal';
import type { DiagnosticKind } from '../security/diagnostics';

interface ServiceOptions {
  readonly root: string;
  readonly store: ProjectStore;
  readonly av: AvCaptureService;
  readonly ownOverlay?: OwnOverlayInput;
  readonly getCaptureCapabilities: () => Promise<CaptureCapabilities>;
  readonly listCaptureSources: () => Promise<SourceInfo[]>;
  readonly defaultStyle?: () => Promise<Style | undefined>;
  readonly report?: (kind: DiagnosticKind, error?: unknown) => void;
}

export function createRecordingService(opts: ServiceOptions) {
  let selectEncoder: ReturnType<typeof createEncoderSelector> | undefined;
  return createRecordingController({
    store: opts.store,
    defaultStyle: opts.defaultStyle,
    report: opts.report,
    av: opts.av,
    async resolve(request) {
      if (process.platform !== 'win32') throw new Error('屏幕录制需要 Windows。当前平台仍可打开工程预览。');
      const capabilities = await opts.getCaptureCapabilities();
      if (!capabilities.gfxcapture && !capabilities.ddagrab) throw new Error(capabilities.error ?? '没有可用的 FFmpeg 屏幕采集滤镜。');
      const requested = request.source;
      if (requested.kind === 'region') return { source: { kind: 'region', rect: requested.rect }, title: '区域录制' };
      const selected = (await opts.listCaptureSources()).find((candidate) => candidate.kind === requested.kind && candidate.id === requested.id);
      if (!selected) throw new Error('录制来源已关闭或更改，请刷新并重新选择。');
      let source: ScreenSource;
      if (selected.kind === 'monitor' && selected.boundsPhysical) {
        source = { kind: 'monitor', boundsPhysical: selected.boundsPhysical };
      } else if (selected.kind === 'window' && selected.hwnd) {
        if (!capabilities.gfxcapture) throw new Error('当前 FFmpeg 不能录制单个窗口。请选择显示器或区域。');
        source = { kind: 'window', hwnd: selected.hwnd };
      } else throw new Error('系统未提供该来源所需的窗口或显示器坐标。');
      // Keep project folder names free of window titles (which may include document names).
      return { source, title: source.kind === 'monitor' ? '显示器录制' : '窗口录制' };
    },
    async screen(clock, onEnd) {
      const caps = await opts.getCaptureCapabilities();
      selectEncoder ??= createEncoderSelector(caps.ffmpegPath);
      return createScreenCapture({
        ffmpegPath: caps.ffmpegPath, capabilities: caps, encoder: await selectEncoder(),
        clock, native: { enumerateOutputs: enumerateDxgiOutputs, getWindowCaptureRect, isWindow, isIconic },
        onSourceEnded: (_reason, message) => onEnd(message),
      });
    },
    input: (args) => createInputHookService({ ...args, ...(opts.ownOverlay ? { ownOverlay: opts.ownOverlay } : {}) }),
    async freeSpace() {
      await mkdir(opts.root, { recursive: true });
      const stat = await statfs(opts.root, { bigint: true });
      return Number(stat.bavail * stat.bsize);
    },
    journalMarker: ({ dir }, marker) => appendRecordingMarker(dir, marker),
    readLog: (file) => readFile(file, 'utf8'),
    writeLog: (file, contents) => writeFile(file, contents, { flag: 'wx' }),
  });
}
