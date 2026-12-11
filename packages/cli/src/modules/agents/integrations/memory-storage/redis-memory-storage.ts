import type Redis from 'ioredis';

import {
	type ExternalMemoryRecordStore,
	type MemoryLockAcquireOptions,
	type MemoryLockReleaseOptions,
	type MemoryRecord,
	type MemoryRecordQuery,
	type MemoryRecordType,
} from './agent-memory-storage.interface';
import { BaseExternalMemoryStorage } from './base-external-memory-storage';

export interface RedisCredentialData {
	host?: string;
	port?: number;
	database?: number;
	user?: string;
	password?: string;
	ssl?: boolean;
	disableTlsVerification?: boolean;
}

export interface RedisMemoryStorageOptions {
	keyPrefix: string;
	ttlSeconds: number;
	credential: RedisCredentialData;
	/** Optional pre-built ioredis client (useful for tests with ioredis-mock). */
	client?: Redis;
}

interface SerializedRedisRecord {
	agentId: string;
	recordType: MemoryRecordType;
	recordId: string;
	scopeId: string;
	status: string | null;
	payload: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
}

const RELEASE_LOCK_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

const ACQUIRE_OR_REFRESH_LOCK_LUA = `
local current = redis.call('get', KEYS[1])
if not current or current == ARGV[1] then
  redis.call('set', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
  return 1
else
  return 0
end
`;

export class RedisMemoryRecordStore implements ExternalMemoryRecordStore {
	readonly backendName = 'redis';

	private readonly prefix: string;
	private readonly ttlSeconds: number;
	private client: Redis | null;
	private readonly ownsClient: boolean;

	constructor(private readonly options: RedisMemoryStorageOptions) {
		this.prefix = options.keyPrefix;
		this.ttlSeconds = Math.max(0, Math.floor(options.ttlSeconds));
		this.client = options.client ?? null;
		this.ownsClient = !options.client;
	}

	private async getClient(): Promise<Redis> {
		if (!this.client) {
			const { Redis: IoRedis } = await import('ioredis');
			const cred = this.options.credential;
			this.client = new IoRedis({
				host: cred.host ?? 'localhost',
				port: typeof cred.port === 'number' ? cred.port : 6379,
				db: typeof cred.database === 'number' ? cred.database : 0,
				...(cred.user ? { username: cred.user } : {}),
				...(cred.password ? { password: cred.password } : {}),
				...(cred.ssl
					? {
							tls: {
								rejectUnauthorized: !cred.disableTlsVerification,
							},
						}
					: {}),
				maxRetriesPerRequest: 2,
			});
		}
		return this.client;
	}

	private recordKey(agentId: string, recordType: MemoryRecordType, recordId: string): string {
		return `${this.prefix}${agentId}:${recordType}:${recordId}`;
	}

	private typeIndexKey(agentId: string, recordType: MemoryRecordType): string {
		return `${this.prefix}${agentId}:idx:${recordType}`;
	}

	private scopeIndexKey(agentId: string, recordType: MemoryRecordType, scopeId: string): string {
		return `${this.prefix}${agentId}:idx:${recordType}:scope:${scopeId}`;
	}

	private lockKey(agentId: string, lockKey: string): string {
		return `${this.prefix}${agentId}:lock:${lockKey}`;
	}

	async get<TPayload extends Record<string, unknown>>(
		agentId: string,
		recordType: MemoryRecordType,
		recordId: string,
	): Promise<MemoryRecord<TPayload> | null> {
		const client = await this.getClient();
		const raw = await client.get(this.recordKey(agentId, recordType, recordId));
		if (!raw) return null;
		return this.deserialize<TPayload>(raw);
	}

	async put<TPayload extends Record<string, unknown>>(
		record: MemoryRecord<TPayload>,
	): Promise<void> {
		await this.putMany([record]);
	}

