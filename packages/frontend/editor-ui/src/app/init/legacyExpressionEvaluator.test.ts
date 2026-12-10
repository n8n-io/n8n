import path from 'node:path';
import { build } from 'vite';
import { Expression, ExpressionEngineError } from 'n8n-workflow';

import { loadLegacyExpressionEvaluator } from '@/app/init/legacyExpressionEvaluator';

const editorUiDir = process.cwd();
const packagesDir = path.resolve(editorUiDir, '..', '..');
const tournamentSrcDir = path.resolve(packagesDir, '@n8n', 'tournament', 'src');

describe('loadLegacyExpressionEvaluator', () => {
	afterEach(async () => {
		await loadLegacyExpressionEvaluator();
	});

	it('dynamically registers the legacy evaluator so legacy expressions evaluate', async () => {
		Expression.registerLegacyEvaluator(undefined);
		expect(Expression.hasLegacyEvaluator()).toBe(false);

		let thrown: unknown;
		try {
			new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 2 }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ExpressionEngineError);
		expect(thrown).toMatchObject({ reason: 'not_started' });

		await loadLegacyExpressionEvaluator();

		expect(Expression.hasLegacyEvaluator()).toBe(true);
		expect(
			new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 2 }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never),
		).toBe(3);
	});

	it('code-splits FunctionEvaluator into a separate dynamic chunk away from expressionEngine', async () => {
		const result = await build({
			configFile: false,
			logLevel: 'silent',
			resolve: {
				alias: [
					{ find: '@n8n/tournament', replacement: tournamentSrcDir },
					{
						find: '@n8n/expression-runtime/runtime-bundle.iife.js?raw',
						replacement: path.resolve(
							packagesDir,
							'@n8n',
							'expression-runtime',
							'dist',
							'bundle',
							'runtime.iife.js',
						),
					},
				],
			},
			build: {
				write: false,
				rolldownOptions: {
					input: path.resolve(editorUiDir, 'src/app/init/expressionEngine.ts'),
					preserveEntrySignatures: 'strict',
					external: (id) =>
						!id.startsWith('.') &&
						!path.isAbsolute(id) &&
						id !== 'n8n-workflow' &&
						id !== '@n8n/tournament' &&
						!id.startsWith('@n8n/tournament/'),
				},
			},
		});

		const outputs = Array.isArray(result) ? result : [result];
		const chunks = outputs.flatMap((item) =>
			'output' in item ? item.output.filter((chunk) => chunk.type === 'chunk') : [],
		);
		const entryChunk = chunks.find((chunk) => chunk.isEntry);
		const functionEvaluatorFile = path.join(tournamentSrcDir, 'FunctionEvaluator.ts');
		const functionEvaluatorChunks = chunks.filter((chunk) =>
			chunk.moduleIds.some((id) => path.resolve(id) === functionEvaluatorFile),
		);

		expect(entryChunk).toBeDefined();
		expect(entryChunk?.moduleIds.map((id) => path.resolve(id))).not.toContain(
			functionEvaluatorFile,
		);
		expect(functionEvaluatorChunks.length).toBeGreaterThan(0);
		expect(functionEvaluatorChunks.every((chunk) => chunk.isDynamicEntry && !chunk.isEntry)).toBe(
			true,
		);
	});
});
