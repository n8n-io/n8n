import {
	simpleAssistantResponse,
	aiEnabledRequirements,
} from '../../../config/ai-assistant-fixtures';
import { HTTP_REQUEST_NODE_NAME } from '../../../config/constants';
import { test, expect } from '../../../fixtures/base';

type ChatRequestBody = {
	payload?: {
		type?: string;
		text?: string;
		question?: string;
		context?: Record<string, unknown>;
	};
};

test.describe(
	'AI Assistant::enabled',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test.describe('Support Chat', () => {
			test('should send the workflow context first, and again only after a change', async ({
				n8n,
				internalUrl,
				setupRequirements,
			}) => {
				await setupRequirements(aiEnabledRequirements);
				// Import the workflow through the API so it starts clean and saved.
				// This avoids UI-import autosave races between the first two messages.
				await n8n.start.fromImportedWorkflow('Simple_workflow_with_http_node.json');

				const chatRequests: ChatRequestBody[] = [];
				await n8n.page.route('**/rest/ai/chat', async (route) => {
					const body = route.request().postDataJSON() as ChatRequestBody;
					chatRequests.push(body);
					await route.fulfill({
						status: 200,
						contentType: 'application/json',
						body: JSON.stringify(simpleAssistantResponse),
					});
				});

				await n8n.aiAssistant.getAskAssistantCanvasActionButton().click();

				await n8n.aiAssistant.sendMessage('What is wrong with this workflow?', 'enter-key');
				await expect(n8n.aiAssistant.getChatMessagesAssistant()).toHaveCount(1);
				await n8n.aiAssistant.waitForStreamingComplete();
				const firstRequest = chatRequests.find(
					(request) => request.payload?.question === 'What is wrong with this workflow?',
				);
				expect(firstRequest?.payload?.context?.currentView).toBeDefined();
				expect(firstRequest?.payload?.context?.currentWorkflow).toBeDefined();

				await n8n.aiAssistant.sendMessage('And now?', 'enter-key');
				await expect(n8n.aiAssistant.getChatMessagesAssistant()).toHaveCount(2);
				const secondRequest = chatRequests.find((request) => request.payload?.text === 'And now?');
				expect(secondRequest).toBeDefined();
				const secondContext = secondRequest?.payload?.context;
				expect(secondContext?.currentWorkflow).toBeUndefined();
				await n8n.aiAssistant.waitForStreamingComplete();

				await n8n.canvas.openNode(HTTP_REQUEST_NODE_NAME);
				// Use the local health endpoint so execution does not depend on external network access.
				await n8n.ndv.setParameterInputValue('url', `${internalUrl}/healthz`);
				await n8n.ndv.close();
				// Wait for the run to finish and render node results on the canvas so the next message includes execution context.
				await n8n.executionsComposer.createExecutions(1);
				await expect(n8n.canvas.getAllNodeSuccessIndicators()).toHaveCount(2);

				await n8n.aiAssistant.sendMessage('What about now?', 'enter-key');
				await expect(n8n.aiAssistant.getChatMessagesAssistant()).toHaveCount(3);

				const thirdRequest = chatRequests.find(
					(request) => request.payload?.text === 'What about now?',
				);
				const thirdContext = thirdRequest?.payload?.context;
				expect(thirdContext?.currentWorkflow).toBeTruthy();
				expect(thirdContext?.executionData).toBeTruthy();
			});
		});
	},
);
