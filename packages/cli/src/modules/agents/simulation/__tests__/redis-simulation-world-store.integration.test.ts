import { randomUUID } from 'node:crypto';
import type { ILockService } from '@n8n/backend-common';
import { Redis } from 'ioredis';
import { mock } from 'vitest-mock-extended';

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
		store = new RedisSimulationWorldStore(client, prefix, mock<ILockService>());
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

		const revision = await store.save('chat', '{"a":1}', undefined, TTL, 0);

		expect(revision).toEqual(expect.any(Number));
		await expect(store.revision('chat')).resolves.toBe(revision);
		await expect(store.load('chat')).resolves.toEqual({ revision, data: '{"a":1}' });
	});

	it('keeps a saved world in one key, tagged with the chat for Redis Cluster', async () => {
		await store.save('u:p:a:t', '{}', undefined, TTL, 0);
		await store.claimAction('u:p:a:t', 'tc-1', TTL);

		expect((await client.keys(`${prefix}:*`)).sort()).toEqual([
			`${prefix}:agent-test-world-claim:{u:p:a:t}:tc-1`,
			`${prefix}:agent-test-world:{u:p:a:t}`,
		]);
	});

	it('refuses a save over a stale revision', async () => {
		const first = await store.save('chat', 'one', undefined, TTL, 0);
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());
		const second = await onMainB.save('chat', 'two', first, TTL, 0);

		// Main A still holds the first revision.
		await expect(store.save('chat', 'stale', first, TTL, 0)).resolves.toBeUndefined();
		await expect(store.save('chat', 'stale', undefined, TTL, 0)).resolves.toBeUndefined();

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'two' });
	});

	it('gives one of two saves over the same revision at the same time', async () => {
		const first = await store.save('chat', 'one', undefined, TTL, 0);
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());

		const saves = await Promise.all([
			store.save('chat', 'from-a', first, TTL, 0),
			onMainB.save('chat', 'from-b', first, TTL, 0),
		]);

		expect(saves.filter((revision) => revision !== undefined)).toHaveLength(1);
	});

	it('does not repeat a revision after a delete', async () => {
		const first = await store.save('chat', 'one', undefined, TTL, 0);
		await store.delete('chat');
		const second = await store.save('chat', 'two', undefined, TTL, 0);

		expect(second).toBeGreaterThan(first!);
	});

	it('refuses a save over the revision of a deleted world', async () => {
		const first = await store.save('chat', 'one', undefined, TTL, 0);
		await store.delete('chat');

		await expect(store.revision('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'stale', first, TTL, 0)).resolves.toBeUndefined();
		const second = await store.save('chat', 'new', undefined, TTL, 0);
		await expect(store.save('chat', 'stale', first, TTL, 0)).resolves.toBeUndefined();

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'new' });
	});

	it('gives each save a higher revision, also many saves in one microsecond', async () => {
		let revision = await store.save('chat', '0', undefined, TTL, 0);
		for (let index = 1; index < 20; index++) {
			const next = await store.save('chat', String(index), revision, TTL, 0);
			expect(next).toBeGreaterThan(revision!);
			revision = next;
		}
		expect(Number.isSafeInteger(revision)).toBe(true);
	});

	it('deletes with an expected revision only when it matches', async () => {
		const revision = await store.save('chat', 'one', undefined, TTL, 0);

		await store.delete('chat', revision! + 1);
		await expect(store.revision('chat')).resolves.toBe(revision);

		await store.delete('chat', revision);
		await expect(store.load('chat')).resolves.toBeUndefined();
	});

	it('sets the expiry of each save', async () => {
		const key = store.worldKey('chat');
		const revision = await store.save('chat', '{}', undefined, TTL, 0);
		const ttl = await client.pttl(key);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(TTL);

		await store.save('chat', '{}', revision, 5 * TTL, 0);

		expect(await client.pttl(key)).toBeGreaterThan(TTL);
	});

	it('forgets a saved world when it expires', async () => {
		await store.save('chat', '{}', undefined, 50, 0);

		await new Promise((resolve) => setTimeout(resolve, 150));

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'new', undefined, TTL, 0)).resolves.toBeDefined();
	});

	it('refuses a save from before a reset, also when nothing was saved', async () => {
		const before = await store.generation('chat');
		const first = await store.save('chat', 'a', undefined, TTL, before);
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());

		await onMainB.reset('chat', TTL);

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', first, TTL, before)).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', undefined, TTL, before)).resolves.toBeUndefined();
		const after = await store.generation('chat');
		expect(after).not.toBe(before);
		await expect(store.save('chat', 'c', undefined, TTL, after)).resolves.toBeDefined();
		await expect(store.generation('other-chat')).resolves.toBe(0);
	});

	it('keeps a generation as long as a world saved in it', async () => {
		await store.reset('chat', 50);
		const generation = await store.generation('chat');
		await store.save('chat', 'a', undefined, TTL, generation);

		await new Promise((resolve) => setTimeout(resolve, 150));

		await expect(store.generation('chat')).resolves.toBe(generation);
		expect(await client.pttl(store.generationKey('chat'))).toBeGreaterThan(50);
	});

	it('keeps the claim of a pending action as long as each world saved after it', async () => {
		await store.claimAction('chat', 'tc-1', 50);
		await store.claimAction('chat', 'tc-2', 50);

		await store.save('chat', 'a', undefined, TTL, 0, ['tc-1', 'tc-3']);
		await new Promise((resolve) => setTimeout(resolve, 150));

		await expect(store.claimAction('chat', 'tc-1', TTL)).resolves.toBeUndefined();
		await expect(store.claimAction('chat', 'tc-2', TTL)).resolves.toEqual(expect.any(String));
		// A save starts no claim for a pending action that nobody claimed.
		await expect(store.claimAction('chat', 'tc-3', TTL)).resolves.toEqual(expect.any(String));
	});

	it('gives a held action to one of two mains that claim it at the same time', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());

		const claims = await Promise.all([
			store.claimAction('chat', 'tc-1', TTL),
			onMainB.claimAction('chat', 'tc-1', TTL),
		]);

		expect(claims.filter(Boolean)).toHaveLength(1);
		await expect(store.claimAction('chat', 'tc-2', TTL)).resolves.toEqual(expect.any(String));
	});

	it('does not release the claim of another main after its own claim expired', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());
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

	it('keeps the mark of a dropped save as long as a later saved world of the chat', async () => {
		const first = await store.save('chat', 'a', undefined, TTL, 0);
		await store.markSaveLost('chat', 0, TTL);

		await store.save('chat', 'b', first, 2 * TTL, 0);

		await expect(client.pttl(store.saveLostKey('chat', 0))).resolves.toBeGreaterThan(TTL);
	});

	it('does not mark a dropped save of a world from before a reset', async () => {
		await store.reset('chat', TTL);

		await store.markSaveLost('chat', 0, TTL);

		await expect(store.hasSaveLost('chat', 0)).resolves.toBe(false);
	});

	it('keeps the mark of a dropped save on all mains until a main clears it', async () => {
		const onMainB = new RedisSimulationWorldStore(other, prefix, mock<ILockService>());
		await expect(store.hasSaveLost('chat', 0)).resolves.toBe(false);

		await store.markSaveLost('chat', 0, TTL);

		await expect(onMainB.hasSaveLost('chat', 0)).resolves.toBe(true);
		await expect(onMainB.hasSaveLost('chat', 1)).resolves.toBe(false);
		await onMainB.clearSaveLost('chat', 0);
		await expect(store.hasSaveLost('chat', 0)).resolves.toBe(false);
	});
});
