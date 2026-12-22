import { GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { GatewayActionsFlagGate } from '../gateway-actions-flag-gate';

describe('GatewayActionsFlagGate', () => {
	let postHogClient: Mocked<PostHogClient>;
	let gate: GatewayActionsFlagGate;

	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		postHogClient = mock<PostHogClient>();
		gate = new GatewayActionsFlagGate(postHogClient);
	});

	it('is enabled for the variant group', async () => {
		postHogClient.getFeatureFlags.mockResolvedValue({
			[GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG]: 'variant',
		});

		expect(await gate.isEnabled(user)).toBe(true);
		expect(postHogClient.getFeatureFlags).toHaveBeenCalledWith(user);
	});

	it.each(['control', true])('is disabled when the flag is %s', async (value) => {
		postHogClient.getFeatureFlags.mockResolvedValue({
			[GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG]: value,
		});

		expect(await gate.isEnabled(user)).toBe(false);
	});

	it('is disabled when the flag is absent', async () => {
		postHogClient.getFeatureFlags.mockResolvedValue({});

		expect(await gate.isEnabled(user)).toBe(false);
	});
});
