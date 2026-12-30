import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';
import type { n8nPage } from '../../../../pages/n8nPage';

const SCHEDULE_TRIGGER_NODE_NAME = 'Schedule Trigger';

test.describe(
	'Workflow Production Checklist',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		const openUnpublishedWorkflow = async (n8n: n8nPage): Promise<string> => {
			const { id } = await n8n.api.workflows.createWorkflow({
				name: `Checklist ${nanoid(8)}`,
				nodes: [
					{
						id: nanoid(),
						name: SCHEDULE_TRIGGER_NODE_NAME,
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.2,
						position: [0, 0],
						parameters: { rule: { interval: [{}] } },
					},
				],
				connections: {},
			});
			await n8n.start.fromExistingWorkflow(id);
			return id;
		};

		test('should guide the user through the checklist of a published workflow', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			const popover = n8n.canvas.getProductionChecklistPopover();
			const errorAction = n8n.canvas.getErrorActionItem();
			const timeSavedAction = n8n.canvas.getTimeSavedActionItem();

			await test.step('should show suggested actions automatically when workflow is first published', async () => {
				await n8n.canvas.clickWorkflowMenu();
				await expect(n8n.workflowMenu.getSettingsItem()).toBeVisible();
				await expect(n8n.canvas.getProductionChecklistMenuItem()).toBeHidden();
				await n8n.page.keyboard.press('Escape');
				await expect(n8n.workflowMenu.getSettingsItem()).toBeHidden();

				await n8n.canvas.addNode(SCHEDULE_TRIGGER_NODE_NAME, { closeNDV: true });
				await n8n.canvas.publishWorkflow();
				await expect(n8n.workflowActivationModal.getModal()).toBeVisible();
				await n8n.workflowActivationModal.close();

				await expect(popover).toBeVisible();
				await expect(errorAction).toBeVisible();
				await expect(timeSavedAction).toBeVisible();
			});

			await test.step('should keep the checklist available after closing it', async () => {
				// The close button only dismisses the popover; nothing is persisted
				await n8n.canvas.closeProductionChecklist();
				await expect(popover).toBeHidden();

				await n8n.canvas.openProductionChecklist();
				await expect(errorAction).toBeVisible();
				await expect(timeSavedAction).toBeVisible();

				await n8n.page.keyboard.press('Escape');
				await expect(popover).toBeHidden();
				await n8n.canvas.openProductionChecklist();
				await expect(popover).toBeVisible();
			});

			await test.step('should open workflow settings modal when error workflow action is clicked', async () => {
				await errorAction.click();
				await expect(n8n.workflowSettingsModal.getModal()).toBeVisible();
				await expect(n8n.workflowSettingsModal.getErrorWorkflowField()).toBeVisible();
				await n8n.page.keyboard.press('Escape');
				await expect(n8n.workflowSettingsModal.getModal()).toBeHidden();
			});

			await test.step('should allow ignoring individual actions', async () => {
				await n8n.canvas.openProductionChecklist();
				await expect(errorAction).toBeVisible();
				await n8n.canvas.ignoreProductionChecklistAction();
				await expect(errorAction).toBeHidden();
				await expect(timeSavedAction).toBeVisible();
			});

			await test.step('should not reopen the checklist automatically after a page reload', async () => {
				await n8n.canvas.trackProductionChecklistOpens();
				const publicationStatusLoaded = n8n.canvas.waitForPublicationStatusResponse();
				await n8n.page.reload();
				await publicationStatusLoaded;
				await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();

				// The auto-open waits for the publication status and the settings cache. The menu item
				// needs the cache too, so once it shows, the auto-open has made its decision.
				await n8n.canvas.clickWorkflowMenu();
				await expect(n8n.canvas.getProductionChecklistMenuItem()).toBeVisible();
				// Opening the menu closes the checklist, so check whether it showed at any time
				expect(await n8n.canvas.wasProductionChecklistOpened()).toBe(false);
			});

			await test.step('should keep the ignored action hidden after a page reload', async () => {
				await n8n.canvas.getProductionChecklistMenuItem().click();
				await expect(timeSavedAction).toBeVisible();
				await expect(errorAction).toBeHidden();
			});
		});

		test('should allow ignoring all actions for all workflows with confirmation', async ({
			n8n,
		}) => {
			await openUnpublishedWorkflow(n8n);
			await n8n.canvas.publishWorkflow();
			await expect(n8n.workflowActivationModal.getModal()).toBeVisible();
			await n8n.workflowActivationModal.close();

			await expect(n8n.canvas.getProductionChecklistPopover()).toBeVisible();

			await n8n.canvas.clickProductionChecklistIgnoreAll();
			await n8n.canvas.confirmIgnoreAllForAllWorkflows();

			await expect(n8n.canvas.getProductionChecklistPopover()).toBeHidden();
			await n8n.canvas.clickWorkflowMenu();
			await expect(n8n.canvas.getProductionChecklistMenuItem()).toBeHidden();
			await n8n.page.keyboard.press('Escape');

			// Another workflow does not show the checklist on its first publish
			const secondWorkflowId = await openUnpublishedWorkflow(n8n);
			await n8n.canvas.publishWorkflow();

			// The editor saves the first activation date after it decides whether to open the checklist
			await expect
				.poll(async () => await n8n.canvas.getChecklistFirstActivatedAt(secondWorkflowId))
				.toBeDefined();
			await expect(n8n.canvas.getProductionChecklistPopover()).toBeHidden();
			await n8n.canvas.clickWorkflowMenu();
			await expect(n8n.canvas.getProductionChecklistMenuItem()).toBeHidden();
		});
	},
);
