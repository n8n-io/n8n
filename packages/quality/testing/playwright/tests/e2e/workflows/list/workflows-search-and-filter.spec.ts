import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';

test.describe(
	'Workflows - Creation, Search and Filtering',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.goHome();
		});

		test('should create a new workflow using empty state button', async ({ n8n }) => {
			const { projectId } = await n8n.projectComposer.createProject();
			await n8n.page.goto(`projects/${projectId}/workflows`);
			await n8n.workflows.clickNewWorkflowButtonFromProject();
			// New workflows redirect to /workflow/<id>?new=true
			await expect(n8n.page).toHaveURL(/workflow\/[a-zA-Z0-9_-]+\?.*new=true/);
		});

		test('should create a new workflow using add workflow button and save successfully', async ({
			n8n,
		}) => {
			const { projectId } = await n8n.projectComposer.createProject();
			await n8n.page.goto(`projects/${projectId}/workflows`);
			await n8n.workflows.addResource.workflow();

			const uniqueIdForCreate = nanoid(8);
			const workflowName = `Test Workflow ${uniqueIdForCreate}`;
			await n8n.canvas.setWorkflowName(workflowName);
			await n8n.page.keyboard.press('Enter');
			await n8n.canvas.waitForSaveWorkflowCompleted();
		});

		test('should search for workflows', async ({ n8n }) => {
			const uniqueId = nanoid(8);
			const specificName = `Specific Test ${uniqueId}`;
			const genericName = `Generic Test ${uniqueId}`;

			await n8n.workflowComposer.createWorkflowFromSidebar(specificName);
			await n8n.goHome();
			await n8n.workflowComposer.createWorkflow(genericName);
			await n8n.goHome();

			// Search for specific workflow
			await n8n.workflows.search(specificName);
			await expect(n8n.workflows.cards.getWorkflow(specificName)).toBeVisible();

			// Search with partial term
			await n8n.workflows.clearSearch();
			await n8n.workflows.search(uniqueId);
			await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(2);

			// Search for non-existent
			await n8n.workflows.clearSearch();
			await n8n.workflows.search('NonExistentWorkflow123');
			await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(0);
			await expect(n8n.workflows.getNoWorkflowsFoundMessage()).toBeVisible();
		});

		test('should search workflows in command bar', async ({ n8n }) => {
			const uniqueId = nanoid(8);
			const firstWorkflowName = `Command Bar Alpha ${uniqueId}`;
			const secondWorkflowName = `Command Bar Beta ${uniqueId}`;

			const firstWorkflow = await n8n.api.workflows.createWorkflow({
				name: firstWorkflowName,
				nodes: [],
				connections: {},
			});
			await n8n.api.workflows.createWorkflow({
				name: secondWorkflowName,
				nodes: [],
				connections: {},
			});

			await n8n.goHome();
			await n8n.commandBar.search(firstWorkflowName);
			await n8n.commandBar.waitForLoadingToFinish();

			await expect(n8n.commandBar.getItem(firstWorkflowName)).toBeVisible();
			await expect(n8n.commandBar.getItem(secondWorkflowName)).toBeHidden();

			await n8n.commandBar.selectItem(firstWorkflowName);
			await expect(n8n.page).toHaveURL(new RegExp(`/workflow/${firstWorkflow.id}(\\?.*)?$`));
		});

		test('should filter workflows by tag', async ({ n8n }) => {
			const { id: projectId } = await n8n.api.projects.createProject();

			const taggedWorkflow = await n8n.api.workflows.createInProject(projectId);
			const tag = await n8n.api.tags.create(`test-tag-${nanoid(8)}`);
			await n8n.api.workflows.setTags(taggedWorkflow.id, [tag.id]);

			await n8n.api.workflows.createInProject(projectId);

			await n8n.page.goto(`projects/${projectId}/workflows`);
			await n8n.workflows.filterByTag(tag.name);

			await expect(n8n.workflows.cards.getWorkflow(taggedWorkflow.name)).toBeVisible();
			await expect(n8n.workflows.cards.getWorkflows()).toHaveCount(1);
		});

		test('should preserve search and filters in URL', async ({ n8n }) => {
			const { id: projectId } = await n8n.api.projects.createProject();

			const workflowName = `My Tagged Workflow ${nanoid(8)}`;
			const taggedWorkflow = await n8n.api.workflows.createInProject(projectId, {
				name: workflowName,
			});
			const tag1 = await n8n.api.tags.create(`test-tag-${nanoid(8)}`);
			const tag2 = await n8n.api.tags.create(`test-tag-${nanoid(8)}`);
			await n8n.api.workflows.setTags(taggedWorkflow.id, [tag1.id, tag2.id]);

			await n8n.page.goto(`projects/${projectId}/workflows`);
			await n8n.workflows.search('Tagged');
			await n8n.workflows.filterByTag(tag1.name);

			await expect(n8n.page).toHaveURL(/search=Tagged/);

			await n8n.page.reload();

			await expect(n8n.workflows.getSearchBar()).toHaveValue('Tagged');
			await expect(n8n.workflows.cards.getWorkflow(workflowName)).toBeVisible();
		});
	},
);
