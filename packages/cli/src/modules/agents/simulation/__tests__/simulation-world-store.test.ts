import { InMemorySimulationWorldStore } from '../simulation-world-store';

describe('InMemorySimulationWorldStore', () => {
	let now: number;
	let store: InMemorySimulationWorldStore;

	beforeEach(() => {
		now = 1_000;
		store = new InMemorySimulationWorldStore(() => now);
	});

	it('saves only over the revision that the main read', async () => {
		const first = await store.save('chat', 'a', undefined, 100, 0);
		expect(first).toBeDefined();

		await expect(store.save('chat', 'b', undefined, 100, 0)).resolves.toBeUndefined();
		const second = await store.save('chat', 'b', first, 100, 0);

		expect(second).toBeGreaterThan(first!);
		await expect(store.load('chat')).resolves.toEqual({ revision: second, data: 'b' });
		await expect(store.revision('chat')).resolves.toBe(second);
	});

	it('never gives a revision twice, also after a delete', async () => {
		const first = await store.save('chat', 'a', undefined, 100, 0);
		await store.delete('chat');
		const second = await store.save('chat', 'a', undefined, 100, 0);

		expect(second).not.toBe(first);
	});

	it('deletes with an expected revision only when it is still the saved one', async () => {
		const first = await store.save('chat', 'a', undefined, 100, 0);
		const second = await store.save('chat', 'b', first, 100, 0);

		await store.delete('chat', first);
		await expect(store.revision('chat')).resolves.toBe(second);
		await store.delete('chat', second);
		await expect(store.load('chat')).resolves.toBeUndefined();
	});

	it('forgets a saved world when it expires', async () => {
		await store.save('chat', 'a', undefined, 100, 0);
		now += 100;

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', undefined, 100, 0)).resolves.toBeDefined();
	});

	it('refuses a save from before a reset, also when nothing was saved', async () => {
		const before = await store.generation('chat');
		const first = await store.save('chat', 'a', undefined, 100, before);

		await store.reset('chat', 1_000);

		await expect(store.load('chat')).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', first, 100, before)).resolves.toBeUndefined();
		await expect(store.save('chat', 'b', undefined, 100, before)).resolves.toBeUndefined();
		const after = await store.generation('chat');
		expect(after).not.toBe(before);
		await expect(store.save('chat', 'c', undefined, 100, after)).resolves.toBeDefined();
		await expect(store.generation('other-chat')).resolves.toBe(before);
	});

	it('keeps a generation as long as a world saved in it', async () => {
		await store.reset('chat', 100);
		const generation = await store.generation('chat');
		await store.save('chat', 'a', undefined, 500, generation);

		now += 400;

		await expect(store.generation('chat')).resolves.toBe(generation);
		now += 100;
		await expect(store.generation('chat')).resolves.toBe(0);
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

	it('keeps the mark of a dropped save as long as a later saved world of the chat', async () => {
		const first = await store.save('chat', 'a', undefined, 100, 0);
		await store.markSaveLost('chat', 0, 100);

		await store.save('chat', 'b', first, 500, 0);
		now += 400;

		await expect(store.hasSaveLost('chat', 0)).resolves.toBe(true);
	});

	it('does not mark a dropped save of a world from before a reset', async () => {
		await store.reset('chat', 100);
		await store.markSaveLost('chat', 0, 200);

		// The generation expired, so a new world has the generation of a chat without a reset.
		now += 150;
		await expect(store.generation('chat')).resolves.toBe(0);
		await expect(store.hasSaveLost('chat', 0)).resolves.toBe(false);
	});

	it('gives a claim again after a release or when it expires', async () => {
		const token = await store.claimAction('chat', 'tc-1', 100);
		await store.releaseAction('chat', 'tc-1', token!);
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));

		now += 100;
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));
	});

	it('keeps the claim of a pending action as long as each world saved after it', async () => {
		await store.claimAction('chat', 'tc-1', 100);
		await store.claimAction('chat', 'tc-2', 100);
		now += 50;

		// The saved world still lists tc-1 as pending, so a main can try to replay it again.
		await store.save('chat', 'a', undefined, 500, 0, ['tc-1', 'tc-3']);
		now += 100;

		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toBeUndefined();
		await expect(store.claimAction('chat', 'tc-2', 100)).resolves.toEqual(expect.any(String));
		now += 400;
		await expect(store.claimAction('chat', 'tc-1', 100)).resolves.toEqual(expect.any(String));
	});

	it('does not start a claim for a pending action that nobody claimed', async () => {
		await store.save('chat', 'a', undefined, 500, 0, ['tc-1']);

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
