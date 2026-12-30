import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { AgentUsageProviderProxy } from '@/modules/workflow-index/agent-usage-provider-proxy.service';

import { registerAgentUsageProvider } from '../register-agent-usage-provider';
import { AgentCredentialDependencyRepository } from '../repositories/agent-credential-dependency.repository';
import { AgentSkillRepository } from '../repositories/agent-skill.repository';
import { AgentWorkflowDependencyRepository } from '../repositories/agent-workflow-dependency.repository';
import { AgentRepository } from '../repositories/agent.repository';

describe('registerAgentUsageProvider', () => {
	afterEach(() => {
		Container.reset();
	});

	it('lists the agents that use each skill', async () => {
		const agentSkills = mock<AgentSkillRepository>();
		agentSkills.findUsingAgentIdsBySkill.mockResolvedValue(
			new Map([['skill-1', ['agent-1', 'agent-2']]]),
		);
		Container.set(AgentSkillRepository, agentSkills);
		Container.set(AgentCredentialDependencyRepository, mock<AgentCredentialDependencyRepository>());
		Container.set(AgentWorkflowDependencyRepository, mock<AgentWorkflowDependencyRepository>());
		Container.set(AgentRepository, mock<AgentRepository>());

		registerAgentUsageProvider();

		await expect(
			Container.get(AgentUsageProviderProxy).findAgentUsages('skill', ['skill-1', 'skill-2']),
		).resolves.toEqual([
			{ agentId: 'agent-1', resourceId: 'skill-1' },
			{ agentId: 'agent-2', resourceId: 'skill-1' },
		]);
		expect(agentSkills.findUsingAgentIdsBySkill).toHaveBeenCalledWith(['skill-1', 'skill-2']);
	});
});
