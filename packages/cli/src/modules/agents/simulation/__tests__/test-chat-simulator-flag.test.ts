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
	it('picks the LLM mock without the flag', async () => {
		await expect(setup().flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
	});

	it('picks the LLM mock for the control variant', async () => {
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

	it('lets the operator setting win over the flag', async () => {
		const { flag, postHogClient } = setup({ variant: 'gym', override: 'llm-mock' });

		await expect(flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
		expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
	});
});
