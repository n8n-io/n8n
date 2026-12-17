import { jsonBytes, SeedTemplate, SortedKeys, TenantStore } from '../core/store';

describe('TenantStore', () => {
	const seed = () =>
		new SeedTemplate([
			['notes.note', 'welcome', { id: 'welcome', text: 'hello' }],
			['notes.note', 'rules', { id: 'rules', text: 'be kind' }],
		]);

	it('lists the records of a kind in the order of their first write', () => {
		const store = new TenantStore(10);
		store.put('notes.note', 'b', { id: 'b' });
		store.put('notes.note', 'a', { id: 'a' });
		store.put('notes.note', 'b', { id: 'b', text: 'updated' });
		expect(store.list('notes.note')).toEqual([{ id: 'b', text: 'updated' }, { id: 'a' }]);
		expect(store.count('notes.note')).toBe(2);
		expect(store.list('notes.other')).toEqual([]);
	});

	it('shares the seed records between stores, and copies one on its first write', () => {
		const template = seed();
		const one = new TenantStore(10);
		const two = new TenantStore(10);
		one.attach(template);
		two.attach(template);
		expect(one.hasSeed(template)).toBe(true);
		expect(one.size).toBe(2);
		expect(one.byteSize).toBe(template.bytes);
		const shared = one.get('notes.note', 'welcome');
		expect(shared).toBe(two.get('notes.note', 'welcome'));
		expect(Object.isFrozen(shared)).toBe(true);

		one.put('notes.note', 'welcome', { id: 'welcome', text: 'changed' });
		one.put('notes.note', 'own', { id: 'own' });
		expect(one.list('notes.note').map((note) => note.text ?? note.id)).toEqual([
			'changed',
			'be kind',
			'own',
		]);
		expect(two.get('notes.note', 'welcome')).toEqual({ id: 'welcome', text: 'hello' });
		expect(one.size).toBe(3);
	});

	it('refuses a second seed template with a kind that a seed already has', () => {
		const store = new TenantStore(10);
		store.attach(seed());
		expect(() => store.attach(seed())).toThrow('Two seed templates have the kind notes.note.');
		expect(store.size).toBe(2);
	});

	it('hides a deleted seed record from its store only', () => {
		const template = seed();
		const one = new TenantStore(10);
		const two = new TenantStore(10);
		one.attach(template);
		two.attach(template);
		expect(one.delete('notes.note', 'welcome')).toBe(true);
		expect(one.delete('notes.note', 'welcome')).toBe(false);
		expect(one.get('notes.note', 'welcome')).toBeUndefined();
		expect(one.count('notes.note')).toBe(1);
		expect(one.size).toBe(1);
		expect(two.count('notes.note')).toBe(2);
	});

	it('refuses a new record past the record limit, but not an update', () => {
		const store = new TenantStore(2);
		expect(store.put('k', 'a', { id: 'a' })).toBe(true);
		expect(store.put('k', 'b', { id: 'b' })).toBe(true);
		expect(store.put('k', 'c', { id: 'c' })).toBe(false);
		expect(store.put('k', 'a', { id: 'a', text: 'an update' })).toBe(true);
		expect(store.size).toBe(2);
	});

	it('refuses a write past a byte limit, and keeps the store as it was', () => {
		const budget = { maxBytes: 1_000, usedBytes: 0 };
		const store = new TenantStore(10, 100, budget);
		const record = { text: 'x'.repeat(40) };
		expect(store.put('k', 'a', record)).toBe(true);
		const used = store.byteSize;
		expect(used).toBe('a'.length + jsonBytes(record));
		expect(budget.usedBytes).toBe(used);
		expect(store.put('k', 'b', { text: 'x'.repeat(60) })).toBe(false);
		expect(store.put('k', 'a', { text: 'x'.repeat(120) })).toBe(false);
		expect(store.byteSize).toBe(used);
		expect(store.get('k', 'a')).toBe(record);
		expect(store.get('k', 'b')).toBeUndefined();
	});

	it('counts a key in UTF-8 bytes', () => {
		const store = new TenantStore(10, 1_000);
		store.put('k', 'ключ', { id: 1 });
		expect(store.byteSize).toBe(Buffer.byteLength('ключ') + jsonBytes({ id: 1 }));
		const template = new SeedTemplate([['k', 'ключ', { id: 1 }]]);
		expect(template.bytes).toBe(store.byteSize);
	});

	it('refuses a record that holds itself, and keeps the store as it was', () => {
		const record: Record<string, unknown> = { id: 'loop' };
		record.self = { inner: [record] };
		// With a byte limit, and with no byte limit at all.
		for (const unbounded of [new TenantStore(10), new TenantStore(10, 1_000)]) {
			expect(() => unbounded.put('k', 'loop', record)).toThrow('The record holds itself.');
			expect(unbounded.size).toBe(0);
			expect(unbounded.byteSize).toBe(0);
		}
		const store = new TenantStore(10, 1_000);
		const shared = { text: 'same' };
		expect(store.put('k', 'twice', { a: shared, b: [shared] })).toBe(true);
	});

	it('gives the bytes of a deleted or smaller record back to the Gym budget', () => {
		const budget = { maxBytes: 1_000, usedBytes: 0 };
		const store = new TenantStore(10, 1_000, budget);
		store.put('k', 'a', { text: 'x'.repeat(100) });
		store.put('k', 'a', { text: 'x' });
		expect(budget.usedBytes).toBe(store.byteSize);
		store.delete('k', 'a');
		expect(store.byteSize).toBe(0);
		expect(budget.usedBytes).toBe(0);
	});

	it('keeps an index until the store is cleared', () => {
		const store = new TenantStore(10);
		store.attach(seed());
		const index = store.index('notes.byText', () => new Map<string, string>());
		index.set('hello', 'welcome');
		expect(store.index('notes.byText', () => new Map())).toBe(index);
		store.clear();
		expect(store.size).toBe(0);
		expect(store.get('notes.note', 'welcome')).toBeUndefined();
		expect(store.index('notes.byText', () => new Map())).not.toBe(index);
	});
});

describe('SortedKeys', () => {
	it('keeps keys in order, and refuses a key without an order', () => {
		const sorted = new SortedKeys();
		sorted.add('b', 2);
		sorted.add('a', 1);
		sorted.add('c', 3);
		expect([0, 1, 2].map((at) => sorted.keyAt(at))).toEqual(['a', 'b', 'c']);
		expect(() => sorted.add('x', Number.NaN)).toThrow('The key x has no order.');
		expect(sorted.length).toBe(3);
		expect(sorted.remove('b', 2)).toBe(true);
		expect(sorted.remove('b', 2)).toBe(false);
	});
});

describe('SeedTemplate', () => {
	it('counts a key written twice once, with its last record', () => {
		const template = new SeedTemplate([
			['k', 'a', { text: 'first' }],
			['k', 'a', { text: 'second' }],
		]);
		expect(template.records).toBe(1);
		expect(template.bytes).toBe('a'.length + jsonBytes({ text: 'second' }));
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
			'line\nbreak "quoted" \\ \u0001\u001f',
			{ 'ключ "q"': 'значение', '\n': ['\t'] },
			'emoji 😀 and a lone \ud800 surrogate',
		]) {
			expect(jsonBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
		}
	});

	it('leaves out the values that JSON leaves out', () => {
		expect(jsonBytes({ a: 1, b: undefined })).toBe(Buffer.byteLength('{"a":1}'));
		expect(jsonBytes([undefined])).toBe(Buffer.byteLength('[null]'));
	});
});
