import path from 'node:path';
import { build } from 'vite';
import { Tournament } from '@n8n/tournament';

import { ExpressionEngineError, ExpressionError } from '../src/errors';
import { Expression } from '../src/expression';
import { evaluateExpression } from '../src/expression-evaluator-proxy';

const srcDir = path.resolve(__dirname, '..', 'src');
const tournamentSrcDir = path.resolve(__dirname, '..', '..', '@n8n', 'tournament', 'src');

async function getModuleGraph(entryFile: string): Promise<Set<string>> {
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		resolve: {
			alias: [{ find: '@n8n/tournament', replacement: tournamentSrcDir }],
		},
		build: {
			write: false,
			lib: {
				entry: entryFile,
				formats: ['es'],
			},
			rolldownOptions: {
				external: (id) =>
					!id.startsWith('.') &&
					!path.isAbsolute(id) &&
					id !== '@n8n/tournament' &&
					!id.startsWith('@n8n/tournament/'),
			},
		},
	});

	const outputs = Array.isArray(result) ? result : [result];
	const moduleIds = new Set<string>();

	for (const item of outputs) {
		if (!('output' in item)) continue;
		for (const chunk of item.output) {
			if (chunk.type !== 'chunk') continue;
			for (const moduleId of chunk.moduleIds) {
				moduleIds.add(path.resolve(moduleId));
			}
		}
	}

	return moduleIds;
}

describe.runIf(process.env.N8N_EXPRESSION_ENGINE === 'legacy')(
	'legacy expression evaluator',
	() => {
		afterEach(() => {
			Expression.registerLegacyEvaluator(Tournament);
		});

		it('does not include FunctionEvaluator in the static module graph of n8n-workflow', async () => {
			const graph = await getModuleGraph(path.join(srcDir, 'index.ts'));

			expect(graph.has(path.join(srcDir, 'expression-evaluator-proxy.ts'))).toBe(true);
			expect(graph.has(path.join(tournamentSrcDir, 'transform.ts'))).toBe(true);
			expect(graph.has(path.join(tournamentSrcDir, 'FunctionEvaluator.ts'))).toBe(false);
			expect(graph.has(path.join(tournamentSrcDir, 'index.ts'))).toBe(false);
		});

		it('throws a clear ExpressionEngineError when no legacy evaluator is registered', async () => {
			Expression.registerLegacyEvaluator(undefined);

			expect(Expression.hasLegacyEvaluator()).toBe(false);

			const expectUnregistered = (error: unknown) => {
				expect(error).toBeInstanceOf(ExpressionEngineError);
				expect(error).toMatchObject({
					reason: 'not_started',
					message: expect.stringContaining('registerLegacyEvaluator'),
				});
			};

			let proxyError: unknown;
			try {
				evaluateExpression('{{ 1 + 1 }}', {});
			} catch (error) {
				proxyError = error;
			}
			expectUnregistered(proxyError);

			let resolveWithoutWorkflowError: unknown;
			try {
				Expression.resolveWithoutWorkflow('{{ 1 + 1 }}', {});
			} catch (error) {
				resolveWithoutWorkflowError = error;
			}
			expectUnregistered(resolveWithoutWorkflowError);

			let resolveSimpleError: unknown;
			try {
				new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 1 }}', {
					$json: {},
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never);
			} catch (error) {
				resolveSimpleError = error;
			}
			expectUnregistered(resolveSimpleError);

			let standaloneError: unknown;
			try {
				await Expression.withStandaloneResolver(async (resolve) => await resolve('{{ 1 + 1 }}'));
			} catch (error) {
				standaloneError = error;
			}
			expectUnregistered(standaloneError);
		});

		it('evaluates legacy expressions with sandbox hooks and error forwarding once registered', async () => {
			Expression.registerLegacyEvaluator(undefined);
			Expression.registerLegacyEvaluator(Tournament);

			expect(Expression.hasLegacyEvaluator()).toBe(true);
			expect(
				new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 2 }}', {
					$json: {},
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never),
			).toBe(3);

			await expect(
				Expression.withStandaloneResolver(async (resolve) => await resolve('{{ 2 + 3 }}')),
			).resolves.toBe(5);

			// AST sandbox hooks must be wired onto the registered Tournament instance
			// and ExpressionError must be forwarded by the error handler.
			expect(() =>
				new Expression('UTC').resolveSimpleParameterValue('={{ $json.__proto__ }}', {
					$json: {},
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never),
			).toThrow(ExpressionError);
		});
	},
);
