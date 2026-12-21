import type { AnthropicTenant } from 'n8n-containers/services/gym';

import { test as base, expect } from '../../../fixtures/base';
import { instanceAiTestConfig, resetInstanceAi } from './fixtures';

const test = base.extend<{ anthropic: AnthropicTenant }>({
	anthropic: [
		async ({ n8nContainer, api, backendUrl }, use, testInfo) => {
			await resetInstanceAi(backendUrl, testInfo.title);
			await n8nContainer.services.gym.withAnthropicTenant(async (tenant) => {
				await api.updateInstanceAiSettings({
					searchDisabled: true,
					modelName: 'claude-sonnet-4-6',
					modelConnection: { type: 'anthropicApi', data: { apiKey: tenant.token } },
				});
				try {
					await use(tenant);
				} finally {
					await api.updateInstanceAiSettings({ modelConnection: null, modelName: null });
				}
			});
		},
		{ auto: true },
	],
});

const { capability, timezoneId } = instanceAiTestConfig;
test.use({
	timezoneId,
	capability: {
		...capability,
		services: ['gym', 'sandbox'],
		env: { ...capability.env, N8N_INSTANCE_AI_MODEL: '', N8N_INSTANCE_AI_MODEL_API_KEY: '' },
	},
});

test.describe(
	'Instance AI chat basics',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test('should display empty state for new conversation', async ({ n8n }) => {
			await n8n.navigate.toInstanceAi();

			await expect(n8n.instanceAi.getChatInput()).toBeVisible();
			await expect(n8n.instanceAi.getSendButton()).toBeVisible();
		});

		test('should send message and receive assistant response', async ({ n8n, anthropic }) => {
			await n8n.navigate.toInstanceAi();

			const prompt = 'Hello, what can you help me with?';
			const reply = 'I can help you build workflows.';
			await anthropic.reply(prompt, reply);
			await n8n.instanceAi.sendMessage(prompt);

			await expect(n8n.instanceAi.getUserMessages().first()).toBeVisible();
			await n8n.instanceAi.waitForAssistantResponse(120_000);
			await expect(n8n.instanceAi.getAssistantMessages().first()).toBeVisible();
			await expect(n8n.instanceAi.getAssistantMessageText(reply)).toBeVisible();
		});

		test('should display user and assistant messages in timeline', async ({ n8n, anthropic }) => {
			await n8n.navigate.toInstanceAi();

			const prompt = 'Say hello back to me';
			const reply = 'Hello from the assistant.';
			await anthropic.reply(prompt, reply);
			await n8n.instanceAi.sendMessage(prompt);

			await expect(n8n.instanceAi.getUserMessages().first()).toContainText(prompt);
			await n8n.instanceAi.waitForAssistantResponse(120_000);
			await expect(n8n.instanceAi.getAssistantMessages().first()).toBeVisible();
			await expect(n8n.instanceAi.getAssistantMessageText(reply)).toBeVisible();
		});

		test('should persist messages after page reload', async ({ n8n, anthropic }) => {
			await n8n.navigate.toInstanceAi();

			const prompt = 'Remember this persistence message';
			const reply = 'I will remember this message.';
			await anthropic.reply(prompt, reply);
			await n8n.instanceAi.sendMessage(prompt);
			await n8n.instanceAi.waitForResponseComplete(120_000);
			await expect(n8n.page).toHaveURL(/\/assistant\/[^/]+$/);

			await n8n.page.reload();
			await expect(n8n.instanceAi.getChatInput()).toBeVisible({ timeout: 30_000 });

			await expect(n8n.instanceAi.getUserMessages().first()).toContainText(prompt, {
				timeout: 30_000,
			});
			await expect(n8n.instanceAi.getAssistantMessages().first()).toBeVisible({ timeout: 30_000 });
			await expect(n8n.instanceAi.getAssistantMessageText(reply)).toBeVisible();
		});
	},
);
