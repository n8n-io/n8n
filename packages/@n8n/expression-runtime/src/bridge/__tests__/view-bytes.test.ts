import { describe, it, expect, vi } from 'vitest';

import { withOwnViewBytes } from '../view-bytes';

/** The byte 4 of a buffer that holds the bytes 0 to 15. */
const oneByteOfSixteen = () =>
	new Uint8Array(Uint8Array.from({ length: 16 }, (_, index) => index).buffer, 4, 1);

const oneByteOfSixteenAsDataView = () => new DataView(oneByteOfSixteen().buffer, 4, 1);

/**
 * Loads the module again while the runtime does not define `SharedArrayBuffer`,
 * as when Node.js builds a startup snapshot. The runtime defines it again after
 * the load.
 */
async function loadBeforeSharedArrayBufferExists() {
	const type = Reflect.getOwnPropertyDescriptor(
		globalThis,
		'SharedArrayBuffer',
	) as PropertyDescriptor;
	vi.resetModules();
	Reflect.deleteProperty(globalThis, 'SharedArrayBuffer');
	try {
		return await import('../view-bytes');
	} finally {
		Object.defineProperty(globalThis, 'SharedArrayBuffer', type);
	}
}

const describeView = (view: ArrayBufferView) => ({
	type: Object.prototype.toString.call(view),
	bytes: [...new Uint8Array(view.buffer)],
	byteOffset: view.byteOffset,
});

