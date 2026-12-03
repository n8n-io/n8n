import type { ProjectScopeService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AgentRunAttributionService } from '../agent-run-attribution.service';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentRunAttributionService', () => {
	const agentRepository = mock<AgentRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const service = new AgentRunAttributionService(agentRepository, projectScopeService);
	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => vi.resetAllMocks());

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

	it('reports a deleted agent', async () => {
		agentRepository.findNameAndProjectById.mockResolvedValue(null);

		await expect(service.resolve(user, { agentId: 'gone' })).resolves.toEqual({
			status: 'deleted',
		});
		expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
	});

	describe('resolveMany', () => {
		it('resolves each agent once and checks each project once', async () => {
			agentRepository.findNamesAndProjectsByIds.mockResolvedValue([
				{ id: 'agent-1', name: 'Support Agent', projectId: 'project-1' },
				{ id: 'agent-2', name: 'Sales Agent', projectId: 'project-1' },
			]);
			projectScopeService.hasScopes.mockResolvedValue(true);

			const result = await service.resolveMany(user, ['agent-1', 'agent-2', 'agent-1', 'gone']);

			expect(agentRepository.findNamesAndProjectsByIds).toHaveBeenCalledWith([
				'agent-1',
				'agent-2',
				'gone',
			]);
			expect(projectScopeService.hasScopes).toHaveBeenCalledTimes(1);
			expect(result.get('agent-1')).toEqual({
				status: 'found',
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: true,
			});
			expect(result.get('agent-2')).toMatchObject({ name: 'Sales Agent', canOpen: true });
			expect(result.get('gone')).toEqual({ status: 'deleted' });
		});

		it('returns no open access for a project without agent:read', async () => {
			agentRepository.findNamesAndProjectsByIds.mockResolvedValue([
				{ id: 'agent-1', name: 'Support Agent', projectId: 'project-1' },
			]);
			projectScopeService.hasScopes.mockResolvedValue(false);

			const result = await service.resolveMany(user, ['agent-1']);

			expect(result.get('agent-1')).toMatchObject({ status: 'found', canOpen: false });
		});
	});
});
