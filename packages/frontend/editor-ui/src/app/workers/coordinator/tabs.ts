/**
 * Tab Management Operations
 *
 * The coordinator does not choose the active tab. The browser does: each tab's data worker waits
 * for the Web Lock `DATA_DB_LOCK`, and the tab whose worker gets it becomes active. When that tab
 * dies, the browser frees the lock and gives it to the next waiting worker.
 */

import * as Comlink from 'comlink';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { DataWorkerApi } from '@/app/workers/data/worker';
import { DATA_TAB_LOCK_PREFIX } from '@/app/workers/constants';
import type { CoordinatorState, TabConnection } from './types';

/** A call that its tab could not answer is tried once more, on the next active tab. */
const ROUTE_ATTEMPTS = 2;

export class TabGoneError extends Error {
	constructor(tabId: string) {
		super(`[Coordinator] Tab ${tabId} left`);
	}
}

function waitForOwner(state: CoordinatorState): void {
	state.owner = createDeferredPromise<TabConnection>();
	state.owner.promise.catch(() => undefined);
	state.openError = null;
}

export function createCoordinatorState(): CoordinatorState {
	const state: CoordinatorState = {
		tabs: new Map(),
		activeTabId: null,
		owner: createDeferredPromise<TabConnection>(),
		openError: null,
		context: null,
	};
	waitForOwner(state);
	return state;
}

// With no owner, and no tab whose worker can still open the database, calls fail with the cause.
function failIfNoTabCanOpen(state: CoordinatorState): void {
	const tabs = [...state.tabs.values()];
	if (state.activeTabId !== null || tabs.length === 0) return;
	if (!tabs.every((tab) => tab.openError)) return;

	state.openError = tabs[0].openError ?? null;
	if (state.openError) state.owner.reject(state.openError);
}

async function becomeActive(state: CoordinatorState, tab: TabConnection): Promise<void> {
	if (state.context) {
		await Promise.race([tab.dataWorker.initialize(state.context), tab.gone]);
	}
	if (state.tabs.get(tab.id) !== tab) return;

	// The lock is exclusive, so a previous owner lost it: its data worker died while its tab lives.
	const previous = state.activeTabId ? state.tabs.get(state.activeTabId) : undefined;
	if (previous) previous.leave(new TabGoneError(previous.id));
	if (previous !== undefined || state.openError !== null) waitForOwner(state);
	state.activeTabId = tab.id;
	state.owner.resolve(tab);
}

/**
 * Remove a tab. Calls that wait on it are tried again on the next active tab.
 */
export function unregisterTab(state: CoordinatorState, tabId: string): void {
	const tab = state.tabs.get(tabId);
	if (!tab) return;

	state.tabs.delete(tabId);
	tab.leave(new TabGoneError(tabId));
	if (state.activeTabId === tabId) {
		state.activeTabId = null;
		waitForOwner(state);
	}
	failIfNoTabCanOpen(state);
}

/**
 * Register a tab and its dedicated data worker with the coordinator
 *
 * @param state - The coordinator state
 * @param tabId - The ID of the tab. The tab holds the lock `DATA_TAB_LOCK_PREFIX + tabId` while it lives
 * @param dataWorkerPort - The MessagePort for communicating with the data worker
 */
export function registerTab(
	state: CoordinatorState,
	tabId: string,
	dataWorkerPort: MessagePort,
): void {
	const gone = createDeferredPromise<never>();
	gone.promise.catch(() => undefined);
	const tab: TabConnection = {
		id: tabId,
		dataWorker: Comlink.wrap<DataWorkerApi>(dataWorkerPort),
		gone: gone.promise,
		leave: gone.reject,
	};
	state.tabs.set(tabId, tab);
	// This tab's worker can still open the database, so calls wait for it again.
	if (state.openError) waitForOwner(state);

	// The tab holds this lock, so the browser grants it to the coordinator only when the tab is gone.
	void navigator.locks.request(`${DATA_TAB_LOCK_PREFIX}${tabId}`, () => {
		unregisterTab(state, tabId);
	});

	Promise.race([tab.dataWorker.whenOwner(), tab.gone])
		.then(async () => await becomeActive(state, tab))
		.catch((error: unknown) => {
			if (error instanceof TabGoneError) return;
			tab.openError = error instanceof Error ? error : new Error(String(error));
			failIfNoTabCanOpen(state);
		});
}

/**
 * Run an action on the active tab's data worker. It waits until a tab is active. When the tab
 * dies during the action, the action runs once more on the next active tab, so every action
 * must be safe to run twice.
 */
export async function routeToOwner<T>(
	state: CoordinatorState,
	action: (worker: Comlink.Remote<DataWorkerApi>) => Promise<T>,
): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		const tab = await state.owner.promise;
		try {
			return await Promise.race([action(tab.dataWorker), tab.gone]);
		} catch (error) {
			if (attempt >= ROUTE_ATTEMPTS || !(error instanceof TabGoneError)) throw error;
		}
	}
}
