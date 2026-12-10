import { brand } from './agent-access-brand';
import type { AgentAccessClearance } from './agent-access-clearance';
import type { AgentConnectionResourceType } from '../entities/agent-connection.entity';

/**
 * The only way to produce an `AgentAccessClearance` for an account. Lint lets
 * only `AgentConnectionService` import this module, so the connection check is
 * the single place that can mint one.
 */
export function mintAgentAccessClearance(cleared: {
	accountId: string;
	resourceType: AgentConnectionResourceType;
	resourceIds: readonly string[];
	usageKey?: string;
}): AgentAccessClearance {
	return {
		[brand]: 'Use AgentConnectionService.clear — an agent access clearance cannot be forged',
		accountId: cleared.accountId,
		resourceType: cleared.resourceType,
		resourceIds: [...cleared.resourceIds],
		usageKey: cleared.usageKey ?? null,
	};
}
