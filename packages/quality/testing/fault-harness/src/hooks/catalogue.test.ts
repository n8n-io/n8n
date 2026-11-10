import { HOOKED_METHODS, olderThan } from './catalogue';
import { CHAOS_HOOKS } from '../chaos/run';

const refOf = (ref: { file: string; target: string; method: string }) =>
	`${ref.file} ${ref.target}.${ref.method}`;
const listed = new Set(HOOKED_METHODS.map(refOf));

describe('HOOKED_METHODS', () => {
	it('lists every method the chaos hooks use', () => {
		expect(CHAOS_HOOKS.map(refOf).filter((ref) => !listed.has(ref))).toEqual([]);
	});
});

describe('olderThan', () => {
	it('compares release tags by number, not as text', () => {
		expect(olderThan('2.9.0', '2.39.0')).toBe(true);
	});
});
