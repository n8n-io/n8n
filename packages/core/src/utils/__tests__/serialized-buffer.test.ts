import { deepCopy } from 'n8n-workflow';

import type { SerializedBuffer } from '../serialized-buffer';
import {
	toBuffer,
	isSerializedBuffer,
	serializeBuffer,
	serializeBuffers,
	reviveBuffers,
	MAX_BUFFER_NESTING_DEPTH,
} from '../serialized-buffer';

// Mock data for tests
const validSerializedBuffer: SerializedBuffer = {
	type: 'Buffer',
	data: [65, 66, 67], // Corresponds to 'ABC' in ASCII
};

describe('toBuffer', () => {
	it('should convert a SerializedBuffer to a Buffer', () => {
		const buffer = toBuffer(validSerializedBuffer);
		expect(buffer).toBeInstanceOf(Buffer);
		expect(buffer.toString()).toBe('ABC');
	});

	it('should serialize stringified buffer to the same buffer', () => {
		const serializedBuffer = JSON.stringify(Buffer.from('n8n on the rocks'));
		const buffer = toBuffer(JSON.parse(serializedBuffer));
		expect(buffer).toBeInstanceOf(Buffer);
		expect(buffer.toString()).toBe('n8n on the rocks');
	});
});

describe('serializeBuffer', () => {
	test.each([
		['empty', Buffer.alloc(0)],
		['text', Buffer.from('n8n on the rocks')],
		['non-UTF-8 bytes', Buffer.from([0, 255, 128, 0xc3, 0x28, 10])],
	])('should round-trip a %s buffer through JSON', (_, buffer) => {
		const json = JSON.stringify(serializeBuffer(buffer));
		const parsed: unknown = JSON.parse(json);

		expect(isSerializedBuffer(parsed)).toBe(true);
		expect(toBuffer(parsed as SerializedBuffer).equals(buffer)).toBe(true);
	});

	it('should encode as base64', () => {
		expect(serializeBuffer(Buffer.from('ABC'))).toEqual({ type: 'Buffer', base64: 'QUJD' });
	});
});

describe('toBuffer with mixed representations', () => {
	it('should decode the byte array when base64 is not the only payload', () => {
		const candidate: unknown = { type: 'Buffer', data: [65], base64: 'QkJC' };

		expect(isSerializedBuffer(candidate)).toBe(true);
		expect(toBuffer(candidate as SerializedBuffer).toString()).toBe('A');
	});

	it('should decode the byte array when base64 is not a string', () => {
		const candidate: unknown = { type: 'Buffer', data: [65], base64: null };

		expect(isSerializedBuffer(candidate)).toBe(true);
		expect(toBuffer(candidate as SerializedBuffer).toString()).toBe('A');
	});
});

describe('toBuffer with an invalid input', () => {
	it('should throw when neither base64 nor data is usable', () => {
		const candidate: unknown = { type: 'Buffer', base64: null, data: 'notAnArray' };

		expect(() => toBuffer(candidate as SerializedBuffer)).toThrow('Invalid serialized buffer');
	});
});

describe('isSerializedBuffer', () => {
	it('should return true for a valid SerializedBuffer', () => {
		expect(isSerializedBuffer(validSerializedBuffer)).toBe(true);
	});

	it('should return true for a base64 SerializedBuffer', () => {
		expect(isSerializedBuffer({ type: 'Buffer', base64: 'QUJD' })).toBe(true);
	});

	test.each([
		[{ data: [1, 2, 3] }],
		[{ data: [1, 2, 256] }],
		[{ type: 'Buffer', data: 'notAnArray' }],
		[{ type: 'Buffer', base64: 42 }],
		[{ type: 'NotBuffer', base64: 'QUJD' }],
		[{ type: 'Buffer', base64: 'QUJD', name: 'not a buffer' }],
		[{ data: 42 }],
		[{ data: 'test' }],
		[{ data: true }],
		[null],
		[undefined],
		[42],
		[{}],
	])('should return false for %s', (value) => {
		expect(isSerializedBuffer(value)).toBe(false);
	});
});

describe('Integration: toBuffer and isSerializedBuffer', () => {
	it('should correctly validate and convert a SerializedBuffer', () => {
		if (isSerializedBuffer(validSerializedBuffer)) {
			const buffer = toBuffer(validSerializedBuffer);
			expect(buffer.toString()).toBe('ABC');
		} else {
			expect.fail('Expected validSerializedBuffer to be a SerializedBuffer');
		}
	});
});

