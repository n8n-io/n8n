import { nanoid } from 'nanoid';

import { CODE_NODE_DISPLAY_NAME, CODE_NODE_NAME } from '../../../config/constants';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Workflow Sharing',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test('should share workflow with another user via UI', async ({ n8n, api }) => {
			const member = await api.publicApi.createUser({
				email: `member-${nanoid()}@test.com`,
				firstName: 'Test',
				lastName: 'Member',
			});

			// Create the workflow through the API. On an unsaved workflow the share
			// modal saves the workflow itself and races the canvas autosave for the
			// same POST /workflows; the loser gets a 400 and the modal stays open on a
			// "save changes?" prompt. This test proves the sharing, not the first save.
			const workflow = await api.workflows.createWorkflow({
				name: `Test Workflow ${nanoid()}`,
				nodes: [
					{
						id: 'manual-trigger',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						position: [100, 200],
						parameters: {},
						typeVersion: 1,
					},
				],
				connections: {},
			});

			await n8n.start.fromExistingWorkflow(workflow.id);
			await n8n.canvas.openShareModal();
			await expect(n8n.workflowSharingModal.container).toBeVisible();
			await n8n.workflowSharingModal.addUser(member.email);
			await n8n.workflowSharingModal.save();

			const memberN8n = await n8n.start.withUser(member);
			await memberN8n.navigate.toWorkflows();
			await expect(memberN8n.workflows.cards.getWorkflow(workflow.name)).toBeVisible();
		});

		test('should share workflow with another user via API', async ({ api }) => {
			const member = await api.publicApi.createUser({
				email: `member-${nanoid()}@test.com`,
				firstName: 'Test',
				lastName: 'Member',
			});

			const workflow = await api.workflows.createWorkflow({
				name: `Test Workflow ${nanoid()}`,
				nodes: [
					{
						id: 'manual-trigger',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						position: [100, 200],
						parameters: {},
						typeVersion: 1,
					},
				],
				connections: {},
			});

			const memberApi = await api.createApiForUser(member);
			const memberProject = await memberApi.projects.getMyPersonalProject();
			await api.workflows.shareWorkflow(workflow.id, [memberProject.id]);

			const memberWorkflows = await memberApi.workflows.getWorkflows();
			const sharedWorkflow = memberWorkflows.find((w: { id: string }) => w.id === workflow.id);
			expect(sharedWorkflow).toBeTruthy();
			expect(sharedWorkflow?.name).toBe(workflow.name);
		});

		test('should allow shared user to edit shared workflow', async ({ n8n, api }) => {
			const member = await api.publicApi.createUser({
				email: `member-${nanoid()}@test.com`,
				firstName: 'Test',
				lastName: 'Member',
			});

			const workflow = await api.workflows.createWorkflow({
				name: `Test Workflow ${nanoid()}`,
				nodes: [
					{
						id: 'manual-trigger',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						position: [100, 200],
						parameters: {},
						typeVersion: 1,
					},
				],
				connections: {},
			});

			const memberApi = await api.createApiForUser(member);
			const memberProject = await memberApi.projects.getMyPersonalProject();
			await api.workflows.shareWorkflow(workflow.id, [memberProject.id]);

			const memberN8n = await n8n.start.withUser(member);
			await memberN8n.navigate.toWorkflow(workflow.id);
			await expect(memberN8n.canvas.getCanvasNodes()).toHaveCount(1);

			// addNode opens and closes the NDV, so the autosave can fire before it returns
			const saved = memberN8n.canvas.waitForSaveWorkflowCompleted({ timeout: 20_000 });
			await memberN8n.canvas.addNode(CODE_NODE_NAME, {
				action: CODE_NODE_DISPLAY_NAME,
				closeNDV: true,
			});
			await expect(memberN8n.canvas.nodeByName(CODE_NODE_DISPLAY_NAME)).toBeVisible();

			const saveResponse = await saved;
			expect(saveResponse.request().method()).toBe('PATCH');
			expect(saveResponse.ok()).toBe(true);

			await memberN8n.page.reload();
			await expect(memberN8n.canvas.nodeByName(CODE_NODE_DISPLAY_NAME)).toBeVisible();
		});

		test('should prevent access to workflow when user is not shared', async ({ api }) => {
			await api.enableProjectFeatures();

			const member = await api.publicApi.createUser({
				email: `member-${nanoid()}@test.com`,
				firstName: 'Test',
				lastName: 'Member',
			});

			const workflow = await api.workflows.createWorkflow({
				name: `Private Workflow ${nanoid()}`,
				nodes: [
					{
						id: 'manual-trigger',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						position: [100, 200],
						parameters: {},
						typeVersion: 1,
					},
				],
				connections: {},
			});

			const memberApi = await api.createApiForUser(member);
			const response = await memberApi.workflows.getWorkflowRaw(workflow.id);
			// With project features enabled, unauthorized access returns 403 (Forbidden)
			expect(response.status()).toBe(403);
		});
	},
);
