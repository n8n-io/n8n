import { replaceCircularReferences } from 'n8n-workflow';

import { serializeJson } from '../json-stream-response';

async function collect(value: unknown, chunkSize?: number) {
	const chunks: string[] = [];
	for await (const chunk of serializeJson(value, chunkSize)) chunks.push(chunk);
	return chunks;
}

const legacyJson = (value: unknown) => JSON.stringify(replaceCircularReferences(value));

describe('serializeJson', () => {
	const shared = { a: 1, list: [1, 2] };
	const cyclic: Record<string, unknown> = { name: 'node', list: [] };
	cyclic.self = cyclic;
	(cyclic.list as unknown[]).push(cyclic, { back: cyclic });
	const cyclicArray: unknown[] = [1];
	cyclicArray.push(cyclicArray);

	it.each<[string, unknown]>([
		['plain object', { id: 1, name: 'widget', active: true, score: 1.5, owner: null }],
		['nested objects', { a: { b: { c: { d: 'deep' } } }, sibling: { x: 1 } }],
		[
			'array of objects',
			[
				{ id: 1, tags: ['a', 'b'] },
				{ id: 2, tags: [] },
			],
		],
		['nested arrays', [[1, 2], [3, [4, [5]]], []]],
		['primitives', [1, 'a"b\n', true, null, 1.5e-7, -0]],
		['non-finite numbers', { a: Number.NaN, b: Number.POSITIVE_INFINITY, list: [Number.NaN] }],
		['omitted values', { a: undefined, b: () => 1, c: Symbol('s'), list: [undefined, () => 1] }],
		['dates', { at: new Date(0), list: [new Date(1)] }],
		['toJSON', { custom: { toJSON: () => ({ y: 1 }) }, buffer: Buffer.from('hi') }],
		['regular expressions', { pattern: /a/g }],
		['reserved keys', JSON.parse('{"__proto__":{"x":1},"constructor":1,"prototype":2,"ok":3}')],
		['shared references', { first: shared, second: shared, list: [shared, shared] }],
		['circular object', cyclic],
		['circular array', cyclicArray],
		['empty values', { object: {}, array: [], text: '' }],
		['unicode', { text: '\u2028 \ud83d\ude00 \u0000' }],
		['top-level string', 'text'],
		['bigint', { big: BigInt(1) }],
	])('writes the same JSON as before for %s', async (_, value) => {
		const chunks = await collect(value, 8);

		expect(chunks.join('')).toBe(legacyJson(value));
	});

	it('splits a large value into chunks near the chunk size', async () => {
		const value = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, text: 'x'.repeat(20) })) };

		const chunks = await collect(value, 1024);

		expect(chunks.join('')).toBe(JSON.stringify(value));
		expect(chunks.length).toBeGreaterThan(50);
		expect(chunks.slice(0, -1).every((chunk) => chunk.length >= 1024)).toBe(true);
	});

	it('runs a queued callback before it writes the next chunk', async () => {
		const value = { rows: Array.from({ length: 2000 }, (_, i) => ({ i })) };
		const events: string[] = [];

		for await (const _ of serializeJson(value, 1024)) {
			events.push('chunk');
			setImmediate(() => events.push('callback'));
		}

		expect(events.slice(0, 6)).toEqual([
			'chunk',
			'callback',
			'chunk',
			'callback',
			'chunk',
			'callback',
		]);
	});
});
