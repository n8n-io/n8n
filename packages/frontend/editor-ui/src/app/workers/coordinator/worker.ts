/**
 * SharedWorker Coordinator
 *
 * This SharedWorker routes the calls of every tab to the dedicated data worker that owns the
 * database. Based on Notion's architecture.
 *
 * Architecture:
 * - Each tab creates both a connection to this SharedWorker AND its own dedicated data worker
 * - Only ONE tab's dedicated worker opens the database: the one that holds the Web Lock `DATA_DB_LOCK`
 * - All queries from any tab are routed through here to that worker
 */

/// <reference lib="webworker" />

declare const self: SharedWorkerGlobalScope;

import * as Comlink from 'comlink';
import type { INodeTypeNameVersion } from 'n8n-workflow';
import { buildScopeOfWorker, DATA_COORDINATOR_LOCK, withBuildScope } from '@/app/workers/constants';
import type { DataWorkerContext, SQLiteParam } from '@/app/workers/data/types';
import { createCoordinatorState, registerTab, routeToOwner, unregisterTab } from './tabs';

const state = createCoordinatorState();

// The coordinator holds this lock while it lives. A tab that gets it knows the coordinator died.
const holdsCoordinatorLock = new Promise<void>((resolve) => {
	const lock = withBuildScope(DATA_COORDINATOR_LOCK, buildScopeOfWorker(self.name));
	void navigator.locks.request(lock, async () => {
		resolve();
		await new Promise<never>(() => {});
	});
});

// ============================================================================
// Public API exposed to tabs
// ============================================================================

const coordinatorApi = {
	/**
	 * Register a tab and its dedicated data worker with the coordinator
	 */
	async registerTab(tabId: string, dataWorkerPort: MessagePort): Promise<void> {
		await holdsCoordinatorLock;
		registerTab(state, tabId, dataWorkerPort);
	},

	/**
	 * Unregister a tab when it closes
	 */
	unregisterTab(tabId: string): void {
		unregisterTab(state, tabId);
	},

	/**
	 * Send the context of the calling tab to the active data worker, and to every later one
	 */
	async initialize(context: DataWorkerContext): Promise<void> {
		state.context = context;
		await routeToOwner(state, async (worker) => await worker.initialize(context));
	},

	async syncNodeTypes(): Promise<void> {
		await routeToOwner(state, async (worker) => await worker.syncNodeTypes());
	},

	async getAllNodeTypes() {
		return await routeToOwner(state, async (worker) => await worker.getAllNodeTypes());
	},

	async getNodesInformation(nodeInfos: INodeTypeNameVersion[]) {
		return await routeToOwner(state, async (worker) => await worker.getNodesInformation(nodeInfos));
	},

	/**
	 * Execute a SQL statement (routes to active tab's worker)
	 */
	async exec(sql: string): Promise<void> {
		await routeToOwner(state, async (worker) => await worker.exec(sql));
	},

	/**
	 * Execute a SQL query (routes to active tab's worker)
	 */
	async query(sql: string) {
		return await routeToOwner(state, async (worker) => await worker.query(sql));
	},

	/**
	 * Execute a SQL query with parameters (routes to active tab's worker)
	 */
	async queryWithParams(sql: string, params: SQLiteParam[] = []) {
		return await routeToOwner(state, async (worker) => await worker.queryWithParams(sql, params));
	},

	/**
	 * Get the current active tab ID
	 */
	getActiveTabId(): string | null {
		return state.activeTabId;
	},

	/**
	 * Get the number of connected tabs
	 */
	getTabCount(): number {
		return state.tabs.size;
	},
};

export type CoordinatorApi = typeof coordinatorApi;

// ============================================================================
// SharedWorker connection handling
// ============================================================================

self.onconnect = (e: MessageEvent) => {
	Comlink.expose(coordinatorApi, e.ports[0]);
};
