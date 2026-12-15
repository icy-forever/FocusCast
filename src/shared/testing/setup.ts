// Vitest setup file (see vitest.config.mts): makes PBT_RUNS fast-check's global default.
import { fc, PBT_RUNS } from './pbt';

fc.configureGlobal({ ...fc.readConfigureGlobal(), numRuns: PBT_RUNS });
