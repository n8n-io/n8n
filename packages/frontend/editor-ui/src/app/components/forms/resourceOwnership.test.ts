import {
	parseResourceOwnership,
	scopeFromFilters,
	scopeToFilters,
	type ResourceScope,
} from './resourceOwnership';

describe('resourceOwnership', () => {
	describe('parseResourceOwnership', () => {
		it('keeps a known ownership value', () => {
			expect(parseResourceOwnership('mine')).toBe('mine');
			expect(parseResourceOwnership('sharedWithMe')).toBe('sharedWithMe');
		});

		it('reads the old sharedWithMe=true link', () => {
			expect(parseResourceOwnership(undefined, 'true')).toBe('sharedWithMe');
		});

		it('falls back to All for other values', () => {
			expect(parseResourceOwnership('other')).toBe('');
		});
	});

	describe('scope', () => {
		it.each<[ResourceScope, { ownership: string; homeProject: string }]>([
			['all', { ownership: '', homeProject: '' }],
			['personal', { ownership: 'mine', homeProject: '' }],
			['sharedWithMe', { ownership: 'sharedWithMe', homeProject: '' }],
			['project:abc', { ownership: '', homeProject: 'abc' }],
		])('turns %s into filters and back', (scope, expected) => {
			const result = scopeToFilters(scope);
			expect(result).toEqual(expected);
			expect(scopeFromFilters(result.ownership, result.homeProject)).toBe(scope);
		});

		it('gives ownership priority over a project filter', () => {
			expect(scopeFromFilters('mine', 'abc')).toBe('personal');
		});
	});
});
