import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Execute previous nodes',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should execute only previous nodes and not the current node', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('execute-previous-nodes.json');
			await n8n.canvas.logsPanel.open();
			await n8n.canvas.openNode('Code2');
			await n8n.ndv.executePrevious();

			// Code1 can supply input before the run finishes. Check Code2 only after completion.
			await expect(n8n.canvas.logsPanel.getOverviewStatus()).toContainText('Success');
			const input = n8n.ndv.inputPanel.getDataContainer();
			await expect(input).toBeVisible();
			await expect(input).toContainText('myNewField');
			await expect(n8n.ndv.outputPanel.get()).toContainText('Execute step or set mock data');
			await n8n.ndv.close();

			await expect(n8n.canvas.logsPanel.getLogEntries()).toHaveText([/Manual Trigger/, /Code1/]);
			await n8n.canvas.openNode('Code1');
			await expect(n8n.ndv.getNodeRunSuccessIndicator()).toBeVisible();
			await expect(n8n.ndv.outputPanel.getItemsCount()).toBeVisible();
			await n8n.ndv.close();

			await n8n.canvas.openNode('Manual Trigger');
			await expect(n8n.ndv.getNodeRunSuccessIndicator()).toBeVisible();
		});
	},
);
