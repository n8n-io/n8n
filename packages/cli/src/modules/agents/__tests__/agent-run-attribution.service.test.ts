import type { ModuleRegistry } from '@n8n/backend-common';
import type { ProjectScopeService } from '@n8n/backend-services';
import { Person, type User, type UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AgentRunAttributionService } from '../agent-run-attribution.service';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentRunAttributionService', () => {
	const agentRepository = mock<AgentRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const moduleRegistry = mock<ModuleRegistry>();
	const userRepository = mock<UserRepository>();
	const service = new AgentRunAttributionService(
		agentRepository,
		projectScopeService,
		moduleRegistry,
		userRepository,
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
		expect(agentRepository.findNameAndProject).not.toHaveBeenCalled();
	});

	it('finds an agent by its id when the run has no account, and lets a viewer with agent:read open it', async () => {
		agentRepository.findNameAndProject.mockResolvedValue({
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
		expect(agentRepository.findNameAndProject).toHaveBeenCalledWith({ id: 'agent-1' });
		expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, 'project-1', ['agent:read']);
	});

	it('returns the name but no open access when the viewer lacks agent:read', async () => {
		agentRepository.findNameAndProject.mockResolvedValue({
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
		agentRepository.findNameAndProject.mockResolvedValue({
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
		expect(agentRepository.findNameAndProject).toHaveBeenCalledWith({ identityId: 'account-1' });
		expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
	});

	it('reports a deleted agent when its account is gone', async () => {
		agentRepository.findNameAndProject.mockResolvedValue(null);

		await expect(
			service.resolve(user, { agentId: 'agent-1', agentServiceAccountId: 'account-1' }),
		).resolves.toEqual({ status: 'deleted' });
		expect(agentRepository.findNameAndProject).toHaveBeenCalledTimes(1);
	});

	describe('the person who asked the agent', () => {
		const alice = Object.assign(new Person(), {
			id: 'person-1',
			firstName: 'Alice',
			lastName: 'Ng',
		});

		it('names the requester of a run by a found agent', async () => {
			agentRepository.findNameAndProject.mockResolvedValue({
				id: 'agent-1',
				name: 'Support Agent',
				projectId: 'project-1',
			});
			projectScopeService.hasScopes.mockResolvedValue(true);
			userRepository.findOneBy.mockResolvedValue(alice);

			await expect(
				service.resolve(user, {
					agentId: 'agent-1',
					agentServiceAccountId: 'account-1',
					requesterId: 'person-1',
				}),
			).resolves.toEqual({
				status: 'found',
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: true,
				requestedBy: { name: 'Alice Ng' },
			});
			expect(userRepository.findOneBy).toHaveBeenCalledWith({ id: 'person-1' });
		});

		it('names the requester of a run by a deleted agent', async () => {
			agentRepository.findNameAndProject.mockResolvedValue(null);
			userRepository.findOneBy.mockResolvedValue(alice);

			await expect(
				service.resolve(user, {
					agentId: 'agent-1',
					agentServiceAccountId: 'account-1',
					requesterId: 'person-1',
				}),
			).resolves.toEqual({ status: 'deleted', requestedBy: { name: 'Alice Ng' } });
		});

		it.each([
			['the requester no longer exists', null],
			['the requester has no name', Object.assign(new Person(), { id: 'person-1' })],
		])('names no requester when %s', async (_case, requester) => {
			agentRepository.findNameAndProject.mockResolvedValue(null);
			userRepository.findOneBy.mockResolvedValue(requester);

			await expect(
				service.resolve(user, {
					agentId: 'agent-1',
					agentServiceAccountId: 'account-1',
					requesterId: 'person-1',
				}),
			).resolves.toEqual({ status: 'deleted' });
		});

		it('does not look up a requester when the run has none', async () => {
			agentRepository.findNameAndProject.mockResolvedValue(null);

			await service.resolve(user, { agentId: 'agent-1', agentServiceAccountId: 'account-1' });

			expect(userRepository.findOneBy).not.toHaveBeenCalled();
		});
	});

	it('reports a deleted agent', async () => {
		agentRepository.findNameAndProject.mockResolvedValue(null);

		await expect(service.resolve(user, { agentId: 'gone' })).resolves.toEqual({
			status: 'deleted',
		});
		expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
	});
});
