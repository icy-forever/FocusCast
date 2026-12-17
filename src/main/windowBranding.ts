/// <reference types="electron-vite/node" />
import { app, type BrowserWindowConstructorOptions } from 'electron';
import { BRAND, brandWindowTitle, type BrandedWindow } from '../shared/brand';
import windowsIcon from '../shared/brand-assets/dotcue.ico?asset';
import rasterIcon from '../shared/brand-assets/dotcue.png?asset';

/** These paths are emitted with the main bundle, without any writable data paths. */
export function appWindowBrand(kind: BrandedWindow = 'main'):
  Pick<BrowserWindowConstructorOptions, 'title' | 'backgroundColor' | 'icon'> {
  return {
    title: brandWindowTitle(kind),
    backgroundColor: BRAND.windowBackground,
    icon: process.platform === 'win32' ? windowsIcon : rasterIcon,
  };
}

/** Keeps the OS menu's roles and Electron's app name/profile identity intact. */
export function applyBrandAboutPanel(): void {
  app.setAboutPanelOptions({
    applicationName: BRAND.name,
    applicationVersion: app.getVersion(),
    iconPath: rasterIcon,
  });
}
