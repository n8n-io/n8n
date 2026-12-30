import { nanoid } from 'nanoid';

import {
	builderWizardRequirements,
	createBuilderStreamingResponse,
	createBuilderResponseWithPlaceholderAndTelegram,
	createBuilderFollowUpWithInsertedNode,
	createBuilderResponseTwoCards,
} from '../../../config/ai-builder-wizard-fixtures';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Builder Setup Wizard @auth:owner @ai',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		let projectId: string;

		test.beforeEach(async ({ n8n, setupRequirements }) => {
			await setupRequirements(builderWizardRequirements);

			await n8n.page.route('**/rest/ai/build/credits', async (route) => {
				await route.fulfill({
					contentType: 'application/json',
					body: JSON.stringify({ data: { creditsQuota: 100, creditsClaimed: 0 } }),
				});
			});

			await n8n.page.route('**/rest/ai/sessions', async (route) => {
				await route.fulfill({
					contentType: 'application/json',
					body: JSON.stringify({ data: [] }),
				});
			});

			await n8n.page.route('**/rest/credentials/test', async (route) => {
				if (route.request().method() === 'POST') {
					await route.fulfill({
						contentType: 'application/json',
						body: JSON.stringify({ data: { status: 'OK', message: 'Tested successfully' } }),
					});
				} else {
					await route.continue();
				}
			});

			projectId = await n8n.start.fromNewProjectBlankCanvas();
		});

		// --- Follow-up behavior ---

		test('should reset to first incomplete card after AI updates workflow', async ({ n8n }) => {
			const { builderWizardComposer: bw } = n8n;
			const wiz = n8n.aiBuilder.wizard;

			// 2 visible cards: Slack (card 1) + Telegram (card 2)
			await bw.mockBuilderStream(createBuilderResponseTwoCards());
			await bw.mockAutosave();
			await bw.triggerWorkflowGeneration();

			await test.step('should disable per-card execute button when credentials are missing', async () => {
				await expect(wiz.getWizard()).toBeVisible();
				await expect(wiz.getCardTitle('Slack')).toBeVisible();
				await expect(wiz.getStepIndicator(1, 2)).toBeVisible();
				await expect(wiz.getExecuteStepButton()).toBeDisabled();
			});

			await test.step('should allow stepping through cards in both directions', async () => {
				await wiz.getNextButton().click();
				await expect(wiz.getCardTitle('Telegram')).toBeVisible();
				await expect(wiz.getStepIndicator(2, 2)).toBeVisible();

				await wiz.getPrevButton().click();
				await expect(wiz.getCardTitle('Slack')).toBeVisible();
				await expect(wiz.getStepIndicator(1, 2)).toBeVisible();
			});

			// Navigate to Telegram (card 2/2)
			await bw.navigateToCard('Telegram');
			await expect(wiz.getCardTitle('Telegram')).toBeVisible();
			await expect(wiz.getStepIndicator(2, 2)).toBeVisible();

			// Send follow-up with the same structure (both cards still incomplete)
			await bw.remockBuilderStream(createBuilderResponseTwoCards());
			await bw.sendFollowUpMessage('Adjust the workflow');
			await n8n.aiAssistant.waitForStreamingComplete();

			// Wizard should reset to Slack (first incomplete card), not stay on Telegram
			await expect(wiz.getCardTitle('Slack')).toBeVisible({ timeout: 5000 });
			await expect(wiz.getStepIndicator(1, 2)).toBeVisible();
		});

		test('should land on new incomplete card when follow-up inserts a node', async ({ n8n }) => {
			const { builderWizardComposer: bw } = n8n;
			const wiz = n8n.aiBuilder.wizard;

			await bw.mockBuilderStream(createBuilderStreamingResponse());
			await bw.mockAutosave();
			await bw.triggerWorkflowGeneration();

			// Follow-up inserts Telegram between trigger and Slack.
			// After filter: Telegram + Slack = 2 cards.
			await bw.remockBuilderStream(createBuilderFollowUpWithInsertedNode());
			await bw.sendFollowUpMessage('Add a Telegram notification before Slack');
			await n8n.aiAssistant.waitForStreamingComplete();

			// Wizard should land on Telegram (first incomplete card in execution order)
			await expect(wiz.getCardTitle('Telegram')).toBeVisible({ timeout: 5000 });
			await expect(wiz.getStepIndicator(1, 2)).toBeVisible();
		});

		// --- Placeholder parameter handling ---

		test('should not complete a card with credential alone when parameters are required', async ({
			n8n,
			api,
		}) => {
			await api.credentials.createCredential({
				name: `Slack Test ${nanoid()}`,
				type: 'slackApi',
				data: { accessToken: 'xoxb-test-token' },
				projectId,
			});

			const { builderWizardComposer: bw } = n8n;
			const wiz = n8n.aiBuilder.wizard;

			// 2-card fixture with placeholder so navigating triggers clearing.
			// Execution order: Telegram (card 1) → Slack with placeholder (card 2).
			await bw.mockBuilderStream(createBuilderResponseWithPlaceholderAndTelegram());

			await bw.triggerWorkflowGeneration();

			// Navigate to Slack card (triggers placeholder clearing)
			await bw.navigateToCard('Slack');

			await test.step('should show placeholder parameters', async () => {
				await expect(wiz.getParameterInput('text')).toBeVisible();
			});

			// Credential is auto-applied, but the text parameter is empty (placeholder was cleared).
			// Card should NOT be complete — both credential AND parameters are required.
			await expect(wiz.getCompleteCheck()).not.toBeVisible();
		});
	},
);
