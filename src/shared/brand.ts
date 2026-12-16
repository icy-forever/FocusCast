import meta from '../../package.json';

/** Visible product identity. Storage folders and IPC identifiers are not branding aliases. */
export const BRAND = Object.freeze({
  name: meta.productName,
  windowBackground: '#101315',
  studioLabel: '录制工作台',
  editorLabel: '剪辑工作台',
});
