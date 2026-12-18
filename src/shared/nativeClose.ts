/** Dedicated main → preload lifecycle protocol; not a general-purpose event bridge. */
export const NATIVE_CLOSE = {
  prepare: 'window:prepare-native-close',
  release: 'window:release-native-close',
  reply: 'window:native-close-ready',
} as const;

export type CloseCheck = 'ready' | 'unsaved' | 'busy';
export interface EditorCloseGuard {
  prepare(): Promise<CloseCheck>;
  release(): void;
}

export interface NativeCloseBridge {
  watch(prepare: () => Promise<CloseCheck>, release: () => void): () => void;
}
