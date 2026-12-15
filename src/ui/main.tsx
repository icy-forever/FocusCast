import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { parseRegionPickerHash } from '../shared/regionPickerRoute';
import './theme/tokens.css';
import './theme/base.css';
import { App } from './App';
import { RegionPicker } from './record/RegionPicker';

// Dev-only harness routes (`#/dev/...`). The dynamic imports are dropped from production builds.
const CompositorHarness = import.meta.env.DEV
  ? lazy(() => import('./dev/CompositorHarness').then((m) => ({ default: m.CompositorHarness })))
  : null;
const devRoute = import.meta.env.DEV && window.location.hash.startsWith('#/dev/compositor') ? 'compositor' : null;

const container = document.getElementById('root');
if (!container) {
  throw new Error('Missing #root element in index.html');
}

// The region picker overlay window loads this same document with a `#/region-picker` hash.
const regionPicker = parseRegionPickerHash(window.location.hash);
if (regionPicker) {
  document.documentElement.dataset['route'] = 'region-picker';
  document.title = '选择录制区域';
}

createRoot(container).render(
  <StrictMode>
    {regionPicker ? (
      <RegionPicker initialAspect={regionPicker.aspect} physicalSize={regionPicker.physicalSize} />
    ) : devRoute === 'compositor' && CompositorHarness ? (
      <Suspense fallback={null}>
        <CompositorHarness />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
