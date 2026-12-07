/**
 * Dedicated Data Worker
 *
 * This worker handles the actual SQLite/OPFS operations.
 * It uses wa-sqlite with AccessHandlePoolVFS which works without cross-origin isolation.
 *
 * Architecture (based on Notion's approach):
 * - Each tab starts one data worker. Only the worker that holds the Web Lock `DATA_DB_LOCK`
 *   opens the database, so two workers never hold the OPFS files at the same time
 * - The SharedWorker coordinator routes the calls of every tab to that worker
 */

import * as Comlink from 'comlink';

// wa-sqlite imports - see: https://github.com/rhashimoto/wa-sqlite#api
// SQLiteESMFactory: WebAssembly module factory for SQLite
// SQLite namespace: Contains Factory function and SQLite constants (SQLITE_OK, SQLITE_OPEN_*, etc.)
import SQLiteESMFactory from 'wa-sqlite/dist/wa-sqlite.mjs';
import * as SQLite from 'wa-sqlite';
import { AccessHandlePoolVFS } from 'wa-sqlite/src/examples/AccessHandlePoolVFS.js';
import { latestWins } from '@n8n/utils/promise/latest-wins';
import { runSerially } from '@n8n/utils/run-serially';
import { sleep } from '@n8n/utils/sleep';
import type { INodeTypeNameVersion } from 'n8n-workflow';
import { DATA_DB_LOCK, DATA_WORKER_CHANNEL } from '../constants';
import { getAllTableSchemas } from './db';
import {
	getAllNodeTypes as getAllNodeTypesOp,
	getNodesInformation as getNodesInformationOp,
	syncNodeTypes as syncNodeTypesOp,
	type Enqueue,
} from './operations/loadNodeTypes';
import {
	exec as execOp,
	query as queryOp,
	queryWithParams as queryWithParamsOp,
	close as closeOp,
} from './operations/query';
import type {
	DataWorkerContext,
	DataWorkerState,
	NodeTypesChangedMessage,
	QueryResult,
	SQLiteAPI,
	SQLiteParam,
} from './types';

export type { DataWorkerState, QueryResult, SQLiteAPI, SQLiteParam } from './types';

const state: DataWorkerState = {
	sqlite3: null,
	db: null,
	vfs: null,
	context: null,
};

const DB_NAME = 'n8n';
const VFS_NAME = 'n8n-opfs';
/**
 * The browser frees the lock of a dead worker and its OPFS access handles separately, in no fixed
 * order. So the next owner tries to take the handles again before it fails.
 */
const OPEN_ATTEMPTS = 5;
const OPEN_RETRY_DELAY = 200;

// Every database operation runs alone, so a write never runs inside another transaction.
const pendingOperations = new Map<string, Promise<unknown>>();
const DB_QUEUE_KEY = 'db';
const enqueue: Enqueue = async (operation) =>
	await runSerially(pendingOperations, DB_QUEUE_KEY, operation);

// A DOMException is not an Error in every realm, so only its name is checked.
function isAccessHandleBusy(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'name' in error &&
		error.name === 'NoModificationAllowedError'
	);
}

async function createVfs(module: unknown): Promise<AccessHandlePoolVFS> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await AccessHandlePoolVFS.create(VFS_NAME, module);
		} catch (error) {
			if (attempt >= OPEN_ATTEMPTS || !isAccessHandleBusy(error)) throw error;
			await sleep(OPEN_RETRY_DELAY);
		}
	}
}

async function openDatabase(): Promise<void> {
	const module = await SQLiteESMFactory();
	const sqlite3 = SQLite.Factory(module) as SQLiteAPI;
	const vfs = await createVfs(module);
	sqlite3.vfs_register(vfs, true);

	const openFlags = SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE;
	const db = await sqlite3.open_v2(DB_NAME, openFlags, VFS_NAME);
	for (const schema of getAllTableSchemas()) {
		await sqlite3.exec(db, schema);
	}

	Object.assign(state, { sqlite3, db, vfs });
}

let ownership: Promise<void> | undefined;
let releaseDatabase: (() => void) | undefined;

/**
 * Resolves when this worker holds `DATA_DB_LOCK` and has opened the database. The worker keeps
 * the lock until `close()` or until it ends, and then the browser gives it to the next worker.
 * Rejects when the database doesn't open, and then frees the lock.
 */
async function whenOwner(): Promise<void> {
	ownership ??= new Promise<void>((resolve, reject) => {
		navigator.locks
			.request(DATA_DB_LOCK, async () => {
				try {
					await openDatabase();
				} catch (error) {
					reject(error);
					return;
				}
				resolve();
				await new Promise<void>((release) => {
					releaseDatabase = release;
				});
			})
			.catch(reject);
	});
	await ownership;
}

/**
 * Stores the values the worker needs to call the server. The main thread sends them with every
 * initialize, so a new `browser-id` replaces the old one.
 */
function initialize(context: DataWorkerContext): void {
	state.context = context;
}

/**
 * Makes the stored node types match the server, and tells every tab when they change.
 * A call while a sync runs starts one more sync after it, so a file that the server rewrites
 * during a sync is always read.
 */
const syncNodeTypes = latestWins(async () => {
	const { changed, etag } = await syncNodeTypesOp(state, enqueue);
	if (!changed) return;

	const message: NodeTypesChangedMessage = { type: 'nodeTypesChanged', etag };
	const channel = new BroadcastChannel(DATA_WORKER_CHANNEL);
	channel.postMessage(message);
	channel.close();
});

async function getAllNodeTypes() {
	return await enqueue(async () => await getAllNodeTypesOp(state));
}

async function getNodesInformation(nodeInfos: INodeTypeNameVersion[]) {
	return await getNodesInformationOp(state, enqueue, nodeInfos);
}

/**
 * Execute a SQL statement (for INSERT, UPDATE, DELETE, CREATE, etc.)
 */
async function exec(sql: string): Promise<void> {
	await enqueue(async () => await execOp(state, sql));
}

/**
 * Execute a SQL query and return results (for SELECT)
 */
async function query(sql: string): Promise<QueryResult> {
	return await enqueue(async () => await queryOp(state, sql));
}

/**
 * Execute a SQL query with bound parameters
 */
async function queryWithParams(sql: string, params: SQLiteParam[] = []): Promise<QueryResult> {
	return await enqueue(async () => await queryWithParamsOp(state, sql, params));
}

/**
 * Close the database connection, and free the lock for the next worker
 */
async function close(): Promise<void> {
	await enqueue(async () => await closeOp(state));
	releaseDatabase?.();
}

// Export the worker API
export const dataWorkerApi = {
	whenOwner,
	initialize,
	syncNodeTypes,
	getAllNodeTypes,
	getNodesInformation,
	exec,
	query,
	queryWithParams,
	close,
};

export type DataWorkerApi = typeof dataWorkerApi;

// Expose the API via Comlink for direct communication
Comlink.expose(dataWorkerApi);

// Also handle MessageChannel connections from the coordinator
self.onmessage = (event: MessageEvent) => {
	if (event.data?.type === 'connect' && event.data.port instanceof MessagePort) {
		Comlink.expose(dataWorkerApi, event.data.port);
	}
};
