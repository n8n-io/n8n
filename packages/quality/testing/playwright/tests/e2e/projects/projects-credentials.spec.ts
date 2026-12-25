import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';
import {
	MANUAL_TRIGGER_NODE_NAME,
	NOTION_API_KEY,
	NOTION_NODE_NAME,
	prepareProjectsTest,
} from './projects-helpers';

test.use({ capability: { env: { TEST_ISOLATION: 'projects-credentials' } } });

const EXECUTE_WORKFLOW_NODE_NAME = 'Execute Sub-workflow';

test.describe(
	'Projects - Credentials @db:reset',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test.describe.configure({ mode: 'serial' });

		test.beforeEach(async ({ n8n }) => {
			await prepareProjectsTest(n8n);
		});

		test.describe('when starting from scratch', () => {
			test('should filter credentials by project ID when creating new workflow or hard reloading an opened workflow', async ({
				n8n,
			}) => {
				const { projectName, projectId } = await n8n.projectComposer.createProject();
				await n8n.projectComposer.addCredentialToProject(
					projectName,
					'Notion API',
					'apiKey',
					NOTION_API_KEY,
				);

				const credentials = await n8n.api.credentials.getCredentialsByProject(projectId);
				expect(credentials).toHaveLength(1);

				const { projectId: project2Id } = await n8n.projectComposer.createProject();
				const credentials2 = await n8n.api.credentials.getCredentialsByProject(project2Id);
				expect(credentials2).toHaveLength(0);
			});

			test('should create sub-workflow and credential in the sub-workflow in the same project @auth:owner', async ({
				n8n,
			}) => {
				const { projectName } = await n8n.projectComposer.createProject();
				await n8n.workflowComposer.addWorkflowToProject(projectName);
				await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
				await n8n.canvas.waitForSaveWorkflowCompleted();

				await n8n.canvas.addNode(EXECUTE_WORKFLOW_NODE_NAME, { action: 'Execute A Sub Workflow' });

				const subn8n = await n8n.start.fromNewPage(
					async () =>
						await n8n.ndv.selectWorkflowResource(`Create a Sub-Workflow in '${projectName}'`),
				);

				await subn8n.ndv.clickBackToCanvasButton();

				await subn8n.canvas.deleteNodeByName('Replace me with your logic');
				await subn8n.canvas.addNode(NOTION_NODE_NAME, { action: 'Append a block' });
				await subn8n.credentialsComposer.createFromNdv({
					apiKey: NOTION_API_KEY,
				});

				await subn8n.ndv.clickBackToCanvasButton();
				await subn8n.canvas.waitForSaveWorkflowCompleted();

				await subn8n.navigate.toWorkflows();
				await subn8n.sideBar.clickProjectMenuItem(projectName);
				await subn8n.navigate.toWorkflows();

				await expect(subn8n.workflows.cards.getWorkflows()).toHaveCount(2);

				await expect(subn8n.workflows.cards.getWorkflow('My Sub-Workflow')).toBeVisible();

				await subn8n.navigate.toCredentials();

				await expect(subn8n.credentials.cards.getCredentials()).toHaveCount(1);
				await expect(subn8n.credentials.cards.getCredential('Notion account')).toBeVisible();
			});

			test('should create credential from workflow in the correct project after editor page refresh @auth:owner', async ({
				n8n,
			}) => {
				const { projectName } = await n8n.projectComposer.createProject(`Dev ${nanoid(8)}`);

				await n8n.sideBar.clickProjectMenuItem(projectName);
				await n8n.navigate.toWorkflows();

				await n8n.workflows.clickNewWorkflowButtonFromOverview();
				await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
				await n8n.canvas.waitForSaveWorkflowCompleted();

				// Wait for URL to update with workflow ID after save
				await n8n.page.waitForURL(/\/workflow\/[^/]+$/);

				await n8n.page.reload();
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);

				await n8n.canvas.addNode(NOTION_NODE_NAME, { action: 'Append a block' });
				await n8n.credentialsComposer.createFromNdv({
					apiKey: NOTION_API_KEY,
				});
				await n8n.ndv.close();
				await n8n.canvas.waitForSaveWorkflowCompleted();

				await n8n.sideBar.clickProjectMenuItem(projectName);
				await n8n.navigate.toCredentials();

				await expect(n8n.credentials.cards.getCredentials()).toHaveCount(1);
			});
		});
	},
);
