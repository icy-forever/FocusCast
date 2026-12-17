import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import metadata from '../../package.json';
import { BRAND, brandExportName, brandWindowTitle } from './brand';

describe('review build brand', () => {
  it('separates display names from the stable product package identity', () => {
    expect(BRAND.name).toBe('Dotcue · 落点');
    expect(metadata.name).toBe('focuscast');
    expect(metadata.productName).toBe('FocusCast');
    expect(brandWindowTitle()).toBe(BRAND.name);
    expect(brandWindowTitle('recording')).toBe('Dotcue · 落点 | 录制控制台');
    expect(brandWindowTitle('region')).toBe('Dotcue · 落点 | 选择录制区域');
    expect((['mp4', 'gif', 'preset'] as const).map(brandExportName))
      .toEqual(['Dotcue.mp4', 'Dotcue.gif', 'Dotcue-preset.json']);
  });
  it('keeps the native startup fill and renderer surface in sync', () => {
    const css = readFileSync(new URL('../ui/theme/tokens.css', import.meta.url), 'utf8');
    expect(css).toContain('--bg-0: ' + BRAND.windowBackground + ';');
  });
  it('ships independent small and standard icon entries for Windows', () => {
    const bytes = readFileSync(new URL('./brand-assets/dotcue.ico', import.meta.url));
    expect(bytes.readUInt16LE(0)).toBe(0);
    expect(bytes.readUInt16LE(2)).toBe(1);
    const count = bytes.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => {
      const pos = 6 + 16*i;
      const width = bytes[pos] || 256, height = bytes[pos+1] || 256;
      expect(width).toBe(height);
      const size = bytes.readUInt32LE(pos+8), offset = bytes.readUInt32LE(pos+12);
      expect(offset+size).toBeLessThanOrEqual(bytes.length);
      return width;
    });
    expect(sizes.sort((a,b) => a-b)).toEqual([16, 24, 32, 48, 64, 128, 256]);
  });
});
