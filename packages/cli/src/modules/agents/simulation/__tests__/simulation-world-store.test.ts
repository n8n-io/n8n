import { InMemorySimulationWorldStore } from '../simulation-world-store';

describe('InMemorySimulationWorldStore', () => {
	let now: number;
	let store: InMemorySimulationWorldStore;

	beforeEach(() => {
		now = 1_000;
		store = new InMemorySimulationWorldStore(() => now);
	});

	it('saves only over the revision that the main read', async () => {
		const first = await store.save('chat', 'a', undefined, 100);
		expect(first).toBeDefined();

		await expect(store.save('chat', 'b', undefined, 100)).resolves.toBeUndefined();
		const second = await store.save('chat', 'b', first, 100);

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'b' });
		await expect(store.revision('chat')).resolves.toBe(second);
	});

	it('never gives a revision twice, also after a delete', async () => {
		const first = await store.save('chat', 'a', undefined, 100);
		await store.delete('chat');
		const second = await store.save('chat', 'a', undefined, 100);

		expect(second).not.toBe(first);
	});

	it('deletes with an expected revision only when it is still the saved one', async () => {
		const first = await store.save('chat', 'a', undefined, 100);
		const second = await store.save('chat', 'b', first, 100);

		await store.delete('chat', first);
		await expect(store.revision('chat')).resolves.toBe(second);
		await store.delete('chat', second);
		await expect(store.load('chat')).resolves.toBeUndefined();
	});

	it('forgets a saved world when it expires', async () => {
		await store.save('chat', 'a', undefined, 100);
		now += 100;

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', undefined, 100)).resolves.toBeDefined();
	});

	it('gives the claim of a held action to one main only', async () => {
		const claims = await Promise.all([
			store.claimAction('chat', 'tc-1', 100),
			store.claimAction('chat', 'tc-1', 100),
		]);

		expect(claims.filter(Boolean)).toHaveLength(1);
		await expect(store.claimAction('chat', 'tc-2', 100)).resolves.toEqual(expect.any(String));
		await expect(store.claimAction('other-chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));
	});

	it('gives a claim again after a release or when it expires', async () => {
		const token = await store.claimAction('chat', 'tc-1', 100);
		await store.releaseAction('chat', 'tc-1', token!);
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));

		now += 100;
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));
	});

	it('keeps the claim of another main when an expired claim is released late', async () => {
		const expired = await store.claimAction('chat', 'tc-1', 100);
		now += 100;
		const current = await store.claimAction('chat', 'tc-1', 100);

		await store.releaseAction('chat', 'tc-1', expired!);

		expect(current).toBeDefined();
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toBeUndefined();
	});
});
