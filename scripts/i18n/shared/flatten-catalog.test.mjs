import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { flattenCatalog } from './flatten-catalog.mjs';

describe('flattenCatalog', () => {
	it('turns nested objects into dotted keys and keeps the order', () => {
		const catalog = {
			'a.key': 'A',
			_reusableBaseText: { cancel: 'Cancel', roles: { admin: 'Admin' } },
			'b.key': 'B',
		};

		assert.deepEqual(Object.entries(flattenCatalog(catalog)), [
			['a.key', 'A'],
			['_reusableBaseText.cancel', 'Cancel'],
			['_reusableBaseText.roles.admin', 'Admin'],
			['b.key', 'B'],
		]);
	});

	it('does not change a flat catalog', () => {
		const catalog = { 'a.key': 'A', '_reusableBaseText.cancel': 'Cancel' };

		assert.deepEqual(Object.entries(flattenCatalog(catalog)), Object.entries(catalog));
	});

	for (const [kind, value] of [
		['a number', 1],
		['an array', ['A']],
		['null', null],
	]) {
		it(`throws with the key when a value is ${kind}`, () => {
			assert.throws(() => flattenCatalog({ group: { 'a.key': value } }), {
				message: 'the value of "group.a.key" must be a text or an object',
			});
		});
	}
});
