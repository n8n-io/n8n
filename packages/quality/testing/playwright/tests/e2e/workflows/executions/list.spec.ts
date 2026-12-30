import flatted from 'flatted';

import { test, expect } from '../../../../fixtures/base';
import executionOutOfMemoryResponse from '../../../../fixtures/execution-out-of-memory-server-response.json';

test.describe(
	'Executions Filter',
	{
		annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Test_workflow_4_executions_view.json');
		});

		// There is flakiness in this test. When the dropdown is opened, at times it appears to automatically close even without user interaction.
		// Manual timeouts have been added to try to mitigate this, but it still happens.
		test.fixme(
			'should keep popover open when selecting from dropdown inside it',
			async ({ n8n }) => {
				// Regression test: Element Plus dropdowns are teleported to body, causing
				// Reka UI's DismissableLayer to detect clicks as "outside" and close the popover.
				// This test verifies the popover stays open during and after dropdown selection.

				// Create some executions first
				await n8n.executionsComposer.createExecutions(2);

				// Go to executions tab
				await n8n.canvas.clickExecutionsTab();
				await expect(n8n.executions.getExecutionItems().first()).toBeVisible();

				// Open filter popover
				await n8n.executions.openFilter();
				const filterForm = n8n.executions.getFilterForm();
				await n8n.page.waitForTimeout(1500);
				await expect(filterForm).toBeVisible();

				// Click to open the status dropdown
				await n8n.executions.getStatusSelect().click();
				// Verify popover is still open while dropdown is open
				await expect(filterForm).toBeVisible();

				// Set up listener for the filtered executions request
				const filterRequestPromise = n8n.page.waitForRequest(
					(request) =>
						request.url().includes('/rest/executions?filter=') && request.url().includes('success'),
				);

				await n8n.page.waitForTimeout(500);
				// Select an option from the dropdown
				await n8n.executions.getStatusOption('Success').click();

				// Verify the filter request was sent to the backend (confirms selection worked)
				const filterRequest = await filterRequestPromise;
				expect(filterRequest.url()).toContain('status');
				expect(filterRequest.url()).toContain('success');

				// KEY ASSERTION: Verify the popover did NOT close after selecting from dropdown
				await expect(filterForm).toBeVisible();
			},
		);
	},
);

const ERROR_MESSAGES = {
	OUT_OF_MEMORY: 'Workflow did not finish, possible out-of-memory issue',
} as const;

const TRIGGER_NODE_NAME = "On clicking 'execute'";

