import { FRONTEND_DATA_WORKER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Whether the editor loads node types only through the local SQLite data worker. The node types
 * store reads it once per page load, so a change of the flag takes effect after a reload.
 *
 * Kept out of `./index` so callers can check the flag without importing that
 * module, which starts the SharedWorker and the Worker.
 */
export function isDataWorkerEnabled(): boolean {
	// The same check as `isFeatureEnabled`, on this flag's own value. Tests that turn on every
	// feature through a mock of `isFeatureEnabled` then keep loading node types as before.
	return usePostHog().getVariant(FRONTEND_DATA_WORKER_EXPERIMENT.name) === true;
}
