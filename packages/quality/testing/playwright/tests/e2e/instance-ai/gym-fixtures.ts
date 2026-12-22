import type { AnthropicTenant } from 'n8n-containers/services/gym';

import { test as base, expect } from '../../../fixtures/base';
import { instanceAiTestConfig, resetInstanceAi } from './fixtures';

export const test = base.extend<{ anthropic: AnthropicTenant }>({
	anthropic: [
		async ({ services, api, backendUrl }, use, testInfo) => {
			await resetInstanceAi(backendUrl, testInfo.title);
			await services.gym.withAnthropicTenant(async (tenant) => {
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
export const gymConfig = {
	timezoneId,
	capability: {
		...capability,
		services: ['gym', 'sandbox'],
		env: { ...capability.env, N8N_INSTANCE_AI_MODEL: '', N8N_INSTANCE_AI_MODEL_API_KEY: '' },
	},
} as const;
export { expect };
