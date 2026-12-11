import type { CredentialProvider } from '@n8n/agents';
import type { AgentJsonMemoryConfig } from '@n8n/api-types';
import { UserError } from '@n8n/errors';
import RedisMock from 'ioredis-mock';
import type { Collection, Db, MongoClient } from 'mongodb';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';

import type { N8nMemory, N8nMemoryImpl } from '../../n8n-memory';
import {
	AgentMemoryStorageFactory,
	buildMongoConnectionUri,
	escapeQualifiedSqlIdentifier,
	isSafeQualifiedSqlIdentifier,
	MongoDbMemoryStorage,
	PostgresMemoryStorage,
	RedisMemoryStorage,
	sanitizeMongoErrorMessage,
} from '../index';
import {
	createReplayingMongoClient,
	createReplayingPgPool,
	createReplayingRedisClient,
	loadRecordedFixture,
} from './recorded-driver-fixtures';
import { runStorageConformanceSuite } from './storage-conformance-suite';

// 1. Redis conformance against real in-memory Redis (ioredis-mock)
runStorageConformanceSuite('RedisMemoryStorage (ioredis-mock)', () => {
	const redis = new RedisMock();
	return new RedisMemoryStorage('agent-redis-1', {
		keyPrefix: 'test:agent-mem:',
		ttlSeconds: 3600,
		credential: {},
		client: redis as never,
	});
});

// 2. Recorded real database conformance suites (Postgres 16, Redis 7, MongoDB 7)
// Re-record against local Docker containers with:
// EXTERNAL_MEMORY_INTEGRATION=1 RECORD_EXTERNAL_MEMORY_FIXTURES=1 pnpm --filter n8n exec vitest run --config vitest.config.integration.ts src/modules/agents/integrations/memory-storage/__tests__/external-memory-storage.integration.test.ts
const pgFixture = loadRecordedFixture('postgres');
runStorageConformanceSuite(
	`PostgresMemoryStorage (recorded ${pgFixture.engineVersion.split(' ')[0]} ${pgFixture.engineVersion.split(' ')[1]})`,
	(testName) => {
		const { pool, assertExhausted } = createReplayingPgPool(pgFixture.tests[testName]);
		return {
			storage: new PostgresMemoryStorage('agent-pg-it', {
				tableName: 'n8n_agent_memory_it',
				credential: {},
				pool,
			}),
			cleanup: assertExhausted,
		};
	},
);

const redisFixture = loadRecordedFixture('redis');
runStorageConformanceSuite(
	`RedisMemoryStorage (recorded ${redisFixture.engineVersion})`,
	(testName) => {
		const { client, assertExhausted } = createReplayingRedisClient(redisFixture.tests[testName]);
		return {
			storage: new RedisMemoryStorage('agent-redis-it', {
				keyPrefix: 'n8n:it-agent-mem:',
				ttlSeconds: 3600,
				credential: {},
				client,
			}),
			cleanup: assertExhausted,
		};
	},
);

const mongoFixture = loadRecordedFixture('mongodb');
runStorageConformanceSuite(
	`MongoDbMemoryStorage (recorded ${mongoFixture.engineVersion})`,
	(testName) => {
		const { client, assertExhausted } = createReplayingMongoClient(mongoFixture.tests[testName]);
		return {
			storage: new MongoDbMemoryStorage('agent-mongo-it', {
				collectionName: 'n8n_agent_memory_it',
				databaseName: 'agent_mem_it',
				credential: {},
				client,
			}),
			cleanup: assertExhausted,
		};
	},
);

describe('RedisMemoryStorage — key prefix & TTL', () => {
	it('prefixes all keys with keyPrefix and applies EX ttlSeconds', async () => {
		const redis = new RedisMock();
		const storage = new RedisMemoryStorage('agent-1', {
			keyPrefix: 'custom-prefix:',
			ttlSeconds: 120,
			credential: {},
			client: redis as never,
		});

		await storage.saveThread({ id: 'th-1', resourceId: 'res-1', title: 'TTL test' });

		const keys = await redis.keys('custom-prefix:*');
		expect(keys.length).toBeGreaterThan(0);
		expect(keys).toContain('custom-prefix:agent-1:thread:th-1');

		const ttl = await redis.ttl('custom-prefix:agent-1:thread:th-1');
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(120);
	});

	it('does not set expiry when ttlSeconds is 0', async () => {
		const redis = new RedisMock();
		const storage = new RedisMemoryStorage('agent-1', {
			keyPrefix: 'no-ttl:',
			ttlSeconds: 0,
			credential: {},
			client: redis as never,
		});

		await storage.saveThread({ id: 'th-1', resourceId: 'res-1' });

		const ttl = await redis.ttl('no-ttl:agent-1:thread:th-1');
		expect(ttl).toBe(-1);
	});
});

