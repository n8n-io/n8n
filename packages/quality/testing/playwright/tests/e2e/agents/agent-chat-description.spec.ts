import type { AgentChatMessagesResponse, AgentN8nChatAgentDetails } from '@n8n/api-types';
import { nanoid } from 'nanoid';

import { setContextModuleSettings } from '../../../config/intercepts';
import { expect, test } from '../../../fixtures/base';

test.use({
	capability: {
		env: { N8N_ENABLED_MODULES: 'agents,instance-ai', TEST_ISOLATION: 'agent-chat-description' },
	},
});

test.describe(
	'Agent chat description and message typography',
	{ annotation: [{ type: 'owner', description: 'Agent' }] },
	() => {
		test.beforeEach(async ({ n8n, setupRequirements }) => {
			await setupRequirements({
				storage: {
					N8N_EXPERIMENT_OVERRIDES: JSON.stringify({ '125_agents_n8n_chat': 'variant-a' }),
				},
			});
			setContextModuleSettings(n8n.page.context(), {
				'instance-ai': { enabled: true, setupCompleted: true },
			});
		});

		test('wraps the full description on desktop and mobile', async ({ n8n, api }) => {
			const { id, name } = await api.projects.getMyPersonalProject();
			const text =
				'Turn completed work into clear release notes. Summarize the changes, explain why they matter, and flag anything users need to do before they upgrade.';
			const agent: AgentN8nChatAgentDetails = {
				id: nanoid(),
				name: 'Release notes assistant',
				description: text,
				project: { id, name },
				attachments: { image: false, pdf: false, audio: false },
				availableInChat: true,
				subAgents: [],
			};
			await n8n.page.route(`**/rest/agents/v2/n8n-chat/agents/${agent.id}`, async (route) => {
				await route.fulfill({ json: { data: agent } });
			});
			await n8n.page.setViewportSize({ width: 1536, height: 960 });
			await n8n.start.fromHome();
			await n8n.instanceAi.gotoAgentChat(agent.id);

			const description = n8n.instanceAi.agentChatEmptyState.getDescription();
			await expect(description).toHaveText(text);
			await n8n.page.evaluate(async () => {
				await document.fonts.ready;
			});
			// AGENT-1686: The full description must not fit on one line on a wide screen.
			expect(
				await description.evaluate((element) => {
					const range = document.createRange();
					range.selectNodeContents(element);
					return range.getClientRects().length;
				}),
			).toBeGreaterThan(1);
			expect(await description.evaluate((element) => element.clientWidth)).toBeLessThan(640);

			await n8n.page.setViewportSize({ width: 375, height: 667 });
			await expect(description).toBeInViewport({ ratio: 1 });
			expect(await description.evaluate((element) => element.scrollWidth)).toBe(
				await description.evaluate((element) => element.clientWidth),
			);
		});

		test('uses the chat font size for a completed plan reply', async ({ n8n, api, page }) => {
			const project = await api.projects.getMyPersonalProject();
			const agent: AgentN8nChatAgentDetails = {
				id: nanoid(),
				name: 'Release notes assistant',
				project: { id: project.id, name: project.name },
				attachments: { image: false, pdf: false, audio: false },
				availableInChat: true,
				subAgents: [],
			};
			const threadId = nanoid();
			const prompt = 'Summarize this week’s product updates.';
			const reply = 'The new activity view and project search are available now.';
			const history: AgentChatMessagesResponse = {
				openSuspensions: [],
				messages: [
					{
						id: 'prompt',
						role: 'user',
						executionId: 'turn',
						content: [{ type: 'text', text: prompt }],
					},
					{
						id: 'reply',
						role: 'assistant',
						executionId: 'turn',
						content: [
							{
								type: 'tool-call',
								toolName: 'close_plan',
								toolCallId: 'close',
								state: 'resolved',
								output: {
									planId: '11111111-1111-4111-8111-111111111111',
									revision: 2,
									closed: true,
									document: { title: 'Product updates', items: [] },
								},
							},
							{ type: 'text', text: reply },
						],
					},
				],
			};
			await page.route(`**/rest/agents/v2/n8n-chat/agents/${agent.id}`, async (route) => {
				await route.fulfill({ json: { data: agent } });
			});
			await page.route(
				(url) =>
					url.pathname ===
					`/rest/projects/${project.id}/agents/v2/${agent.id}/n8n-chat/${threadId}/messages`,
				async (route) => {
					await route.fulfill({ json: { data: history } });
				},
			);
			await n8n.start.fromHome();
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto(`/assistant/agents/${agent.id}/${threadId}`);

			const messages = page.getByRole('region', { name: 'Messages', exact: true });
			const userMessage = messages.getByText(prompt, { exact: true });
			const toolStep = messages.getByTestId('ai-activity-tool').getByText(/^Close plan/i);
			const taskReply = messages
				.locator('[data-testid="agent-chat-task-summary"]')
				.getByText(reply, { exact: true });
			await expect(userMessage).toHaveCSS('font-size', '16px');
			await expect(toolStep).toHaveCSS('font-size', '16px');
			await expect(taskReply).toHaveCSS('font-size', '16px');

			await page.setViewportSize({ width: 375, height: 667 });
			await expect(userMessage).toHaveCSS('font-size', '14px');
			await expect(toolStep).toHaveCSS('font-size', '14px');
			await expect(taskReply).toHaveCSS('font-size', '14px');
		});
	},
);
