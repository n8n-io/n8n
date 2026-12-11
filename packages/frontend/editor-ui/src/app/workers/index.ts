/**
 * Run Data Workers
 *
 * Main entry point for the run-data worker system.
 *
 * Architecture (based on Notion's approach):
 * - Each tab creates a dedicated data worker (for actual DB operations)
 * - Each tab connects to the SharedWorker coordinator
 * - The coordinator routes all queries to the data worker that holds the database lock
 * - Only one dedicated worker accesses OPFS at a time (prevents corruption)
 *
 * Import this module only when the data worker is enabled: it starts the workers on the first call.
 */

import * as Comlink from 'comlink';
import { OperationalError } from '@n8n/errors';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import type { INodeTypeDescription, INodeTypeNameVersion } from 'n8n-workflow';
import { TIME } from '@/app/constants/durations';
import type { CoordinatorApi } from './coordinator/worker';
import {
	buildScopeOf,
	DATA_COORDINATOR_LOCK,
	DATA_TAB_LOCK_PREFIX,
	DATA_WORKER_CHANNEL,
	withBuildScope,
} from './constants';
import type {
	DataWorkerContext,
	NodeTypesChangedMessage,
	NodeTypesSnapshot,
	QueryResult,
	SQLiteParam,
} from './data/types';

export type { DataWorkerContext } from './data/types';

/** A call fails when it gets no answer in this time, so a broken worker never leaves the editor waiting. */
const CALL_TIMEOUT = TIME.MINUTE;
/** A call that the coordinator could not answer because it died is tried once more. */
const CALL_ATTEMPTS = 2;

const BUILD_SCOPE = buildScopeOf(import.meta.url);

class CoordinatorGoneError extends Error {
	constructor() {
		super('[DataWorker] The coordinator stopped');
	}
}

const callTimeoutError = () =>
	new OperationalError(`[DataWorker] No answer in ${CALL_TIMEOUT / TIME.SECOND} seconds`);

interface Connection {
	coordinator: Comlink.Remote<CoordinatorApi>;
	tabId: string;
	/** Resolves when the coordinator knows this tab and has its context. */
	registered: Promise<void>;
	isRegistered: boolean;
	/** Rejects when a worker fails or the coordinator dies. */
	failed: Promise<never>;
	close: () => void;
}

// The dedicated data worker for this tab. It opens the database only when it gets the database lock.
let dataWorker: Worker | null = null;
let connection: Connection | null = null;
let context: DataWorkerContext | null = null;
// Calls wait until app initialization sends the context.
const contextSent = createDeferredPromise();

function connect(): Connection {
	dataWorker ??= new Worker(new URL('./data/worker.ts', import.meta.url), {
		type: 'module',
		name: withBuildScope('n8n-data', BUILD_SCOPE),
	});
	const worker = dataWorker;
	const sharedWorker = new SharedWorker(new URL('./coordinator/worker.ts', import.meta.url), {
		type: 'module',
		name: withBuildScope('n8n-coordinator', BUILD_SCOPE),
	});
	const coordinator = Comlink.wrap<CoordinatorApi>(sharedWorker.port);
	const tabId = crypto.randomUUID();
	const tabLock = createDeferredPromise();

	const failed = createDeferredPromise<never>();
	failed.promise.catch(() => undefined);
	const onError = (event: Event) => {
		const cause = event instanceof ErrorEvent ? event.message : event.type;
		failed.reject(new Error(`[DataWorker] A worker failed: ${cause}`));
	};
	worker.addEventListener('error', onError);
	sharedWorker.addEventListener('error', onError);

	const registered = (async () => {
		// The coordinator drops this tab when the browser frees this lock, also when the tab crashes.
		await new Promise<void>((granted, reject) => {
			navigator.locks
				.request(`${DATA_TAB_LOCK_PREFIX}${tabId}`, async () => {
					granted();
					await tabLock.promise;
				})
				.catch(reject);
		});

		const channel = new MessageChannel();
		worker.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1]);
		await coordinator.registerTab(tabId, Comlink.transfer(channel.port2, [channel.port2]));

		// The tab gets the coordinator's lock when the coordinator dies, and registers again at once:
		// its worker can own the database, and a new coordinator only knows the tabs that registered.
		navigator.locks
			.request(withBuildScope(DATA_COORDINATOR_LOCK, BUILD_SCOPE), () => {
				current.close();
				failed.reject(new CoordinatorGoneError());
				if (connection === current) connection = connect();
			})
			.catch(failed.reject);

		if (context) await coordinator.initialize(context);
	})();

	const current: Connection = {
		coordinator,
		tabId,
		registered,
		isRegistered: false,
		failed: failed.promise,
		close: () => {
			worker.removeEventListener('error', onError);
			sharedWorker.removeEventListener('error', onError);
			sharedWorker.port.close();
			tabLock.resolve();
		},
	};
	// Callers get a failed registration through `registered` itself.
	registered.then(
		() => {
			current.isRegistered = true;
		},
		() => undefined,
	);
	return current;
}

