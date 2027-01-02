import { workflowBuilderEnabledRequirements } from '../../../config/ai-builder-fixtures';
import { test, expect } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';

// Helper to open workflow builder and click a specific suggestion pill
async function openBuilderAndClickSuggestion(n8n: n8nPage, suggestionText: string) {
	await n8n.canvas.waitForBlankCanvasReady();
	await n8n.aiBuilder.waitForCanvasBuildEntry();
	await n8n.aiBuilder.getCanvasBuildWithAIButton().click();
	await expect(n8n.aiAssistant.getAskAssistantChat()).toBeVisible();
	await expect(n8n.aiBuilder.getWorkflowSuggestions()).toBeVisible();

	// Wait for suggestions to load
	await n8n.aiBuilder.getSuggestionPills().first().waitFor({ state: 'visible' });

	// Find and click the specific suggestion pill by text
	const targetPill = n8n.aiBuilder.getSuggestionPills().filter({ hasText: suggestionText });
	await expect(targetPill).toBeVisible();
	await targetPill.click();

	// Suggestion pill already populated the input, just submit with Enter
	await n8n.aiAssistant.sendMessage('', 'enter-key');
}

// Enable proxy server for recording/replaying Anthropic API calls
test.use({
	capability: {
		services: ['proxy'],
		env: {
			N8N_AI_ANTHROPIC_KEY: 'sk-ant-test-key-for-mocked-tests',
		},
	},
});

test.describe(
	'Workflow Builder @auth:owner @ai',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test.beforeEach(async ({ setupRequirements, services }) => {
			await setupRequirements(workflowBuilderEnabledRequirements);
			await services.proxy.clearAllExpectations();
			await services.proxy.loadExpectations('workflow-builder');
		});

		test('should stop workflow generation and show task aborted message', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await openBuilderAndClickSuggestion(n8n, 'Daily weather report');

			await expect(n8n.aiAssistant.getChatMessagesUser().first()).toBeVisible();

			// Wait for stop button to be enabled (streaming has started)
			const stopButton = n8n.aiAssistant.getSendMessageButton();
			await expect(stopButton).toBeEnabled({ timeout: 30000 });

			await stopButton.click();

			// Verify "Task aborted" message appears (search by text, not test-id)
			await expect(n8n.aiBuilder.getTaskAbortedMessage()).toBeVisible();

			// Verify canvas returns to default state (no nodes added)
			const nodeCount = await n8n.canvas.getCanvasNodes().count();
			expect(nodeCount).toBe(0);

			// Verify the Build with AI button is still visible (canvas is back to default)
			await expect(n8n.aiBuilder.getCanvasBuildWithAIButton()).toBeVisible();
		});
	},
);
