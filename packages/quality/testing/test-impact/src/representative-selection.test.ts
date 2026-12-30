import { describe, expect, it } from 'vitest';

import { selectRepresentatives } from './representative-selection.js';
import type { DiscoveredSpec } from './types.js';

function spec(path: string): DiscoveredSpec {
	return { path, capabilities: [], services: [] };
}

describe('selectRepresentatives', () => {
	it('keeps a representative per function signature and all unmatched specs', () => {
		const specs = ['b', 'a', 'c', 'd', 'unmatched'].map(spec);
		const map = {
			'ui.vue': { 1: ['a', 'b', 'c', 'd'], 2: ['c', 'd'] },
			'api.ts': { 1: ['d'] },
		};
		const result = selectRepresentatives(specs, map, ['ui.vue', 'api.ts']);
		expect(result.map((s) => s.path)).toEqual(['a', 'c', 'd', 'unmatched']);
	});

	it('keeps a spec for a unique outside file and ignores common infrastructure', () => {
		const specs = ['a', 'b', 'c'].map(spec);
		const result = selectRepresentatives(
			specs,
			{
				'dropdown.vue': { 1: ['a', 'b', 'c'] },
				'editor.ts': { 1: ['a', 'b'] },
				'sharing.ts': { 1: ['c'] },
				'boot.ts': { 1: ['a', 'b', 'c'] },
				'router.ts': { 1: ['a', 'b', 'c'] },
				'auth.ts': { 1: ['a', 'b', 'c'] },
			},
			['dropdown.vue'],
		);
		expect(result.map((s) => s.path)).toEqual(['a', 'c']);
	});

	it('takes the widest spec first, then requires four second hits or one new file', () => {
		const specs = ['a', 'b', 'c', 'd', 'z'].map(spec);
		const result = selectRepresentatives(
			specs,
			{
				'changed.ts': { 1: ['a', 'b', 'c', 'd', 'z'] },
				'one.ts': { 1: ['a', 'b', 'c', 'z'], 2: ['a'] },
				'two.ts': { 1: ['a', 'b', 'c', 'z'] },
				'three.ts': { 1: ['a', 'b', 'c', 'z'] },
				'four.ts': { 1: ['b', 'c', 'z'] },
				'five.ts': { 1: ['z'] },
				'six.ts': { 1: ['d'] },
			},
			['changed.ts'],
		);
		expect(result.map((s) => s.path)).toEqual(['b', 'd', 'z']);
	});
});
