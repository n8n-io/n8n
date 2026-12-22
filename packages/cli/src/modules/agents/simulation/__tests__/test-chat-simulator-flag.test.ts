import { AGENT_TEST_CHAT_SIMULATOR_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import type { FeatureFlagPayloads, FeatureFlags } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { TestChatSimulatorFlag } from '../test-chat-simulator-flag';

const user = mock<User>({ id: 'user-1' });

function setup({
	variant,
	payload,
	override,
	multiMain = false,
}: {
	variant?: FeatureFlags[string];
	payload?: FeatureFlagPayloads[string];
	override?: AgentsConfig['simulationBackend'];
	multiMain?: boolean;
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
		mock<InstanceSettings>({ isMultiMain: multiMain }),
	);
	return { flag, postHogClient };
}

describe('TestChatSimulatorFlag', () => {
	describe('without the flag', () => {
		it('picks the AI Gym with all providers on a single main', async () => {
			await expect(setup().flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		});

		it('picks the LLM mock on a multi-main setup', async () => {
			const { flag } = setup({ multiMain: true });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
		});
	});

	describe.each([true, 'control', ''])('with the unknown flag value %j', (variant) => {
		it('picks the AI Gym with all providers on a single main', async () => {
			const { flag } = setup({ variant, payload: { providers: ['slack'] } });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		});

		it('picks the LLM mock on a multi-main setup', async () => {
			const { flag } = setup({ variant, multiMain: true });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
		});
	});

	it.each([false, true])(
		'picks the LLM mock for the llm-mock variant (multi-main: %j)',
		async (multiMain) => {
			const { flag } = setup({ variant: 'llm-mock', multiMain });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'llm-mock' });
		},
	);

	it.each([false, true])(
		'picks the AI Gym with all providers for the gym variant without a payload (multi-main: %j)',
		async (multiMain) => {
			const { flag } = setup({ variant: 'gym', multiMain });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		},
	);

	it.each([{ providers: ['slack'] }, JSON.stringify({ providers: ['slack'] })])(
		'limits the AI Gym to the providers of the payload %j',
		async (payload) => {
			const { flag } = setup({ variant: 'gym', payload });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym', providers: ['slack'] });
		},
	);

	it('limits the AI Gym to the providers of the payload on a multi-main setup', async () => {
		const { flag } = setup({ variant: 'gym', payload: { providers: ['slack'] }, multiMain: true });

		await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym', providers: ['slack'] });
	});

	it.each([{ providers: [] }, { providers: 'slack' }, 'not json'])(
		'ignores the payload %j of another shape',
		async (payload) => {
			const { flag } = setup({ variant: 'gym', payload });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: 'gym' });
		},
	);

	it.each([
		{ override: 'llm-mock', variant: 'gym', multiMain: false },
		{ override: 'llm-mock', variant: undefined, multiMain: false },
		{ override: 'gym', variant: 'llm-mock', multiMain: false },
		{ override: 'gym', variant: undefined, multiMain: true },
	] as const)(
		'lets the operator setting $override win over the flag $variant (multi-main: $multiMain)',
		async ({ override, variant, multiMain }) => {
			const { flag, postHogClient } = setup({ override, variant, multiMain });

			await expect(flag.pick(user)).resolves.toEqual({ simulator: override });
			expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
		},
	);
});
