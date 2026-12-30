import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'NDV',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test('should change input and go back to canvas', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('NDV-test-select-input.json');
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.getCanvasNodes().last().dblclick();
			await n8n.ndv.execute();

			await n8n.ndv.inputPanel.switchDisplayMode('table');

			await n8n.ndv.inputPanel.getNodeInputOptions().last().click();

			await expect(n8n.ndv.inputPanel.get()).toContainText('start');

			await n8n.ndv.clickBackToCanvasButton();
			await expect(n8n.ndv.container).toBeHidden();
		});

		test('should show correct validation state for resource locator params', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('Typeform Trigger', { closeNDV: false });
			await expect(n8n.ndv.container).toBeVisible();

			await n8n.ndv.clickBackToCanvasButton();

			await n8n.canvas.openNode('Typeform Trigger');
			await expect(n8n.canvas.getNodeIssuesByName('Typeform Trigger')).toBeVisible();
		});

		test('should show validation errors only after blur or re-opening of NDV', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Airtable', { closeNDV: false, action: 'Search records' });
			await expect(n8n.ndv.container).toBeVisible();

			await expect(n8n.canvas.getNodeIssuesByName('Airtable')).toBeHidden();

			await n8n.ndv.getParameterInputField('table').nth(1).focus();
			await n8n.ndv.getParameterInputField('table').nth(1).blur();
			await n8n.ndv.getParameterInputField('base').nth(1).focus();
			await n8n.ndv.getParameterInputField('base').nth(1).blur();

			await expect(n8n.ndv.getParameterInput('base')).toHaveClass(/has-issues|error|invalid/);
			await expect(n8n.ndv.getParameterInput('table')).toHaveClass(/has-issues|error|invalid/);

			await n8n.ndv.clickBackToCanvasButton();

			await n8n.canvas.openNode('Search records');
			await expect(n8n.canvas.getNodeIssuesByName('Search records')).toBeVisible();
		});

		test('should render run errors correctly', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Test_workflow_ndv_run_error.json');
			await n8n.canvas.openNode('Error');
			await n8n.ndv.execute();

			await expect(n8n.ndv.getNodeRunErrorMessage()).toHaveText(
				"Paired item data for item from node 'Break pairedItem chain' is unavailable. Ensure 'Break pairedItem chain' is providing the required output. [item 0]",
			);

			await expect(n8n.ndv.getNodeRunErrorDescription()).toContainText(
				"An expression here won't work because it uses .item and n8n can't figure out the matching item.",
			);

			await expect(n8n.ndv.getNodeRunErrorMessage()).toBeVisible();
			await expect(n8n.ndv.getNodeRunErrorDescription()).toBeVisible();
		});

		test('should properly show node execution indicator', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');
			await n8n.canvas.openNode('Code');
			await expect(n8n.ndv.getExecuteNodeButton()).toBeVisible();

			await expect(n8n.ndv.getNodeRunSuccessIndicator()).toBeHidden();
			await expect(n8n.ndv.getNodeRunErrorIndicator()).toBeHidden();
			await expect(n8n.ndv.getNodeRunTooltipIndicator()).toBeHidden();

			await n8n.ndv.execute();

			await expect(n8n.ndv.getNodeRunSuccessIndicator()).toBeVisible();
			await expect(n8n.ndv.getNodeRunTooltipIndicator()).toBeVisible();
		});

		test('should allow editing code in fullscreen in the code editors', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Code', { action: 'Code in JavaScript', closeNDV: false });

			await n8n.ndv.openCodeEditorFullscreen();

			const fullscreenEditor = n8n.ndv.getCodeEditorFullscreen();
			await fullscreenEditor.click();
			await n8n.page.keyboard.press('ControlOrMeta+a');
			await fullscreenEditor.fill('foo()');

			await expect(fullscreenEditor).toContainText('foo()');

			await n8n.ndv.closeCodeEditorDialog();

			await expect(n8n.ndv.getCodeEditor()).toContainText('foo()');

			await test.step('should not push NDV header out with a lot of code in Code node editor', async () => {
				const dummyCode = Array(50)
					.fill(
						'console.log("This is a very long line of dummy JavaScript code that should not push the NDV header out of view");',
					)
					.join('\n');

				await n8n.ndv.getCodeEditor().fill(dummyCode);

				await expect(n8n.ndv.getCodeEditor()).not.toContainText('foo()');
				await expect(n8n.ndv.getExecuteNodeButton()).toBeInViewport();
			});
		});

		test.describe('Complex Edge Cases', () => {
			test('ADO-2931 - should handle multiple branches of the same input with the first branch empty correctly', async ({
				n8n,
			}) => {
				await n8n.start.fromBlankCanvas();
				await n8n.canvas.importWorkflow(
					'Test_ndv_two_branches_of_same_parent_false_populated.json',
					'Multiple Branches Test',
				);

				await n8n.canvas.openNode('DebugHelper');
				await expect(n8n.ndv.inputPanel.get()).toBeVisible();
				await expect(n8n.ndv.outputPanel.get()).toBeVisible();

				await n8n.ndv.execute();

				await expect(n8n.ndv.inputPanel.getSchemaItem('a1')).toBeVisible();
			});
		});
	},
);
