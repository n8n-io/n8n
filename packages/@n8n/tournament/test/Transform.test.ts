import path from 'node:path';
import { build } from 'vite';

import { Tournament } from '../src/index';
import {
	DATA_NODE_NAME,
	getExpressionCode,
	type ASTAfterHook,
	type ASTBeforeHook,
} from '../src/transform';

const srcDir = path.resolve(__dirname, '..', 'src');

async function getModuleGraph(entryFile: string): Promise<Set<string>> {
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		build: {
			write: false,
			lib: {
				entry: entryFile,
				formats: ['es'],
			},
			rolldownOptions: {
				external: (id) => !id.startsWith('.') && !path.isAbsolute(id),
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

describe('transform entry point', () => {
	test('module graph of src/transform.ts does not contain FunctionEvaluator.ts', async () => {
		const [transformGraph, indexGraph] = await Promise.all([
			getModuleGraph(path.join(srcDir, 'transform.ts')),
			getModuleGraph(path.join(srcDir, 'index.ts')),
		]);

		// Positive control: the default entry point pulls in FunctionEvaluator.ts
		expect(indexGraph.has(path.join(srcDir, 'FunctionEvaluator.ts'))).toBe(true);

		expect(transformGraph.has(path.join(srcDir, 'ExpressionBuilder.ts'))).toBe(true);
		expect(transformGraph.has(path.join(srcDir, 'FunctionEvaluator.ts'))).toBe(false);
		expect(transformGraph.has(path.join(srcDir, 'Evaluator.ts'))).toBe(false);
		expect(transformGraph.has(path.join(srcDir, 'index.ts'))).toBe(false);
	});

	test('getExpressionCode with DATA_NODE_NAME matches Tournament.getExpressionCode', () => {
		const calls: string[] = [];
		const beforeHook: ASTBeforeHook = () => {
			calls.push('before');
		};
		const afterHook: ASTAfterHook = () => {
			calls.push('after');
		};
		const hooks = { before: [beforeHook], after: [afterHook] };

		const tournament = new Tournament(() => {}, undefined, undefined, hooks);
		const expr = 'Hello {{ $json.name }}!';

		const directResult = getExpressionCode(expr, DATA_NODE_NAME, hooks);
		const tournamentResult = tournament.getExpressionCode(expr);

		expect(DATA_NODE_NAME).toBe('___n8n_data');
		expect(directResult).toEqual(tournamentResult);
		expect(calls).toEqual(['before', 'after', 'before', 'after']);
	});
});
