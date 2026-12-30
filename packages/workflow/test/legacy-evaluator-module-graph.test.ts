import path from 'node:path';
import { build } from 'vite';

const srcDir = path.resolve(__dirname, '..', 'src');
const tournamentSrcDir = path.resolve(__dirname, '..', '..', '@n8n', 'tournament', 'src');

const isTournament = (id: string) => id === '@n8n/tournament' || id.startsWith('@n8n/tournament/');

/** The source files that the entry file reaches, in this package and in `@n8n/tournament`. */
async function getModuleGraph(entryFile: string): Promise<Set<string>> {
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		resolve: { alias: [{ find: '@n8n/tournament', replacement: tournamentSrcDir }] },
		build: {
			write: false,
			lib: { entry: entryFile, formats: ['es'] },
			rolldownOptions: {
				external: (id) => !id.startsWith('.') && !path.isAbsolute(id) && !isTournament(id),
			},
		},
	});

	const outputs = Array.isArray(result) ? result : [result];
	return new Set(
		outputs
			.flatMap((item) => ('output' in item ? item.output : []))
			.flatMap((chunk) => (chunk.type === 'chunk' ? chunk.moduleIds : []))
			.map((moduleId) => path.resolve(moduleId)),
	);
}

describe('module graph of n8n-workflow', () => {
	test('does not contain the function evaluator of @n8n/tournament', async () => {
		const graph = await getModuleGraph(path.join(srcDir, 'index.ts'));

		// The graph follows the imports into @n8n/tournament.
		expect(graph.has(path.join(tournamentSrcDir, 'ast.ts'))).toBe(true);

		expect(graph.has(path.join(tournamentSrcDir, 'FunctionEvaluator.ts'))).toBe(false);
		expect(graph.has(path.join(tournamentSrcDir, 'index.ts'))).toBe(false);
	});
});
