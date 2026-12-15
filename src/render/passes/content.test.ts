import { describe, expect, it } from 'vitest';
import { chooseContentFilter } from './content';

describe('chooseContentFilter', () => {
  it('samples level 0 with bicubic when mildly minifying (2560 px source in a ~1700 px rect)', () => {
    expect(chooseContentFilter(0.66, 12, 'preview')).toEqual({ lod: 0, bicubic: true });
  });

  it('drops to the mip level that leaves at most 2:1 minification (3840 px → 1700 px)', () => {
    expect(chooseContentFilter(0.45, 12, 'export')).toEqual({ lod: 1, bicubic: true });
  });

  it('magnifies with bicubic for export and bilinear for preview', () => {
    expect(chooseContentFilter(2.5, 12, 'export')).toEqual({ lod: 0, bicubic: true });
    expect(chooseContentFilter(2.5, 12, 'preview')).toEqual({ lod: 0, bicubic: false });
  });

  it('treats exactly 1:1 as not magnifying', () => {
    expect(chooseContentFilter(1, 12, 'preview')).toEqual({ lod: 0, bicubic: true });
  });
});
