import { jsonBytes, TenantStore } from '../core/store';
import { createAiGym, DEFAULT_LIMITS, type Gym, type Tenant } from '../index';

const GENERAL = 'C01GENERAL1';

describe('jsonBytes', () => {
	it.each([
		['plain text'],
		['é and 漢字 and 🎉'],
		[{ a: 1, b: [true, null, 'x', false], c: { d: 'é', e: -12.5 } }],
		[{ kept: 1, left: undefined }],
		[[undefined, 1]],
		[[]],
		[{}],
	])('measures the UTF-8 JSON length of %j', (value) => {
		expect(jsonBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
	});
});

describe('TenantStore byte budget', () => {
	it('refuses a write past the tenant budget and frees bytes on delete and on overwrite', () => {
		const gym = { maxBytes: Number.POSITIVE_INFINITY, usedBytes: 0 };
		const store = new TenantStore(100, 100, gym);

		expect(store.put('k', 'a', { text: 'x'.repeat(40) })).toBe(true);
		const afterOne = store.byteSize;
		expect(store.put('k', 'b', { text: 'x'.repeat(80) })).toBe(false);
		expect(store.byteSize).toBe(afterOne);

		expect(store.put('k', 'a', { text: 'x' })).toBe(true);
		expect(store.byteSize).toBeLessThan(afterOne);
		expect(store.put('k', 'b', { text: 'x'.repeat(60) })).toBe(true);

		store.delete('k', 'b');
		store.delete('k', 'a');
		expect(store.byteSize).toBe(0);
		expect(gym.usedBytes).toBe(0);
	});

	it('shares the Gym budget between stores and gives it back on clear', () => {
		const gym = { maxBytes: 150, usedBytes: 0 };
		const one = new TenantStore(100, 1000, gym);
		const other = new TenantStore(100, 1000, gym);

		expect(one.put('k', 'a', { text: 'x'.repeat(100) })).toBe(true);
		expect(other.put('k', 'a', { text: 'x'.repeat(100) })).toBe(false);

		one.clear();
		expect(gym.usedBytes).toBe(0);
		expect(other.put('k', 'a', { text: 'x'.repeat(100) })).toBe(true);
	});

	it('measures nothing when neither budget has a bound', () => {
		const store = new TenantStore(100);

		expect(store.put('k', 'a', { text: 'x'.repeat(10_000) })).toBe(true);
		expect(store.byteSize).toBe(0);
	});
});

describe('Gym byte limits', () => {
	const gyms: Gym[] = [];

	afterEach(() => {
		for (const gym of gyms.splice(0)) gym.close();
	});

	async function open(limits: Parameters<typeof createAiGym>[0]) {
		const gym = await createAiGym(limits);
		gyms.push(gym);
		return gym;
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

	async function postUntilFull(tenant: Tenant, text: string) {
		for (let accepted = 0; accepted < 10_000; accepted++) {
			const reply = await post(tenant, text);
			if (reply?.statusCode !== 200) return { accepted, reply };
		}
		throw new Error('The tenant did not fill up.');
	}

	it('has a byte budget for each tenant and one for the Gym by default', () => {
		expect(DEFAULT_LIMITS.maxBytesPerTenant).toBe(8 * 1024 * 1024);
		expect(DEFAULT_LIMITS.maxBytes).toBe(32 * 1024 * 1024);
	});

	it('answers 507 for a full tenant and still serves the other tenants', async () => {
		const gym = await open({ limits: { maxBytesPerTenant: 64 * 1024, maxBytes: 1024 * 1024 } });
		const full = await gym.createTenant({ id: 'full' });
		const other = await gym.createTenant({ id: 'other' });

		const { accepted, reply } = await postUntilFull(full, 'z'.repeat(4000));

		expect(accepted).toBeGreaterThan(10);
		expect(accepted).toBeLessThan(17);
		expect(reply).toMatchObject({
			statusCode: 507,
			body: { ok: false, error: 'gym_capacity_exceeded' },
		});
		expect(full.usedBytes).toBeLessThanOrEqual(64 * 1024);
		await expect(post(other, 'small')).resolves.toMatchObject({
			statusCode: 200,
			body: { ok: true },
		});
	});

	it('answers 507 in each tenant when the Gym budget is used up, until a tenant goes', async () => {
		const gym = await open({ limits: { maxBytesPerTenant: 64 * 1024, maxBytes: 100 * 1024 } });
		const first = await gym.createTenant({ id: 'first' });
		const second = await gym.createTenant({ id: 'second' });

		await postUntilFull(first, 'z'.repeat(4000));
		const { reply } = await postUntilFull(second, 'z'.repeat(4000));

		expect(reply).toMatchObject({ statusCode: 507 });
		expect(gym.usedBytes).toBeLessThanOrEqual(100 * 1024);
		const third = await gym.createTenant({ id: 'third' });
		await expect(post(third, 'z'.repeat(4000))).resolves.toMatchObject({ statusCode: 507 });

		await first.destroy();
		await expect(post(third, 'z'.repeat(4000))).resolves.toMatchObject({ statusCode: 200 });
	});

	it('gives the bytes of a deleted message back', async () => {
		const gym = await open({});
		const tenant = await gym.createTenant({ id: 'delete' });
		const { token } = await tenant.mintCredential('slack');
		const call = tenant.requestHandler({ services: ['slack'] });
		// The first call to Slack gives the tenant the seed records of Slack.
		await call({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: `Bearer ${token}` },
		});
		const before = tenant.usedBytes;
		expect(before).toBeGreaterThan(0);
		const posted = await post(tenant, 'to be deleted');
		const ts = (posted?.body as { ts: string } | undefined)?.ts;
		expect(tenant.usedBytes).toBeGreaterThan(before);

		await call({
			method: 'POST',
			url: 'https://slack.com/api/chat.delete',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { channel: GENERAL, ts },
		});

		expect(tenant.usedBytes).toBe(before);
	});

	it('gives the bytes of a tenant back to the Gym on reset and on destroy', async () => {
		const gym = await open({});
		const tenant = await gym.createTenant({ id: 'reset' });
		const seeded = gym.usedBytes;
		await post(tenant, 'x'.repeat(1000));

		await tenant.reset();
		expect(gym.usedBytes).toBe(seeded);

		await tenant.destroy();
		expect(gym.usedBytes).toBe(0);
	});

	it('opens a tenant in a full Gym, then refuses its writes', async () => {
		const gym = await open({ limits: { maxBytes: 1 } });

		const tenant = await gym.createTenant({ id: 'seeded' });

		await expect(post(tenant, 'x')).resolves.toMatchObject({ statusCode: 507 });
	});
});
