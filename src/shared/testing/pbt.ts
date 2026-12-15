/**
 * Property-based testing helpers (fast-check). Test-only: import from `*.test.ts` files, never
 * from application code. Domain tests may import it too; the domain boundary check skips tests.
 *
 * Every property runs at least PBT_RUNS iterations. The same value is installed as fast-check's
 * global default by ./setup.ts, so a bare `fc.assert(...)` also runs 100 times.
 */
import fc from 'fast-check';

export { fc };

/** Minimum iterations for every property test in this project. */
export const PBT_RUNS = 100;

/** `fc.assert` with at least PBT_RUNS runs. Other parameters (seed, path, ...) pass through. */
export function assertProperty<Ts>(
  property: fc.IAsyncProperty<Ts>,
  params?: fc.Parameters<Ts>,
): Promise<void>;
export function assertProperty<Ts>(property: fc.IProperty<Ts>, params?: fc.Parameters<Ts>): void;
export function assertProperty<Ts>(
  property: fc.IRawProperty<Ts>,
  params?: fc.Parameters<Ts>,
): Promise<void> | void {
  const numRuns = Math.max(PBT_RUNS, params?.numRuns ?? PBT_RUNS);
  return fc.assert(property, { ...params, numRuns });
}
