import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';

test.describe(
	'Workflows - Creation, Search and Filtering',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should create a new workflow using add workflow button and save successfully', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject();
			await n8n.navigate.toProject(projectId);
			await n8n.workflows.addResource.workflow();
			// New workflows redirect to /workflow/<id>?new=true
			await expect(n8n.page).toHaveURL(/workflow\/[a-zA-Z0-9_-]+\?.*new=true/);

			await n8n.canvas.saveNewWorkflow(`Test Workflow ${nanoid(8)}`);
		});

		test('should search and filter workflows', async ({ n8n, api }) => {
			const uniqueId = nanoid(8);
			const specificName = `Specific Test ${uniqueId}`;
			const { cards } = n8n.workflows;

			const { id: projectId } = await api.projects.createProject();
			const taggedWorkflow = await api.workflows.createInProject(projectId, { name: specificName });
			await api.workflows.createInProject(projectId, { name: `Generic Test ${uniqueId}` });
			const tag1 = await api.tags.create(`test-tag-${nanoid(8)}`);
			const tag2 = await api.tags.create(`test-tag-${nanoid(8)}`);
			await api.workflows.setTags(taggedWorkflow.id, [tag1.id, tag2.id]);

			await n8n.navigate.toProject(projectId);
			await expect(cards.getWorkflows()).toHaveCount(2);

			await test.step('should search for workflows', async () => {
				await n8n.workflows.search(specificName);
				await expect(cards.getWorkflows()).toHaveCount(1);
				await expect(cards.getWorkflow(specificName)).toBeVisible();

				await n8n.workflows.clearSearch();
				await n8n.workflows.search('NonExistentWorkflow123');
				await expect(cards.getWorkflows()).toHaveCount(0);
				await expect(n8n.workflows.getNoWorkflowsFoundMessage()).toBeVisible();

				// A partial term finds both
				await n8n.workflows.clearSearch();
				await n8n.workflows.search(uniqueId);
				await expect(cards.getWorkflows()).toHaveCount(2);
			});

			await test.step('should filter workflows by tag', async () => {
				await n8n.workflows.clearSearch();
				await n8n.workflows.filterByTag(tag1.name);
				await expect(cards.getWorkflows()).toHaveCount(1);
				await expect(cards.getWorkflow(specificName)).toBeVisible();
			});

			await test.step('should preserve search and filters in URL', async () => {
				await n8n.workflows.search('Specific');
				await expect(n8n.page).toHaveURL(/search=Specific/);
				await expect(n8n.page).toHaveURL(new RegExp(`tags=${tag1.id}`));

				await n8n.page.reload();

				await expect(n8n.workflows.getSearchBar()).toHaveValue('Specific');
				await expect(cards.getWorkflow(specificName)).toBeVisible();
				await expect(cards.getWorkflows()).toHaveCount(1);
			});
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
	},
);
