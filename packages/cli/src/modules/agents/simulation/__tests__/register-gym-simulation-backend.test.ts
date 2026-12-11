import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { PackagedAiGym } from '../gym/packaged-ai-gym';
import { registerGymSimulationBackend } from '../gym/register-gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type { SimulationBackend } from '../tool-simulation.contracts';

const loadAiGym = vi.fn();
vi.mock('@n8n/ai-gym', () => {
	loadAiGym();
	return {};
});

const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });

function setup(
	simulationBackend: AgentsConfig['simulationBackend'],
	instanceType: InstanceSettings['instanceType'] = 'main',
) {
	Container.set(AgentsConfig, { simulationBackend } as AgentsConfig);
	Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType }));
	const logger = mockInstance(Logger);
	logger.scoped.mockReturnValue(logger);
	const registry = new SimulationBackendRegistry();
	Container.set(SimulationBackendRegistry, registry);
	registry.register(llmMock);
	return { registry, gymProvider: Container.get(AgentSimulationGymProvider) };
}

describe('registerGymSimulationBackend', () => {
	afterEach(() => {
		Container.reset();
		loadAiGym.mockClear();
	});

	it('keeps the LLM mock and binds no Gym when the LLM mock is selected', () => {
		const { registry, gymProvider } = setup('llm-mock');

		registerGymSimulationBackend();

		expect(registry.get()).toBe(llmMock);
		expect(gymProvider.get()).toBeUndefined();
	});

	it('replaces the LLM mock and binds the packaged Gym when the Gym is selected', () => {
		const { registry, gymProvider } = setup('gym');

		registerGymSimulationBackend();

		expect(registry.get()).toBeInstanceOf(GymSimulationBackend);
		expect(gymProvider.get()).toBeInstanceOf(PackagedAiGym);
	});

	it('binds the TypeScript Gym by default, without the packaged Gym', () => {
		const { registry, gymProvider } = setup(new AgentsConfig().simulationBackend);

		registerGymSimulationBackend();

		expect(registry.get()).toBeInstanceOf(GymSimulationBackend);
		expect(gymProvider.get()).toBeInstanceOf(TsAiGym);
		expect(loadAiGym).not.toHaveBeenCalled();
	});

	it.each(['worker', 'webhook'] as const)(
		'binds no Gym on a %s, where no test chat runs',
		(instanceType) => {
			const { registry, gymProvider } = setup('gym', instanceType);

			registerGymSimulationBackend();

			// Still no LLM mock: a simulated call on this process is blocked, not made up.
			expect(registry.get()).toBeInstanceOf(GymSimulationBackend);
			expect(gymProvider.get()).toBeUndefined();
		},
	);

	it('does not load the Gym package until a test chat needs it', () => {
		setup('gym');

		registerGymSimulationBackend();

		expect(loadAiGym).not.toHaveBeenCalled();
	});
});
