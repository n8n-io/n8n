import { workflowBuilderEnabledRequirements } from '../../../config/ai-builder-fixtures';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Workflow Builder @auth:owner @ai',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test('builds a workflow from an editable suggestion', async ({ n8n, setupRequirements }) => {
			await setupRequirements(workflowBuilderEnabledRequirements);
			await n8n.builderWizardComposer.mockBuilderStream();
			await n8n.start.fromBlankCanvas();
			await n8n.aiBuilder.waitForCanvasBuildEntry();
			await n8n.aiBuilder.getCanvasBuildWithAIButton().click();

			const input = n8n.aiAssistant.getChatInput();
			await expect(input).toBeEmpty();
			await n8n.aiBuilder.getSuggestionPills().first().click();
			await expect(input).toBeEditable();
			await expect(input).toHaveValue(/\S/);
			await input.press('Enter');

			await expect(n8n.aiAssistant.getChatMessagesUser().first()).toBeVisible();
			await n8n.aiAssistant.waitForStreamingComplete();
			const response = n8n.aiAssistant.getChatMessagesAssistant().filter({
				hasText: 'Schedule Trigger and Slack integration',
			});
			await expect(response).toBeVisible();
			await expect(n8n.canvas.nodeByName('Schedule Trigger')).toBeVisible();
			await expect(n8n.canvas.nodeByName('Slack')).toBeVisible();
			await expect(n8n.aiBuilder.getExecuteAndRefineButton()).toBeVisible();
		});
	},
);
