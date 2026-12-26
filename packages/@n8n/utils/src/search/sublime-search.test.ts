import { reRankSearchResults } from './re-rank-search-results';
import topLevel from './snapshots/toplevel.snapshot.json';
import { sublimeSearch } from './sublime-search';

// Mirrors packages/frontend/editor-ui/data/node-popularity.json scaled by the factor
// applied in useViewStacks.ts. Only the nodes asserted below are included.
const popularity: Record<string, number> = {
	/* eslint-disable @typescript-eslint/naming-convention */
	'n8n-nodes-base.set': 0.959 * 100,
	'n8n-nodes-base.editImage': 0.617 * 100,
	'@n8n/n8n-nodes-langchain.agent': 0.975 * 100,
	/* eslint-enable @typescript-eslint/naming-convention */
};

describe('sublimeSearch', () => {
	describe('search finds specific matches first', () => {
		// Mirrors the production pipeline in useViewStacks.ts:
		//   sublimeSearch(query, items) → reRankSearchResults(results, { popularity })
		// Note that this only tests the order of the specified matches.
		// Further results may appear after the listed ones.
		const testCases: Array<[string, string[]]> = [
			['set', ['Edit Fields (Set)']],
			['edit', ['Edit Fields (Set)']],
			['agent', ['AI Agent', 'Magento 2']],
		];

		test.each(testCases)(
			'should return at least "$expectedOrder" for filter "$filter"',
			(filter, expectedOrder) => {
				const results = sublimeSearch(filter, topLevel);
				const reRanked = reRankSearchResults(results, { popularity });

				const resultNames = reRanked.map((result) => result.item.properties.displayName);
				expectedOrder.forEach((expectedName, index) => {
					expect(resultNames[index]).toBe(expectedName);
				});
			},
		);
	});

	// The Azure node is labelled 'Microsoft Foundry Chat Model' but was called 'Azure OpenAI Chat
	// Model' until ENT-470. Its codex alias is what keeps the old name working, so search for the
	// node rather than for the string to prove the rename costs no one their muscle memory.
	describe('the renamed Azure node stays findable', () => {
		const AZURE = '@n8n/n8n-nodes-langchain.lmChatAzureOpenAi';

		// The full former label matters most and is the easiest to miss: fuzzy search matches a
		// pattern into a target, so a query longer than the alias it should hit finds nothing.
		it.each([
			'Azure OpenAI Chat Model',
			'Azure OpenAI',
			'Azure AI Foundry',
			'Foundry',
			'Azure',
			'openai',
		])('should find it by %s', (term) => {
			const keys = sublimeSearch(term, topLevel).map((r) => r.item.key);

			expect(keys).toContain(AZURE);
		});
	});

	describe('accents', () => {
		const items = [{ name: 'PokéAPI' }, { name: 'Pokemon Go' }, { name: 'Postgres' }];
		const keys = [{ key: 'name', weight: 1 }];

		it.each(['poke', 'pokeapi', 'POKEAPI', 'pokéapi'])(
			'should find an accented name by %s',
			(term) => {
				const names = sublimeSearch(term, items, keys).map((r) => r.item.name);

				expect(names).toContain('PokéAPI');
				expect(names).not.toContain('Postgres');
			},
		);

		it('should find an unaccented name by an accented query', () => {
			const names = sublimeSearch('pokémon', items, keys).map((r) => r.item.name);

			expect(names).toEqual(['Pokemon Go']);
		});

		it('should fold letters without a separate accent mark, such as ł and ø', () => {
			const search = (query: string) =>
				sublimeSearch(query, [{ name: 'Łódź' }, { name: 'Søren' }, { name: 'Lima' }], keys).map(
					(r) => r.item.name,
				);

			expect(search('lodz')).toEqual(['Łódź']);
			expect(search('soren')).toEqual(['Søren']);
		});

		it('should fold such a letter when it also has an accent, such as ǿ', () => {
			const names = sublimeSearch('ore', [{ name: 'Ǿre' }, { name: 'Lima' }], keys).map(
				(r) => r.item.name,
			);

			expect(names).toEqual(['Ǿre']);
		});

		it('should find a name with a letter that lowercases to a letter and a mark, such as İ', () => {
			const names = sublimeSearch('istanbul', [{ name: 'İstanbul' }], keys).map((r) => r.item.name);

			expect(names).toEqual(['İstanbul']);
		});

		it('should find a name by a query typed with a separate combining accent', () => {
			const names = sublimeSearch('cafe\u0301', [{ name: 'Café Orders' }], keys).map(
				(r) => r.item.name,
			);

			expect(names).toEqual(['Café Orders']);
		});

		it('should score an accented name the same as its unaccented spelling', () => {
			const [accented] = sublimeSearch('cafe', [{ name: 'Café Orders' }], keys);
			const [plain] = sublimeSearch('cafe', [{ name: 'Cafe Orders' }], keys);

			expect(accented.score).toBe(plain.score);
		});
	});

	it('should keep only the highest-scoring results when a limit is provided', () => {
		const items = [{ name: 'x request archive' }, { name: 'request' }, { name: 'zz request' }];

		const results = sublimeSearch('request', items, [{ key: 'name', weight: 1 }], 1);

		expect(results).toHaveLength(1);
		expect(results[0].item.name).toBe('request');
	});

	it('should score string array values and ignore non-string array entries', () => {
		const items = [{ aliases: ['ordinary', 1, 'target alias'] }, { aliases: ['unrelated'] }];

		const results = sublimeSearch('target', items, [{ key: 'aliases', weight: 1 }]);

		expect(results).toHaveLength(1);
		expect(results[0].item).toBe(items[0]);
	});
});
