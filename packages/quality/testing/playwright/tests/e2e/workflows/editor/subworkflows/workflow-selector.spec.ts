import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const EXECUTE_WORKFLOW_NODE = 'Execute Workflow';

const PARENT: Partial<IWorkflowBase> = {
	name: 'Parent',
	nodes: [
		{
			id: 'trigger',
			name: 'Manual',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		},
		{
			id: 'execute-workflow',
			name: EXECUTE_WORKFLOW_NODE,
			type: 'n8n-nodes-base.executeWorkflow',
			typeVersion: 1.2,
			position: [220, 0],
			parameters: {},
		},
	],
	connections: {
		Manual: { main: [[{ node: EXECUTE_WORKFLOW_NODE, type: 'main', index: 0 }]] },
	},
};

function childWorkflow(name: string): Partial<IWorkflowBase> {
	return {
		name,
		nodes: [
			{
				id: 'execute-workflow-trigger',
				name: 'When Executed by Another Workflow',
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
		],
		connections: {},
	};
}

test.describe(
	'Workflow Selector Parameter',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		async function openParentNode(n8n: n8nPage, projectId?: string) {
			const parent = await n8n.api.workflows.createWorkflow(PARENT, projectId);
			await n8n.start.fromExistingWorkflow(parent.id);
			await n8n.canvas.openNode(EXECUTE_WORKFLOW_NODE);
		}

		test('should list, filter and select sub-workflows', async ({ n8n }) => {
			const { id: projectId } = await n8n.api.projects.createProject();
			const suffix = nanoid(6);
			const weatherName = `Get_Weather_${suffix}`;
			const searchName = `Search_DB_${suffix}`;
			for (const name of [weatherName, searchName]) {
				const child = await n8n.api.workflows.createWorkflow(childWorkflow(name), projectId);
				// The selector shows only published workflows
				await n8n.api.workflows.activate(child.id, child.versionId);
			}
			await openParentNode(n8n, projectId);

			const items = n8n.ndv.getResourceLocatorItems();
			const inputField = n8n.ndv.getResourceLocatorInputField('workflowId');
			const link = n8n.ndv.getResourceLocatorLink('workflowId');
			const modeSelector = n8n.ndv.getResourceLocatorModeSelectorInput('workflowId');

			await test.step('should show required parameter warning', async () => {
				await n8n.ndv.openResourceLocator('workflowId');
				await expect(n8n.ndv.getParameterInputIssues()).toBeVisible();
			});

			await test.step('should filter sub-workflows list', async () => {
				await expect(items.filter({ hasText: weatherName })).toBeVisible();
				await expect(items.filter({ hasText: searchName })).toBeVisible();

				await n8n.ndv.getResourceLocatorSearch('workflowId').fill(`Weather_${suffix}`);
				await expect(items.filter({ hasText: searchName })).toHaveCount(0);
				await expect(items.filter({ hasText: weatherName })).toBeVisible();

				await n8n.ndvComposer.selectFirstFilteredWorkflow();
				await expect(inputField).toHaveValue(new RegExp(weatherName));
			});

			await test.step('should render sub-workflow links and switch to ID mode on expression', async () => {
				await n8n.ndvComposer.selectWorkflowFromList('workflowId', searchName);
				await expect(inputField).toHaveValue(new RegExp(searchName));
				await expect(link).toBeVisible();
				await expect(modeSelector).toHaveValue('From list');

				await n8n.ndvComposer.switchToExpressionMode('workflowId');
				await expect(link).toBeHidden();
				await expect(modeSelector).toHaveValue('By ID');
			});
		});

		test('should render add resource option and redirect to the correct route when clicked', async ({
			n8n,
		}) => {
			await openParentNode(n8n);
			await n8n.ndv.openResourceLocator('workflowId');

			const addResourceItem = n8n.ndv.getAddResourceItem();
			await expect(addResourceItem).toHaveCount(1);
			await expect(n8n.ndv.getAddResourceCreateOption()).toBeVisible();

			const secondPage = await n8n.start.fromNewPage(async () => {
				await n8n.ndvComposer.createNewSubworkflow('workflowId');
			});
			await expect(secondPage.canvas.nodeByName('When Executed by Another Workflow')).toBeVisible();
			await expect(secondPage.canvas.nodeByName('Replace me with your logic')).toBeVisible();
			await expect(secondPage.page).toHaveURL(/\/workflow\/.+/);
		});
	},
);
