/**
 * The analysis of `check-feature-boundaries.mjs`. Its only input is the module list that
 * dependency-cruiser makes of `src`, so a test can call each function with a small graph.
 *
 * @typedef {{ resolved: string, dynamic: boolean, dependencyTypes: string[] }} Dependency
 * @typedef {{ source: string, dependencies: Dependency[] }} CruisedModule
 * @typedef {{ cycles: string[], crossFeatureImports: Record<string, number> }} Baseline
 */

const FEATURES_DIR = 'src/features/';

/**
 * A folder of `src/features` that groups features. Each folder in it is one feature. Every other
 * folder of `src/features` is one feature.
 *
 * Add a new group here. Without its entry, the check reads the group as one feature and does not
 * count the imports between the features in it. `feature-boundaries.test.mjs` compares this list
 * with the folders on disk.
 */
export const FEATURE_AREAS = [
	'ai',
	'collaboration',
	'core',
	'execution',
	'integrations',
	'ndv',
	'settings',
	'shared',
	'workflows',
];

/**
 * The feature that owns a file: `agents`, or `ai/chatHub` in a group. A file outside
 * `src/features` has no feature. The shell (`src/app`) is such a file.
 *
 * @param {string} file
 * @returns {string | undefined}
 */
export const featureOf = (file, areas = FEATURE_AREAS) => {
	if (!file.startsWith(FEATURES_DIR)) return undefined;

	const [first, second, ...rest] = file.slice(FEATURES_DIR.length).split('/');
	if (second === undefined) return undefined;
	if (!areas.includes(first)) return first;

	// A file directly in a group belongs to the group.
	return rest.length === 0 ? first : `${first}/${second}`;
};

/** Each feature can import shared code: `shared/tags`, `ai/shared`, `ndv/shared`. */
export const isShared = (feature) => feature.split('/').includes('shared');

const edgeKey = (from, to) => `${from} -> ${to}`;

const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The imports from one feature to a different feature, grouped by `from -> to`. An import of
 * shared code is not in the result. A type import is: it also stops the move of a feature to a
 * package.
 *
 * @param {CruisedModule[]} modules
 * @returns {Map<string, string[]>} `from -> to` of two features, to the `file -> file` imports
 */
export const crossFeatureImports = (modules) => {
	/** @type {Map<string, Set<string>>} */
	const pairs = new Map();

	for (const { source, dependencies } of modules) {
		const from = featureOf(source);
		if (!from) continue;

		for (const { resolved } of dependencies) {
			const to = featureOf(resolved);
			if (!to || to === from || isShared(to)) continue;

			const pair = edgeKey(from, to);
			if (!pairs.has(pair)) pairs.set(pair, new Set());
			pairs.get(pair).add(edgeKey(source, resolved));
		}
	}

	return new Map([...pairs].sort(byKey).map(([pair, imports]) => [pair, [...imports].sort()]));
};

/**
 * The imports that run when the browser loads a file. A type import is erased, and a dynamic
 * `import()` runs later, so neither can make a cycle at load time.
 *
 * @param {CruisedModule[]} modules
 * @returns {Map<string, string[]>} file, to the files that it imports
 */
export const runtimeGraph = (modules) =>
	new Map(
		modules.map(({ source, dependencies }) => [
			source,
			[
				...new Set(
					dependencies
						.filter(
							({ dynamic, dependencyTypes }) => !dynamic && !dependencyTypes.includes('type-only'),
						)
						.map(({ resolved }) => resolved)
						.filter((resolved) => resolved !== source),
				),
			],
		]),
	);

/**
 * Tarjan's algorithm, with a stack of its own. A recursive form overflows the call stack on a
 * long chain of imports.
 *
 * @param {Map<string, string[]>} graph
 * @returns {Map<string, number>} file, to the id of its strongly connected component
 */
const components = (graph) => {
	const index = new Map();
	const low = new Map();
	const onStack = new Set();
	const stack = [];
	const component = new Map();
	let nextIndex = 0;
	let nextComponent = 0;

	const visit = (file) => {
		index.set(file, nextIndex);
		low.set(file, nextIndex);
		nextIndex++;
		stack.push(file);
		onStack.add(file);
	};

	for (const root of graph.keys()) {
		if (index.has(root)) continue;

		visit(root);
		const work = [{ file: root, next: 0 }];

		while (work.length > 0) {
			const frame = work[work.length - 1];
			const targets = graph.get(frame.file) ?? [];

			if (frame.next < targets.length) {
				const target = targets[frame.next++];
				// A file that the graph leaves out, such as a test helper, has no imports here.
				if (!graph.has(target)) continue;

				if (!index.has(target)) {
					visit(target);
					work.push({ file: target, next: 0 });
				} else if (onStack.has(target)) {
					low.set(frame.file, Math.min(low.get(frame.file), index.get(target)));
				}
				continue;
			}

			work.pop();
			const parent = work[work.length - 1];
			if (parent) low.set(parent.file, Math.min(low.get(parent.file), low.get(frame.file)));

			if (low.get(frame.file) === index.get(frame.file)) {
				let member;
				do {
					member = stack.pop();
					onStack.delete(member);
					component.set(member, nextComponent);
				} while (member !== frame.file);
				nextComponent++;
			}
		}
	}

	return component;
};

