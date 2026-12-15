import { AGENTS_APPROVALS_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import { AgentApprovalsFlagGate } from '../agent-approvals-flag-gate';

function setup(
	options: {
		humanReviewEnabled?: boolean;
		flagValue?: boolean | string | undefined;
	} = {},
) {
	const agentsConfig = mock<AgentsConfig>({
		humanReviewEnabled: options.humanReviewEnabled ?? false,
	});
	const postHogClient = mock<PostHogClient>();
	postHogClient.getFeatureFlagForInstance.mockResolvedValue(options.flagValue);

	const service = new AgentApprovalsFlagGate(agentsConfig, postHogClient);

	return { service, postHogClient };
}

describe('AgentApprovalsFlagGate', () => {
	it('enables approvals when the PostHog instance flag is true and the env var is off', async () => {
		const { service, postHogClient } = setup({ flagValue: true });

		expect(await service.isEnabled()).toBe(true);
		expect(await service.isFlagEnabled()).toBe(true);
		expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(AGENTS_APPROVALS_FLAG);
	});

	it('leaves approvals off when the PostHog instance flag is false', async () => {
		const { service } = setup({ flagValue: false });

		expect(await service.isEnabled()).toBe(false);
		expect(await service.isFlagEnabled()).toBe(false);
	});

	it('treats a non-true PostHog value as disabled', async () => {
		const { service } = setup({ flagValue: 'control' });

		expect(await service.isFlagEnabled()).toBe(false);
	});

	it('returns false when the PostHog lookup rejects', async () => {
		const { service, postHogClient } = setup();
		postHogClient.getFeatureFlagForInstance.mockRejectedValue(new Error('PostHog unavailable'));

		expect(await service.isFlagEnabled()).toBe(false);
	});

	it('allows the env var to enable approvals without calling PostHog', async () => {
		const { service, postHogClient } = setup({
			humanReviewEnabled: true,
			flagValue: false,
		});

		expect(await service.isEnabled()).toBe(true);
		expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});
});
