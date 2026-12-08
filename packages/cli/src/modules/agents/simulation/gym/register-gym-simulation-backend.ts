import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { AgentSimulationGymProvider } from './agent-simulation-gym';
import { GymSimulationBackend } from './gym-simulation-backend';
import { PackagedAiGym } from './packaged-ai-gym';

/**
 * Serve agent test chats from the in-process AI Gym when `N8N_AGENTS_SIMULATION_BACKEND=gym`.
 * The instance AI module registers the LLM mock as the fallback of the Gym, so the order of the
 * two modules does not matter. The backend uses the fallback for a call the Gym cannot serve, and
 * for every call when the Gym is not bound or does not load.
 *
 * Only a main binds the Gym: test chats run on the main, and a tenant lives in the memory of the
 * process that opened it. The main starts to load the Gym package and its native addon at once,
 * so a load failure shows in the server log at startup, not at the first test chat.
 */
export function registerGymSimulationBackend(): void {
	if (Container.get(AgentsConfig).simulationBackend !== 'gym') return;
	Container.get(SimulationBackendRegistry).register(Container.get(GymSimulationBackend));
	if (Container.get(InstanceSettings).instanceType !== 'main') return;
	const gym = Container.get(PackagedAiGym);
	Container.get(AgentSimulationGymProvider).bind(gym);
	// The Gym logs the cause of a failure itself. A failed load is final until a restart.
	void gym.ready().catch(() => {});
}
