import { nanoid } from 'nanoid';

import { INSTANCE_MEMBER_CREDENTIALS } from '../../../config/test-users';
import { test, expect } from '../../../fixtures/base';
import { MANUAL_TRIGGER_NODE_NAME, NOTION_API_KEY, prepareProjectsTest } from './projects-helpers';

test.use({ capability: { env: { TEST_ISOLATION: 'projects-access-and-workflows' } } });

const EDIT_FIELDS_SET_NODE_NAME = 'Edit Fields (Set)';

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

				await n8n.sideBar.clickSignout();
				await n8n.page.waitForURL(/\/signin/);
				await n8n.signIn.loginWithEmailAndPassword(
					INSTANCE_MEMBER_CREDENTIALS[0].email,
					INSTANCE_MEMBER_CREDENTIALS[0].password,
				);

				await expect(n8n.workflows.getHeaderTitle()).toBeVisible();

				await n8n.sideBar.clickProjectMenuItem(projectName);
				await n8n.navigate.toWorkflows();

				await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(1);

				await n8n.workflows.cards.clickWorkflowCard('My workflow');

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

				await n8n.canvas.openNode('Append a block');

				// The owner's credential stays on the node, marked as one the member
				// cannot use, so the member can switch to a credential of their own
				await expect(n8n.ndv.credentials.getUnusableWarning()).toBeVisible();
				await expect(n8n.ndv.getNodeCredentialsEmptyState()).toBeHidden();
			});

			test('should set and update project icon @auth:admin', async ({ n8n }) => {
				const DEFAULT_ICON = 'layers';
				const NEW_PROJECT_NAME = `Test Project ${nanoid(8)}`;

				await n8n.projectComposer.createProject(NEW_PROJECT_NAME);

				await expect(n8n.projectSettings.getIconPickerIcon()).toHaveAttribute(
					'data-icon',
					DEFAULT_ICON,
				);

				await n8n.projectSettings.clickIconPickerButton();
				await n8n.projectSettings.selectIconTab('Emojis');

				await n8n.projectSettings.selectFirstEmoji();

				await expect(
					n8n.notifications.getNotificationByTitle('Project icon updated successfully'),
				).toBeVisible();

				await expect(n8n.projectSettings.getIconPickerButton()).toContainText('😀');

				await n8n.sideBar.openProjectsPanel();
				await expect(
					n8n.sideBar.getProjectMenuItems().filter({ hasText: NEW_PROJECT_NAME }),
				).toContainText('😀');
			});

			test('should be able to create a workflow when in the workflow editor @auth:owner', async ({
				n8n,
			}) => {
				await n8n.navigate.toWorkflow('new');
				await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
				await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: true });
				await n8n.canvas.waitForSaveWorkflowCompleted();

				// Wait for URL to be updated (new=true removed after save)
				await n8n.page.waitForURL(/\/workflow\/[^?]+$/);
				const savedWorkflowUrl = n8n.page.url();

				await n8n.workflowComposer.addWorkflowToProject('Personal');

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);

				// The new workflow opens from the project's list, which is one step back.
				await n8n.page.goBack();
				await n8n.page.waitForURL(/\/projects\/[^/]+\/workflows/);
				await n8n.page.goBack();

				expect(n8n.page.url()).toBe(savedWorkflowUrl);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

				await n8n.workflowComposer.addWorkflowToProject('Personal');

				// New workflows redirect to /workflow/<id>?new=true
				await n8n.page.waitForURL(/\/workflow\/[a-zA-Z0-9_-]+\?.*new=true/);

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);
			});
		});
	},
);
