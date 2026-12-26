import { NotFoundError } from '@n8n/errors';

import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';

/**
 * `@ProjectScope` checks the scope of the caller on `:projectId`. It does not check that `:agentId`
 * belongs to that project. Without this check, a member of one project reads and changes the gold cases
 * and the comparisons of an agent in another project. The answer is 404, as for an unknown agent.
 */
export async function assertAgentInProject(
	agents: AgentRepository,
	projectId: string,
	agentId: string,
): Promise<void> {
	if (!(await agents.existsByIdAndProjectId(agentId, projectId))) {
		throw new NotFoundError(`Agent "${agentId}" not found`);
	}
}
