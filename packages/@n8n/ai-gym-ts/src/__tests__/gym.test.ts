import type { TenantStore } from '../core/store';
import {
	builtInProviders,
	DEFAULT_LIMITS,
	Gym,
	type GymLimits,
	jsonBytes,
	type Tenant,
} from '../index';

/** The store of a tenant, which the tests fill as a service would. */
function storeOf(tenant: Tenant): TenantStore {
	return (tenant as unknown as { store: TenantStore }).store;
}

describe('Gym', () => {
	let gym: Gym;

	afterEach(() => gym?.close());

	it('creates tenants with their own IDs and keys', async () => {
		gym = await Gym.create();
		const one = await gym.createTenant({ id: 'one' });
		const two = await gym.createTenant();
		expect(one.id).toBe('one');
		expect(two.id).not.toBe('one');
		expect(one.key).toMatch(/^[0-9a-f]{14}$/);
		expect(one.key).not.toBe(two.key);
		expect(gym.tenantCount).toBe(2);
		expect(await gym.tenant('one')).toBe(one);
		await expect(gym.createTenant({ id: 'one' })).rejects.toThrow('tenant one already exists');
		await expect(gym.tenant('three')).rejects.toThrow('tenant three does not exist');
	});

	it('accepts odd tenant IDs as plain keys, and refuses an empty or very long ID', async () => {
		gym = await Gym.create();
		for (const id of ['__proto__', 'constructor', 'hasOwnProperty', '../x', 'x'.repeat(256)]) {
			const tenant = await gym.createTenant({ id });
			expect(await gym.tenant(id)).toBe(tenant);
		}
		expect(gym.tenantCount).toBe(5);
		for (const id of ['', 'x'.repeat(257)]) {
			await expect(gym.createTenant({ id })).rejects.toThrow(
				'A tenant ID has 1 to 256 characters.',
			);
		}
	});

	it('refuses a tenant past the tenant limit until a tenant is destroyed', async () => {
		gym = await Gym.create({ limits: { maxTenants: 2 } });
		const one = await gym.createTenant();
		await gym.createTenant();
		await expect(gym.createTenant()).rejects.toThrow('The Gym has no free tenant slot.');
		expect(await one.destroy()).toEqual({ deleted: true });
		expect(await one.destroy()).toEqual({ deleted: false });
		await expect(gym.createTenant()).resolves.toBeDefined();
	});

	it('keeps the default of a limit that is undefined, and refuses a limit that is not a positive number', async () => {
		gym = await Gym.create({ limits: { maxTenants: undefined, maxBytes: 10 } });
		expect(gym.limits.maxTenants).toBe(DEFAULT_LIMITS.maxTenants);
		expect(gym.limits.maxBytes).toBe(10);
		for (const maxTenants of [Number.NaN, 0, -1]) {
			expect(() => new Gym({ limits: { maxTenants } })).toThrow(
				'The Gym limit maxTenants must be a positive number or Infinity.',
			);
		}
		expect(() => new Gym({ limits: { maxTenant: 1 } as Partial<GymLimits> })).toThrow(
			'The Gym has no limit maxTenant.',
		);
		expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
		expect(Object.isFrozen(gym.limits)).toBe(true);
	});

	it('keeps the state of two tenants apart', async () => {
		gym = await Gym.create();
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		storeOf(one).put('notes.note', 'mine', { id: 'mine' });
		expect(storeOf(one).get('notes.note', 'mine')).toEqual({ id: 'mine' });
		expect(storeOf(two).get('notes.note', 'mine')).toBeUndefined();
	});

	it('gives each tenant the record and byte limits of the Gym', async () => {
		gym = await Gym.create({ limits: { maxRecordsPerTenant: 1, maxBytesPerTenant: 50 } });
		const tenant = await gym.createTenant();
		expect(storeOf(tenant).put('notes.note', 'a', { text: 'x'.repeat(60) })).toBe(false);
		expect(storeOf(tenant).put('notes.note', 'a', { id: 'a' })).toBe(true);
		expect(storeOf(tenant).put('notes.note', 'b', { id: 'b' })).toBe(false);
		expect(tenant.usedBytes).toBe(Buffer.byteLength('a') + jsonBytes({ id: 'a' }));
		expect(tenant.usedBytes).toBeLessThanOrEqual(50);
	});

	it('shares one byte budget between the tenants of a Gym', async () => {
		gym = await Gym.create({ limits: { maxBytes: 150, maxBytesPerTenant: 100 } });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		const big = { text: 'x'.repeat(80) };
		expect(storeOf(one).put('notes.note', 'a', big)).toBe(true);
		// The second tenant has room of its own, but the Gym does not.
		expect(storeOf(two).put('notes.note', 'a', big)).toBe(false);
		expect(gym.usedBytes).toBe(one.usedBytes);

		await one.destroy();
		expect(gym.usedBytes).toBe(0);
		expect(storeOf(two).put('notes.note', 'a', big)).toBe(true);
		expect(gym.usedBytes).toBe(two.usedBytes);
	});

	it('resets a tenant to an empty state and gives its bytes back to the Gym', async () => {
		gym = await Gym.create();
		const tenant = await gym.createTenant();
		storeOf(tenant).put('notes.note', 'a', { id: 'a' });
		expect(gym.usedBytes).toBeGreaterThan(0);
		expect(await tenant.reset()).toEqual({ reset: true });
		expect(tenant.usedBytes).toBe(0);
		expect(gym.usedBytes).toBe(0);
		expect(storeOf(tenant).get('notes.note', 'a')).toBeUndefined();
	});

	it('refuses calls to a destroyed tenant, and new tenants in a closed Gym', async () => {
		gym = await Gym.create();
		const tenant = await gym.createTenant({ id: 'gone' });
		await tenant.destroy();
		expect(tenant.isDestroyed).toBe(true);
		await expect(tenant.reset()).rejects.toThrow('tenant gone was destroyed');
		await expect(gym.tenant('gone')).rejects.toThrow('tenant gone does not exist');

		const live = await gym.createTenant();
		storeOf(live).put('notes.note', 'a', { id: 'a' });
		gym.close();
		gym.close();
		expect(live.isDestroyed).toBe(true);
		expect(gym.tenantCount).toBe(0);
		expect(gym.usedBytes).toBe(0);
		await expect(gym.createTenant()).rejects.toThrow('The Gym is closed.');
	});

	it('lets a new tenant take the ID of a destroyed tenant', async () => {
		gym = await Gym.create();
		const first = await gym.createTenant({ id: 'same' });
		await first.destroy();
		const second = await gym.createTenant({ id: 'same' });
		expect(second.key).not.toBe(first.key);
		await first.destroy();
		expect(await gym.tenant('same')).toBe(second);
	});
});

describe('builtInProviders', () => {
	it('lists the built-in providers, or the ones with the given IDs', () => {
		expect(builtInProviders().map((provider) => provider.id)).toEqual([
			'google-sheets',
			'google-calendar',
			'gmail',
			'linear',
			'slack',
		]);
		expect(builtInProviders(['linear']).map((provider) => provider.id)).toEqual(['linear']);
		expect(builtInProviders([])).toEqual([]);
	});

	it('refuses a provider that does not exist', () => {
		expect(() => builtInProviders(['nope'])).toThrow(
			'The AI Gym has no provider nope. The providers are google-sheets, google-calendar, gmail, linear, slack.',
		);
	});
});
