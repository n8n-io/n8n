import { SeedTemplate, SortedKeys, type StoreSnapshot, TenantStore } from '../core/store';
import {
	Gym,
	type GymResponse,
	SnapshotFormatError,
	type Tenant,
	type TenantSnapshot,
} from '../index';
import { notesProvider } from './fixtures/notes-provider';

/** What a shared store does: the snapshot travels as JSON text. */
function overTheWire<T extends TenantSnapshot | StoreSnapshot>(snapshot: T): T {
	const wire = JSON.stringify(snapshot);
	return JSON.parse(wire) as T;
}

function caller(tenant: Tenant, token: string, host = 'notes.example.com') {
	const handler = tenant.requestHandler();
	return async (method: string, path = '/notes', body?: string): Promise<GymResponse | undefined> =>
		await handler({
			method,
			url: `https://${host}${path}`,
			headers: { authorization: `Bearer ${token}`, 'x-author': 'ada' },
			body,
		});
}

describe('Tenant export and import', () => {
	let gymA: Gym;
	let gymB: Gym;
	let original: Tenant;
	let token: string;

	beforeEach(async () => {
		// Gym B does not have the provider `other`.
		gymA = await Gym.create({ providers: [notesProvider(), notesProvider('other')] });
		gymB = await Gym.create({ providers: [notesProvider()] });
		// Gym B has tenants of its own, so an import must not take the key of one of them.
		for (let n = 0; n < 3; n++) await gymB.createTenant();
		original = await gymA.createTenant({ id: 'chat-1' });
		token = (await original.mintCredential('notes')).token;
		const call = caller(original, token);
		for (const text of ['one', 'two', 'three']) await call('POST', '/notes', text);
		await call('DELETE', '/notes/n2');
		await call('DELETE', '/notes/welcome');
	});

	afterEach(() => {
		gymA.close();
		gymB.close();
	});

	it('answers in another Gym as the original did, with the token it minted', async () => {
		const before = await original.state('notes');

		const imported = await gymB.importTenant(overTheWire(await original.export()));

		expect(imported.id).toBe('chat-1');
		expect(imported.key).toBe(original.key);
		expect(await imported.state('notes')).toEqual(before);
		expect(before).toEqual({
			notes: [
				{ id: 'tips', text: 'write things down', at: 0 },
				{ id: 'n1', text: 'one', at: 1 },
				{ id: 'n3', text: 'three', at: 3 },
			],
			authors: { ada: 3 },
		});
		const reply = await caller(imported, token)('GET');
		expect(reply?.body).toEqual({ ok: true, ids: ['n1', 'n3'] });
	});

	it('keeps the ID counter, the signing secret and the event position', async () => {
		const secret = (await original.mintCredential('notes')).signing_secret;
		const { events } = await original.events();
		const last = events[events.length - 1].seq;

		const imported = await gymB.importTenant(overTheWire(await original.export()));
		const reply = await caller(imported, token)('POST', '/notes', 'four');

		expect(reply?.body).toEqual({ ok: true, ids: ['n1', 'n3', 'n4'] });
		expect((await imported.mintCredential('notes')).signing_secret).toBe(secret);
		const after = (await imported.events()).events.map((event) => event.seq);
		expect(after).toEqual([last + 1, last + 2]);
	});

	it('saves only what the tenant wrote, not the shared seed records', async () => {
		const snapshot = await original.export();

		expect(snapshot.providers.map((provider) => [provider.id, provider.version])).toEqual([
			['notes', 1],
		]);
		const [notes] = snapshot.providers;
		expect(notes.seeded).toEqual(['notes']);
		expect(notes.store.kinds).toEqual([
			[
				'notes.note',
				[
					['n1', { id: 'n1', text: 'one', at: 1 }],
					['n3', { id: 'n3', text: 'three', at: 3 }],
				],
			],
		]);
		expect(notes.store.deleted).toEqual(['notes.note\u0000welcome']);
		expect(JSON.stringify(snapshot)).not.toContain('write things down');
	});

	it('reports the size of the export', async () => {
		const exported = await original.exportJson();

		expect(exported.records).toBe(2);
		expect(exported.bytes).toBe(Buffer.byteLength(exported.json, 'utf8'));
		expect(JSON.parse(exported.json)).toEqual(await original.export());

		await caller(original, token)('POST', '/notes', 'ü'.repeat(100));
		const larger = await original.exportJson();
		expect(larger.records).toBe(3);
		expect(larger.bytes).toBeGreaterThan(exported.bytes + 200);
	});

	it('imports the JSON text of exportJson()', async () => {
		const { json } = await original.exportJson();
		await original.destroy();

		const imported = await gymA.importTenant(json);

		expect(await imported.export()).toEqual(JSON.parse(json));
	});

	it('keeps the records of a provider that the Gym does not have, for the next export', async () => {
		const otherToken = (await original.mintCredential('other')).token;
		await caller(original, otherToken, 'other.example.com')('POST', '/notes', 'elsewhere');
		const snapshot = overTheWire(await original.export());
		const other = snapshot.providers.find((provider) => provider.id === 'other');
		expect(other?.store.kinds).toHaveLength(1);

		const imported = await gymB.importTenant(snapshot);

		expect(imported.carriedProviders).toEqual(['other']);
		expect((await imported.state('notes')).notes).toHaveLength(3);
		await caller(imported, token)('POST', '/notes', 'four');
		const saved = await imported.export();
		expect(saved.providers.find((provider) => provider.id === 'other')).toEqual(other);

		// Back in a Gym that has the provider, its records are served again.
		await original.destroy();
		const back = await gymA.importTenant(overTheWire(saved));
		expect(back.carriedProviders).toEqual([]);
		const reply = await caller(back, otherToken, 'other.example.com')('GET');
		expect(reply?.body).toEqual({ ok: true, ids: ['n4'] });
	});

	it('does not serve, and keeps as they are, the records of another provider version', async () => {
		const snapshot = overTheWire(await original.export());
		snapshot.providers[0].version = 99;
		const newer = await Gym.create({ providers: [notesProvider('notes', 2)] });
		try {
			const imported = await newer.importTenant(snapshot);

			expect(imported.carriedProviders).toEqual(['notes']);
			expect(await caller(imported, token)('GET')).toBeUndefined();
			await expect(imported.state('notes')).rejects.toThrow('another version');
			expect((await imported.export()).providers).toEqual(snapshot.providers);

			// A handler that outlives the tenant answers as for any destroyed tenant.
			const stale = caller(imported, token);
			await imported.destroy();
			expect((await stale('GET'))?.statusCode).toBe(401);
		} finally {
			newer.close();
		}
	});

	it('refuses a store namespace that is empty or has a dot, so each store name has one owner', () => {
		for (const namespace of ['', 'notes.archive']) {
			const provider = { ...notesProvider('archive'), storeNamespaces: [namespace] };
			expect(() => new Gym({ providers: [notesProvider(), provider] })).toThrow(
				`The provider archive has the store namespace "${namespace}".`,
			);
		}
	});

	it('refuses a second live tenant with the same token key in one Gym', async () => {
		const snapshot = overTheWire(await original.export());

		await expect(gymA.importTenant(snapshot, { id: 'copy' })).rejects.toThrow(
			'The Gym already has a tenant with the token key of tenant chat-1.',
		);
		await original.destroy();
		await expect(gymA.importTenant(snapshot)).resolves.toMatchObject({ id: 'chat-1' });
	});

	it('frees the budget when the records do not fit', async () => {
		const small = await Gym.create({
			providers: [notesProvider()],
			limits: { maxRecordsPerTenant: 2 },
		});
		try {
			await expect(small.importTenant(await original.export())).rejects.toThrow('full');
			expect(small.tenantCount).toBe(0);
			expect(small.usedBytes).toBe(0);
		} finally {
			small.close();
		}
	});

	it('counts the records of a provider that the Gym does not have against its limits', async () => {
		const snapshot = overTheWire(await original.export());
		const tight = await Gym.create({ limits: { maxRecordsPerTenant: 1 } });
		const roomy = await Gym.create({ limits: { maxBytes: 10_000 } });
		try {
			await expect(tight.importTenant(snapshot)).rejects.toThrow('full');
			expect(tight.tenantCount).toBe(0);
			expect(tight.usedBytes).toBe(0);

			const imported = await roomy.importTenant(snapshot);
			expect(imported.carriedProviders).toEqual(['notes']);
			expect(imported.usedBytes).toBeGreaterThan(0);
			expect(roomy.usedBytes).toBe(imported.usedBytes);
			await imported.destroy();
			expect(roomy.usedBytes).toBe(0);
		} finally {
			tight.close();
			roomy.close();
		}
	});

	it('fails with a clear error on another format, version or shape', async () => {
		const snapshot = await original.export();

		await expect(gymB.importTenant({ ...snapshot, version: 2 })).rejects.toThrow(
			'The tenant snapshot has version 2. This Gym reads version 1 only.',
		);
		await expect(gymB.importTenant({ format: 'other' })).rejects.toThrow(SnapshotFormatError);
		await expect(gymB.importTenant({ ...snapshot, key: 'nothex' })).rejects.toThrow(
			'missing a field',
		);
		await expect(gymB.importTenant({ ...snapshot, providers: [{ id: 'notes' }] })).rejects.toThrow(
			SnapshotFormatError,
		);
	});

	it('fails with SnapshotFormatError on a provider that the snapshot lists twice', async () => {
		const snapshot = overTheWire(await original.export());
		const gym = await Gym.create();
		try {
			const twice = { ...snapshot, providers: [snapshot.providers[0], snapshot.providers[0]] };

			await expect(gym.importTenant(twice)).rejects.toThrow(SnapshotFormatError);
			expect(gym.usedBytes).toBe(0);
		} finally {
			gym.close();
		}
	});

	it.each([
		['seq', Number.POSITIVE_INFINITY],
		['seq', 1.5],
		['eventSeq', -1],
		['eventSeq', Number.NaN],
	])('fails with SnapshotFormatError on %s %s', async (name, bad) => {
		const snapshot = { ...(await original.export()), [name]: bad };

		await expect(gymB.importTenant(snapshot)).rejects.toThrow(SnapshotFormatError);
	});

	it.each<[string, (other: TenantSnapshot['providers'][number]) => void]>([
		['a seeded service', (other) => other.seeded.push('notes')],
		['a token', (other) => other.tokens.push(['nt-x', 'notes'])],
		['a record kind', (other) => other.store.kinds.push(['notes.note', []])],
		['an index', (other) => other.store.indexes.push(['notes.byOrder', null])],
		['an unknown service', (other) => other.seeded.push('nowhere')],
	])('refuses %s under a provider that does not own it', async (name, move) => {
		const otherToken = (await original.mintCredential('other')).token;
		await caller(original, otherToken, 'other.example.com')('POST', '/notes', 'x');
		const snapshot = overTheWire(await original.export());
		const other = snapshot.providers.find((provider) => provider.id === 'other');
		if (!other) throw new Error('no records of other');
		move(other);
		await original.destroy();

		await expect(gymA.importTenant(snapshot)).rejects.toThrow('does not own it');
		// A Gym without the provider `other` still knows that `notes` is not its own.
		if (name !== 'an unknown service') {
			await expect(gymB.importTenant(snapshot)).rejects.toThrow(SnapshotFormatError);
		}
	});

	it('fails with SnapshotFormatError on JSON text that does not parse', async () => {
		const { json } = await original.exportJson();

		await expect(gymB.importTenant(json.slice(0, -1))).rejects.toThrow(SnapshotFormatError);
	});

	it.each<[string, (notes: Record<string, unknown>) => void]>([
		['a seeded service that is not text', (notes) => (notes.seeded = [1])],
		['a token that is not a pair', (notes) => (notes.tokens = [['only-token']])],
		['a secret that is not text', (notes) => (notes.secrets = [['notes', 1]])],
		[
			'a kind whose rows are not pairs',
			(notes) => (notes.store = { ...store(notes), kinds: [['notes.note', [1]]] }),
		],
		[
			'a record that is not an object',
			(notes) => (notes.store = { ...store(notes), kinds: [['notes.note', [['n1', 'x']]]] }),
		],
		[
			'a deleted key without a kind',
			(notes) => (notes.store = { ...store(notes), deleted: ['welcome'] }),
		],
		['an index that is not a pair', (notes) => (notes.store = { ...store(notes), indexes: [[1]] })],
	])('fails with SnapshotFormatError on %s', async (_name, damage) => {
		const snapshot = overTheWire(await original.export());
		const [notes] = snapshot.providers;
		damage(notes as unknown as Record<string, unknown>);

		await expect(gymB.importTenant(snapshot)).rejects.toThrow(SnapshotFormatError);
		expect(gymB.tenantCount).toBe(3);
	});
});