describe('PostgresMemoryStorage — SQL safety & DDL/DML', () => {
	it('validates and escapes qualified SQL identifiers', () => {
		expect(isSafeQualifiedSqlIdentifier('n8n_agent_memory')).toBe(true);
		expect(isSafeQualifiedSqlIdentifier('public.n8n_agent_memory')).toBe(true);
		expect(isSafeQualifiedSqlIdentifier('n8n_agent_memory; DROP TABLE users;--')).toBe(false);
		expect(isSafeQualifiedSqlIdentifier('a.b.c')).toBe(false);
		expect(escapeQualifiedSqlIdentifier('public.n8n_agent_memory')).toBe(
			'"public"."n8n_agent_memory"',
		);
		expect(() => escapeQualifiedSqlIdentifier('bad;name')).toThrow(UserError);
	});

	it('initializes table schema lazily and executes parameterized upserts/selects', async () => {
		const queries: Array<{ sql: string; params?: unknown[] }> = [];
		const fakePool = {
			query: vi.fn(async (sql: string, params?: unknown[]) => {
				queries.push({ sql, params });
				if (sql.includes('SELECT')) {
					return { rows: [], rowCount: 0 } as unknown as QueryResult;
				}
				return { rows: [], rowCount: 1 } as unknown as QueryResult;
			}),
			connect: vi.fn(async () => mock<PoolClient>()),
			end: vi.fn(async () => undefined),
		} as unknown as Pool;

		const storage = new PostgresMemoryStorage('agent-pg-1', {
			tableName: 'custom_memory',
			credential: {},
			pool: fakePool,
		});

		await storage.saveThread({ id: 't1', resourceId: 'u1', title: 'Hello' });

		expect(queries[0].sql).toContain('CREATE TABLE IF NOT EXISTS "custom_memory"');
		expect(queries[1].sql).toContain('CREATE INDEX IF NOT EXISTS "idx_custom_memory_scope"');
		expect(queries.some((q) => q.sql.includes('INSERT INTO "custom_memory"'))).toBe(true);
		expect(storage.describe()).toMatchObject({
			name: 'postgres',
			connectionParams: { storage: 'postgres', tableName: 'custom_memory' },
		});
	});
});

describe('MongoDbMemoryStorage — URI & collection wiring', () => {
	it('builds URIs from values or connectionString and sanitizes passwords in errors', () => {
		expect(
			buildMongoConnectionUri({
				configurationType: 'values',
				host: 'mongo.internal',
				port: 27017,
				user: 'admin',
				password: 's3cr3t@word',
				tls: true,
			}),
		).toBe('mongodb://admin:s3cr3t%40word@mongo.internal:27017/?appname=n8n&tls=true');

		expect(
			buildMongoConnectionUri({
				configurationType: 'connectionString',
				connectionString: 'mongodb+srv://user:pass@cluster.example.com/mydb',
			}),
		).toBe('mongodb+srv://user:pass@cluster.example.com/mydb');

		expect(sanitizeMongoErrorMessage('connect failed mongodb+srv://alice:topsecret@host/db')).toBe(
			'connect failed mongodb+srv://alice:***@host/db',
		);
	});

	it('creates compound index and reads/writes documents in the configured collection', async () => {
		const docs = new Map<string, Record<string, unknown>>();
		const collection = {
			createIndex: vi.fn(async () => 'idx'),
			findOne: vi.fn(async (filter: { _id: string }) => docs.get(filter._id) ?? null),
			replaceOne: vi.fn(async (filter: { _id: string }, doc: Record<string, unknown>) => {
				docs.set(filter._id, doc);
				return { acknowledged: true };
			}),
			deleteOne: vi.fn(async (filter: { _id: string }) => ({
				deletedCount: docs.delete(filter._id) ? 1 : 0,
			})),
		} as unknown as Collection;

		const db = {
			collection: vi.fn(() => collection),
		} as unknown as Db;

		const client = {
			db: vi.fn(() => db),
			close: vi.fn(async () => undefined),
		} as unknown as MongoClient;

		const storage = new MongoDbMemoryStorage('agent-mongo-1', {
			collectionName: 'my_memories',
			databaseName: 'agents_db',
			credential: {},
			client,
		});

		const saved = await storage.saveThread({ id: 't-mongo', resourceId: 'u1', title: 'Mongo' });
		expect(saved.title).toBe('Mongo');
		expect(client.db).toHaveBeenCalledWith('agents_db');
		expect(db.collection).toHaveBeenCalledWith('my_memories');
		expect(collection.createIndex).toHaveBeenCalledTimes(1);

		const loaded = await storage.getThread('t-mongo');
		expect(loaded?.title).toBe('Mongo');
	});
});

