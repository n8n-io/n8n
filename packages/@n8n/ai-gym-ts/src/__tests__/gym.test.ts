import { CapacityExceededError, createAiGym, Gym, jsonBytes } from '../index';
import type { LazyServiceDefinition, ProviderDefinition, ServiceDefinition } from '../index';

/** A small service that keeps notes, for tests of the core. */
function notesService(slug = 'notes'): ServiceDefinition {
	return {
		slug,
		hosts: [`${slug}.example.com`],
		tokenPrefix: 'nt-',
		seedRecords: () => [[`${slug}.note`, 'welcome', { id: 'welcome', text: 'hello' }]],
		mintCredential: (_context, token, secret) => ({
			service: slug,
			token,
			signing_secret: secret,
		}),
		handle: (context, request) => {
			const record = { id: String(context.nextSeq()), text: request.rawBody };
			if (!context.store.put(`${slug}.note`, record.id, record)) throw new CapacityExceededError();
			return {
				response: { statusCode: 200, headers: {}, body: record },
				eventType: 'note',
				ok: true,
			};
		},
		replyWithoutTenant: () => ({ statusCode: 401, headers: {}, body: { error: 'unknown_tenant' } }),
		stateView: (context) => ({ notes: context.store.list(`${slug}.note`) }),
	};
}

/** The store of a tenant, which the tests fill as a service would. */
async function storeOf(gym: Gym, tenantId: string) {
	const tenant = await gym.tenant(tenantId);
	const internal = tenant as unknown as { store: import('../core/store').TenantStore };
	return internal.store;
}

