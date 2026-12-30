import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'NDV Data Display',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		test.describe('Schema View', () => {
			const schemaKeys = [
				'id',
				'name',
				'email',
				'notes',
				'country',
				'created',
				'objectValue',
				'prop1',
				'prop2',
			];

			test('should keep the schema view across executions and collapse nested objects', async ({
				n8n,
			}) => {
				const { outputPanel } = n8n.ndv;
				await n8n.start.fromImportedWorkflow('Test_workflow_schema_test.json');
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.openNode('Set');
				await n8n.ndv.execute();
				await n8n.notifications.waitForNotificationAndClose('Node executed successfully');

				await test.step('should switch to output schema view and validate it', async () => {
					await outputPanel.switchDisplayMode('schema');

					for (const key of schemaKeys) {
						await expect(outputPanel.getSchemaItem(key)).toBeVisible();
					}
				});

				await test.step('should preserve schema view after execution', async () => {
					await n8n.ndv.execute();
					await n8n.notifications.waitForNotificationAndClose('Node executed successfully');

					for (const key of schemaKeys) {
						await expect(outputPanel.getSchemaItem(key)).toBeVisible();
					}
				});

				await test.step('should collapse and expand nested schema object', async () => {
					await outputPanel.getSchemaItemToggle('objectValue').click();

					for (const key of ['prop1', 'prop2']) {
						await expect(outputPanel.getSchemaItem(key)).not.toBeInViewport();
					}
				});
			});

			test('should display large schema without pagination', async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('Test_workflow_schema_test_pinned_data.json');
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.openNode('Set');

				// 26 items with page size 25 = 2 pages, so pagination is visible
				await expect(n8n.ndv.outputPanel.getItemsCountText('26 items')).toBeVisible();
				await expect(n8n.ndv.outputPanel.getPagination()).toBeVisible();

				await n8n.ndv.outputPanel.switchDisplayMode('schema');

				await expect(n8n.ndv.outputPanel.getSchemaItems().first()).toBeVisible();
				await expect(n8n.ndv.outputPanel.getPagination()).toBeHidden();
			});
		});

		test.describe('Search and Rendering', () => {
			test('should keep search expanded after Execute step node run', async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('Test_ndv_search.json');
				await n8n.canvas.clickZoomToFitButton();
				await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
					'Workflow executed successfully',
				);

				await n8n.canvas.openNode('Edit Fields');
				await expect(n8n.ndv.outputPanel.get()).toBeVisible();

				await n8n.ndv.searchOutputData('US');

				await expect(n8n.ndv.outputPanel.getTableRowHighlights(1)).toContainText('US');

				await n8n.ndv.execute();
				// The panel makes a new search field when the run ends, and loses text typed just before
				await expect(
					n8n.notifications.getNotificationByTitle('Node executed successfully').first(),
				).toBeVisible();

				await expect(n8n.ndv.outputPanel.getSearchInput()).toBeVisible();
				await expect(n8n.ndv.outputPanel.getSearchInput()).toHaveValue('US');

				await test.step('should not show items count when searching in schema view', async () => {
					await expect(n8n.ndv.outputPanel.getItemsCount()).toBeVisible();
					await n8n.ndv.outputPanel.switchDisplayMode('schema');

					await expect(n8n.ndv.outputPanel.getSearchInput()).toHaveValue('US');
					await expect(n8n.ndv.outputPanel.getItemsCount()).toBeHidden();
				});

				await test.step('should show additional tooltip when searching in schema view if no matches', async () => {
					await n8n.ndv.searchOutputData('foo');

					await expect(
						n8n.ndv.outputPanel.getBranchTab(
							'To search field values, switch to table or JSON view.',
						),
					).toBeVisible();
				});
			});

			test('Should render xml and html tags as strings and can search', async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('Test_workflow_xml_output.json');
				await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
					'Workflow executed successfully',
				);
				await n8n.canvas.openNode('Edit Fields');

				await expect(n8n.ndv.outputPanel.getActiveDisplayMode()).toContainText('Table');

				await expect(n8n.ndv.outputPanel.getTableRow(1)).toContainText(
					'<?xml version="1.0" encoding="UTF-8"?> <library>',
				);

				await n8n.page.keyboard.press('/');

				const searchInput = n8n.ndv.outputPanel.getSearchInput();
				await expect(searchInput).toBeFocused();
				await searchInput.fill('<lib');

				await expect(n8n.ndv.outputPanel.getTableRowHighlights(1)).toContainText('<lib');

				await n8n.ndv.outputPanel.switchDisplayMode('json');

				await expect(n8n.ndv.outputPanel.getJsonDataContainer()).toBeVisible();
			});
		});

		test.describe('Run Data & Selectors', () => {
			test('can link and unlink run selectors between input and output', async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('multi-branch-data-transform.json');
				await n8n.canvas.clickZoomToFitButton();
				await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
					'Workflow executed successfully',
					{ timeout: 15000 },
				);
				await n8n.canvas.openNode('Set3');

				await n8n.ndv.inputPanel.switchDisplayMode('table');
				await n8n.ndv.outputPanel.switchDisplayMode('table');

				await n8n.ndv.ensureOutputRunLinking(true);
				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.expectInputRunSelectorValue('2 of 2 (6 items)');
				await n8n.ndv.expectOutputRunSelectorValue('2 of 2 (6 items)');

				await n8n.ndv.changeOutputRunSelector('1 of 2 (6 items)');
				await n8n.ndv.expectInputRunSelectorValue('1 of 2 (6 items)');
				await expect(n8n.ndv.inputPanel.getTbodyCell(0, 0)).toHaveText('1111');
				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toHaveText('1111');

				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.changeInputRunSelector('2 of 2 (6 items)');
				await n8n.ndv.expectOutputRunSelectorValue('2 of 2 (6 items)');

				await n8n.ndv.outputPanel.getLinkRun().click();
				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.changeOutputRunSelector('1 of 2 (6 items)');
				await n8n.ndv.expectInputRunSelectorValue('2 of 2 (6 items)');

				await n8n.ndv.outputPanel.getLinkRun().click();
				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.expectInputRunSelectorValue('1 of 2 (6 items)');

				await n8n.ndv.inputPanel.toggleInputRunLinking();
				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.changeInputRunSelector('2 of 2 (6 items)');
				await n8n.ndv.expectOutputRunSelectorValue('1 of 2 (6 items)');

				await n8n.ndv.inputPanel.toggleInputRunLinking();
				await n8n.ndv.inputPanel.getTbodyCell(0, 0).click();
				await n8n.ndv.expectOutputRunSelectorValue('2 of 2 (6 items)');
			});
		});

		test.describe('Schema & Data Views', () => {
			test('should show data from the correct output in schema view', async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('Test_workflow_multiple_outputs.json');
				await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
					'Workflow executed successfully',
				);

				await n8n.canvas.openNode('Only Item 1');
				await expect(n8n.ndv.inputPanel.get()).toBeVisible();
				await n8n.ndv.inputPanel.switchDisplayMode('schema');
				await expect(n8n.ndv.inputPanel.getSchemaItem('onlyOnItem1')).toBeVisible();
				await n8n.ndv.close();

				await n8n.canvas.openNode('Only Item 2');
				await expect(n8n.ndv.inputPanel.get()).toBeVisible();
				await n8n.ndv.inputPanel.switchDisplayMode('schema');
				await expect(n8n.ndv.inputPanel.getSchemaItem('onlyOnItem2')).toBeVisible();
				await n8n.ndv.close();

				await n8n.canvas.openNode('Only Item 3');
				await expect(n8n.ndv.inputPanel.get()).toBeVisible();
				await n8n.ndv.inputPanel.switchDisplayMode('schema');
				await expect(n8n.ndv.inputPanel.getSchemaItem('onlyOnItem3')).toBeVisible();
				await n8n.ndv.close();
			});
		});
	},
);
