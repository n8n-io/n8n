/**
 * Node Types
 *
 * Syncs the node types from the server into the local SQLite database, and reads them back.
 * The functions take the data worker state, so tests can call them without a worker.
 */

import { N8N_CLIENT_EDITOR_UI, N8N_CLIENT_HEADER } from '@n8n/constants';
import { OperationalError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import type { INodeTypeDescription, INodeTypeNameVersion } from 'n8n-workflow';
import { jsonParse } from 'n8n-workflow';
import type {
	DataWorkerContext,
	DataWorkerState,
	NodeTypesSnapshot,
} from '@/app/workers/data/types';
import { exec, execWithParams, query, queryWithParams, withTrx } from './query';

/** Runs a database operation after the operations queued before it. */
export type Enqueue = <T>(operation: () => Promise<T>) => Promise<T>;

const NODE_TYPES_FILE = 'types/nodes.json';
/** The server can still be writing the file right after it starts, so a body that doesn't parse is read again. */
const FETCH_ATTEMPTS = 5;
const FETCH_RETRY_DELAY = 500;
/** The locale of the descriptions in `types/nodes.json`. */
const SOURCE_LOCALE = 'en';

const ETAG_KEY = 'nodeTypesEtag';
const VERSION_KEY = 'version';
const LOCALE_KEY = 'locale';

function idOf(name: string, version: number): string {
	return `${name}@${version}`;
}

function versionsOf(nodeType: INodeTypeDescription): number[] {
	return Array.isArray(nodeType.version) ? nodeType.version : [nodeType.version];
}

function isNodeTypeDescription(value: unknown): value is INodeTypeDescription {
	return (
		isRecord(value) &&
		typeof value.name === 'string' &&
		(typeof value.version === 'number' || Array.isArray(value.version))
	);
}

function requireContext(state: DataWorkerState): DataWorkerContext {
	if (!state.context) {
		throw new Error('[DataWorker] No context. Call initialize(context) first');
	}
	return state.context;
}

async function readMetadata(state: DataWorkerState, key: string): Promise<string | null> {
	const result = await queryWithParams(state, 'SELECT value FROM metadata WHERE key = ?', [key]);
	return result.rows.length ? String(result.rows[0][0]) : null;
}

async function writeMetadata(state: DataWorkerState, key: string, value: string): Promise<void> {
	await execWithParams(
		state,
		"INSERT OR REPLACE INTO metadata (key, value, updated_at) VALUES (?, ?, datetime('now'))",
		[key, value],
	);
}

/** Whether the database holds the node types of this `ETag`, for this version and locale. */
async function holdsNodeTypesOf(
	state: DataWorkerState,
	etag: string,
	context: DataWorkerContext,
): Promise<boolean> {
	return (
		(await readMetadata(state, ETAG_KEY)) === etag &&
		(await readMetadata(state, VERSION_KEY)) === context.version &&
		(await readMetadata(state, LOCALE_KEY)) === context.locale
	);
}

/** Replaces every stored node type, and the translations that came from them, in one transaction. */
async function replaceNodeTypes(
	state: DataWorkerState,
	nodeTypes: INodeTypeDescription[],
	etag: string | null,
	context: DataWorkerContext,
): Promise<void> {
	await withTrx(state, async () => {
		await exec(
			state,
			'DELETE FROM nodeTypes; DELETE FROM nodeTypeVersions; DELETE FROM nodeTypeTranslations;',
		);
		for (const nodeType of nodeTypes) {
			const versions = versionsOf(nodeType);
			const id = idOf(nodeType.name, versions[0]);
			await execWithParams(state, 'INSERT OR REPLACE INTO nodeTypes (id, data) VALUES (?, ?)', [
				id,
				JSON.stringify(nodeType),
			]);
			for (const version of versions) {
				await execWithParams(
					state,
					'INSERT OR REPLACE INTO nodeTypeVersions (id, nodeTypeId) VALUES (?, ?)',
					[idOf(nodeType.name, version), id],
				);
			}
		}
		// An empty ETag never matches a response, so the next sync replaces the rows again.
		await writeMetadata(state, ETAG_KEY, etag ?? '');
		await writeMetadata(state, VERSION_KEY, context.version);
		await writeMetadata(state, LOCALE_KEY, context.locale);
	});
	state.replaceCount++;
}

/**
 * Makes the database match `types/nodes.json` on the server.
 *
 * The browser revalidates its cached copy (`cache: 'no-cache'`), so an unchanged file can come
 * back as a 304. When the `ETag` matches the stored one, nothing is written. Otherwise every row
 * is replaced, so a description that changed at the same `name@version` is replaced too.
 *
 * @returns whether the stored node types changed, and the `ETag` they have now.
 */
export async function syncNodeTypes(
	state: DataWorkerState,
	enqueue: Enqueue,
): Promise<{ changed: boolean; etag: string | null }> {
	const context = requireContext(state);
	const url = `${context.baseUrl}${NODE_TYPES_FILE}`;

	for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt++) {
		const response = await fetch(url, { cache: 'no-cache', credentials: 'include' });
		if (!response.ok) {
			throw new OperationalError(
				`[DataWorker] ${NODE_TYPES_FILE} answered with status ${response.status}`,
			);
		}

		const etag = response.headers.get('etag');
		if (etag && (await enqueue(async () => await holdsNodeTypesOf(state, etag, context)))) {
			await response.body?.cancel();
			return { changed: false, etag };
		}

		const body: unknown = await response.json().catch(() => undefined);
		if (Array.isArray(body)) {
			const nodeTypes = body.filter(isNodeTypeDescription);
			if (nodeTypes.length === 0) {
				throw new OperationalError(`[DataWorker] ${NODE_TYPES_FILE} lists no node types`);
			}
			await enqueue(async () => await replaceNodeTypes(state, nodeTypes, etag, context));
			return { changed: true, etag };
		}

		await sleep(FETCH_RETRY_DELAY * attempt);
	}

	throw new OperationalError(`[DataWorker] Could not read ${NODE_TYPES_FILE}`);
}

