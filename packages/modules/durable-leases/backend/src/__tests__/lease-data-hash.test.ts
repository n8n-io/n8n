import { leaseDataHash } from '../lease-data-hash';

describe('leaseDataHash', () => {
	it('returns 64 hex characters', () => {
		expect(leaseDataHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
	});

	it('gives the same hash whatever the key order', () => {
		expect(leaseDataHash({ a: 1, b: 'x' })).toBe(leaseDataHash({ b: 'x', a: 1 }));
	});

	it('gives the same hash whatever the key order of nested objects', () => {
		expect(leaseDataHash({ outer: { a: 1, b: [{ c: 1, d: 2 }] } })).toBe(
			leaseDataHash({ outer: { b: [{ d: 2, c: 1 }], a: 1 } }),
		);
	});

	it('gives a different hash when the array order differs', () => {
		expect(leaseDataHash({ list: [1, 2] })).not.toBe(leaseDataHash({ list: [2, 1] }));
	});

	it('gives a different hash for different data', () => {
		expect(leaseDataHash({ a: 1 })).not.toBe(leaseDataHash({ a: 2 }));
		expect(leaseDataHash({ a: 1 })).not.toBe(leaseDataHash({ b: 1 }));
	});
});