/**
 * The imports that are part of an import cycle. An import `a -> b` is part of a cycle when `b`
 * also reaches `a`, and that is when the two files are in one strongly connected component.
 *
 * @param {Map<string, string[]>} graph
 * @returns {string[]} sorted `file -> file` imports
 */
export const cycleEdges = (graph) => {
	const component = components(graph);
	const edges = [];

	for (const [file, targets] of graph) {
		for (const target of targets) {
			if (component.has(target) && component.get(target) === component.get(file)) {
				edges.push(edgeKey(file, target));
			}
		}
	}

	return edges.sort();
};

/**
 * The shortest cycle through the import `from -> to`: the shortest path from `to` back to `from`.
 *
 * @param {Map<string, string[]>} graph
 * @returns {string[] | undefined} `[from, to, …, from]`, or `undefined` when no path goes back
 */
export const findCycle = (graph, from, to) => {
	const cameFrom = new Map([[to, undefined]]);
	const queue = [to];

	for (let at = 0; at < queue.length; at++) {
		const file = queue[at];

		if (file === from) {
			const path = [];
			for (let step = file; step !== undefined; step = cameFrom.get(step)) path.unshift(step);
			return [from, ...path];
		}

		for (const target of graph.get(file) ?? []) {
			if (cameFrom.has(target)) continue;
			cameFrom.set(target, file);
			queue.push(target);
		}
	}

	return undefined;
};

/**
 * @param {CruisedModule[]} modules
 * @returns {Baseline}
 */
export const measure = (modules) => ({
	cycles: cycleEdges(runtimeGraph(modules)),
	crossFeatureImports: Object.fromEntries(
		[...crossFeatureImports(modules)].map(([pair, imports]) => [pair, imports.length]),
	),
});

/**
 * What the current graph has above the baseline, and what it has below it. Only `newCycles` and
 * `grown` fail the check.
 *
 * @param {Baseline} baseline
 * @param {Baseline} current
 */
export const compare = (baseline, current) => {
	const allowedCycles = new Set(baseline.cycles);
	const currentCycles = new Set(current.cycles);
	const allowed = (pair) => baseline.crossFeatureImports[pair] ?? 0;
	const counted = (pair) => current.crossFeatureImports[pair] ?? 0;

	return {
		newCycles: current.cycles.filter((edge) => !allowedCycles.has(edge)),
		fixedCycles: baseline.cycles.filter((edge) => !currentCycles.has(edge)),
		grown: Object.keys(current.crossFeatureImports)
			.filter((pair) => counted(pair) > allowed(pair))
			.map((pair) => ({ pair, count: counted(pair), allowed: allowed(pair) })),
		shrunk: Object.keys(baseline.crossFeatureImports)
			.filter((pair) => counted(pair) < allowed(pair))
			.map((pair) => ({ pair, count: counted(pair), allowed: allowed(pair) })),
	};
};

/**
 * The baseline with each entry that the current graph has made smaller. No entry gets larger and
 * no entry is added, so the result never allows more than `baseline` does.
 *
 * @param {Baseline} baseline
 * @param {Baseline} current
 * @returns {Baseline}
 */
export const lower = (baseline, current) => {
	const currentCycles = new Set(current.cycles);

	return {
		cycles: baseline.cycles.filter((edge) => currentCycles.has(edge)),
		crossFeatureImports: Object.fromEntries(
			Object.entries(baseline.crossFeatureImports)
				.map(([pair, count]) => [pair, Math.min(count, current.crossFeatureImports[pair] ?? 0)])
				.filter(([, count]) => count > 0),
		),
	};
};

/** One line for each entry, in a fixed order, so a change of one import is a diff of one line. */
export const serialize = ({ cycles, crossFeatureImports: pairs }) =>
	JSON.stringify(
		{
			cycles: [...cycles].sort(),
			crossFeatureImports: Object.fromEntries(Object.entries(pairs).sort(byKey)),
		},
		null,
		'\t',
	) + '\n';