describe('withOwnViewBytes', () => {
	it('gives back the same value when each view shows its whole buffer', () => {
		const value = { json: { bytes: Uint8Array.of(1, 2), at: new Date(0), list: [new Map()] } };

		expect(withOwnViewBytes(value)).toBe(value);
	});

	it.each<[string, ArrayBufferView, { type: string; bytes: number[] }]>([
		[
			'a Uint8ClampedArray',
			new Uint8ClampedArray(Uint8Array.of(1, 2, 3).buffer, 1, 1),
			{ type: '[object Uint8ClampedArray]', bytes: [2] },
		],
		[
			'an Int16Array',
			new Int16Array(Int16Array.of(1, 2, 3).buffer, 2, 1),
			{ type: '[object Int16Array]', bytes: [2, 0] },
		],
		[
			'a BigInt64Array',
			new BigInt64Array(BigInt64Array.of(1n, 2n).buffer, 8, 1),
			{ type: '[object BigInt64Array]', bytes: [2, 0, 0, 0, 0, 0, 0, 0] },
		],
		[
			'a DataView',
			new DataView(Uint8Array.of(1, 2, 3).buffer, 1, 1),
			{ type: '[object DataView]', bytes: [2] },
		],
		[
			'a view with no bytes',
			new Uint8Array(Uint8Array.of(1, 2, 3).buffer, 1, 0),
			{ type: '[object Uint8Array]', bytes: [] },
		],
		[
			'a view of a shared buffer',
			Object.assign(new Uint8Array(new SharedArrayBuffer(3), 1, 1), { 0: 2 }),
			{ type: '[object Uint8Array]', bytes: [2] },
		],
	])('gives %s a buffer of its own bytes', (_case, view, expected) => {
		const copy = withOwnViewBytes(view) as ArrayBufferView;

		expect(describeView(copy)).toEqual({ ...expected, byteOffset: 0 });
	});

	it('gives a view of a shared buffer a buffer of its own bytes when the runtime defines SharedArrayBuffer after the load', async () => {
		const loaded = await loadBeforeSharedArrayBufferExists();
		const view = Object.assign(new Uint8Array(new SharedArrayBuffer(3), 1, 1), { 0: 2 });

		const copy = loaded.withOwnViewBytes(view) as ArrayBufferView;

		expect(describeView(copy)).toEqual({ type: '[object Uint8Array]', bytes: [2], byteOffset: 0 });
	});

	it.each<[string, () => ArrayBufferView, string]>([
		[
			'a Uint8Array with a byteLength key',
			() => Object.defineProperty(oneByteOfSixteen(), 'byteLength', { value: 16 }),
			'[object Uint8Array]',
		],
		[
			'a Uint8Array with a buffer key',
			() => Object.defineProperty(oneByteOfSixteen(), 'buffer', { value: new ArrayBuffer(1) }),
			'[object Uint8Array]',
		],
		[
			'a Uint8Array with a byteLength key on its buffer',
			() => {
				const view = oneByteOfSixteen();
				Object.defineProperty(view.buffer, 'byteLength', { value: 1 });
				return view;
			},
			'[object Uint8Array]',
		],
		[
			'a subclass of Uint8Array that defines byteLength',
			() => {
				class Wide extends Uint8Array {
					override get byteLength() {
						return 16;
					}
				}
				return new Wide(oneByteOfSixteen().buffer, 4, 1);
			},
			'[object Uint8Array]',
		],
		[
			'a Uint8ClampedArray with a Symbol.toStringTag key',
			() =>
				Object.defineProperty(
					new Uint8ClampedArray(oneByteOfSixteen().buffer, 4, 1),
					Symbol.toStringTag,
					{ value: 'Int8Array' },
				),
			'[object Uint8ClampedArray]',
		],
		[
			'a DataView with a byteLength key',
			() => Object.defineProperty(oneByteOfSixteenAsDataView(), 'byteLength', { value: 16 }),
			'[object DataView]',
		],
		[
			'a DataView with a buffer key',
			() =>
				Object.defineProperty(oneByteOfSixteenAsDataView(), 'buffer', {
					value: new ArrayBuffer(1),
				}),
			'[object DataView]',
		],
		[
			'a DataView with a byteOffset key',
			() => Object.defineProperty(oneByteOfSixteenAsDataView(), 'byteOffset', { value: 0 }),
			'[object DataView]',
		],
		[
			'a DataView with a slice key on its buffer',
			() => {
				const view = oneByteOfSixteenAsDataView();
				Object.defineProperty(view.buffer, 'slice', { value: () => new ArrayBuffer(1) });
				return view;
			},
			'[object DataView]',
		],
	])('gives %s a buffer of the bytes that the view shows', (_case, make, type) => {
		const copy = withOwnViewBytes(make()) as ArrayBufferView;

		expect(describeView(copy)).toEqual({ type, bytes: [4], byteOffset: 0 });
	});

	it('does not change the value that it copies', () => {
		const view = oneByteOfSixteen();
		const value = { json: { view } };

		withOwnViewBytes(value);

		expect(value.json.view).toBe(view);
		expect(view.buffer.byteLength).toBe(16);
	});

	it('keeps the other values of a container that it copies', () => {
		const at = new Date(0);
		const pattern = /a/g;
		const list = Object.assign(new Array<number>(3), { 0: 1, 2: 3, named: 'kept' });
		const value = {
			view: oneByteOfSixteen(),
			at,
			pattern,
			list,
			count: Object(5) as object,
			entries: new Map([['key', { a: 1 }]]),
			members: new Set(['member']),
			failure: new Error('x', { cause: Uint8Array.of(1) }),
			nothing: null,
		};

		const copy = withOwnViewBytes(value) as typeof value;

		expect(copy.failure).toBe(value.failure);
		expect(copy.at).toBe(at);
		expect(copy.pattern).toBe(pattern);
		expect(copy.count).toBe(value.count);
		expect(copy.list).toBe(list);
		expect(copy.entries).toBe(value.entries);
		expect(copy.members).toBe(value.members);
		expect(copy.nothing).toBeNull();
	});

	it('keeps the holes and the named keys of an array that it copies', () => {
		const list = Object.assign(new Array<number>(3), { 0: 1, 2: 3, named: oneByteOfSixteen() });

		const copy = withOwnViewBytes(list) as typeof list;

		expect([...copy]).toEqual([1, undefined, 3]);
		expect(1 in copy).toBe(false);
		expect(describeView(copy.named).bytes).toEqual([4]);
	});

	it.each<[string, object]>([
		['an object', JSON.parse('{"__proto__":{"a":1}}') as object],
		[
			'an array',
			Object.defineProperty([], '__proto__', { value: { a: 1 }, enumerable: true, writable: true }),
		],
	])('keeps a __proto__ key of %s that it copies as an own key', (_case, value) => {
		Object.assign(value, { view: oneByteOfSixteen() });

		const copy = withOwnViewBytes(value) as object;

		expect(Object.getOwnPropertyDescriptor(copy, '__proto__')?.value).toEqual({ a: 1 });
		expect(Object.getPrototypeOf(copy)).toBe(Object.getPrototypeOf(value));
	});

	it('gives the value of a Map and the member of a Set a buffer of its own bytes', () => {
		const value = {
			entries: new Map([['key', oneByteOfSixteen()]]),
			members: new Set([oneByteOfSixteen()]),
		};

		const copy = withOwnViewBytes(value) as typeof value;

		expect([...copy.entries.values(), ...copy.members].map(describeView)).toEqual([
			{ type: '[object Uint8Array]', bytes: [4], byteOffset: 0 },
			{ type: '[object Uint8Array]', bytes: [4], byteOffset: 0 },
		]);
	});

	it.each<[string, () => Map<unknown, unknown> | Set<unknown>]>([
		['the key of a Map', () => new Map([[oneByteOfSixteen(), 'value']])],
		['the value of a Map', () => new Map([['key', oneByteOfSixteen()]])],
		['the member of a Set', () => new Set([oneByteOfSixteen()])],
	])('gives %s with methods of its own a buffer of its own bytes', (_case, make) => {
		const none = () => new Map().values();
		const value = Object.assign(make(), { keys: none, values: none, forEach: () => {} });

		const copy = withOwnViewBytes(value) as Map<unknown, unknown> | Set<unknown>;

		expect([...copy].flat().filter(ArrayBuffer.isView).map(describeView)).toEqual([
			{ type: '[object Uint8Array]', bytes: [4], byteOffset: 0 },
		]);
	});

	it.each<[string, () => { fields: object }]>([
		['holds no partial view', () => ({ fields: { field: 1 } })],
		['holds a partial view', () => ({ view: oneByteOfSixteen(), fields: { field: 1 } })],
	])('reads only the own keys of a plain object in a value that %s', (_case, make) => {
		let reads = 0;
		const value = make();
		Object.defineProperty(Object.prototype, 'inherited', {
			enumerable: true,
			configurable: true,
			get: () => {
				reads += 1;
				return 0;
			},
		});

		let copy: { fields: object };
		try {
			copy = withOwnViewBytes(value) as { fields: object };
		} finally {
			Reflect.deleteProperty(Object.prototype, 'inherited');
		}

		expect(copy.fields).toBe(value.fields);
		expect(reads).toBe(0);
	});

	it('does not read the symbol keys of an object that it copies', () => {
		let reads = 0;
		const value = Object.defineProperty({ view: oneByteOfSixteen() }, Symbol('key'), {
			enumerable: true,
			get: () => {
				reads += 1;
				return 0;
			},
		});

		const copy = withOwnViewBytes(value) as typeof value;

		expect(describeView(copy.view).bytes).toEqual([4]);
		expect(reads).toBe(0);
	});

	it('gives a view below 100 levels a buffer of its own bytes', () => {
		const value = Array.from({ length: 100 }).reduce<unknown[]>(
			(inner) => [inner],
			[oneByteOfSixteen()],
		);

		const [view] = (withOwnViewBytes(value) as unknown[]).flat(Infinity) as [Uint8Array];

		expect(describeView(view).bytes).toEqual([4]);
	});

	it.each<[string, () => unknown]>([
		[
			'holds itself',
			() => {
				const value: Record<string, unknown> = { bytes: Uint8Array.of(1, 2) };
				value.self = value;
				return value;
			},
		],
		[
			'holds itself below 100 levels',
			() => {
				const inner: unknown[] = [Uint8Array.of(1, 2)];
				inner.push(inner);
				return Array.from({ length: 100 }).reduce<unknown[]>((value) => [value], inner);
			},
		],
		[
			'holds one object on many paths',
			() =>
				Array.from({ length: 28 }).reduce<unknown>((inner) => [inner, inner], {
					bytes: Uint8Array.of(1, 2),
				}),
		],
	])('gives back the same value when it %s and each view shows its whole buffer', (_case, make) => {
		const value = make();

		expect(withOwnViewBytes(value)).toBe(value);
	});

	it('gives a view after a large object a buffer of its own bytes', () => {
		const large = Array.from({ length: 200 }, (_, index) => index);
		const value = { first: large, second: large, last: { view: oneByteOfSixteen() } };

		const copy = withOwnViewBytes(value) as typeof value;

		expect(describeView(copy.last.view).bytes).toEqual([4]);
	});

	it.each<[string, (large: object) => unknown]>([
		['many items hold it', (large) => Array.from({ length: 10 }, () => ({ large }))],
		['it holds itself', (large) => Object.assign(large, { self: large })],
	])('reads a large object one time when %s', (_case, holderOf) => {
		let reads = 0;
		const large = Object.defineProperty(
			Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`field${index}`, index])),
			'counted',
			{
				enumerable: true,
				get: () => {
					reads += 1;
					return 0;
				},
			},
		);
		const value = holderOf(large);

		expect(withOwnViewBytes(value)).toBe(value);
		expect(reads).toBe(1);
	});

	it('gives the key of a Map a buffer of its own bytes', () => {
		const copy = withOwnViewBytes(new Map([[oneByteOfSixteen(), 'value']])) as Map<
			Uint8Array,
			string
		>;

		expect([...copy.keys()].map(describeView)).toEqual([
			{ type: '[object Uint8Array]', bytes: [4], byteOffset: 0 },
		]);
	});

	it('gives the cause of an Error a buffer of its own bytes', () => {
		const cause: { view: Uint8Array; error?: Error } = { view: oneByteOfSixteen() };
		const error = Object.assign(new TypeError('message', { cause }), { stack: 'stack' });
		cause.error = error;

		const [copy] = withOwnViewBytes([error]) as [Error & { cause: typeof cause }];

		expect(describeView(copy.cause.view).bytes).toEqual([4]);
		expect(copy.cause.error).toBe(copy);
		expect([copy.name, copy.message, copy.stack]).toEqual(['TypeError', 'message', 'stack']);
		expect(error.cause).toBe(cause);
	});

	it('keeps one copy of an object that occurs twice and of an object that holds itself', () => {
		const shared = { view: oneByteOfSixteen() };
		const value: Record<string, unknown> = { first: shared, second: shared };
		value.self = value;

		const copy = withOwnViewBytes(value) as Record<string, unknown>;

		expect(copy.first).toBe(copy.second);
		expect(copy.self).toBe(copy);
		expect(describeView((copy.first as typeof shared).view).bytes).toEqual([4]);
	});

	it.each<[string, () => object]>([
		['an object', () => ({ view: oneByteOfSixteen() })],
		['an array', () => [oneByteOfSixteen()]],
	])('keeps an accessor of %s that it copies as an accessor', (_case, holder) => {
		const getter = () => 'value';
		const value = Object.defineProperty(holder(), 'field', { get: getter, enumerable: true });

		const copy = withOwnViewBytes(value) as object;

		expect(copy).not.toBe(value);
		expect(Object.getOwnPropertyDescriptor(copy, 'field')?.get).toBe(getter);
	});

	it('does not read a Proxy', () => {
		const proxy = new Proxy(
			{},
			{
				ownKeys: () => {
					throw new Error('read');
				},
				getPrototypeOf: () => {
					throw new Error('read');
				},
			},
		);

		const copy = withOwnViewBytes({ view: oneByteOfSixteen(), proxy }) as { proxy: unknown };

		expect(copy.proxy).toBe(proxy);
	});
});