describe('AgentMemoryStorageFactory', () => {
	function makeFactory() {
		const n8nMemoryImpl = mock<N8nMemoryImpl>();
		const n8nMemory = mock<N8nMemory>();
		n8nMemory.getImplementation.mockReturnValue(n8nMemoryImpl);
		const credentialsService = mock<CredentialsService>();
		const factory = new AgentMemoryStorageFactory(n8nMemory, credentialsService);
		const credentialProvider = mock<CredentialProvider>();
		return { factory, n8nMemory, n8nMemoryImpl, credentialProvider };
	}

	it('returns built-in N8nMemoryImpl when storage is n8n or omitted', async () => {
		const { factory, n8nMemoryImpl, credentialProvider } = makeFactory();
		const storage = await factory.resolve({
			agentId: 'a1',
			memoryConfig: { enabled: true, storage: 'n8n' },
			credentialProvider,
		});
		expect(storage).toBe(n8nMemoryImpl);
		expect(credentialProvider.resolve).not.toHaveBeenCalled();
	});

	it('resolves Postgres, MongoDB, and Redis adapters from config and credentials', async () => {
		const { factory, credentialProvider } = makeFactory();
		credentialProvider.resolve.mockResolvedValue({ host: 'localhost', port: 5432 });

		const pgConfig: AgentJsonMemoryConfig = {
			enabled: true,
			storage: 'postgres',
			externalStorage: { type: 'postgres', credential: 'cred-pg', tableName: 'agent_mem' },
		};
		const pgStorage = await factory.resolve({
			agentId: 'a-pg',
			memoryConfig: pgConfig,
			credentialProvider,
		});
		expect(pgStorage.describe()).toMatchObject({
			name: 'postgres',
			connectionParams: { storage: 'postgres', tableName: 'agent_mem' },
		});

		const mongoConfig: AgentJsonMemoryConfig = {
			enabled: true,
			storage: 'mongodb',
			externalStorage: {
				type: 'mongodb',
				credential: 'cred-mongo',
				collectionName: 'agent_mem_col',
				databaseName: 'custom_db',
			},
		};
		const mongoStorage = await factory.resolve({
			agentId: 'a-mongo',
			memoryConfig: mongoConfig,
			credentialProvider,
		});
		expect(mongoStorage.describe()).toMatchObject({
			name: 'mongodb',
			connectionParams: {
				storage: 'mongodb',
				collectionName: 'agent_mem_col',
				databaseName: 'custom_db',
			},
		});

		const redisConfig: AgentJsonMemoryConfig = {
			enabled: true,
			storage: 'redis',
			externalStorage: {
				type: 'redis',
				credential: 'cred-redis',
				keyPrefix: 'mem:',
				ttlSeconds: 600,
			},
		};
		const redisStorage = await factory.resolve({
			agentId: 'a-redis',
			memoryConfig: redisConfig,
			credentialProvider,
		});
		expect(redisStorage.describe()).toMatchObject({
			name: 'redis',
			connectionParams: { storage: 'redis', keyPrefix: 'mem:', ttlSeconds: 600 },
		});
	});

	it('throws UserError when external storage has no credential', async () => {
		const { factory, credentialProvider } = makeFactory();
		await expect(
			factory.resolve({
				agentId: 'a1',
				memoryConfig: {
					enabled: true,
					storage: 'redis',
					externalStorage: { type: 'redis', credential: '', keyPrefix: 'k:', ttlSeconds: 0 },
				},
				credentialProvider,
			}),
		).rejects.toThrow(UserError);
	});
});
