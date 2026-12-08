import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { PackagedAiGym } from '../gym/packaged-ai-gym';
import { registerGymSimulationBackend } from '../gym/register-gym-simulation-backend';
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
	let ready: MockInstance<PackagedAiGym['ready']>;

	beforeEach(() => {
		ready = vi.spyOn(PackagedAiGym.prototype, 'ready');
	});

	afterEach(() => {
		Container.reset();
		loadAiGym.mockClear();
	});

	it('keeps the LLM mock when it is selected and binds no Gym', () => {
		const { registry, gymProvider } = setup('llm-mock');

		registerGymSimulationBackend();

		expect(registry.get()).toBe(llmMock);
		expect(gymProvider.get()).toBeUndefined();
		expect(loadAiGym).not.toHaveBeenCalled();
	});

	it('serves test chats from the packaged Gym by default', () => {
		const { registry, gymProvider } = setup(new AgentsConfig().simulationBackend);

		registerGymSimulationBackend();

		expect(registry.get()).toBeInstanceOf(GymSimulationBackend);
		expect(gymProvider.get()).toBeInstanceOf(PackagedAiGym);
		expect(loadAiGym).not.toHaveBeenCalled();
	});

	it.each(['worker', 'webhook'] as const)(
		'binds no Gym on a %s, where no test chat runs',
		(instanceType) => {
			const { registry, gymProvider } = setup('gym', instanceType);

			registerGymSimulationBackend();

			expect(registry.get()).toBeInstanceOf(GymSimulationBackend);
			expect(gymProvider.get()).toBeUndefined();
			expect(ready).not.toHaveBeenCalled();
		},
	);

	it('does not load the Gym package until a test chat needs it', () => {
		setup('gym');

		registerGymSimulationBackend();

		expect(ready).not.toHaveBeenCalled();
		expect(loadAiGym).not.toHaveBeenCalled();
	});
});
