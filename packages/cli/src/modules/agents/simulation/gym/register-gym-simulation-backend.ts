import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { AgentSimulationGymProvider } from './agent-simulation-gym';
import { GymSimulationBackend } from './gym-simulation-backend';
import { TsAiGym } from './ts-ai-gym';

/**
 * Serve the agent test chats whose simulator is `gym` from the TypeScript AI Gym. The backend
 * blocks every simulated call when the Gym is not bound or does not load. It never falls back to
 * the LLM mock.
 *
 * Only a main binds the Gym: test chats run on the main, and a tenant lives in the memory of the
 * process that opened it. The Gym package loads on the first test chat, not here.
 */
export function registerGymSimulationBackend(): void {
	Container.get(SimulationBackendRegistry).register(Container.get(GymSimulationBackend));
	if (Container.get(InstanceSettings).instanceType !== 'main') return;
	Container.get(AgentSimulationGymProvider).bind(Container.get(TsAiGym));
}
