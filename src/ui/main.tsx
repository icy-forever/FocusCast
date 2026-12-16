import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { parseRegionPickerHash } from '../shared/regionPickerRoute';
import { isRecorderHash } from '../shared/avCapture';
import { EXPORT_WORKER_HASH } from '../shared/export';
import { BRAND } from '../shared/brand';
import './theme/tokens.css';
import './theme/base.css';
import './theme/bench.css';
import { App } from './App';
import { RegionPicker } from './record/RegionPicker';
import { RecordingControlsOverlay } from './record/RecordingControls';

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
document.title = BRAND.name;
const regionPicker = parseRegionPickerHash(window.location.hash);
if (regionPicker) {
  document.documentElement.dataset['route'] = 'region-picker';
  document.title = '选择录制区域';
}

if (window.location.hash === EXPORT_WORKER_HASH) {
  void import('./project/renderExport').then(({ renderExport }) => renderExport());
} else if (isRecorderHash(window.location.hash)) {
  // The hidden window gets activation from a recording explicitly requested in main.
  window.addEventListener('focuscast:prepare-recorder', () => {
    void import('./recorder/runRecorder').then(({ runRecorder }) => runRecorder());
  }, { once: true });
} else createRoot(container).render(
  <StrictMode>
    {window.location.hash === '#/recording-controls' ? (
      <RecordingControlsOverlay />
    ) : regionPicker ? (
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
