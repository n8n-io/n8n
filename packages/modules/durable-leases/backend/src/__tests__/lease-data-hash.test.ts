import { hashLeaseData } from '../lease-data-hash';

describe('hashLeaseData', () => {
	it('returns 64 hex characters', () => {
		expect(hashLeaseData({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
	});

	it('gives the same hash whatever the key order', () => {
		expect(hashLeaseData({ a: 1, b: 'x' })).toBe(hashLeaseData({ b: 'x', a: 1 }));
	});

	it('gives the same hash whatever the key order of nested objects', () => {
		expect(hashLeaseData({ outer: { a: 1, b: [{ c: 1, d: 2 }] } })).toBe(
			hashLeaseData({ outer: { b: [{ d: 2, c: 1 }], a: 1 } }),
		);
	});

	it('gives a different hash when the array order differs', () => {
		expect(hashLeaseData({ list: [1, 2] })).not.toBe(hashLeaseData({ list: [2, 1] }));
	});

	it('gives a different hash for different data', () => {
		expect(hashLeaseData({ a: 1 })).not.toBe(hashLeaseData({ a: 2 }));
		expect(hashLeaseData({ a: 1 })).not.toBe(hashLeaseData({ b: 1 }));
	});

	it('gives a different hash for data that differs only in a date', () => {
		expect(hashLeaseData({ at: new Date('2026-01-01T00:00:00.000Z') })).not.toBe(
			hashLeaseData({ at: new Date('2026-01-02T00:00:00.000Z') }),
		);
	});

	it('gives a different hash for data with an own __proto__ key', () => {
		const withProtoKey: Record<string, unknown> = JSON.parse('{"__proto__":{"x":1}}');

		expect(hashLeaseData(withProtoKey)).not.toBe(hashLeaseData({}));
	});

	it('hashes a date like its ISO string', () => {
		expect(hashLeaseData({ at: new Date('2026-01-01T00:00:00.000Z') })).toBe(
			hashLeaseData({ at: '2026-01-01T00:00:00.000Z' }),
		);
	});
});
