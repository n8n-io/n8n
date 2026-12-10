/**
 * dependency-cruiser makes the import graph of `src`. `scripts/check-feature-boundaries.mjs` reads
 * that graph and holds the rules, so this file has options only.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
	options: {
		// An import of a different package is not an edge of this graph.
		includeOnly: '^src/',
		// A test imports across features to build its fixtures. That import is not a dependency of
		// the feature.
		exclude: {
			path: ['\\.(test|spec)\\.ts$', '\\.stories\\.ts$', '\\.d\\.ts$', '(^|/)__tests__/'],
		},
		// Keep the imports that TypeScript erases. The check counts a type import between two
		// features, and leaves it out of the import cycles.
		tsPreCompilationDeps: true,
		tsConfig: { fileName: 'tsconfig.json' },
		enhancedResolveOptions: { extensions: ['.ts', '.vue', '.js', '.mjs', '.json'] },
	},
};
