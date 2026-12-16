import type { ModuleRegistry } from '@n8n/backend-common';
import type { ProjectScopeService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AgentRunAttributionService } from '../agent-run-attribution.service';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentRunAttributionService', () => {
	const agentRepository = mock<AgentRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const moduleRegistry = mock<ModuleRegistry>();
	const service = new AgentRunAttributionService(
		agentRepository,
		projectScopeService,
		moduleRegistry,
	);
	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		vi.resetAllMocks();
		moduleRegistry.isActive.mockReturnValue(true);
	});

	it('names no agent when the agents module is not active, so the agent table is not read', async () => {
		moduleRegistry.isActive.mockReturnValue(false);

		await expect(
			service.resolve(user, { agentId: 'agent-1', agentServiceAccountId: 'account-1' }),
		).resolves.toBeUndefined();
		expect(moduleRegistry.isActive).toHaveBeenCalledWith('agents');
		expect(agentRepository.findNameAndProjectByIdentityId).not.toHaveBeenCalled();
		expect(agentRepository.findNameAndProjectById).not.toHaveBeenCalled();
	});

	it('returns the agent name and lets a viewer with agent:read open it', async () => {
		agentRepository.findNameAndProjectById.mockResolvedValue({
			id: 'agent-1',
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectScopeService.hasScopes.mockResolvedValue(true);

		await expect(service.resolve(user, { agentId: 'agent-1' })).resolves.toEqual({
			status: 'found',
			agentId: 'agent-1',
			projectId: 'project-1',
			name: 'Support Agent',
			canOpen: true,
		});
		expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, 'project-1', ['agent:read']);
	});

	it('returns the name but no open access when the viewer lacks agent:read', async () => {
		agentRepository.findNameAndProjectById.mockResolvedValue({
			id: 'agent-1',
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectScopeService.hasScopes.mockResolvedValue(false);

		await expect(service.resolve(user, { agentId: 'agent-1' })).resolves.toMatchObject({
			status: 'found',
			canOpen: false,
		});
	});

	it('finds the agent through its account and names an instance agent without a link', async () => {
		agentRepository.findNameAndProjectByIdentityId.mockResolvedValue({
			id: 'instance-agent',
			name: 'Builder',
			projectId: null,
		});

		await expect(
			service.resolve(user, { agentId: 'instance-agent', agentServiceAccountId: 'account-1' }),
		).resolves.toEqual({
			status: 'found',
			agentId: 'instance-agent',
			projectId: null,
			name: 'Builder',
			canOpen: false,
		});
		expect(agentRepository.findNameAndProjectByIdentityId).toHaveBeenCalledWith('account-1');
		expect(agentRepository.findNameAndProjectById).not.toHaveBeenCalled();
		expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
	});

	it('reports a deleted agent when its account is gone', async () => {
		agentRepository.findNameAndProjectByIdentityId.mockResolvedValue(null);

		await expect(
			service.resolve(user, { agentId: 'agent-1', agentServiceAccountId: 'account-1' }),
		).resolves.toEqual({ status: 'deleted' });
		expect(agentRepository.findNameAndProjectById).not.toHaveBeenCalled();
	});

	it('reports a deleted agent', async () => {
		agentRepository.findNameAndProjectById.mockResolvedValue(null);

		await expect(service.resolve(user, { agentId: 'gone' })).resolves.toEqual({
			status: 'deleted',
		});
		expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
	});
});
