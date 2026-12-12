import { declareCapability } from '../declareCapability';
import type { DataWorker } from '../types/capability';

/**
 * The shell's local data worker. A module cannot import the PostHog store, so the shell reads the
 * flag `163_frontend_data_worker`.
 *
 * Optional: read it with `tryUse()`. No provider means the data worker is off.
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const dataWorker = declareCapability<DataWorker>('data-worker');
