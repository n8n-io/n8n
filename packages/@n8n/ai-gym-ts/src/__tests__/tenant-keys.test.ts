import { performance } from 'node:perf_hooks';

import { createAiGym, createWorkerAiGym, type Gym, type Tenant } from '../index';

const GENERAL = 'C01GENERAL1';

/** The token keys that the Gym holds for its live tenants. */
const keysOf = (gym: Gym) => (gym as unknown as { keys: Set<string> }).keys;

/** What a shared store does: the snapshot travels as a JSON string. */
function overTheWire(snapshot: unknown): unknown {
	const wire = JSON.stringify(snapshot);
	return JSON.parse(wire) as unknown;
}

async function post(tenant: Tenant, text: string) {
	const { token } = await tenant.mintCredential('slack');
	return await tenant.requestHandler({ services: ['slack'] })({
		method: 'POST',
		url: 'https://slack.com/api/chat.postMessage',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: { channel: GENERAL, text },
	});
}

async function openMany(gym: Gym, count: number): Promise<number> {
	const start = performance.now();
	for (let n = 0; n < count; n++) await gym.createTenant({ id: `chat-${n}` });
	return performance.now() - start;
}

describe('Token keys of the tenants', () => {
	it('gives each live tenant a key of its own', async () => {
		const gym = await createAiGym();
		const tenants: Tenant[] = [];
		for (let n = 0; n < 2_000; n++) tenants.push(await gym.createTenant());

		const keys = new Set(tenants.map((tenant) => tenant.key));
		expect(keys.size).toBe(2_000);
		expect(keysOf(gym)).toEqual(keys);
		gym.close();
	});

	it('frees the key of a tenant on destroy, and each key on close of the Gym', async () => {
		const gym = await createAiGym();
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });

		await one.destroy();
		expect([...keysOf(gym)]).toEqual([other.key]);
		// A second destroy changes nothing.
		await one.destroy();
		expect([...keysOf(gym)]).toEqual([other.key]);

		gym.close();
		expect(keysOf(gym).size).toBe(0);
	});

	it('keeps the key of an imported tenant until it is destroyed', async () => {
		const source = await createAiGym();
		const original = await source.createTenant({ id: 'chat-1' });
		await post(original, 'hello');
		const snapshot = overTheWire(await original.export());

		const gym = await createAiGym();
		const imported = await gym.importTenant(snapshot, { id: 'restored' });
		expect(imported.key).toBe(original.key);
		expect(keysOf(gym).has(original.key)).toBe(true);
		await expect(gym.importTenant(snapshot, { id: 'copy' })).rejects.toThrow(
			'The Gym already has a tenant with the token key of tenant chat-1.',
		);

		await imported.destroy();
		expect(keysOf(gym).size).toBe(0);
		const again = await gym.importTenant(snapshot, { id: 'restored-again' });
		expect(again.key).toBe(original.key);
		gym.close();
		source.close();
	});

	it('holds no key for an import that fails', async () => {
		const source = await createAiGym();
		const original = await source.createTenant({ id: 'chat-1' });
		for (let n = 0; n < 5; n++) await post(original, `message ${n}`);
		const snapshot = overTheWire(await original.export());

		const small = await createAiGym({ limits: { maxRecordsPerTenant: 2 } });
		await expect(small.importTenant(snapshot)).rejects.toThrow();
		expect(keysOf(small).size).toBe(0);
		expect(small.tenantCount).toBe(0);
		small.close();
		source.close();
	});

	it('frees the key of a tenant in a worker on destroy', async () => {
		const source = await createAiGym();
		const original = await source.createTenant({ id: 'chat-1' });
		await post(original, 'hello');
		const snapshot = overTheWire(await original.export());

		const gym = await createWorkerAiGym({ idleTimeoutMs: 0 });
		try {
			const imported = await gym.importTenant(snapshot, { id: 'restored' });
			await expect(gym.importTenant(snapshot, { id: 'copy' })).rejects.toThrow(
				'The Gym already has a tenant with the token key of tenant chat-1.',
			);
			await imported.destroy();
			await expect(gym.importTenant(snapshot, { id: 'again' })).resolves.toMatchObject({
				id: 'again',
			});
		} finally {
			gym.close();
			await gym.whenStopped();
			source.close();
		}
	});

	it('opens tenants in time that grows about linearly with their number', async () => {
		// A warm-up, so the first level does not pay for the JIT.
		const warm = await createAiGym({ limits: { maxTenants: 200_000 } });
		await openMany(warm, 5_000);
		warm.close();

		const small = await createAiGym({ limits: { maxTenants: 200_000 } });
		const smallMs = await openMany(small, 10_000);
		small.close();
		const large = await createAiGym({ limits: { maxTenants: 200_000 } });
		const largeMs = await openMany(large, 100_000);
		large.close();

		// 10 times the tenants. A scan of the live tenants on each open makes it about 100 times.
		// The bound is coarse, so the GC and a busy machine do not fail the test.
		expect(largeMs / smallMs).toBeLessThan(30);
	}, 120_000);
});
