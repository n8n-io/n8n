import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectCases } from './per-test-replay.mjs';

const a = { id: 'a', status: 'passed', duration: 100, attempts: 1 };
const b = { ...a, id: 'b', duration: 300 };
const hits = new Map([
	['x#1', new Set(['a'])],
	['x#2', new Set(['b'])],
]);

test('selects only the case that hit the changed function', () => {
	assert.deepEqual(selectCases([a, b], ['x#2'], hits), [b]);
	assert.deepEqual(selectCases([a, b], ['x#1', 'x#2'], hits), [a, b]);
});

test('does not credit missing coverage or a dependent or incomplete suite as savings', () => {
	for (const flag of [
		{ grouped: true },
		{ status: 'failed' },
		{ status: 'skipped' },
		{ attempts: 2 },
		{ missing: true },
	]) {
		const cases = [{ ...a, ...flag }, b];
		assert.deepEqual(selectCases(cases, ['x#2'], hits), cases);
	}
	for (const keys of [[], ['x#1', 'absent'], ['x#3']]) {
		assert.deepEqual(selectCases([a, b], keys, hits), [a, b]);
	}
});