describe('Gym', () => {
	let gym: Gym;

	afterEach(() => gym?.close());

	it('lists each service and its hosts in the manifest', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const manifest = await gym.manifest();
		expect(manifest.vendors).toEqual([{ slug: 'notes', hosts: ['notes.example.com'] }]);
		expect(manifest.providers.map((provider) => provider.id)).toEqual(['notes']);
		expect(manifest.providers[0]).not.toHaveProperty('load');
	});

	it('creates tenants with their own IDs and keys', async () => {
		gym = await Gym.create({ services: [notesService()] });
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

	it('refuses a tenant past the tenant limit until a tenant is destroyed', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxTenants: 2 } });
		const one = await gym.createTenant();
		await gym.createTenant();
		await expect(gym.createTenant()).rejects.toThrow('The Gym has no free tenant slot.');
		expect(await one.destroy()).toEqual({ deleted: true });
		expect(await one.destroy()).toEqual({ deleted: false });
		await expect(gym.createTenant()).resolves.toBeDefined();
	});

	it('mints a token that names the tenant, and one secret for each tenant', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		const first = await one.mintCredential('notes');
		const again = await one.mintCredential('notes');
		const other = await two.mintCredential('notes');
		expect(first.token).toMatch(new RegExp(`^nt-gym_${one.key}_[0-9a-f]{32}$`));
		expect(first).toMatchObject({ header: 'authorization', prefix: 'Bearer ' });
		expect(again.signing_secret).toBe(first.signing_secret);
		expect(other.signing_secret).not.toBe(first.signing_secret);
		await expect(one.mintCredential('nope')).rejects.toThrow('The Gym has no service nope.');
	});

	it('keeps the state of two tenants apart', async () => {
		gym = await Gym.create({ services: [notesService()] });
		await gym.createTenant({ id: 'one' });
		await gym.createTenant({ id: 'two' });
		(await storeOf(gym, 'one')).put('notes.note', 'mine', { id: 'mine' });
		expect((await storeOf(gym, 'one')).get('notes.note', 'mine')).toEqual({ id: 'mine' });
		expect((await storeOf(gym, 'two')).get('notes.note', 'mine')).toBeUndefined();
	});

	it('gives a tenant the seed of a service on its first use, and nothing before', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		expect((await storeOf(gym, tenant.id)).size).toBe(0);
		expect(await tenant.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'hello' }] });
		expect((await storeOf(gym, tenant.id)).size).toBe(1);
	});

	it('shares the seed records between tenants, and copies one on its first write', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		await one.state('notes');
		await two.state('notes');
		const store = await storeOf(gym, one.id);
		const shared = store.get('notes.note', 'welcome');
		expect(shared).toBe((await storeOf(gym, two.id)).get('notes.note', 'welcome'));
		expect(Object.isFrozen(shared)).toBe(true);

		store.put('notes.note', 'welcome', { id: 'welcome', text: 'changed' });
		expect(await one.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'changed' }] });
		expect(await two.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'hello' }] });
	});

	it('hides a deleted seed record from its tenant only', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		await one.state('notes');
		await two.state('notes');
		const store = await storeOf(gym, one.id);
		expect(store.delete('notes.note', 'welcome')).toBe(true);
		expect(store.delete('notes.note', 'welcome')).toBe(false);
		expect(store.count('notes.note')).toBe(0);
		expect(await two.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'hello' }] });
	});

	it('refuses a write past the record limit of a tenant', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxRecordsPerTenant: 2 } });
		const tenant = await gym.createTenant();
		const store = await storeOf(gym, tenant.id);
		expect(store.put('notes.note', 'a', { id: 'a' })).toBe(true);
		expect(store.put('notes.note', 'b', { id: 'b' })).toBe(true);
		expect(store.put('notes.note', 'c', { id: 'c' })).toBe(false);
		expect(store.put('notes.note', 'a', { id: 'a', text: 'an update' })).toBe(true);
		expect(store.size).toBe(2);
	});

	it('refuses a write past the byte limit of a tenant, and keeps the store as it was', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxBytesPerTenant: 100 } });
		const tenant = await gym.createTenant();
		const store = await storeOf(gym, tenant.id);
		expect(store.put('notes.note', 'a', { text: 'x'.repeat(40) })).toBe(true);
		const used = store.byteSize;
		expect(used).toBe(1 + jsonBytes({ text: 'x'.repeat(40) }));
		expect(store.put('notes.note', 'b', { text: 'x'.repeat(60) })).toBe(false);
		expect(store.byteSize).toBe(used);
		expect(store.get('notes.note', 'b')).toBeUndefined();
		expect(tenant.usedBytes).toBe(used);
	});

	it('shares one byte budget between the tenants of a Gym', async () => {
		gym = await Gym.create({
			services: [notesService()],
			limits: { maxBytes: 150, maxBytesPerTenant: 100 },
		});
		const one = await gym.createTenant({ id: 'one' });
		const two = await gym.createTenant({ id: 'two' });
		const big = { text: 'x'.repeat(80) };
		expect((await storeOf(gym, 'one')).put('notes.note', 'a', big)).toBe(true);
		// The second tenant has room of its own, but the Gym does not.
		expect((await storeOf(gym, 'two')).put('notes.note', 'a', big)).toBe(false);
		expect(gym.usedBytes).toBe(one.usedBytes);

		await one.destroy();
		expect(gym.usedBytes).toBe(0);
		expect((await storeOf(gym, 'two')).put('notes.note', 'a', big)).toBe(true);
		expect(gym.usedBytes).toBe(two.usedBytes);
	});

	it('resets a tenant to an empty state and keeps its event log', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		(await storeOf(gym, tenant.id)).put('notes.note', 'a', { id: 'a' });
		tenant.recordChange('note.created', { type: 'note', id: 'a' });
		expect(await tenant.reset()).toEqual({ reset: true });
		expect(tenant.usedBytes).toBe(0);
		expect(gym.usedBytes).toBe(0);
		const { events } = await tenant.events();
		expect(events.map((event) => [event.seq, event.kind, event.type])).toEqual([
			[1, 'state_change', 'note.created'],
			[2, 'admin', 'tenant.reset'],
		]);
		expect(events[0].entity).toEqual({ type: 'note', id: 'a' });
		expect((await tenant.events({ since: 1 })).events).toHaveLength(1);
	});

	it('keeps the newest 1,000 events, with their sequence numbers', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		for (let n = 1; n <= 1_005; n++)
			tenant.recordChange('note.created', { type: 'note', id: `${n}` });
		const { events } = await tenant.events();
		expect(events).toHaveLength(1_000);
		expect(events[0]).toMatchObject({ seq: 6, entity: { id: '6' } });
		expect(events[999]).toMatchObject({ seq: 1_005, entity: { id: '1005' } });
		expect((await tenant.events({ since: 1_003 })).events.map((event) => event.seq)).toEqual([
			1_004, 1_005,
		]);
	});

	it('refuses calls to a destroyed tenant, and new tenants in a closed Gym', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant({ id: 'gone' });
		await tenant.destroy();
		expect(tenant.isDestroyed).toBe(true);
		await expect(tenant.state('notes')).rejects.toThrow('tenant gone was destroyed');
		await expect(gym.tenant('gone')).rejects.toThrow();

		const live = await gym.createTenant();
		gym.close();
		gym.close();
		expect(live.isDestroyed).toBe(true);
		expect(gym.tenantCount).toBe(0);
		await expect(gym.createTenant()).rejects.toThrow('The Gym is closed.');
	});

	it('loads a lazy service on its first use, and lists it before', async () => {
		const load = vi.fn(() => notesService('lazy'));
		const lazy: LazyServiceDefinition = { slug: 'lazy', hosts: ['lazy.example.com'], load };
		gym = await Gym.create({ services: [lazy] });
		expect((await gym.manifest()).vendors).toEqual([{ slug: 'lazy', hosts: ['lazy.example.com'] }]);
		expect(gym.loadedServiceCount).toBe(0);
		const tenant = await gym.createTenant();
		await Promise.all([tenant.mintCredential('lazy'), tenant.state('lazy')]);
		expect(gym.loadedServiceCount).toBe(1);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('refuses a provider that does not load a service it declares', async () => {
		const provider: ProviderDefinition = {
			id: 'broken',
			title: 'Broken',
			version: 1,
			services: [
				{ slug: 'broken', hosts: ['broken.example.com'], auth: { header: 'x', prefix: '' } },
			],
			storeNamespaces: ['broken'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({}),
		};
		gym = await Gym.create({ providers: [provider] });
		const tenant = await gym.createTenant();
		await expect(tenant.mintCredential('broken')).rejects.toThrow(
			'The provider broken did not load the service broken.',
		);
	});

	it('refuses two providers with one ID, one slug or one store namespace', async () => {
		expect(() => new Gym({ services: [notesService(), notesService()] })).toThrow(
			'The Gym has two providers with the ID notes.',
		);
		const sharing = (id: string, slug: string, namespace: string): ProviderDefinition => ({
			id,
			title: id,
			version: 1,
			services: [{ slug, hosts: [], auth: { header: 'authorization', prefix: '' } }],
			storeNamespaces: [namespace],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({}),
		});
		expect(() => new Gym({ providers: [sharing('a', 'x', 'a'), sharing('b', 'x', 'b')] })).toThrow(
			'The Gym has two services with the slug x.',
		);
		expect(() => new Gym({ providers: [sharing('a', 'x', 'n'), sharing('b', 'y', 'n')] })).toThrow(
			'The providers a and b share n.',
		);
	});
});

describe('createAiGym', () => {
	it('creates a Gym with the given services', async () => {
		const gym = await createAiGym({ services: [notesService()] });
		expect((await gym.manifest()).vendors.map((vendor) => vendor.slug)).toEqual(['notes']);
		gym.close();
	});

	it('refuses a built-in provider that does not exist', async () => {
		await expect(createAiGym({ enabledProviders: ['nope'] })).rejects.toThrow(
			'The AI Gym has no provider nope.',
		);
	});
});

describe('jsonBytes', () => {
	it('counts the UTF-8 bytes of the JSON form of a value', () => {
		for (const value of [
			'plain',
			'ünïcödé ✓',
			42,
			-1.5,
			true,
			false,
			null,
			[],
			{},
			[1, 'two', { three: [3] }],
			{ a: 1, b: { c: 'd' }, e: [null, true] },
		]) {
			expect(jsonBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
		}
	});

	it('leaves out the values that JSON leaves out', () => {
		expect(jsonBytes({ a: 1, b: undefined })).toBe(Buffer.byteLength('{"a":1}'));
		expect(jsonBytes([undefined])).toBe(Buffer.byteLength('[null]'));
	});
});