function store(notes: Record<string, unknown>): Record<string, unknown> {
	return notes.store as Record<string, unknown>;
}

describe('TenantStore snapshot', () => {
	it('keeps the deleted seed records, the write order and the counts', () => {
		const seed = new SeedTemplate([
			['channel', 'a', { name: 'a' }],
			['channel', 'b', { name: 'b' }],
			['channel', 'c', { name: 'c' }],
		]);
		const store = new TenantStore(100, 10_000);
		store.attach(seed);
		store.delete('channel', 'a');
		store.put('channel', 'b', { name: 'b2' });
		store.put('channel', 'd', { name: 'd' });
		store.delete('channel', 'c');
		store.put('channel', 'c', { name: 'c2' });
		store.index('channel.names', () => new Map([['x', new Set(['y'])]]));

		const copy = new TenantStore(100, 10_000);
		const snapshot = overTheWire(store.snapshot());
		expect(copy.restore(snapshot, [seed])).toBe(true);

		expect(copy.list('channel')).toEqual(store.list('channel'));
		expect(copy.get('channel', 'a')).toBeUndefined();
		expect(copy.size).toBe(store.size);
		expect(copy.byteSize).toBe(store.byteSize);
		expect(copy.index('channel.names', () => new Map())).toEqual(new Map([['x', new Set(['y'])]]));
	});

	it('keeps a deleted seed key that this Gym has no seed record for', () => {
		const withSeed = new SeedTemplate([['channel', 'a', { name: 'a' }]]);
		const store = new TenantStore(100);
		store.attach(withSeed);
		store.delete('channel', 'a');

		// A Gym whose seed has no record `a` keeps the key for its next export.
		const without = new TenantStore(100);
		expect(without.restore(overTheWire(store.snapshot()), [new SeedTemplate([])])).toBe(true);
		expect(without.snapshot().deleted).toEqual(['channel\u0000a']);

		const back = new TenantStore(100);
		expect(back.restore(overTheWire(without.snapshot()), [withSeed])).toBe(true);
		expect(back.get('channel', 'a')).toBeUndefined();
		expect(back.size).toBe(0);
	});

	it.each([
		['a sorted index of another shape', { $sorted: { keys: ['a'] } }],
		['a sorted index that is not in order', { $sorted: { keys: ['a', 'b'], order: [2, 1] } }],
		['a sorted index with a key that is not text', { $sorted: { keys: [1], order: [1] } }],
		['a map index with a pair of another shape', { $map: [['a']] }],
		['a set index that is not a list', { $set: 'a' }],
	])('refuses %s', (_name, index) => {
		const snapshot: StoreSnapshot = { kinds: [], deleted: [], indexes: [['x.index', index]] };

		expect(() => new TenantStore(100).restore(snapshot, [])).toThrow(SnapshotFormatError);
	});

	it('restores a __proto__ key of an index as an own key', () => {
		const snapshot = overTheWire<StoreSnapshot>({ kinds: [], deleted: [], indexes: [] });
		snapshot.indexes.push(['x.index', JSON.parse('{"__proto__":{"polluted":true},"a":1}')]);
		const store = new TenantStore(100);
		expect(store.restore(snapshot, [])).toBe(true);

		const index = store.index<Record<string, unknown>>('x.index', () => ({}));
		expect(Object.getPrototypeOf(index)).toBe(Object.prototype);
		expect(Object.keys(index)).toEqual(['__proto__', 'a']);
		expect(index.polluted).toBeUndefined();
		expect(store.snapshot().indexes).toEqual(snapshot.indexes);
	});

	it('restores a sorted index that keeps its order', () => {
		const store = new TenantStore(100);
		const snapshot: StoreSnapshot = {
			kinds: [],
			deleted: [],
			indexes: [['x.index', { $sorted: { keys: ['a', 'b', 'c'], order: [1, 1, 2] } }]],
		};
		expect(store.restore(snapshot, [])).toBe(true);

		const index = store.index('x.index', () => new SortedKeys());
		expect(index.toJSON()).toEqual({ keys: ['a', 'b', 'c'], order: [1, 1, 2] });
	});

	it('refuses a snapshot that does not fit, and stays empty', () => {
		const store = new TenantStore(100);
		for (let n = 0; n < 5; n++) store.put('kind', `k${n}`, { n });

		const small = new TenantStore(3);

		expect(small.restore(store.snapshot(), [])).toBe(false);
		expect(small.size).toBe(0);
	});

	it('refuses to save an index with a key that starts with $', () => {
		const store = new TenantStore(100);
		store.index('bad', () => ({ $map: 1 }));
		expect(() => store.snapshot()).toThrow('$map');
	});
});
