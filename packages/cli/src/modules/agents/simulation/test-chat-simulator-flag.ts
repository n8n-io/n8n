import { AGENT_TEST_CHAT_SIMULATOR_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { z } from 'zod';

import type { SimulationBackendId } from './tool-simulation.contracts';
import type { TestChatSimulatorChoice } from '../types/test-chat-simulator';

const payloadSchema = z.object({ providers: z.array(z.string().min(1)).min(1) });

/** The backend that serves each simulator. */
export const SIMULATOR_BACKENDS: Record<TestChatSimulatorChoice['simulator'], SimulationBackendId> =
	{
		'llm-mock': 'llm-mock',
		gym: 'shared-simulation-layer',
	};

/**
 * Picks the simulator of a new test chat. `N8N_AGENTS_SIMULATION_BACKEND` overrides the per-user
 * flag. The flag value `llm-mock` turns the AI Gym off. The value `gym` gives the AI Gym with the
 * providers of the payload. Without the flag, or with another value, the chat uses the AI Gym
 * with all built-in providers. A multi-main setup uses the LLM mock by default, because a test
 * chat across mains is not verified yet. `PostHogClient` caches the flag, applies
 * `N8N_FEATURE_FLAG_OVERRIDES` and gives no flags when PostHog is not available. Only a new
 * chat reads it: a chat keeps the simulator it saved.
 */
@Service()
export class TestChatSimulatorFlag {
	constructor(
		private readonly postHogClient: PostHogClient,
		private readonly agentsConfig: AgentsConfig,
		private readonly instanceSettings: InstanceSettings,
	) {}

	async pick(user: User): Promise<TestChatSimulatorChoice> {
		const override = this.agentsConfig.simulationBackend;
		if (override) return { simulator: override };
		const { featureFlags, featureFlagPayloads } =
			await this.postHogClient.getFeatureFlagsAndPayloads(user);
		const variant = featureFlags[AGENT_TEST_CHAT_SIMULATOR_FLAG];
		if (variant === 'llm-mock') return { simulator: 'llm-mock' };
		if (variant === 'gym') {
			const providers = providersOf(featureFlagPayloads[AGENT_TEST_CHAT_SIMULATOR_FLAG]);
			return providers ? { simulator: 'gym', providers } : { simulator: 'gym' };
		}
		return this.instanceSettings.isMultiMain ? { simulator: 'llm-mock' } : { simulator: 'gym' };
	}
}

/** `undefined` (all built-in providers) for no payload or a payload of another shape. */
function providersOf(payload: unknown): string[] | undefined {
	let value = payload;
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			return undefined;
		}
	}
	const parsed = payloadSchema.safeParse(value);
	return parsed.success ? parsed.data.providers : undefined;
}
