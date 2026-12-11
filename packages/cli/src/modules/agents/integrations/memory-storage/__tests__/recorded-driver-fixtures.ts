import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type Redis from 'ioredis';
import type { Collection, Db, MongoClient } from 'mongodb';
import { jsonParse } from 'n8n-workflow';
import type { Pool, PoolClient, QueryResult } from 'pg';

const FIXTURES_DIR = join(__dirname, 'fixtures');

export type RecordedBackend = 'postgres' | 'redis' | 'mongodb';

export interface RecordedError {
	name: string;
	message: string;
	code?: string | number;
}

export interface RecordedDriverCall {
	op: string;
	signature?: string;
	result?: unknown;
	error?: RecordedError;
}

export interface RecordedFixtureFile {
	backend: RecordedBackend;
	engineVersion: string;
	recordedAt: string;
	tests: Record<string, RecordedDriverCall[]>;
}

const DATE_TAG = '__recordedDate';

function encodeValue(value: unknown): unknown {
	if (value instanceof Date) {
		return { [DATE_TAG]: value.toISOString() };
	}
	if (Array.isArray(value)) {
		return value.map(encodeValue);
	}
	if (value !== null && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (v !== undefined) {
				out[k] = encodeValue(v);
			}
		}
		return out;
	}
	return value;
}

function decodeValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(decodeValue);
	}
	if (value !== null && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		if (Object.keys(record).length === 1 && typeof record[DATE_TAG] === 'string') {
			return new Date(record[DATE_TAG]);
		}
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(record)) {
			out[k] = decodeValue(v);
		}
		return out;
	}
	return value;
}

function serializeError(error: unknown): RecordedError {
	const errorObject = error instanceof Error ? error : new Error(String(error));
	const code =
		typeof error === 'object' && error !== null && 'code' in error
			? (error as { code?: string | number }).code
			: undefined;
	return {
		name: errorObject.name,
		message: errorObject.message,
		...(code !== undefined ? { code } : {}),
	};
}

function reviveError(recorded: RecordedError): Error {
	const errorObject = new Error(recorded.message);
	errorObject.name = recorded.name;
	if (recorded.code !== undefined) {
		(errorObject as Error & { code?: string | number }).code = recorded.code;
	}
	return errorObject;
}

function normalizeSql(sql: string): string {
	return sql.replace(/\s+/g, ' ').trim();
}

export function fixturePathFor(backend: RecordedBackend): string {
	return join(FIXTURES_DIR, `${backend}.recorded.json`);
}

export function saveRecordedFixture(fixture: RecordedFixtureFile): void {
	const path = fixturePathFor(fixture.backend);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
}

export function loadRecordedFixture(backend: RecordedBackend): RecordedFixtureFile {
	const raw = readFileSync(fixturePathFor(backend), 'utf8');
	return jsonParse<RecordedFixtureFile>(raw);
}

// ---------------------------------------------------------------------------
// Postgres Pool recorder & replayer
// ---------------------------------------------------------------------------

export function createRecordingPgPool(realPool: Pool, calls: RecordedDriverCall[]): Pool {
	async function recordQuery(
		op: 'pool.query' | 'client.query',
		target: Pick<Pool, 'query'>,
		sql: string,
		params?: unknown[],
	): Promise<QueryResult> {
		const signature = normalizeSql(sql);
		try {
			const res = await (params !== undefined ? target.query(sql, params) : target.query(sql));
			calls.push({
				op,
				signature,
				result: encodeValue({
					rows: res.rows,
					rowCount: res.rowCount,
					command: res.command,
				}),
			});
			return res;
		} catch (error) {
			calls.push({ op, signature, error: serializeError(error) });
			throw error;
		}
	}

	return {
		query: async (sql: string, params?: unknown[]) =>
			await recordQuery('pool.query', realPool, sql, params),
		connect: async () => {
			const client = await realPool.connect();
			return {
				query: async (sql: string, params?: unknown[]) =>
					await recordQuery('client.query', client, sql, params),
				release: () => client.release(),
			} as unknown as PoolClient;
		},
		end: async () => await realPool.end(),
	} as unknown as Pool;
}

