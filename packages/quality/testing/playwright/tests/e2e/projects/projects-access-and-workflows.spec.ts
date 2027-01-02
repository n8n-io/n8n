import { nanoid } from 'nanoid';

import { INSTANCE_MEMBER_CREDENTIALS } from '../../../config/test-users';
import { test, expect } from '../../../fixtures/base';
import { NOTION_API_KEY, prepareProjectsTest } from './projects-helpers';

test.describe(
	'Projects @db:reset',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test.describe.configure({ mode: 'serial' });

		test.beforeEach(async ({ n8n }) => {
			await prepareProjectsTest(n8n);
		});

		test.describe('when starting from scratch', () => {
			test('should not show project add button and projects to a member if not invited to any project @auth:member', async ({
				n8n,
			}) => {
				await n8n.sideBar.openProjectsPanel();
				await expect(n8n.sideBar.getCreateProjectButton()).toHaveAttribute('aria-disabled', 'true');
				await expect(n8n.sideBar.getProjectMenuItems()).toHaveCount(0);
			});

			// This test needs empty credentials list - must run before tests that create credentials
			test('should allow changing an inaccessible credential when the workflow was moved to a team project @auth:owner', async ({
				n8n,
			}) => {
				// Seed the setup via API (none of it is under test): a personal Notion
				// credential, a personal workflow whose Notion node is bound to it, and a
				// team project the member can edit. Building this through the UI navigates
				// enough that V8 coverage accumulation trips the ~512MB string cap; seeding
				// keeps the run to a single page load. goHome() then loads the sidebar with
				// the new resources (same pattern as projects-move-resources.spec.ts).
				const credential = await n8n.api.credentials.createCredential({
					name: 'Credential in Home project',
					type: 'notionApi',
					data: { apiKey: NOTION_API_KEY },
				});

				await n8n.api.workflows.createWorkflow({
					name: 'My workflow',
					active: false,
					nodes: [
						{
							id: nanoid(),
							name: "When clicking 'Execute workflow'",
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
						{
							id: nanoid(),
							name: 'Append a block',
							type: 'n8n-nodes-base.notion',
							typeVersion: 2.2,
							position: [220, 0],
							parameters: {},
							credentials: { notionApi: { id: credential.id, name: credential.name } },
						},
					],
					connections: {
						"When clicking 'Execute workflow'": {
							main: [[{ node: 'Append a block', type: 'main', index: 0 }]],
						},
					},
				});

				const { id: projectId, name: projectName } =
					await n8n.api.projects.createProject('Project 1');
				await n8n.api.projects.addUserToProjectByEmail(
					projectId,
					INSTANCE_MEMBER_CREDENTIALS[0].email,
					'project:editor',
				);

				await n8n.goHome();
				// Wait for the Overview list to load. A click on the sidebar before that
				// can be dropped when the initial page load finishes.
				await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(1);

				await n8n.sideBar.clickPersonalMenuItem();
				await n8n.sideBar.clickWorkflowsLink();

				await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(1);

				await n8n.workflowComposer.moveToProject('My workflow', projectName);

				await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(0);

				await n8n.sideBar.clickProjectMenuItem(projectName);
				await n8n.navigate.toWorkflows();

				await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(1);
				await expect(
					n8n.workflows.cards.getWorkflowCardText('My workflow', 'Personal'),
				).toBeHidden();

				const memberN8n = await n8n.start.withUser(INSTANCE_MEMBER_CREDENTIALS[0]);
				await memberN8n.goHome();
				// The Overview list must load first, as for the owner above
				await expect(memberN8n.workflows.cards.getWorkflows()).toHaveCount(1);
				await memberN8n.sideBar.clickProjectMenuItem(projectName);
				await expect(memberN8n.workflows.cards.getWorkflows()).toHaveCount(1);

				await memberN8n.workflows.cards.clickWorkflowCard('My workflow');

				await expect(memberN8n.canvas.getCanvasNodes()).toHaveCount(2);

				await memberN8n.canvas.openNode('Append a block');

				// The owner's credential stays on the node, marked as one the member
				// cannot use, so the member can switch to a credential of their own
				await expect(memberN8n.ndv.credentials.getUnusableWarning()).toBeVisible();
				await expect(memberN8n.ndv.getNodeCredentialsEmptyState()).toBeHidden();
			});

			test('should be able to create a workflow when in the workflow editor @auth:owner', async ({
				n8n,
			}) => {
				await n8n.start.fromImportedWorkflow('Test_workflow_xml_output.json');
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				const savedWorkflowUrl = n8n.page.url();

				await n8n.workflowComposer.addWorkflowToProject('Personal');

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);

				// The new workflow opens from the project's list, which is one step back.
				await n8n.page.goBack();
				await n8n.page.waitForURL(/\/projects\/[^/]+\/workflows/);
				await n8n.page.goBack();

				await expect(n8n.page).toHaveURL(savedWorkflowUrl);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

				await n8n.workflowComposer.addWorkflowToProject('Personal');

				// New workflows redirect to /workflow/<id>?new=true
				await n8n.page.waitForURL(/\/workflow\/[a-zA-Z0-9_-]+\?.*new=true/);

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);
			});
		});
	},
);
