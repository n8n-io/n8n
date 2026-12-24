import type { AgentJsonConfig } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { AgentConfigService } from '@/modules/agents/agent-config.service';
import type { AgentSpendLedger } from '@/modules/agents/budget-guardrail';

import { ComparisonBudget } from '../comparison-budget';

describe('ComparisonBudget', () => {
	const agentConfig = mock<AgentConfigService>();
	const ledger = mock<AgentSpendLedger>();
	const budget = () => new ComparisonBudget(agentConfig, ledger);

	const withBudget = (value: unknown) =>
		agentConfig.getConfig.mockResolvedValue({
			config: { guardrails: { budget: value } },
		} as unknown as AgentJsonConfig);

	beforeEach(() => {
		vi.clearAllMocks();
		ledger.read.mockResolvedValue(3);
	});

	it('gives what is left of the monthly budget of this month', async () => {
		withBudget({ enabled: true, monthlyBudgetUsd: 10 });

		expect(await budget().remainingUsd('agent-1', 'project-1')).toBe(7);
		expect(agentConfig.getConfig).toHaveBeenCalledWith('agent-1', 'project-1');
		expect(ledger.read).toHaveBeenCalledWith(expect.stringMatching(/^agent-1:\d{4}-\d{2}$/));
	});

	it.each([
		['no budget', undefined],
		['a turned off budget', { enabled: false, monthlyBudgetUsd: 10 }],
		['only a session cap', { enabled: true, sessionCostCapUsd: 1 }],
	])('gives no limit for an agent with %s', async (_name, value) => {
		withBudget(value);

		expect(await budget().remainingUsd('agent-1', 'project-1')).toBeNull();
		expect(await budget().isUsedUp('agent-1', 'project-1')).toBe(false);
		expect(ledger.read).not.toHaveBeenCalled();
	});

	it('says the budget is used up when the spend reaches it or goes over it', async () => {
		withBudget({ enabled: true, monthlyBudgetUsd: 3 });
		expect(await budget().isUsedUp('agent-1', 'project-1')).toBe(true);

		ledger.read.mockResolvedValue(4);
		expect(await budget().isUsedUp('agent-1', 'project-1')).toBe(true);
	});

	it('says the budget is not used up while some of it is left', async () => {
		withBudget({ enabled: true, monthlyBudgetUsd: 3.5 });

		expect(await budget().isUsedUp('agent-1', 'project-1')).toBe(false);
	});
});
