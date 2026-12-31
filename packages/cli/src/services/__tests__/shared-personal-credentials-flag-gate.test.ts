import { AGENTS_SHARED_PERSONAL_CREDENTIALS_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import { SharedPersonalCredentialsFlagGate } from '../shared-personal-credentials-flag-gate';

function setup(
	options: {
		sharedPersonalCredentialsEnabled?: boolean;
		flagValue?: boolean | string | undefined;
	} = {},
) {
	const agentsConfig = mock<AgentsConfig>({
		sharedPersonalCredentialsEnabled: options.sharedPersonalCredentialsEnabled ?? false,
	});
	const postHogClient = mock<PostHogClient>();
	postHogClient.getFeatureFlagForInstance.mockResolvedValue(options.flagValue);

	const service = new SharedPersonalCredentialsFlagGate(agentsConfig, postHogClient);

	return { service, postHogClient };
}

describe('SharedPersonalCredentialsFlagGate', () => {
	it('enables the feature when the PostHog instance flag is true and the env var is off', async () => {
		const { service, postHogClient } = setup({ flagValue: true });

		expect(await service.isEnabled()).toBe(true);
		expect(await service.isFlagEnabled()).toBe(true);
		expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
			AGENTS_SHARED_PERSONAL_CREDENTIALS_FLAG,
		);
	});

	it('leaves the feature off when the PostHog instance flag is false', async () => {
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

	it('allows the env var to enable the feature without calling PostHog', async () => {
		const { service, postHogClient } = setup({
			sharedPersonalCredentialsEnabled: true,
			flagValue: false,
		});

		expect(await service.isEnabled()).toBe(true);
		expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});
});
