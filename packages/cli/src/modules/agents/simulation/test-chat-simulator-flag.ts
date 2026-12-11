import { AGENT_TEST_CHAT_SIMULATOR_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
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
 * flag. Without both, the chat uses the LLM mock. `PostHogClient` caches the flag and applies
 * `N8N_FEATURE_FLAG_OVERRIDES`. Only a new chat reads it: a chat keeps the simulator it saved.
 */
@Service()
export class TestChatSimulatorFlag {
	constructor(
		private readonly postHogClient: PostHogClient,
		private readonly agentsConfig: AgentsConfig,
	) {}

	async pick(user: User): Promise<TestChatSimulatorChoice> {
		const override = this.agentsConfig.simulationBackend;
		if (override) return { simulator: override };
		const { featureFlags, featureFlagPayloads } =
			await this.postHogClient.getFeatureFlagsAndPayloads(user);
		if (featureFlags[AGENT_TEST_CHAT_SIMULATOR_FLAG] !== 'gym') return { simulator: 'llm-mock' };
		const providers = providersOf(featureFlagPayloads[AGENT_TEST_CHAT_SIMULATOR_FLAG]);
		return providers ? { simulator: 'gym', providers } : { simulator: 'gym' };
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