describe('serializeBuffers', () => {
	const bytes = Buffer.from([0, 255, 128, 10]);
	const serialized = { type: 'Buffer', base64: bytes.toString('base64') };

	const nest = (depth: number, value: unknown) => {
		let result = value;
		for (let i = 0; i < depth; i++) result = { child: result };
		return result;
	};

	it('terminates on a cycle instead of descending until the cutoff', () => {
		const cyclic: Record<string, unknown> = { body: bytes };
		const level = { child: cyclic };
		cyclic.self = level;
		cyclic.list = [level];

		const result = serializeBuffers(cyclic) as Record<string, unknown>;

		expect(result.body).toEqual(serialized);
		// The back reference cannot be rewritten, since the walk never re-enters the cycle, so
		// the original container is kept as is.
		const self = result.self as Record<string, unknown>;
		expect(self.child).toBe(cyclic);
	});

	it('serializes a top-level buffer', () => {
		expect(serializeBuffers(bytes)).toEqual(serialized);
	});

	it('serializes buffers nested in objects and arrays', () => {
		const input = {
			url: 'http://localhost',
			body: bytes,
			formData: { file: { value: bytes, options: { filename: 'a.bin' } } },
			list: [bytes, { nested: bytes }],
		};

		expect(serializeBuffers(input)).toEqual({
			url: 'http://localhost',
			body: serialized,
			formData: { file: { value: serialized, options: { filename: 'a.bin' } } },
			list: [serialized, { nested: serialized }],
		});
	});

	it('does not mutate the input', () => {
		const input = { body: bytes };

		serializeBuffers(input);

		expect(Buffer.isBuffer(input.body)).toBe(true);
	});

	it('leaves class instances untouched', () => {
		class Custom {
			buffer = bytes;
		}
		const custom = new Custom();
		const date = new Date(0);

		const result = serializeBuffers({ custom, date }) as { custom: Custom; date: Date };

		expect(result.custom).toBe(custom);
		expect(Buffer.isBuffer(result.custom.buffer)).toBe(true);
		expect(result.date).toBe(date);
	});

	it('handles cyclic structures without overflowing the stack', () => {
		const cyclic: Record<string, unknown> = { buffer: bytes };
		cyclic.self = cyclic;

		expect(() => serializeBuffers(cyclic)).not.toThrow();
	});

	it('leaves buffers nested deeper than the limit untouched', () => {
		const withinLimit = nest(MAX_BUFFER_NESTING_DEPTH - 1, { buffer: bytes });
		const beyondLimit = nest(MAX_BUFFER_NESTING_DEPTH + 1, { buffer: bytes });

		expect(JSON.stringify(serializeBuffers(withinLimit))).toContain('"base64"');
		expect(JSON.stringify(serializeBuffers(beyondLimit))).not.toContain('"base64"');
	});
});

describe('reviveBuffers', () => {
	const bytes = Buffer.from([0, 255, 128, 10]);

	const representations: Array<[string, SerializedBuffer]> = [
		['base64', { type: 'Buffer', base64: bytes.toString('base64') }],
		['byte array', bytes.toJSON() as SerializedBuffer],
	];

	it('revives a top-level serialized buffer', () => {
		expect(reviveBuffers({ type: 'Buffer', base64: bytes.toString('base64') })).toEqual(bytes);
	});

	test.each(representations)(
		'revives a %s buffer nested in objects and arrays',
		(_, serialized) => {
			const result = reviveBuffers({
				statusCode: 200,
				headers: {},
				body: serialized,
				list: [serialized],
			}) as { statusCode: number; headers: object; body: Buffer; list: Buffer[] };

			expect(Buffer.isBuffer(result.body)).toBe(true);
			expect(result.body).toEqual(bytes);
			expect(Buffer.isBuffer(result.list[0])).toBe(true);
			expect(result.list[0]).toEqual(bytes);
			expect(result.statusCode).toBe(200);
		},
	);

	it('does not mutate the input', () => {
		const serialized = { type: 'Buffer', base64: bytes.toString('base64') };
		const input = { body: serialized };

		reviveBuffers(input);

		expect(input.body).toEqual(serialized);
	});

	it('leaves objects of other shapes untouched', () => {
		const input = {
			a: { type: 'Buffer' },
			b: { type: 'NotBuffer', data: [1] },
			c: { type: 'Buffer', base64: 'QUJD', extra: true },
			d: { type: 'Buffer', data: 'notAnArray' },
		};

		expect(reviveBuffers(input)).toEqual(input);
	});

	it('leaves serialized buffers nested deeper than the limit untouched', () => {
		const serialized = { type: 'Buffer', base64: bytes.toString('base64') };
		const nest = (depth: number, value: unknown) => {
			let result = value;
			for (let i = 0; i < depth; i++) result = { child: result };
			return result;
		};

		const withinLimit = reviveBuffers(nest(MAX_BUFFER_NESTING_DEPTH - 1, serialized));
		const beyondLimit = reviveBuffers(nest(MAX_BUFFER_NESTING_DEPTH + 1, serialized));

		expect(JSON.stringify(withinLimit)).not.toContain('"base64"');
		expect(JSON.stringify(beyondLimit)).toContain('"base64"');
	});

	it('round-trips nested buffers through JSON', () => {
		const input = { a: { b: [bytes, { c: bytes }] } };

		const roundTripped = reviveBuffers(deepCopy(serializeBuffers(input) as object));

		expect(roundTripped).toEqual(input);
	});
});

