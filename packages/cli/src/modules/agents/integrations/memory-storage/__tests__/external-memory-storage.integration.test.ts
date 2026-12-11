import Redis from 'ioredis';
import { MongoClient } from 'mongodb';
import { Pool } from 'pg';

import { MongoDbMemoryStorage, PostgresMemoryStorage, RedisMemoryStorage } from '../index';
import {
	createRecordingMongoClient,
	createRecordingPgPool,
	createRecordingRedisClient,
	saveRecordedFixture,
	type RecordedDriverCall,
} from './recorded-driver-fixtures';
import { runStorageConformanceSuite } from './storage-conformance-suite';

const RUN_LIVE = process.env.EXTERNAL_MEMORY_INTEGRATION === '1';
const RECORD_FIXTURES = process.env.RECORD_EXTERNAL_MEMORY_FIXTURES === '1';

const describeLive = describe.runIf(RUN_LIVE);

describeLive('External agent memory — live database integration', () => {
	// -------------------------------------------------------------------------
	// 1. Live Postgres
	// -------------------------------------------------------------------------
	describe('Postgres (live)', () => {
		const tableName = 'n8n_agent_memory_it';
		const pgConfig = {
			host: process.env.PGHOST ?? '127.0.0.1',
			port: Number(process.env.PGPORT ?? 15432),
			user: process.env.PGUSER ?? 'n8n',
			password: process.env.PGPASSWORD ?? 'n8n',
			database: process.env.PGDATABASE ?? 'agent_mem_test',
		};

		let adminPool: Pool;
		let engineVersion = 'unknown';
		const recordedTests: Record<string, RecordedDriverCall[]> = {};

		beforeAll(async () => {
			adminPool = new Pool(pgConfig);
			const ver = await adminPool.query<{ version: string }>('SELECT version()');
			engineVersion = ver.rows[0]?.version ?? 'postgres';
		});

		afterAll(async () => {
			await adminPool.query(`DROP TABLE IF EXISTS "${tableName}"`);
			await adminPool.end();
			if (RECORD_FIXTURES) {
				saveRecordedFixture({
					backend: 'postgres',
					engineVersion,
					recordedAt: new Date().toISOString(),
					tests: recordedTests,
				});
			}
		});

		runStorageConformanceSuite('PostgresMemoryStorage (live)', async (testName) => {
			await adminPool.query(`DROP TABLE IF EXISTS "${tableName}"`);
			const testPool = new Pool(pgConfig);
			const calls: RecordedDriverCall[] = [];
			recordedTests[testName] = calls;
			const pool = RECORD_FIXTURES ? createRecordingPgPool(testPool, calls) : testPool;

			const storage = new PostgresMemoryStorage('agent-pg-it', {
				tableName,
				credential: pgConfig,
				pool,
			});

			return {
				storage,
				cleanup: async () => {
					await testPool.end();
				},
			};
		});

		it('creates the configured table and scope index in Postgres', async () => {
			await adminPool.query(`DROP TABLE IF EXISTS "${tableName}"`);
			const storage = new PostgresMemoryStorage('agent-pg-ddl', {
				tableName,
				credential: pgConfig,
			});
			try {
				await storage.saveThread({ id: 'ddl-t1', resourceId: 'u1', title: 'DDL Check' });
				const tables = await adminPool.query<{ tablename: string }>(
					"SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = $1",
					[tableName],
				);
				expect(tables.rows).toHaveLength(1);

				const indexes = await adminPool.query<{ indexname: string }>(
					'SELECT indexname FROM pg_indexes WHERE tablename = $1',
					[tableName],
				);
				expect(indexes.rows.map((r) => r.indexname)).toContain(`idx_${tableName}_scope`);
			} finally {
				await storage.close();
			}
		});
	});

	// -------------------------------------------------------------------------
	// 2. Live Redis
	// -------------------------------------------------------------------------
	describe('Redis (live)', () => {
		const redisConfig = {
			host: process.env.REDIS_HOST ?? '127.0.0.1',
			port: Number(process.env.REDIS_PORT ?? 16379),
		};
		const keyPrefix = 'n8n:it-agent-mem:';

		let adminRedis: Redis;
		let engineVersion = 'unknown';
		const recordedTests: Record<string, RecordedDriverCall[]> = {};

		beforeAll(async () => {
			adminRedis = new Redis(redisConfig);
			const info = await adminRedis.info('server');
			const match = info.match(/redis_version:([^\r\n]+)/);
			engineVersion = match ? `redis ${match[1]}` : 'redis';
		});

		afterAll(async () => {
			await adminRedis.flushdb();
			await adminRedis.quit();
			if (RECORD_FIXTURES) {
				saveRecordedFixture({
					backend: 'redis',
					engineVersion,
					recordedAt: new Date().toISOString(),
					tests: recordedTests,
				});
			}
		});

		runStorageConformanceSuite('RedisMemoryStorage (live)', async (testName) => {
			await adminRedis.flushdb();
			const testRedis = new Redis(redisConfig);
			const calls: RecordedDriverCall[] = [];
			recordedTests[testName] = calls;
			const client = RECORD_FIXTURES ? createRecordingRedisClient(testRedis, calls) : testRedis;

			const storage = new RedisMemoryStorage('agent-redis-it', {
				keyPrefix,
				ttlSeconds: 3600,
				credential: redisConfig,
				client,
			});

			return {
				storage,
				cleanup: async () => {
					await testRedis.quit();
				},
			};
		});

		it('applies keyPrefix, EX ttlSeconds, and real Lua lock scripts on Redis', async () => {
			await adminRedis.flushdb();
			const storage = new RedisMemoryStorage('agent-redis-ttl', {
				keyPrefix: 'custom:it:',
				ttlSeconds: 120,
				credential: redisConfig,
			});
			try {
				await storage.saveThread({ id: 'th-1', resourceId: 'u1', title: 'Live Redis TTL' });
				const ttl = await adminRedis.ttl('custom:it:agent-redis-ttl:thread:th-1');
				expect(ttl).toBeGreaterThan(0);
				expect(ttl).toBeLessThanOrEqual(120);

				const lock = await storage.acquireObservationLogTaskLock('scope-1', 'observer', {
					holderId: 'h1',
					ttlMs: 15_000,
				});
				expect(lock).not.toBeNull();
				const lockPttl = await adminRedis.pttl(
					'custom:it:agent-redis-ttl:lock:obs:scope-1:observer',
				);
				expect(lockPttl).toBeGreaterThan(0);
				await storage.releaseObservationLogTaskLock(lock!);
				const afterRelease = await adminRedis.get(
					'custom:it:agent-redis-ttl:lock:obs:scope-1:observer',
				);
				expect(afterRelease).toBeNull();
			} finally {
				await storage.close();
			}
		});
	});

	// -------------------------------------------------------------------------
	// 3. Live MongoDB
	// -------------------------------------------------------------------------
	describe('MongoDB (live)', () => {
		const mongoHost = process.env.MONGO_HOST ?? '127.0.0.1';
		const mongoPort = Number(process.env.MONGO_PORT ?? 17017);
		const databaseName = 'agent_mem_it';
		const collectionName = 'n8n_agent_memory_it';
		const uri = `mongodb://${mongoHost}:${mongoPort}/?appname=n8n-it`;

		let adminClient: MongoClient;
		let engineVersion = 'unknown';
		const recordedTests: Record<string, RecordedDriverCall[]> = {};

		beforeAll(async () => {
			adminClient = new MongoClient(uri);
			await adminClient.connect();
			const buildInfo = await adminClient.db('admin').command({ buildInfo: 1 });
			engineVersion = `mongodb ${String(buildInfo.version ?? 'unknown')}`;
		});

		afterAll(async () => {
			await adminClient.db(databaseName).dropDatabase();
			await adminClient.close();
			if (RECORD_FIXTURES) {
				saveRecordedFixture({
					backend: 'mongodb',
					engineVersion,
					recordedAt: new Date().toISOString(),
					tests: recordedTests,
				});
			}
		});

		runStorageConformanceSuite('MongoDbMemoryStorage (live)', async (testName) => {
			await adminClient
				.db(databaseName)
				.collection(collectionName)
				.drop()
				.catch(() => undefined);
			const testClient = new MongoClient(uri);
			await testClient.connect();
			const calls: RecordedDriverCall[] = [];
			recordedTests[testName] = calls;
			const client = RECORD_FIXTURES ? createRecordingMongoClient(testClient, calls) : testClient;

			const storage = new MongoDbMemoryStorage('agent-mongo-it', {
				collectionName,
				databaseName,
				credential: { host: mongoHost, port: mongoPort, database: databaseName },
				client,
			});

			return {
				storage,
				cleanup: async () => {
					await testClient.close();
				},
			};
		});

		it('creates the compound scope index on the configured MongoDB collection', async () => {
			await adminClient
				.db(databaseName)
				.collection(collectionName)
				.drop()
				.catch(() => undefined);
			const storage = new MongoDbMemoryStorage('agent-mongo-idx', {
				collectionName,
				databaseName,
				credential: { host: mongoHost, port: mongoPort, database: databaseName },
			});
			try {
				await storage.saveThread({ id: 'idx-t1', resourceId: 'u1', title: 'Index Check' });
				const indexes = await adminClient.db(databaseName).collection(collectionName).indexes();
				expect(
					indexes.some(
						(idx) =>
							idx.key?.agentId === 1 &&
							idx.key?.recordType === 1 &&
							idx.key?.scopeId === 1 &&
							idx.key?.createdAt === 1,
					),
				).toBe(true);
			} finally {
				await storage.close();
			}
		});
	});
});