export function createReplayingPgPool(calls: RecordedDriverCall[]): {
	pool: Pool;
	assertExhausted: () => void;
} {
	let cursor = 0;

	function nextCall(expectedOp: string, sql: string): QueryResult {
		const recorded = calls[cursor++];
		if (!recorded) {
			throw new Error(`Postgres replay exhausted at call #${cursor} (${expectedOp}: ${sql})`);
		}
		expect(recorded.op).toBe(expectedOp);
		expect(normalizeSql(sql)).toBe(recorded.signature);
		if (recorded.error) {
			throw reviveError(recorded.error);
		}
		return decodeValue(recorded.result) as QueryResult;
	}

	const pool = {
		query: async (sql: string) => nextCall('pool.query', sql),
		connect: async () =>
			({
				query: async (sql: string) => nextCall('client.query', sql),
				release: () => undefined,
			}) as unknown as PoolClient,
		end: async () => undefined,
	} as unknown as Pool;

	return {
		pool,
		assertExhausted: () => {
			expect(cursor).toBe(calls.length);
		},
	};
}

// ---------------------------------------------------------------------------
// Redis client recorder & replayer
// ---------------------------------------------------------------------------

const REDIS_DIRECT_METHODS = ['get', 'mget', 'smembers', 'set', 'del', 'pexpire', 'eval'] as const;
const REDIS_PIPELINE_METHODS = ['set', 'sadd', 'expire', 'del', 'srem'] as const;

export function createRecordingRedisClient(realClient: Redis, calls: RecordedDriverCall[]): Redis {
	const wrapper: Record<string, unknown> = {};

	for (const method of REDIS_DIRECT_METHODS) {
		wrapper[method] = async (...args: unknown[]) => {
			const signature = method === 'eval' ? `eval(${String(args[1])} keys)` : method;
			try {
				const fn = realClient[method] as (...fnArgs: unknown[]) => Promise<unknown>;
				const res = await fn.apply(realClient, args);
				calls.push({ op: `redis.${method}`, signature, result: encodeValue(res) });
				return res;
			} catch (error) {
				calls.push({ op: `redis.${method}`, signature, error: serializeError(error) });
				throw error;
			}
		};
	}

	wrapper.pipeline = () => {
		const realPipe = realClient.pipeline();
		const commandNames: string[] = [];
		const pipeWrapper: Record<string, unknown> = {};

		for (const method of REDIS_PIPELINE_METHODS) {
			pipeWrapper[method] = (...args: unknown[]) => {
				commandNames.push(method);
				const fn = realPipe[method] as (...fnArgs: unknown[]) => unknown;
				fn.apply(realPipe, args);
				return pipeWrapper;
			};
		}

		pipeWrapper.exec = async () => {
			const signature = commandNames.join(',');
			try {
				const res = await realPipe.exec();
				calls.push({ op: 'redis.pipeline.exec', signature, result: encodeValue(res) });
				return res;
			} catch (error) {
				calls.push({ op: 'redis.pipeline.exec', signature, error: serializeError(error) });
				throw error;
			}
		};

		return pipeWrapper;
	};

	wrapper.quit = async () => await realClient.quit();

	return wrapper as unknown as Redis;
}

export function createReplayingRedisClient(calls: RecordedDriverCall[]): {
	client: Redis;
	assertExhausted: () => void;
} {
	let cursor = 0;

	function nextCall(expectedOp: string, signature: string): unknown {
		const recorded = calls[cursor++];
		if (!recorded) {
			throw new Error(`Redis replay exhausted at call #${cursor} (${expectedOp}: ${signature})`);
		}
		expect(recorded.op).toBe(expectedOp);
		expect(signature).toBe(recorded.signature);
		if (recorded.error) {
			throw reviveError(recorded.error);
		}
		return decodeValue(recorded.result);
	}

	const wrapper: Record<string, unknown> = {};

	for (const method of REDIS_DIRECT_METHODS) {
		wrapper[method] = async (...args: unknown[]) => {
			const signature = method === 'eval' ? `eval(${String(args[1])} keys)` : method;
			return nextCall(`redis.${method}`, signature);
		};
	}

	wrapper.pipeline = () => {
		const commandNames: string[] = [];
		const pipeWrapper: Record<string, unknown> = {};

		for (const method of REDIS_PIPELINE_METHODS) {
			pipeWrapper[method] = () => {
				commandNames.push(method);
				return pipeWrapper;
			};
		}

		pipeWrapper.exec = async () => nextCall('redis.pipeline.exec', commandNames.join(','));
		return pipeWrapper;
	};

	wrapper.quit = async () => 'OK';

	return {
		client: wrapper as unknown as Redis,
		assertExhausted: () => {
			expect(cursor).toBe(calls.length);
		},
	};
}

