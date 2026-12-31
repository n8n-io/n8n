import {
	applyCodeDiffResponse,
	aiEnabledWithCodeDiffRequirements,
} from '../../../config/ai-assistant-fixtures';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'AI Assistant::enabled',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test.describe('Code Node Error Help', () => {
			test('should apply code diff to code node', async ({ n8n, setupRequirements }) => {
				await setupRequirements(aiEnabledWithCodeDiffRequirements);

				let applySuggestionCalls = 0;
				await n8n.page.route('**/rest/ai/chat/apply-suggestion', async (route) => {
					applySuggestionCalls += 1;
					await route.fulfill({
						status: 200,
						contentType: 'application/json',
						body: JSON.stringify(applyCodeDiffResponse),
					});
				});

				await n8n.canvas.openNode('Code');

				await n8n.ndv.execute();

				await n8n.aiAssistant.getNodeErrorViewAssistantButton().click();

				await expect(n8n.aiAssistant.getChatMessagesAll()).toHaveCount(2);
				await expect(n8n.aiAssistant.getCodeDiffs()).toHaveCount(1);
				await expect(n8n.aiAssistant.getApplyCodeDiffButtons()).toHaveCount(1);

				await n8n.aiAssistant.getApplyCodeDiffButtons().first().click();

				await expect(n8n.aiAssistant.getApplyCodeDiffButtons()).toHaveCount(0);
				await expect(n8n.aiAssistant.getUndoReplaceCodeButtons()).toHaveCount(1);
				await expect(n8n.aiAssistant.getCodeReplacedMessage()).toBeVisible();
				await expect(n8n.ndv.getCodeEditor()).toContainText('item.json.myNewField = 1');

				await n8n.aiAssistant.getUndoReplaceCodeButtons().first().click();

				await expect(n8n.aiAssistant.getApplyCodeDiffButtons()).toHaveCount(1);
				await expect(n8n.aiAssistant.getCodeReplacedMessage()).toHaveCount(0);
				expect(applySuggestionCalls).toBe(1);
				await expect(n8n.ndv.getCodeEditor()).toContainText('item.json.myNewField = 1aaa');

				await n8n.aiAssistant.getApplyCodeDiffButtons().first().click();

				await expect(n8n.ndv.getCodeEditor()).toContainText('item.json.myNewField = 1');
			});
		});
	},
);
