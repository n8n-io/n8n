import { test, expect } from '../../../../../fixtures/base';

const PENDING = '[Execute previous nodes for preview]';

test.describe(
	'Expression editor modal',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should resolve static and dynamic data, and save the expression', async ({ n8n }) => {
			const output = n8n.ndv.getExpressionEditorModalOutput();

			const expectOutput = async (expression: string, expected: string | RegExp) => {
				await n8n.ndv.fillExpressionEditorModalInput(expression);
				await expect(output).toHaveText(expected);
			};

			// The prefix makes each output different, so a check cannot pass on the previous output.
			const expectInputData = async (expected: string) => {
				await expectOutput('json: {{ $json.myStr }}', `json: ${expected}`);
				await expectOutput('input: {{ $input.item.json.myStr }}', `input: ${expected}`);
				await expectOutput(
					"node: {{ $('Schedule Trigger').item.json.myStr }}",
					`node: ${expected}`,
				);
			};

			await n8n.start.fromImportedWorkflow('expression-editor-pinned-trigger.json');
			await n8n.canvas.openNode('Get many items');
			await n8n.ndv.openExpressionEditorModal('limit');

			await test.step('should resolve primitive resolvables', async () => {
				await expectOutput('{{ 1 + 2 }}', /^3$/);
				await expectOutput('{{ "ab" + "cd" }}', /^abcd$/);
				await expectOutput('{{ true && false }}', /^false$/);
			});

			await test.step('should resolve object resolvables', async () => {
				await expectOutput('{{ { a : 1 } }}', /^\[Object: \{"a": 1\}\]$/);
				await expectOutput('{{ { a : 1 }.a }}', /^1$/);
			});

			await test.step('should resolve array resolvables', async () => {
				await expectOutput('{{ [1, 2, 3] }}', /^\[Array: \[1,2,3\]\]$/);
				await expectOutput('{{ [1, 2, 3][0] }}', /^1$/);
			});

			await test.step('should resolve $parameter[]', async () => {
				await expectOutput('{{ $parameter["operation"] }}', 'getAll');
			});

			await test.step('should show a pending preview before previous nodes have run', async () => {
				await expectInputData(PENDING);
			});

			await test.step('should resolve input: $json,$input,$(nodeName)', async () => {
				await output.click();
				await n8n.page.keyboard.press('Escape');
				await n8n.ndv.clickBackToCanvasButton();
				await n8n.canvas.executeNode('No Operation, do nothing');
				await n8n.canvas.openNode('Get many items');
				await n8n.ndv.openExpressionEditorModal('limit');

				await expectInputData('Monday');
			});

			await test.step('should save an expression that is edited in the modal', async () => {
				const saved = n8n.page.waitForResponse(
					(response) =>
						response.request().method() === 'PATCH' &&
						(response.request().postData() ?? '').includes('edited in the modal') &&
						response.ok(),
				);
				await expectOutput('{{ "edited in the modal" }}', 'edited in the modal');
				await saved;
			});
		});
	},
);
