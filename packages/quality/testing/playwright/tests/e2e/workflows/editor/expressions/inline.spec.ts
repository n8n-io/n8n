import {
	EDIT_FIELDS_SET_NODE_NAME,
	SCHEDULE_TRIGGER_NODE_NAME,
	NO_OPERATION_NODE_NAME,
} from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const SCHEDULE_PARAMETER_NAME = 'daysInterval';
const HACKER_NEWS_ACTION = 'Get many items';
const HACKER_NEWS_PARAMETER_NAME = 'limit';
const PENDING = '[Execute previous nodes for preview]';

async function expectPreview(n8n: n8nPage, expression: string, expected: string | RegExp) {
	await n8n.ndv.fillExpressionEditor(expression);
	await expect(n8n.ndv.getInlineExpressionEditorOutput()).toHaveText(expected);
}

// The prefix makes each preview different, so a check cannot pass on the previous preview.
async function expectInputDataPreviews(n8n: n8nPage, expected: string) {
	await expectPreview(n8n, 'json: {{ $json.myStr }}', `json: ${expected}`);
	await expectPreview(n8n, 'input: {{ $input.item.json.myStr }}', `input: ${expected}`);
	await expectPreview(
		n8n,
		"node: {{ $('No Operation, do nothing').item.json.myStr }}",
		`node: ${expected}`,
	);
}

test.describe(
	'Inline expression editor',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should switch between expression and fixed using keyboard', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME);
			await n8n.ndv.getAssignmentCollectionAdd('assignments').click();

			const fixedInput = n8n.ndv.getParameterInputField('value');
			const editor = n8n.ndv.getInlineExpressionEditorInput('value');
			const textbox = n8n.ndv.getParameterInputTextbox('value');
			const preview = n8n.ndv.getParameterExpressionPreviewValue();

			await fixedInput.press('=');
			await expect(editor).toBeVisible();
			await textbox.pressSequentially('{{');
			await expect(editor).toHaveText('{{  }}');

			// Wait for a value so the initial [empty] preview cannot satisfy the check after clearing.
			await textbox.press('1');
			await expect(preview).toHaveText('1');
			await n8n.ndv.clearExpressionEditor('value');
			await expect(preview).toHaveText('[empty]');

			await textbox.press('Backspace');
			await expect(fixedInput).toBeVisible();
			await expect(fixedInput).toHaveValue('');
			await expect(editor).toBeHidden();
		});

		test('should open the preview and resolve static data', async ({ n8n }) => {
			const preview = n8n.ndv.getInlineExpressionEditorOutput();

			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode(SCHEDULE_TRIGGER_NODE_NAME);
			await n8n.ndv.activateParameterExpressionEditor(SCHEDULE_PARAMETER_NAME);

			await test.step('should open and close inline expression preview', async () => {
				await n8n.ndv.clearExpressionEditor(SCHEDULE_PARAMETER_NAME);
				await n8n.ndv.typeInExpressionEditor('{{ 123', SCHEDULE_PARAMETER_NAME);
				await expect(preview).toHaveText('123');

				await n8n.ndv.outputPanel.get().click();
				await expect(preview).toBeHidden();
				// The editor reports the lost focus later than the preview closes.
				await expect(n8n.ndv.getParameterCodeEditorBorder(SCHEDULE_PARAMETER_NAME)).not.toHaveClass(
					/cm-focused/,
				);
			});

			await test.step('should resolve primitive resolvables', async () => {
				await expectPreview(n8n, '{{ 1 + 2 }}', '3');
				await expectPreview(n8n, '{{ "ab" + "cd" }}', 'abcd');
				await expectPreview(n8n, '{{ true && false }}', 'false');
			});

			await test.step('should resolve object resolvables', async () => {
				await expectPreview(n8n, '{{ { a: 1 } }}', /^\[Object: \{"a": 1\}\]$/);
				await expectPreview(n8n, '{{ { a: 1 }.a }}', '1');
			});

			await test.step('should resolve array resolvables', async () => {
				await expectPreview(n8n, '{{ [1, 2, 3] }}', /^\[Array: \[1,2,3\]\]$/);
				await expectPreview(n8n, '{{ [1, 2, 3][0] }}', '1');
			});

			await test.step('should resolve bare identifiers through the workflow data context', async () => {
				// `origin` is declared inside the nested block only, so the read after
				// it is a free read and resolves through the data context.
				await expectPreview(
					n8n,
					"{{ (() => { { let origin = 'inner'; } return origin; })() }}",
					'[undefined]',
				);

				// Same expression with the read inside the block, so the name is in scope.
				await expectPreview(
					n8n,
					"{{ (() => { { let origin = 'inner'; return origin; } })() }}",
					'inner',
				);
			});
		});

		test('should resolve node parameters and input data', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('expression-editor-pinned-trigger.json');
			await n8n.canvas.openNode(HACKER_NEWS_ACTION);
			await n8n.ndv.activateParameterExpressionEditor(HACKER_NEWS_PARAMETER_NAME);

			await test.step('should resolve $parameter[]', async () => {
				await expectPreview(n8n, '{{ $parameter["operation"] }}', 'getAll');
			});

			await test.step('should show a pending preview before previous nodes have run', async () => {
				await expectInputDataPreviews(n8n, PENDING);
			});

			await test.step('should resolve input: $json,$input,$(nodeName)', async () => {
				await n8n.ndv.close();
				await n8n.canvas.executeNode(NO_OPERATION_NODE_NAME);
				await n8n.canvas.openNode(HACKER_NEWS_ACTION);

				await expectInputDataPreviews(n8n, 'Monday');
			});
		});
	},
);
