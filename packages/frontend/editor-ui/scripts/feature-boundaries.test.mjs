import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
	compare,
	crossFeatureImports,
	cycleEdges,
	FEATURE_AREAS,
	featureOf,
	findCycle,
	isShared,
	lower,
	measure,
	runtimeGraph,
	serialize,
} from './feature-boundaries.mjs';

/** A module as dependency-cruiser reports it. `imports` holds `file`, or `[file, kind]`. */
const cruised = (source, imports = []) => ({
	source,
	dependencies: imports.map((entry) => {
		const [resolved, kind] = Array.isArray(entry) ? entry : [entry, 'value'];

		return {
			resolved,
			dynamic: kind === 'dynamic',
			dependencyTypes: kind === 'type' ? ['local', 'type-only'] : ['local', 'import'],
		};
	}),
});

describe('featureOf', () => {
	it.each([
		['src/features/agents/views/AgentsView.vue', 'agents'],
		['src/features/agents/constants.ts', 'agents'],
		['src/features/ai/chatHub/chat.store.ts', 'ai/chatHub'],
		['src/features/ai/chatHub/components/Chat.vue', 'ai/chatHub'],
		['src/features/shared/tags/tags.store.ts', 'shared/tags'],
		['src/features/ai/constants.ts', 'ai'],
	])('gives %s the feature %s', (file, feature) => {
		expect(featureOf(file)).toBe(feature);
	});

	it.each(['src/app/stores/ui.store.ts', 'src/main.ts', 'src/features/index.ts'])(
		'gives %s no feature',
		(file) => {
			expect(featureOf(file)).toBeUndefined();
		},
	);

	// A group that is not in the list is read as one feature. The check then does not count the
	// imports between the features in it, and it does not fail.
	it('lists each folder of src/features that holds only folders', () => {
		// vitest sets the cwd to the package root. Under jsdom, `import.meta.url` is not a file URL.
		const featuresDir = join(process.cwd(), 'src', 'features');
		const groups = readdirSync(featuresDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.filter(({ name }) =>
				readdirSync(join(featuresDir, name), { withFileTypes: true }).every((entry) =>
					entry.isDirectory(),
				),
			)
			.map(({ name }) => name);

		expect([...FEATURE_AREAS].sort()).toEqual(groups.sort());
	});
});

describe('isShared', () => {
	it.each(['shared/tags', 'ai/shared', 'ndv/shared'])('reads %s as shared code', (feature) => {
		expect(isShared(feature)).toBe(true);
	});

	it.each(['agents', 'ai/chatHub', 'settings/sharedSettings'])(
		'reads %s as a feature',
		(feature) => {
			expect(isShared(feature)).toBe(false);
		},
	);
});

describe('crossFeatureImports', () => {
	it('groups the imports between two features', () => {
		const imports = crossFeatureImports([
			cruised('src/features/agents/a.ts', [
				'src/features/credentials/c.ts',
				['src/features/credentials/types.ts', 'type'],
				['src/features/ai/chatHub/Chat.vue', 'dynamic'],
			]),
			cruised('src/features/agents/b.vue', ['src/features/credentials/c.ts']),
		]);

		expect(Object.fromEntries(imports)).toEqual({
			'agents -> ai/chatHub': ['src/features/agents/a.ts -> src/features/ai/chatHub/Chat.vue'],
			'agents -> credentials': [
				'src/features/agents/a.ts -> src/features/credentials/c.ts',
				'src/features/agents/a.ts -> src/features/credentials/types.ts',
				'src/features/agents/b.vue -> src/features/credentials/c.ts',
			],
		});
	});

	it('leaves out the imports that a feature can have', () => {
		const imports = crossFeatureImports([
			cruised('src/features/agents/a.ts', [
				'src/features/agents/views/b.ts',
				'src/features/shared/tags/tags.store.ts',
				'src/features/ai/shared/utils.ts',
				'src/app/stores/ui.store.ts',
			]),
			cruised('src/features/ai/chatHub/a.ts', ['src/features/ai/chatHub/b.ts']),
			// The shell connects the features.
			cruised('src/app/router.ts', ['src/features/agents/a.ts']),
		]);

		expect([...imports]).toEqual([]);
	});

	it('counts an import from shared code to a feature', () => {
		const imports = crossFeatureImports([
			cruised('src/features/shared/tags/a.ts', ['src/features/agents/a.ts']),
		]);

		expect([...imports.keys()]).toEqual(['shared/tags -> agents']);
	});

	it('counts two imports of one file by one file as one', () => {
		const imports = crossFeatureImports([
			cruised('src/features/agents/a.ts', [
				'src/features/credentials/c.ts',
				['src/features/credentials/c.ts', 'type'],
			]),
		]);

		expect(imports.get('agents -> credentials')).toHaveLength(1);
	});
});

describe('cycleEdges', () => {
	const edgesOf = (modules) => cycleEdges(runtimeGraph(modules));

	it('gives each import of a cycle', () => {
		expect(
			edgesOf([
				cruised('src/a.ts', ['src/b.ts', 'src/d.ts']),
				cruised('src/b.ts', ['src/c.ts']),
				cruised('src/c.ts', ['src/a.ts']),
				cruised('src/d.ts'),
			]),
		).toEqual(['src/a.ts -> src/b.ts', 'src/b.ts -> src/c.ts', 'src/c.ts -> src/a.ts']);
	});

	it('gives the imports of two cycles that share no file', () => {
		expect(
			edgesOf([
				cruised('src/a.ts', ['src/b.ts', 'src/c.ts']),
				cruised('src/b.ts', ['src/a.ts']),
				cruised('src/c.ts', ['src/d.ts']),
				cruised('src/d.ts', ['src/c.ts']),
			]),
		).toEqual([
			'src/a.ts -> src/b.ts',
			'src/b.ts -> src/a.ts',
			'src/c.ts -> src/d.ts',
			'src/d.ts -> src/c.ts',
		]);
	});

	it.each(['type', 'dynamic'])('reads no cycle through a %s import', (kind) => {
		expect(
			edgesOf([cruised('src/a.ts', ['src/b.ts']), cruised('src/b.ts', [['src/a.ts', kind]])]),
		).toEqual([]);
	});

	it('reads no cycle in a file that imports itself or a file outside the graph', () => {
		expect(
			edgesOf([cruised('src/a.ts', ['src/a.ts', 'src/__tests__/helper.ts', 'src/b.ts'])]),
		).toEqual([]);
	});

	it('reads a chain of imports that is longer than the call stack', () => {
		const length = 20_000;
		const chain = Array.from({ length }, (_, i) =>
			cruised(`src/${i}.ts`, [`src/${(i + 1) % length}.ts`]),
		);

		expect(edgesOf(chain)).toHaveLength(length);
	});
});

describe('findCycle', () => {
	const graph = runtimeGraph([
		cruised('src/a.ts', ['src/b.ts']),
		cruised('src/b.ts', ['src/c.ts', 'src/d.ts']),
		cruised('src/c.ts', ['src/d.ts']),
		cruised('src/d.ts', ['src/a.ts']),
		cruised('src/e.ts', ['src/a.ts']),
	]);

	it('gives the shortest cycle through an import', () => {
		expect(findCycle(graph, 'src/a.ts', 'src/b.ts')).toEqual([
			'src/a.ts',
			'src/b.ts',
			'src/d.ts',
			'src/a.ts',
		]);
	});

	it('gives nothing for an import that is part of no cycle', () => {
		expect(findCycle(graph, 'src/e.ts', 'src/a.ts')).toBeUndefined();
	});
});

describe('the baseline', () => {
	const baseline = {
		cycles: ['src/a.ts -> src/b.ts', 'src/b.ts -> src/a.ts'],
		crossFeatureImports: { 'agents -> credentials': 3, 'ai/chatHub -> agents': 1 },
	};

	it('measures the cycles and the number of imports for each feature pair', () => {
		expect(
			measure([
				cruised('src/features/agents/a.ts', [
					'src/features/agents/b.ts',
					'src/features/credentials/c.ts',
				]),
				cruised('src/features/agents/b.ts', [
					'src/features/agents/a.ts',
					'src/features/credentials/c.ts',
				]),
				cruised('src/features/credentials/c.ts'),
			]),
		).toEqual({
			cycles: [
				'src/features/agents/a.ts -> src/features/agents/b.ts',
				'src/features/agents/b.ts -> src/features/agents/a.ts',
			],
			crossFeatureImports: { 'agents -> credentials': 2 },
		});
	});

	it('finds nothing above or below an equal graph', () => {
		expect(compare(baseline, baseline)).toEqual({
			newCycles: [],
			fixedCycles: [],
			grown: [],
			shrunk: [],
		});
	});

	it('finds what is above the baseline', () => {
		const { newCycles, grown } = compare(baseline, {
			cycles: [...baseline.cycles, 'src/c.ts -> src/d.ts'],
			crossFeatureImports: {
				'agents -> credentials': 4,
				'ai/chatHub -> agents': 1,
				'credentials -> agents': 1,
			},
		});

		expect(newCycles).toEqual(['src/c.ts -> src/d.ts']);
		expect(grown).toEqual([
			{ pair: 'agents -> credentials', count: 4, allowed: 3 },
			{ pair: 'credentials -> agents', count: 1, allowed: 0 },
		]);
	});

	it('finds what is below the baseline', () => {
		const { newCycles, fixedCycles, grown, shrunk } = compare(baseline, {
			cycles: [],
			crossFeatureImports: { 'agents -> credentials': 2 },
		});

		expect({ newCycles, grown }).toEqual({ newCycles: [], grown: [] });
		expect(fixedCycles).toEqual(baseline.cycles);
		expect(shrunk).toEqual([
			{ pair: 'agents -> credentials', count: 2, allowed: 3 },
			{ pair: 'ai/chatHub -> agents', count: 0, allowed: 1 },
		]);
	});

	it('lowers an entry and never raises or adds one', () => {
		expect(
			lower(baseline, {
				cycles: ['src/a.ts -> src/b.ts', 'src/c.ts -> src/d.ts'],
				crossFeatureImports: {
					'agents -> credentials': 5,
					'credentials -> agents': 2,
				},
			}),
		).toEqual({
			cycles: ['src/a.ts -> src/b.ts'],
			crossFeatureImports: { 'agents -> credentials': 3 },
		});
	});

	it('writes one entry on each line, in a fixed order', () => {
		expect(
			serialize({
				cycles: ['src/b.ts -> src/a.ts', 'src/a.ts -> src/b.ts'],
				crossFeatureImports: { 'b -> a': 1, 'a -> b': 2 },
			}),
		).toBe(
			[
				'{',
				'\t"cycles": [',
				'\t\t"src/a.ts -> src/b.ts",',
				'\t\t"src/b.ts -> src/a.ts"',
				'\t],',
				'\t"crossFeatureImports": {',
				'\t\t"a -> b": 2,',
				'\t\t"b -> a": 1',
				'\t}',
				'}',
				'',
			].join('\n'),
		);
	});
});
