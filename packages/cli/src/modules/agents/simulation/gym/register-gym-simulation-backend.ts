import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { AgentSimulationGymProvider } from './agent-simulation-gym';
import { GymSimulationBackend } from './gym-simulation-backend';
import { PackagedAiGym } from './packaged-ai-gym';
import { TsAiGym } from './ts-ai-gym';

/**
 * Serve agent test chats from the TypeScript AI Gym when `N8N_AGENTS_SIMULATION_BACKEND=gym-ts`
 * (the default). The Zig AI Gym (`PackagedAiGym`) stays in the code but is unplugged: only `gym`
 * binds it. The instance AI module registers the LLM mock only for `llm-mock`, so the order of the
 * two modules does not matter. The backend blocks every simulated call when the Gym is not bound
 * or does not load. It never falls back to the LLM mock.
 *
 * Only a main binds the Gym: test chats run on the main, and a tenant lives in the memory of the
 * process that opened it. The Gym package loads on the first use, not here.
 */
export function registerGymSimulationBackend(): void {
	const backend = Container.get(AgentsConfig).simulationBackend;
	if (backend !== 'gym' && backend !== 'gym-ts') return;
	Container.get(SimulationBackendRegistry).register(Container.get(GymSimulationBackend));
	if (Container.get(InstanceSettings).instanceType !== 'main') return;
	const gym = backend === 'gym-ts' ? Container.get(TsAiGym) : Container.get(PackagedAiGym);
	Container.get(AgentSimulationGymProvider).bind(gym);
}
