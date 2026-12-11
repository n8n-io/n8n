import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';

import { RedisSimulationWorldStore } from '../redis-simulation-world-store';

/**
 * Runs against a real Redis. Set `N8N_TEST_REDIS_HOST` and `N8N_TEST_REDIS_PORT`. Without them the
 * suite is skipped.
 */
const REDIS_HOST = process.env.N8N_TEST_REDIS_HOST;
const REDIS_PORT = Number(process.env.N8N_TEST_REDIS_PORT);
const TTL = 60_000;

describe.skipIf(!REDIS_HOST || !REDIS_PORT)('RedisSimulationWorldStore (real Redis)', () => {
	let client: Redis;
	let other: Redis;
	let prefix: string;
	let store: RedisSimulationWorldStore;

	beforeAll(() => {
		client = new Redis({ host: REDIS_HOST, port: REDIS_PORT });
		other = new Redis({ host: REDIS_HOST, port: REDIS_PORT });
	});

	beforeEach(() => {
		prefix = `test-${randomUUID()}`;
		store = new RedisSimulationWorldStore(client, prefix);
	});

	afterEach(async () => {
		const keys = await client.keys(`${prefix}:*`);
		if (keys.length > 0) await client.del(...keys);
	});

	afterAll(async () => {
		await client.quit();
		await other.quit();
	});

	it('should save, read the revision and load the data', async () => {
		expect(await store.revision('chat')).toBeUndefined();
		expect(await store.load('chat')).toBeUndefined();

		const revision = await store.save('chat', '{"a":1}', undefined, TTL);

		expect(revision).toEqual(expect.any(Number));
		expect(await store.revision('chat')).toBe(revision);
		expect(await store.load('chat')).toEqual({ revision, data: '{"a":1}' });
	});

	it('should keep a saved world in one key, with the TTL of the save', async () => {
		await store.save('u:p:a:t', '{}', undefined, TTL);

		const key = store.redisKey('u:p:a:t');
		expect(key).toBe(`${prefix}:agent-test-world:u:p:a:t`);
		// One key for each chat, so each script touches one hash slot (Redis Cluster).
		expect(await client.keys(`${prefix}:*`)).toEqual([key]);
		const ttl = await client.pttl(key);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(TTL);
		const revision = await store.revision('u:p:a:t');

		await store.save('u:p:a:t', '{}', revision, 5 * TTL);
		expect(await client.pttl(key)).toBeGreaterThan(TTL);
	});

	it('should save only when the stored revision is the expected one', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);

		expect(await store.save('chat', 'stale', undefined, TTL)).toBeUndefined();
		expect(await store.save('chat', 'stale', (first ?? 0) + 100, TTL)).toBeUndefined();
		const second = await store.save('chat', 'two', first, TTL);

		expect(second).toBeGreaterThan(first ?? 0);
		expect(await store.load('chat')).toEqual({ revision: second, data: 'two' });
	});

	it('should not repeat a revision after a delete', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);
		await store.delete('chat');
		const second = await store.save('chat', 'two', undefined, TTL);

		expect(second).toBeGreaterThan(first ?? 0);
	});

	it('should give each save a higher revision, also many saves in one microsecond', async () => {
		let revision = await store.save('chat', '0', undefined, TTL);
		for (let index = 1; index < 20; index++) {
			const next = await store.save('chat', String(index), revision, TTL);
			expect(next).toBeGreaterThan(revision ?? 0);
			revision = next;
		}
		expect(Number.isSafeInteger(revision)).toBe(true);
	});

	it('should delete with an expected revision only when it matches', async () => {
		const revision = await store.save('chat', 'one', undefined, TTL);

		await store.delete('chat', (revision ?? 0) + 1);
		expect(await store.revision('chat')).toBe(revision);

		await store.delete('chat', revision);
		expect(await store.load('chat')).toBeUndefined();
	});

	it('should give a held action to one of two mains that claim it at the same time', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix);

		const claims = await Promise.all([
			store.claimAction('chat', 'tc-1', TTL),
			onMainB.claimAction('chat', 'tc-1', TTL),
		]);

		expect(claims.filter(Boolean)).toHaveLength(1);
		expect(await store.claimAction('chat', 'tc-2', TTL)).toBe(true);
	});

	it('should let a main claim an action again after a release', async () => {
		await store.claimAction('chat', 'tc-1', TTL);

		await store.releaseAction('chat', 'tc-1');

		expect(await store.claimAction('chat', 'tc-1', TTL)).toBe(true);
	});
});