async function callOnce<T>(operation: (coordinator: Comlink.Remote<CoordinatorApi>) => Promise<T>) {
	await contextSent.promise;
	for (let attempt = 1; ; attempt++) {
		connection ??= connect();
		const { coordinator, registered, failed } = connection;
		try {
			await Promise.race([registered, failed]);
			return await Promise.race([operation(coordinator), failed]);
		} catch (error) {
			if (attempt >= CALL_ATTEMPTS || !(error instanceof CoordinatorGoneError)) throw error;
		}
	}
}

async function call<T>(
	operation: (coordinator: Comlink.Remote<CoordinatorApi>) => Promise<T>,
): Promise<T> {
	try {
		return await withTimeout(callOnce(operation), CALL_TIMEOUT, callTimeoutError);
	} catch (error) {
		// A registration that failed, or that a stopped coordinator never answers, leaves the
		// connection unusable, so the next call starts a new one.
		if (connection && !connection.isRegistered) {
			connection.close();
			connection = null;
		}
		throw error;
	}
}

// Leave on `pagehide` only. A `beforeunload` can be cancelled by the "Leave site?" prompt, and then
// the tab lives on. Terminating the data worker frees the database lock for the next tab at once.
window.addEventListener('pagehide', () => {
	if (!connection) return;
	// The released tab lock drops the tab too, so a failed call during unload changes nothing.
	void connection.coordinator.unregisterTab(connection.tabId).catch(() => undefined);
	connection.close();
	connection = null;
	dataWorker?.terminate();
	dataWorker = null;
});

// A page restored from the back/forward cache starts a new data worker and registers again.
window.addEventListener('pageshow', (event) => {
	if (event.persisted && context) connection ??= connect();
});

/**
 * Send the values the data worker needs to call the server. App initialization calls it, and the
 * other functions wait for it.
 */
export async function initialize(newContext: DataWorkerContext): Promise<void> {
	context = newContext;
	contextSent.resolve();
	await call(async (coordinator) => await coordinator.initialize(newContext));
}

/**
 * Make the node types in the database match the server.
 */
export async function syncNodeTypes(): Promise<void> {
	await call(async (coordinator) => await coordinator.syncNodeTypes());
}

/**
 * Get all node types from the local database
 */
export async function getAllNodeTypes(): Promise<NodeTypesSnapshot> {
	return await call(async (coordinator) => await coordinator.getAllNodeTypes());
}

/**
 * Get the descriptions of node type versions, translated to the instance locale
 */
export async function getNodesInformation(
	nodeInfos: INodeTypeNameVersion[],
): Promise<INodeTypeDescription[]> {
	return await call(async (coordinator) => await coordinator.getNodesInformation(nodeInfos));
}

/**
 * Call the listener with the new `ETag` each time the data worker changes the stored node types.
 */
export function onNodeTypesChanged(listener: (etag: string | null) => void): void {
	const channel = new BroadcastChannel(DATA_WORKER_CHANNEL);
	channel.onmessage = (event: MessageEvent<NodeTypesChangedMessage>) => {
		if (event.data?.type === 'nodeTypesChanged') listener(event.data.etag);
	};
}

/**
 * Execute a SQL statement (INSERT, UPDATE, DELETE, CREATE, etc.)
 */
export async function exec(sql: string): Promise<void> {
	await call(async (coordinator) => await coordinator.exec(sql));
}

/**
 * Execute a SQL query and return results
 */
export async function query(sql: string): Promise<QueryResult> {
	return await call(async (coordinator) => await coordinator.query(sql));
}

/**
 * Execute a SQL query with bound parameters
 */
export async function queryWithParams(sql: string, params: SQLiteParam[]): Promise<QueryResult> {
	return await call(async (coordinator) => await coordinator.queryWithParams(sql, params));
}