test.describe('Workflow Executions', () => {
	test.describe('when workflow is saved', () => {
		let workflowId: string;

		test.beforeEach(async ({ n8n }) => {
			({ workflowId } = await n8n.start.fromImportedWorkflow(
				'Test_workflow_4_executions_view.json',
			));
		});

		test('should render executions tab correctly', async ({ n8n, api }) => {
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 15);
			await api.workflows.setNodeDisabled(workflowId, 'Error', false);
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 2);
			await api.workflows.setNodeDisabled(workflowId, 'Error', true);
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 15);
			await n8n.start.fromExistingWorkflow(workflowId);

			const executionsResponsePromise = n8n.page.waitForResponse((response) =>
				response.url().includes('/rest/executions?filter='),
			);

			await n8n.canvas.clickExecutionsTab();
			await executionsResponsePromise;

			// Each scroll loads one more page
			await expect(async () => {
				await n8n.executions.scrollExecutionsListToBottom();
				await expect(n8n.executions.getExecutionItems()).toHaveCount(32, { timeout: 500 });
			}).toPass();
			await expect(n8n.executions.getSuccessfulExecutionItems()).toHaveCount(30);
			await expect(n8n.executions.getFailedExecutionItems()).toHaveCount(2);
			await expect(n8n.executions.getFirstExecutionItem()).toHaveClass(/_active_/);
		});

		test('should open command bar with keyboard shortcut on executions view', async ({ n8n }) => {
			await n8n.executionsComposer.createExecutions(1);

			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getPreview()).toBeVisible();

			await n8n.commandBar.openWithShortcut();
			await expect(n8n.commandBar.getItem('Delete this execution')).toBeVisible();
		});

		test('should not redirect back to execution tab after leaving the page', async ({ n8n }) => {
			const EDITOR_URL = /\/workflow\/[^/]+$/;
			const waitForExecutionsList = async () =>
				await n8n.page.waitForResponse((response) =>
					response.url().includes('/rest/executions?filter='),
				);

			await test.step('when request is not done before leaving the page', async () => {
				for (let i = 0; i < 4; i++) {
					await n8n.canvas.clickExecutionsTab();
					await n8n.canvas.clickEditorTab();
				}
				await expect(n8n.page).toHaveURL(EDITOR_URL);
			});

			await test.step('when request is done before leaving the page', async () => {
				const listLoaded = waitForExecutionsList();
				await n8n.canvas.clickExecutionsTab();
				await listLoaded;
				await n8n.canvas.clickEditorTab();
				await expect(n8n.page).toHaveURL(EDITOR_URL);
			});

			await test.step('when slow request is not done before leaving the page', async () => {
				const urls: string[] = [];
				await n8n.page.route(/\/rest\/executions(\/active)?\?filter=/, async (route) => {
					await new Promise((resolve) => setTimeout(resolve, 2000));
					await route.continue();
				});

				const listLoaded = waitForExecutionsList();
				await n8n.canvas.clickExecutionsTab();
				await n8n.page.waitForURL(/\/executions/);
				await n8n.canvas.clickEditorTab();
				await n8n.page.waitForURL(EDITOR_URL);
				n8n.page.on('framenavigated', (frame) => urls.push(frame.url()));

				// The late response must not navigate
				await (await listLoaded).finished();
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
				await expect(n8n.page).toHaveURL(EDITOR_URL);
				expect(urls).toEqual([]);
			});
		});

		test('should error toast when server error message returned without stack trace', async ({
			n8n,
		}) => {
			const responsePromise = n8n.page.waitForResponse(
				(response) =>
					response.url().includes('/rest/workflows/') &&
					response.url().includes('/run') &&
					response.request().method() === 'POST',
			);
			await n8n.canvas.clickExecuteWorkflowButton();
			await responsePromise;

			await n8n.page.route('**/rest/executions/*', async (route) => {
				if (route.request().url().includes('?filter=')) {
					await route.continue();
					return;
				}

				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(executionOutOfMemoryResponse),
				});
			});

			const executionDetailPromise = n8n.page.waitForResponse(
				(response) =>
					response.url().includes('/rest/executions/') && !response.url().includes('?filter='),
			);
			await n8n.canvas.clickExecutionsTab();
			await executionDetailPromise;

			await expect(n8n.executions.getPreview()).toBeVisible();

			await n8n.executions.getErrorNotificationsInPreview().first().waitFor({ timeout: 5000 });

			const errorNotification = n8n.executions
				.getErrorNotificationsInPreview()
				.filter({ hasText: ERROR_MESSAGES.OUT_OF_MEMORY });
			await expect(errorNotification.first()).toBeVisible();
		});

		test.fixme(
			'should show workflow data in executions tab after hard reload and modify name and tags',
			async () => {
				// TODO: Migrate from Cypress
			},
		);
		test.fixme('should load items and auto scroll after filter change', async () => {
			// TODO: This should be a component test
		});

		test('should redirect back to editor after seeing a couple of execution using browser back button', async ({
			n8n,
			api,
		}) => {
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 8);

			const executionsResponsePromise = n8n.page.waitForResponse((response) =>
				response.url().includes('/rest/executions?filter='),
			);

			await n8n.canvas.clickExecutionsTab();
			await executionsResponsePromise;

			const preview = n8n.executions.getPreview();
			await expect(preview).toBeAttached();

			await n8n.executions.getExecutionItems().nth(2).click();
			await expect(preview).toBeAttached();

			await n8n.executions.getExecutionItems().nth(4).click();
			await expect(preview).toBeAttached();

			await n8n.executions.getExecutionItems().nth(6).click();
			await expect(preview).toBeAttached();

			await n8n.page.goBack();
			await expect(preview).toBeAttached();

			await n8n.page.goBack();
			await expect(preview).toBeAttached();

			await n8n.page.goBack();
			await expect(preview).toBeAttached();

			await n8n.page.goBack();

			await expect(n8n.page).not.toHaveURL(/\/executions/);
			await expect(n8n.page).toHaveURL(/\/workflow\//);
			await expect(n8n.canvas.canvasPane()).toBeVisible();
		});
	});

	test.describe('execution timing', () => {
		test('should preserve execution start time for standard workflow @engine:v2', async ({
			api,
		}) => {
			const { webhookPath, workflowId, createdWorkflow } =
				await api.workflows.importWorkflowFromFile('simple-webhook-test.json');

			await api.workflows.activate(workflowId, createdWorkflow.versionId!);

			const webhookResponse = await api.webhooks.trigger(`/webhook/${webhookPath}`, {
				method: 'POST',
				data: {},
			});
			expect(webhookResponse.ok()).toBe(true);

			const execution = await api.workflows.waitForExecution(workflowId, 10000);
			const originalStartedAt = execution.startedAt;

			const finalExecution = await api.workflows.getExecution(execution.id);
			expect(finalExecution.startedAt).toBe(originalStartedAt);
		});

		test('should preserve execution start time after resuming from wait node', async ({ api }) => {
			const { webhookPath, workflowId, createdWorkflow } =
				await api.workflows.importWorkflowFromFile('cat-1854-wait-execution-history.json');

			await api.workflows.activate(workflowId, createdWorkflow.versionId!);

			const webhookResponse = await api.webhooks.trigger(`/webhook/${webhookPath}`);
			expect(webhookResponse.ok()).toBe(true);

			const execution = await api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);
			const originalStartedAt = execution.startedAt;

			const fullExecution = await api.workflows.getExecution(execution.id);
			const executionData = flatted.parse(fullExecution.data);
			const resumeUrl = new URL(
				executionData.resultData.runData['Capture Resume URL'][0].data.main[0][0].json
					.resumeUrl as string,
			);

			const resumeResponse = await api.webhooks.trigger(`${resumeUrl.pathname}${resumeUrl.search}`);
			expect(resumeResponse.ok()).toBe(true);

			await api.workflows.waitForExecution(workflowId, 15000);

			await expect(async () => {
				const completedExecution = await api.workflows.getExecution(execution.id);
				expect(completedExecution.startedAt).toBe(originalStartedAt);
			}).toPass();
		});
	});

	test.describe('when new workflow is not saved', () => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
		});

		test('should open executions tab', async ({ n8n }) => {
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getExecutionsSidebar()).toBeVisible();
			await expect(n8n.executions.getExecutionsEmptyList()).toBeVisible();
			await expect(n8n.executions.getNoTriggerContent()).toBeVisible();

			await n8n.executions.getAddFirstStepButton().click();
			await n8n.canvas.nodeCreatorItemByName('Trigger manually').click();

			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getExecutionsSidebar()).toBeVisible();
			await expect(n8n.executions.getExecutionsEmptyList()).toBeVisible();
			await expect(n8n.executions.getNoContent()).toBeVisible();

			await n8n.canvas.waitForWorkflowSaved();
			await n8n.page.waitForURL(/\/workflow\/.+\/executions$/);
		});
	});
});
