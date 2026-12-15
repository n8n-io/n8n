import { SCHEDULE_TRIGGER_NODE_NAME } from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';
import { installWasmProbe, readWasmProbe, recordDownloadedScripts } from './quickjs-engine-helpers';

/** Runs the editor on the legacy engine. The default engine is `quickjs`. */
test.use({ capability: { env: { N8N_EXPRESSION_ENGINE_FRONTEND: 'legacy' } } });

const SCHEDULE_PARAMETER_NAME = 'daysInterval';

test.describe(
	'Legacy expression engine',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			// A local run connects to an attached instance that this harness does not configure.
			// A container run always applies `test.use()` above and never skips here.
			const isAttachedInstance = Boolean(process.env.N8N_BASE_URL);
			const engine = await n8n.api.getFrontendExpressionEngine();
			test.skip(
				isAttachedInstance && engine !== 'legacy',
				'instance does not run the legacy frontend engine',
			);
		});

		test('downloads the function evaluator and evaluates with it', async ({ n8n }) => {
			const page = n8n.page;

			const scripts = await recordDownloadedScripts(page);
			await installWasmProbe(page);

			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode(SCHEDULE_TRIGGER_NODE_NAME);
			await n8n.ndv.activateParameterExpressionEditor(SCHEDULE_PARAMETER_NAME);
			await n8n.ndv.clearExpressionEditor();
			await n8n.ndv.typeInExpressionEditor('{{ 1 + 2');
			await expect(n8n.ndv.getInlineExpressionEditorOutput()).toHaveText('3');

			// The QuickJS spec asserts that no script holds the function evaluator.
			// This count proves that the search finds it in this build.
			expect(
				scripts.getUrlsWithFunctionEvaluator(),
				'the page downloaded the function evaluator in one script',
			).toHaveLength(1);

			const { wasmInstantiations } = await readWasmProbe(page);
			expect(wasmInstantiations, 'the page did not start the QuickJS wasm module').toBe(0);
		});
	},
);
