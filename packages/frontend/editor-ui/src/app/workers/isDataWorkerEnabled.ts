import { FRONTEND_DATA_WORKER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Whether the editor loads node types only through the local SQLite data worker. Read once per
 * page load: a change of the flag takes effect after a reload.
 *
 * Kept out of `./index` so callers can check the flag without importing that
 * module, which starts the SharedWorker and the Worker.
 */
export function isDataWorkerEnabled(): boolean {
	return usePostHog().isFeatureEnabled(FRONTEND_DATA_WORKER_EXPERIMENT.name);
}