describe('shared subtrees', () => {
	it('walks a shared subtree once instead of once per path', () => {
		// 20 levels, each with two references to the same child: without memoisation the walk
		// is 2^20 visits and never finishes.
		let node: unknown = { payload: Buffer.from('leaf') };
		for (let level = 0; level < 20; level++) {
			node = { left: node, right: node };
		}

		const started = Date.now();

		const serialized = serializeBuffers(node) as { left: unknown; right: unknown };

		expect(Date.now() - started).toBeLessThan(2000);
		expect(serialized.left).toBe(serialized.right);

		let cursor = serialized as any;
		for (let level = 0; level < 20; level++) cursor = cursor.left;

		expect(isSerializedBuffer(cursor.payload)).toBe(true);

		const revived = reviveBuffers(serialized) as any;
		let revivedCursor = revived;
		for (let level = 0; level < 20; level++) revivedCursor = revivedCursor.left;

		expect(Buffer.isBuffer(revivedCursor.payload)).toBe(true);
		expect(revivedCursor.payload.toString()).toBe('leaf');
	});
});

describe('user data that resembles a serialized buffer', () => {
	it('keeps a record with an extra field', () => {
		const record = { type: 'Buffer', data: [65], label: 'sample' };
		const wire = JSON.parse(JSON.stringify(serializeBuffers([{ record }])));

		expect(isSerializedBuffer(record)).toBe(false);
		expect(reviveBuffers(wire)).toEqual([{ record }]);
	});

	it('keeps the original object when toJSON yields no buffer', () => {
		const payload = {
			toJSON() {
				return { id: 7 };
			},
		};

		expect(serializeBuffers(payload)).toBe(payload);
		expect(JSON.stringify(serializeBuffers(payload))).toBe('{"id":7}');
	});

	it('does not apply toJSON to the value it returns', () => {
		const first: unknown[] & { toJSON?: () => unknown } = [];
		const second: unknown[] & { toJSON?: () => unknown } = [];
		first.toJSON = () => second;
		second.toJSON = () => first;

		expect(JSON.stringify([first])).toBe('[[]]');
		expect(JSON.stringify(serializeBuffers([first]))).toBe(JSON.stringify([first]));
	});

	it('applies toJSON on arrays before reading their items', () => {
		const payload: number[] & { toJSON?: () => unknown } = [1, 2];
		payload.toJSON = () => ({ replaced: true });
		Object.defineProperty(payload, 0, {
			get() {
				throw new Error('array item was read');
			},
			enumerable: true,
		});

		expect(JSON.stringify([payload])).toBe('[{"replaced":true}]');
		expect(JSON.stringify(serializeBuffers([payload]))).toBe('[{"replaced":true}]');
	});

	it('respects toJSON without reading the properties it excludes', () => {
		const payload = {
			toJSON() {
				return { id: 7 };
			},
			get optional() {
				throw new Error('optional was read');
			},
		};

		expect(JSON.stringify(serializeBuffers([payload]))).toBe('[{"id":7}]');
	});
});
