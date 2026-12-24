import { nanoid } from 'nanoid';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

async function duplicateAndCheckWorkflow(n8n: n8nPage) {
	const sourceId = n8n.canvas.getWorkflowIdFromUrl();
	const name = `Duplicated workflow ${nanoid()}`;
	const tag = `Duplicate-${nanoid(6)}`;
	const copy = await n8n.workflowComposer.duplicateWorkflow(name, tag);

	await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);
	await expect(copy.canvas.getWorkflowName()).toHaveAttribute('title', name);
	const copyId = copy.canvas.getWorkflowIdFromUrl();
	expect(copyId).not.toBe(sourceId);

	const workflow = await n8n.api.workflows.getWorkflow(copyId);
	expect(workflow).toMatchObject({ tags: [{ name: tag }] });
	return workflow;
}

test.describe(
	'Workflow Duplicate',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should duplicate unsaved workflow', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();

			const copy = await duplicateAndCheckWorkflow(n8n);
			expect(copy.nodes).toEqual([]);
		});

		test('should duplicate saved workflow', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual.json');

			const copy = await duplicateAndCheckWorkflow(n8n);
			expect(copy.nodes).toMatchObject([{ type: 'n8n-nodes-base.manualTrigger' }]);
		});
	},
);
