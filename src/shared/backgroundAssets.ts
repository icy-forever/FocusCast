export const backgroundAssetRef = /^assets\/bg-[a-f0-9]{64}\.png$/;
export interface BackgroundImage { readonly ref: string; readonly png: Uint8Array }
export type BackgroundSelection = { readonly ok: true; readonly ref: string }
  | { readonly ok: false; readonly reason: 'cancelled' | 'failed'; readonly message: string };
