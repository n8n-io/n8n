import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

import { RedisSimulationWorldStore } from '../redis-simulation-world-store';

/**
 * Runs against a real Redis, as the other Redis integration tests of this package do. The
 * testcontainers setup of `test:postgres:integration:tc` sets `N8N_TEST_REDIS_HOST` and
 * `N8N_TEST_REDIS_PORT`. Without them the suite is skipped.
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

	it('saves, reads the revision and loads the data', async () => {
		await expect(store.revision('chat')).resolves.toBeUndefined();
		await expect(store.load('chat')).resolves.toBeUndefined();

		const revision = await store.save('chat', '{"a":1}', undefined, TTL);

		expect(revision).toEqual(expect.any(Number));
		await expect(store.revision('chat')).resolves.toBe(revision);
		await expect(store.load('chat')).resolves.toEqual({ revision, data: '{"a":1}' });
	});

	it('keeps a saved world in one key, tagged with the chat for Redis Cluster', async () => {
		await store.save('u:p:a:t', '{}', undefined, TTL);
		await store.claimAction('u:p:a:t', 'tc-1', TTL);

		expect((await client.keys(`${prefix}:*`)).sort()).toEqual([
			`${prefix}:agent-test-world-claim:{u:p:a:t}:tc-1`,
			`${prefix}:agent-test-world:{u:p:a:t}`,
		]);
	});

	it('refuses a save over a stale revision', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);
		const onMainB = new RedisSimulationWorldStore(other, prefix);
		const second = await onMainB.save('chat', 'two', first, TTL);

		// Main A still holds the first revision.
		await expect(store.save('chat', 'stale', first, TTL)).resolves.toBeUndefined();
		await expect(store.save('chat', 'stale', undefined, TTL)).resolves.toBeUndefined();

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'two' });
	});

	it('gives one of two saves over the same revision at the same time', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);
		const onMainB = new RedisSimulationWorldStore(other, prefix);

		const saves = await Promise.all([
			store.save('chat', 'from-a', first, TTL),
			onMainB.save('chat', 'from-b', first, TTL),
		]);

		expect(saves.filter((revision) => revision !== undefined)).toHaveLength(1);
	});

	it('does not repeat a revision after a delete', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);
		await store.delete('chat');
		const second = await store.save('chat', 'two', undefined, TTL);

		expect(second).toBeGreaterThan(first!);
	});

	it('refuses a save over the revision of a deleted world', async () => {
		const first = await store.save('chat', 'one', undefined, TTL);
		await store.delete('chat');

		await expect(store.revision('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'stale', first, TTL)).resolves.toBeUndefined();
		const second = await store.save('chat', 'new', undefined, TTL);
		await expect(store.save('chat', 'stale', first, TTL)).resolves.toBeUndefined();

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'new' });
	});

	it('gives each save a higher revision, also many saves in one microsecond', async () => {
		let revision = await store.save('chat', '0', undefined, TTL);
		for (let index = 1; index < 20; index++) {
			const next = await store.save('chat', String(index), revision, TTL);
			expect(next).toBeGreaterThan(revision!);
			revision = next;
		}
		expect(Number.isSafeInteger(revision)).toBe(true);
	});

	it('deletes with an expected revision only when it matches', async () => {
		const revision = await store.save('chat', 'one', undefined, TTL);

		await store.delete('chat', revision! + 1);
		await expect(store.revision('chat')).resolves.toBe(revision);

		await store.delete('chat', revision);
		await expect(store.load('chat')).resolves.toBeUndefined();
	});

	it('sets the expiry of each save', async () => {
		const key = store.worldKey('chat');
		const revision = await store.save('chat', '{}', undefined, TTL);
		const ttl = await client.pttl(key);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(TTL);

		await store.save('chat', '{}', revision, 5 * TTL);

		expect(await client.pttl(key)).toBeGreaterThan(TTL);
	});

	it('forgets a saved world when it expires', async () => {
		await store.save('chat', '{}', undefined, 50);

		await new Promise((resolve) => setTimeout(resolve, 150));

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'new', undefined, TTL)).resolves.toBeDefined();
	});

	it('gives a held action to one of two mains that claim it at the same time', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix);

		const claims = await Promise.all([
			store.claimAction('chat', 'tc-1', TTL),
			onMainB.claimAction('chat', 'tc-1', TTL),
		]);

		expect(claims.filter(Boolean)).toHaveLength(1);
		await expect(store.claimAction('chat', 'tc-2', TTL)).resolves.toEqual(expect.any(String));
	});

	it('does not release the claim of another main after its own claim expired', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix);
		const expired = await store.claimAction('chat', 'tc-1', 50);
		expect(expired).toEqual(expect.any(String));
		await new Promise((resolve) => setTimeout(resolve, 150));
		await expect(onMainB.claimAction('chat', 'tc-1', TTL)).resolves.toEqual(expect.any(String));

		await store.releaseAction('chat', 'tc-1', expired!);

		await expect(store.claimAction('chat', 'tc-1', TTL)).resolves.toBeUndefined();
	});

	it('gives a claim again after a release or when it expires', async () => {
		const token = await store.claimAction('chat', 'tc-1', TTL);
		await store.releaseAction('chat', 'tc-1', token!);
		await expect(store.claimAction('chat', 'tc-2', 50)).resolves.toEqual(expect.any(String));
		await expect(store.claimAction('chat', 'tc-1', TTL)).resolves.toEqual(expect.any(String));

		await new Promise((resolve) => setTimeout(resolve, 150));

		await expect(store.claimAction('chat', 'tc-2', TTL)).resolves.toEqual(expect.any(String));
	});
});
