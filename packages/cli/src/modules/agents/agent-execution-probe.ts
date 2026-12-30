import { Service } from '@n8n/di';

import type { AgentMetricsScope } from '@/events/maps/agent-metrics.event-map';

export interface AgentActiveExecutionCount extends AgentMetricsScope {
	count: number;
}

/**
 * Track executions in this process by execution ID. A repeated stop cannot
 * decrease the count below the actual number of running executions.
 */
@Service()
export class AgentExecutionProbe {
	private readonly active = new Map<string, AgentMetricsScope>();

	track(executionId: string, scope: AgentMetricsScope): void {
		this.active.set(executionId, scope);
	}

	untrack(executionId: string): void {
		this.active.delete(executionId);
	}

	activeCounts(): AgentActiveExecutionCount[] {
		const counts = new Map<string, AgentActiveExecutionCount>();
		for (const scope of this.active.values()) {
			const key = `${scope.agent}\u0000${scope.kind}`;
			const entry = counts.get(key);
			if (entry) entry.count++;
			else counts.set(key, { ...scope, count: 1 });
		}
		return [...counts.values()];
	}
}
