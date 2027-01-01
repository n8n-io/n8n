import type { SimulatorModel } from '@/modules/agents/simulation/tool-simulation.contracts';

/** A usable model of the agent under test. It calls no model. */
export function simulatorModel(overrides: Partial<SimulatorModel> = {}): SimulatorModel {
	return {
		isUsable: async () => true,
		resolve: async () => ({ id: 'anthropic/agent-model', apiKey: 'agent-key' }),
		fetch: vi.fn(),
		plain: true,
		hasBudget: async () => true,
		guardrails: async () => undefined,
		run: async (call) => await call(),
		...overrides,
	};
}