/** Every stored node type, with the `ETag` of the file it came from. */
export async function getAllNodeTypes(state: DataWorkerState): Promise<NodeTypesSnapshot> {
	const result = await query(state, 'SELECT data FROM nodeTypes');
	return {
		etag: (await readMetadata(state, ETAG_KEY)) || null,
		nodeTypes: result.rows.map((row) => jsonParse<INodeTypeDescription>(String(row[0]))),
	};
}

async function readDescriptions(
	state: DataWorkerState,
	sql: string,
	nodeInfos: INodeTypeNameVersion[],
	params: string[] = [],
): Promise<Map<string, INodeTypeDescription>> {
	const found = new Map<string, INodeTypeDescription>();
	for (const { name, version } of nodeInfos) {
		const id = idOf(name, version);
		const result = await queryWithParams(state, sql, [id, ...params]);
		if (result.rows.length) {
			found.set(id, jsonParse<INodeTypeDescription>(String(result.rows[0][0])));
		}
	}
	return found;
}

async function fetchTranslatedNodeTypes(
	context: DataWorkerContext,
	nodeInfos: INodeTypeNameVersion[],
): Promise<INodeTypeDescription[]> {
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	// The same headers as the editor's REST client, which sends them to same-origin URLs only.
	if (context.restUrl.startsWith('/')) {
		headers[N8N_CLIENT_HEADER] = N8N_CLIENT_EDITOR_UI;
		headers['browser-id'] = context.browserId;
	}
	const response = await fetch(`${context.restUrl}/node-types`, {
		method: 'POST',
		credentials: 'include',
		headers,
		body: JSON.stringify({ nodeInfos }),
	});
	if (!response.ok) {
		throw new OperationalError(
			`[DataWorker] POST /node-types answered with status ${response.status}`,
		);
	}
	const body: unknown = await response.json();
	if (!isRecord(body) || !Array.isArray(body.data)) {
		throw new OperationalError('[DataWorker] POST /node-types returned no list of node types');
	}
	return body.data.filter(isNodeTypeDescription);
}

/**
 * The descriptions of the given node type versions. For English they come from the stored node
 * types. For other locales they come with their translations from the REST API, and are stored
 * until the next replace. A type the server doesn't know is left out.
 */
export async function getNodesInformation(
	state: DataWorkerState,
	enqueue: Enqueue,
	nodeInfos: INodeTypeNameVersion[],
): Promise<INodeTypeDescription[]> {
	const context = requireContext(state);

	if (context.locale === SOURCE_LOCALE) {
		const found = await enqueue(
			async () =>
				await readDescriptions(
					state,
					'SELECT n.data FROM nodeTypeVersions v JOIN nodeTypes n ON n.id = v.nodeTypeId WHERE v.id = ?',
					nodeInfos,
				),
		);
		return [...found.values()];
	}

	const stored = await enqueue(
		async () =>
			await readDescriptions(
				state,
				'SELECT data FROM nodeTypeTranslations WHERE id = ? AND locale = ?',
				nodeInfos,
				[context.locale],
			),
	);
	const missing = nodeInfos.filter(({ name, version }) => !stored.has(idOf(name, version)));
	if (missing.length === 0) return [...stored.values()];

	const replaceCount = state.replaceCount;
	const fetched = await fetchTranslatedNodeTypes(context, missing);
	await enqueue(async () => {
		// A replace during the request cleared the translations. These came from the older set.
		if (state.replaceCount !== replaceCount) return;
		await withTrx(state, async () => {
			for (const nodeType of fetched) {
				for (const version of versionsOf(nodeType)) {
					await execWithParams(
						state,
						'INSERT OR REPLACE INTO nodeTypeTranslations (id, locale, data) VALUES (?, ?, ?)',
						[idOf(nodeType.name, version), context.locale, JSON.stringify(nodeType)],
					);
				}
			}
		});
	});
	return [...stored.values(), ...fetched];
}
