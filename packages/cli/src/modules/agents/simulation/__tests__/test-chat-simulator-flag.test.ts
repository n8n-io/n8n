import { AGENT_TEST_CHAT_SIMULATOR_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import type { FeatureFlagPayloads, FeatureFlags } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { TestChatSimulatorFlag } from '../test-chat-simulator-flag';

const user = mock<User>({ id: 'user-1' });

function setup({
	variant,
	payload,
	override,
}: {
	variant?: FeatureFlags[string];
	payload?: FeatureFlagPayloads[string];
	override?: AgentsConfig['simulationBackend'];
} = {}) {
	const postHogClient = mock<PostHogClient>();
	// `PostHogClient` gives empty flags for a user without flags and when PostHog is down.
	postHogClient.getFeatureFlagsAndPayloads.mockResolvedValue({
		featureFlags: variant === undefined ? {} : { [AGENT_TEST_CHAT_SIMULATOR_FLAG]: variant },
		featureFlagPayloads: payload === undefined ? {} : { [AGENT_TEST_CHAT_SIMULATOR_FLAG]: payload },
	});
	const flag = new TestChatSimulatorFlag(
		postHogClient,
		mock<AgentsConfig>({ simulationBackend: override }),
	);
	return { flag, postHogClient };
}

describe('TestChatSimulatorFlag', () => {
	it('picks the AI Gym with all providers without the flag', async () => {
		await expect(setup().flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
	});

	it.each([true, 'control', ''])(
		'picks the AI Gym with all providers for the unknown flag value %j',
		async (variant) => {
			const { flag } = setup({ variant, payload: { providers: ['slack'] } });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		},
	);

	it('picks the LLM mock for the llm-mock variant', async () => {
		const { flag } = setup({ variant: 'llm-mock' });

		await expect(flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
	});

	it('picks the AI Gym with all providers for the gym variant without a payload', async () => {
		const { flag } = setup({ variant: 'gym' });

		await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
	});

	it.each([{ providers: ['slack'] }, JSON.stringify({ providers: ['slack'] })])(
		'limits the AI Gym to the providers of the payload %j',
		async (payload) => {
			const { flag } = setup({ variant: 'gym', payload });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym', providers: ['slack'] });
		},
	);

	it.each([{ providers: [] }, { providers: 'slack' }, 'not json'])(
		'ignores the payload %j of another shape',
		async (payload) => {
			const { flag } = setup({ variant: 'gym', payload });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		},
	);

	it.each([
		{ override: 'llm-mock', variant: 'gym' },
		{ override: 'llm-mock', variant: undefined },
		{ override: 'gym', variant: 'llm-mock' },
		{ override: 'gym', variant: undefined },
	] as const)(
		'lets the operator setting $override win over the flag $variant',
		async ({ override, variant }) => {
			const { flag, postHogClient } = setup({ override, variant });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: override });
			expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
		},
	);
});
