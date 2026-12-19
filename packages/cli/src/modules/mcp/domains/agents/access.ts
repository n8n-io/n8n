import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';

import { type Call, OperationError } from '../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

export const enabled = () => Container.get(ModuleRegistry).isActive('agents');

export async function agentsModule({ ctx }: Call) {
	if (!enabled()) throw new OperationError('Agents are unavailable.');
	const agents = await import('@/modules/agents/index.js');
	if (!(await Container.get(agents.AgentsSettingsService).getEnabled(ctx))) {
		throw new OperationError('Agents are disabled.');
	}
	return agents;
}

type Grant = 'agent:execute' | 'agent:read' | 'agent:update';

export async function requireAgent(call: Call, agentId: string, ...grants: [Grant, ...Grant[]]) {
	const services = await agentsModule(call);
	const agent = await Container.get(services.AgentsService).findById(agentId);
	if (
		!agent ||
		agent.isArchived ||
		!grants.every((scope) => call.scopes.includes(scope)) ||
		!(await userHasScopes(call.user, grants, false, { projectId: agent.projectId }))
	) {
		throw new OperationError('Agent not available.');
	}
	if (grants.includes('agent:update')) {
		await Container.get(services.AgentWriteLockService).ensureAgentEditable(agentId);
	}
	return { services, agent };
}