	async putMany<TPayload extends Record<string, unknown>>(
		records: Array<MemoryRecord<TPayload>>,
	): Promise<void> {
		if (records.length === 0) return;
		const client = await this.getClient();
		const pipeline = client.pipeline();

		for (const record of records) {
			const key = this.recordKey(record.agentId, record.recordType, record.recordId);
			const serialized = this.serialize(record);
			if (this.ttlSeconds > 0) {
				pipeline.set(key, serialized, 'EX', this.ttlSeconds);
			} else {
				pipeline.set(key, serialized);
			}

			const typeIdx = this.typeIndexKey(record.agentId, record.recordType);
			pipeline.sadd(typeIdx, record.recordId);
			if (this.ttlSeconds > 0) {
				pipeline.expire(typeIdx, this.ttlSeconds);
			}

			if (record.scopeId) {
				const scopeIdx = this.scopeIndexKey(record.agentId, record.recordType, record.scopeId);
				pipeline.sadd(scopeIdx, record.recordId);
				if (this.ttlSeconds > 0) {
					pipeline.expire(scopeIdx, this.ttlSeconds);
				}
			}
		}

		await pipeline.exec();
	}

	async delete(agentId: string, recordType: MemoryRecordType, recordId: string): Promise<boolean> {
		const client = await this.getClient();
		const existing = await this.get(agentId, recordType, recordId);
		const pipeline = client.pipeline();
		pipeline.del(this.recordKey(agentId, recordType, recordId));
		pipeline.srem(this.typeIndexKey(agentId, recordType), recordId);
		if (existing?.scopeId) {
			pipeline.srem(this.scopeIndexKey(agentId, recordType, existing.scopeId), recordId);
		}
		const results = await pipeline.exec();
		const deletedCount = Number(results?.[0]?.[1] ?? 0);
		return deletedCount > 0;
	}

	async deleteMany(
		agentId: string,
		recordType: MemoryRecordType,
		recordIds: string[],
	): Promise<void> {
		if (recordIds.length === 0) return;
		const client = await this.getClient();
		const existingKeys = recordIds.map((id) => this.recordKey(agentId, recordType, id));
		const rawValues = await client.mget(...existingKeys);

		const pipeline = client.pipeline();
		pipeline.del(...existingKeys);
		pipeline.srem(this.typeIndexKey(agentId, recordType), ...recordIds);

		for (const raw of rawValues) {
			if (!raw) continue;
			const parsed = this.deserialize(raw);
			if (parsed.scopeId) {
				pipeline.srem(this.scopeIndexKey(agentId, recordType, parsed.scopeId), parsed.recordId);
			}
		}

		await pipeline.exec();
	}

	async query<TPayload extends Record<string, unknown>>(
		query: MemoryRecordQuery,
	): Promise<Array<MemoryRecord<TPayload>>> {
		const client = await this.getClient();

		let candidateIds: string[];
		if (query.recordIds !== undefined) {
			if (query.recordIds.length === 0) return [];
			candidateIds = [...new Set(query.recordIds)];
		} else if (query.scopeId !== undefined) {
			candidateIds = await client.smembers(
				this.scopeIndexKey(query.agentId, query.recordType, query.scopeId),
			);
		} else if (query.scopeIds !== undefined) {
			if (query.scopeIds.length === 0) return [];
			const scopeSets = await Promise.all(
				query.scopeIds.map((scopeId) =>
					client.smembers(this.scopeIndexKey(query.agentId, query.recordType, scopeId)),
				),
			);
			candidateIds = [...new Set(scopeSets.flat())];
		} else {
			candidateIds = await client.smembers(this.typeIndexKey(query.agentId, query.recordType));
		}

		if (candidateIds.length === 0) return [];

		const keys = candidateIds.map((id) => this.recordKey(query.agentId, query.recordType, id));
		const rawValues = await client.mget(...keys);

		const expiredIds: string[] = [];
		const records: Array<MemoryRecord<TPayload>> = [];

		for (let i = 0; i < candidateIds.length; i++) {
			const raw = rawValues[i];
			if (!raw) {
				expiredIds.push(candidateIds[i]);
				continue;
			}
			const record = this.deserialize<TPayload>(raw);
			if (query.scopeId !== undefined && record.scopeId !== query.scopeId) continue;
			if (query.scopeIds !== undefined && !query.scopeIds.includes(record.scopeId)) continue;
			if (query.status !== undefined && record.status !== query.status) continue;
			if (
				query.statuses !== undefined &&
				(record.status === null ||
					record.status === undefined ||
					!query.statuses.includes(record.status))
			) {
				continue;
			}
			records.push(record);
		}

		// Lazily prune expired IDs from index sets when TTL is active.
		if (expiredIds.length > 0 && query.recordIds === undefined) {
			const prune = client.pipeline();
			prune.srem(this.typeIndexKey(query.agentId, query.recordType), ...expiredIds);
			if (query.scopeId !== undefined) {
				prune.srem(
					this.scopeIndexKey(query.agentId, query.recordType, query.scopeId),
					...expiredIds,
				);
			}
			await prune.exec();
		}

		records.sort((a, b) => {
			const diff = a.createdAt.getTime() - b.createdAt.getTime();
			return diff !== 0 ? diff : a.recordId.localeCompare(b.recordId);
		});

		return records;
	}

