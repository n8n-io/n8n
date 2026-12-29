/** The `BroadcastChannel` on which the data worker announces changes to its data. */
export const DATA_WORKER_CHANNEL = 'n8n-data-worker';

/** The Web Lock that the data worker which owns the database holds. */
export const DATA_DB_LOCK = 'n8n-data-db';

/** Each tab holds the Web Lock `<prefix><tabId>` while it lives. */
export const DATA_TAB_LOCK_PREFIX = 'n8n-data-tab:';

/** The Web Lock that the coordinator SharedWorker holds while it lives. */
export const DATA_COORDINATOR_LOCK = 'n8n-data-coordinator';

/** The data worker keeps the database of each build in the OPFS directory `<prefix>-<build scope>`. */
export const DATA_VFS_PREFIX = 'n8n-opfs';

const BUILD_SCOPE_SEPARATOR = '@';

/**
 * The encoded path of the main-thread module that starts the workers. It changes with each build
 * that changes a worker, and with the base path. Worker names, locks and the OPFS directory carry
 * it, so two builds, or two base paths of one origin, never share a coordinator or a database.
 */
export function buildScopeOf(moduleUrl: string): string {
	return encodeURIComponent(new URL(moduleUrl).pathname);
}

export function withBuildScope(name: string, scope: string): string {
	return `${name}${BUILD_SCOPE_SEPARATOR}${scope}`;
}

/** The build scope of a worker that the main thread named with `withBuildScope`. */
export function buildScopeOfWorker(workerName: string): string {
	return workerName.slice(workerName.indexOf(BUILD_SCOPE_SEPARATOR) + 1);
}
