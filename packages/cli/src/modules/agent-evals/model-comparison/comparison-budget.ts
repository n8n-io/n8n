import { budgetMonthKey } from '@n8n/agents';
import { Service } from '@n8n/di';

import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { AgentSpendLedger } from '@/modules/agents/budget-guardrail';

export const BUDGET_USED_UP =
	'The monthly budget of the agent is used up. Raise the budget or wait for the next month.';

/**
 * The monthly budget of an agent, as a comparison sees it. Replays run on the preview path, so they
 * count against the budget of the agent like a preview chat.
 */
@Service()
export class ComparisonBudget {
	constructor(
		private readonly agentConfig: AgentConfigService,
		private readonly ledger: AgentSpendLedger,
	) {}

	/** The USD left of the monthly budget. `null` when the agent has no monthly budget. */
	async remainingUsd(agentId: string, projectId: string): Promise<number | null> {
		const config = await this.agentConfig.getConfig(agentId, projectId);
		const budget = config.config?.guardrails?.budget;
		if (budget?.enabled !== true || budget.monthlyBudgetUsd === undefined) return null;
		const spent = await this.ledger.read(budgetMonthKey(agentId));
		return budget.monthlyBudgetUsd - spent;
	}

	/** `true` when the agent has a monthly budget and nothing is left of it. */
	async isUsedUp(agentId: string, projectId: string): Promise<boolean> {
		const remaining = await this.remainingUsd(agentId, projectId);
		return remaining !== null && remaining <= 0;
	}
}