	async acquireLock(opts: MemoryLockAcquireOptions): Promise<{ heldUntil: Date } | null> {
		const client = await this.getClient();
		const key = this.lockKey(opts.agentId, opts.lockKey);
		const ttlMs = Math.max(1, Math.floor(opts.ttlMs));
		const heldUntil = new Date(Date.now() + ttlMs);

		try {
			const acquired = await client.eval(ACQUIRE_OR_REFRESH_LOCK_LUA, 1, key, opts.holderId, ttlMs);
			return Number(acquired) === 1 ? { heldUntil } : null;
		} catch {
			// Fallback for Redis mocks that don't support Lua eval: use SET NX PX.
			const current = await client.get(key);
			if (current === opts.holderId) {
				await client.pexpire(key, ttlMs);
				return { heldUntil };
			}
			const result = await client.set(key, opts.holderId, 'PX', ttlMs, 'NX');
			return result === 'OK' ? { heldUntil } : null;
		}
	}

	async releaseLock(opts: MemoryLockReleaseOptions): Promise<void> {
		const client = await this.getClient();
		const key = this.lockKey(opts.agentId, opts.lockKey);
		try {
			await client.eval(RELEASE_LOCK_LUA, 1, key, opts.holderId);
		} catch {
			const current = await client.get(key);
			if (current === opts.holderId) {
				await client.del(key);
			}
		}
	}

	async close(): Promise<void> {
		if (this.ownsClient && this.client) {
			const client = this.client;
			this.client = null;
			await client.quit();
		}
	}

	private serialize<TPayload extends Record<string, unknown>>(
		record: MemoryRecord<TPayload>,
	): string {
		const payload: SerializedRedisRecord = {
			agentId: record.agentId,
			recordType: record.recordType,
			recordId: record.recordId,
			scopeId: record.scopeId,
			status: record.status ?? null,
			payload: record.payload,
			createdAt: record.createdAt.toISOString(),
			updatedAt: record.updatedAt.toISOString(),
		};
		return JSON.stringify(payload);
	}

	private deserialize<TPayload extends Record<string, unknown>>(
		raw: string,
	): MemoryRecord<TPayload> {
		const parsed = JSON.parse(raw) as SerializedRedisRecord;
		return {
			agentId: parsed.agentId,
			recordType: parsed.recordType,
			recordId: parsed.recordId,
			scopeId: parsed.scopeId,
			status: parsed.status,
			payload: parsed.payload as TPayload,
			createdAt: new Date(parsed.createdAt),
			updatedAt: new Date(parsed.updatedAt),
		};
	}
}

export class RedisMemoryStorage extends BaseExternalMemoryStorage {
	constructor(agentId: string, options: RedisMemoryStorageOptions) {
		super(agentId, new RedisMemoryRecordStore(options), {
			storage: 'redis',
			keyPrefix: options.keyPrefix,
			ttlSeconds: options.ttlSeconds,
		});
	}
}
