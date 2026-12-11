import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { registerGymSimulationBackend } from '../gym/register-gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type { SimulationBackend } from '../tool-simulation.contracts';

const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });

function setup(instanceType: InstanceSettings['instanceType']) {
	Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType }));
	const registry = new SimulationBackendRegistry();
	Container.set(SimulationBackendRegistry, registry);
	registry.register(llmMock);
	return registry;
}

describe('registerGymSimulationBackend', () => {
	afterEach(() => Container.reset());

	it('registers the Gym next to the LLM mock', () => {
		const registry = setup('main');

		registerGymSimulationBackend();

		expect(registry.get('llm-mock')).toBe(llmMock);
		expect(registry.get('shared-simulation-layer')).toBeInstanceOf(GymSimulationBackend);
	});

	it('binds the TypeScript AI Gym on a main', () => {
		setup('main');

		registerGymSimulationBackend();

		expect(Container.get(AgentSimulationGymProvider).get()).toBeInstanceOf(TsAiGym);
	});

	it('binds no Gym on a worker', () => {
		setup('worker');

		registerGymSimulationBackend();

		expect(Container.get(AgentSimulationGymProvider).get()).toBeUndefined();
	});
});
