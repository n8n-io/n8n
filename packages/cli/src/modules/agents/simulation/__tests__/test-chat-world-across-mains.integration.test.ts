import { randomUUID } from 'node:crypto';
import type { Logger } from '@n8n/backend-common';
import type { RedisClientService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { Redis } from 'ioredis';
import { mock } from 'vitest-mock-extended';

import { RedisLockService } from '@/scaling/redis-lock.service';

import { RedisSimulationWorldStore } from '../redis-simulation-world-store';
import { describeTestChatAcrossMains } from './test-chat-world-across-mains.suite';

const { mockGetBase } = vi.hoisted(() => ({ mockGetBase: vi.fn() }));
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: unknown) => schema,
}));
vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn().mockResolvedValue(true),
}));

/**
 * TRUST-1621. The cross-main cases on a real Redis: each main has its own Redis connection, as
 * two processes do. The testcontainers setup of `test:postgres:integration:tc` sets
 * `N8N_TEST_REDIS_HOST` and `N8N_TEST_REDIS_PORT`. Without them the suite is skipped.
 */
const REDIS_HOST = process.env.N8N_TEST_REDIS_HOST;
const REDIS_PORT = Number(process.env.N8N_TEST_REDIS_PORT);

describe.skipIf(!REDIS_HOST || !REDIS_PORT)('test chat worlds in Redis', () => {
	const clients: Redis[] = [];
	const prefix = `test-${randomUUID()}`;
	const prefixes = new WeakMap<object, string>();
	let tests = 0;

	const storeWithPrefix = (storePrefix: string) => {
		const client = new Redis({ host: REDIS_HOST, port: REDIS_PORT });
		const lockClient = new Redis({ host: REDIS_HOST, port: REDIS_PORT });
		clients.push(client, lockClient);
		// Each main has its own lock service on its own connection, as in multi-main.
		const redisClients = mock<RedisClientService>();
		redisClients.toValidPrefix.mockImplementation((value) => value);
		redisClients.createClient.mockReturnValue(lockClient);
		const locks = new RedisLockService(
			mock<Logger>(),
			mock<GlobalConfig>({ redis: { prefix } }),
			redisClients,
		);
		const store = new RedisSimulationWorldStore(client, storePrefix, locks);
		prefixes.set(store, storePrefix);
		return store;
	};

	afterAll(async () => {
		const [control] = clients;
		if (control) {
			const keys = await control.keys(`${prefix}:*`);
			if (keys.length > 0) await control.del(...keys);
		}
		for (const client of clients) await client.quit();
	});

	describeTestChatAcrossMains(
		'a TypeScript AI Gym test chat across two mains, saved in Redis',
		{
			create: () => storeWithPrefix(`${prefix}:${++tests}`),
			connect: (store) => storeWithPrefix(prefixes.get(store)!),
			expiresInMs: async (store, key) => {
				if (!(store instanceof RedisSimulationWorldStore)) return undefined;
				const ttl = await clients[0].pttl(store.worldKey(key));
				return ttl < 0 ? undefined : ttl;
			},
		},
		mockGetBase,
	);
});
