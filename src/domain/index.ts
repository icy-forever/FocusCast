/**
 * Domain layer: pure, deterministic TypeScript (time mapping, auto zoom, camera solving, editing
 * algorithms, project model, history, presets). Data in, data out.
 *
 * Boundary rules, checked by `npm run typecheck:domain` and `src/domain/domainBoundary.test.ts`:
 *   - no DOM, WebGL, Node or Electron APIs;
 *   - imports only from inside `src/domain` or from the pure packages listed in that test.
 */
export * from './model';
