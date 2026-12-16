import type { BackgroundImage } from '../../shared/backgroundAssets';
export async function decodeBackground(asset: BackgroundImage): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([Uint8Array.from(asset.png)], { type: 'image/png' }));
}