// ---------------------------------------------------------------------------
// MongoDB client recorder & replayer
// ---------------------------------------------------------------------------

const MONGO_COLLECTION_METHODS = [
	'createIndex',
	'findOne',
	'replaceOne',
	'bulkWrite',
	'deleteOne',
	'deleteMany',
	'findOneAndUpdate',
] as const;

export function createRecordingMongoClient(
	realClient: MongoClient,
	calls: RecordedDriverCall[],
): MongoClient {
	return {
		db: (dbName: string) => {
			const realDb = realClient.db(dbName);
			return {
				collection: (collectionName: string) => {
					const realCol = realDb.collection(collectionName);
					const colWrapper: Record<string, unknown> = {};

					for (const method of MONGO_COLLECTION_METHODS) {
						colWrapper[method] = async (...args: unknown[]) => {
							const op = `mongo.${method}`;
							try {
								const fn = realCol[method] as (...fnArgs: unknown[]) => Promise<unknown>;
								const res = await fn.apply(realCol, args);
								calls.push({ op, signature: collectionName, result: encodeValue(res) });
								return res;
							} catch (error) {
								calls.push({ op, signature: collectionName, error: serializeError(error) });
								throw error;
							}
						};
					}

					colWrapper.find = (...findArgs: unknown[]) => {
						const realCursor = (
							realCol.find as (...args: unknown[]) => ReturnType<Collection['find']>
						)(...findArgs);
						return {
							sort: (...sortArgs: unknown[]) => {
								const sorted = (
									realCursor.sort as (...args: unknown[]) => ReturnType<typeof realCursor.sort>
								)(...sortArgs);
								return {
									toArray: async () => {
										const op = 'mongo.find.sort.toArray';
										try {
											const res = await sorted.toArray();
											calls.push({ op, signature: collectionName, result: encodeValue(res) });
											return res;
										} catch (error) {
											calls.push({ op, signature: collectionName, error: serializeError(error) });
											throw error;
										}
									},
								};
							},
						};
					};

					return colWrapper as unknown as Collection;
				},
			} as unknown as Db;
		},
		close: async () => await realClient.close(),
	} as unknown as MongoClient;
}

export function createReplayingMongoClient(calls: RecordedDriverCall[]): {
	client: MongoClient;
	assertExhausted: () => void;
} {
	let cursor = 0;

	function nextCall(expectedOp: string, collectionName: string): unknown {
		const recorded = calls[cursor++];
		if (!recorded) {
			throw new Error(`MongoDB replay exhausted at call #${cursor} (${expectedOp})`);
		}
		expect(recorded.op).toBe(expectedOp);
		expect(collectionName).toBe(recorded.signature);
		if (recorded.error) {
			throw reviveError(recorded.error);
		}
		return decodeValue(recorded.result);
	}

	const client = {
		db: () =>
			({
				collection: (collectionName: string) => {
					const colWrapper: Record<string, unknown> = {};
					for (const method of MONGO_COLLECTION_METHODS) {
						colWrapper[method] = async () => nextCall(`mongo.${method}`, collectionName);
					}
					colWrapper.find = () => ({
						sort: () => ({
							toArray: async () => nextCall('mongo.find.sort.toArray', collectionName),
						}),
					});
					return colWrapper as unknown as Collection;
				},
			}) as unknown as Db,
		close: async () => undefined,
	} as unknown as MongoClient;

	return {
		client,
		assertExhausted: () => {
			expect(cursor).toBe(calls.length);
		},
	};
}
