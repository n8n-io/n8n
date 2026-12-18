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
	const personalisation = {
		icon: 'headset',
		gradient: { from: '#1E88E5', to: '#8E24AA', angle: 200, fromStop: 10, toStop: 90 },
	};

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
			personalisation,
			projectId: 'project-1',
		});
		projectScopeService.hasScopes.mockResolvedValue(true);

		await expect(service.resolve(user, { agentId: 'agent-1' })).resolves.toEqual({
			status: 'found',
			agentId: 'agent-1',
			projectId: 'project-1',
			name: 'Support Agent',
			personalisation,
			canOpen: true,
		});
		expect(agentRepository.findNameAndProject).toHaveBeenCalledWith({ id: 'agent-1' });
		expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, 'project-1', ['agent:read']);
	});

	it('returns the name but no open access when the viewer lacks agent:read', async () => {
		agentRepository.findNameAndProject.mockResolvedValue({
			id: 'agent-1',
			name: 'Support Agent',
			personalisation,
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
			personalisation,
			projectId: null,
		});

		await expect(
			service.resolve(user, { agentId: 'instance-agent', agentServiceAccountId: 'account-1' }),
		).resolves.toEqual({
			status: 'found',
			agentId: 'instance-agent',
			projectId: null,
			name: 'Builder',
			personalisation,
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
				personalisation,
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
				personalisation,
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

	describe('resolveAccounts', () => {
		it('maps each agent account to its agent and checks each project once', async () => {
			agentRepository.findNamesAndProjectsByIdentityIds.mockResolvedValue([
				{
					identityId: 'account-1',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					personalisation,
				},
				{
					identityId: 'account-2',
					id: 'agent-2',
					name: 'Sales Agent',
					projectId: 'project-1',
					personalisation,
				},
				{
					identityId: 'account-3',
					id: 'instance-agent',
					name: 'Builder',
					projectId: null,
					personalisation,
				},
			]);
			projectScopeService.getProjectIds.mockResolvedValue(['project-1', 'project-2']);

			const result = await service.resolveAccounts(user, [
				'account-1',
				'account-2',
				'account-3',
				'person-1',
			]);

			expect(agentRepository.findNamesAndProjectsByIdentityIds).toHaveBeenCalledWith([
				'account-1',
				'account-2',
				'account-3',
				'person-1',
			]);
			expect(projectScopeService.getProjectIds).toHaveBeenCalledTimes(1);
			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:read']);
			expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
			expect(result.get('account-1')).toEqual({
				status: 'found',
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				personalisation,
				canOpen: true,
			});
			expect(result.get('account-2')).toMatchObject({ name: 'Sales Agent', canOpen: true });
			expect(result.get('account-3')).toEqual({
				status: 'found',
				agentId: 'instance-agent',
				projectId: null,
				name: 'Builder',
				personalisation,
				canOpen: false,
			});
			// An account that belongs to no agent is for the caller to name.
			expect(result.has('person-1')).toBe(false);
		});

		it('returns no open access for a project without agent:read', async () => {
			agentRepository.findNamesAndProjectsByIdentityIds.mockResolvedValue([
				{
					identityId: 'account-1',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					personalisation,
				},
			]);
			projectScopeService.getProjectIds.mockResolvedValue(['project-2']);

			const result = await service.resolveAccounts(user, ['account-1']);

			expect(result.get('account-1')).toMatchObject({ status: 'found', canOpen: false });
		});

		it('lets a viewer with a global agent:read open every project agent', async () => {
			agentRepository.findNamesAndProjectsByIdentityIds.mockResolvedValue([
				{
					identityId: 'account-1',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					personalisation,
				},
			]);
			projectScopeService.getProjectIds.mockResolvedValue(null);

			const result = await service.resolveAccounts(user, ['account-1']);

			expect(result.get('account-1')).toMatchObject({ status: 'found', canOpen: true });
		});

		it('reads no projects when every agent is an instance agent', async () => {
			agentRepository.findNamesAndProjectsByIdentityIds.mockResolvedValue([
				{
					identityId: 'account-3',
					id: 'instance-agent',
					name: 'Builder',
					projectId: null,
					personalisation,
				},
			]);

			const result = await service.resolveAccounts(user, ['account-3']);

			expect(result.get('account-3')).toMatchObject({ status: 'found', canOpen: false });
			expect(projectScopeService.getProjectIds).not.toHaveBeenCalled();
		});

		it.each([
			['the agents module is not active', false, ['account-1']],
			['there are no accounts', true, []],
		])('reads nothing when %s', async (_case, active, accountIds) => {
			moduleRegistry.isActive.mockReturnValue(active);

			const result = await service.resolveAccounts(user, accountIds);

			expect(result.size).toBe(0);
			expect(agentRepository.findNamesAndProjectsByIdentityIds).not.toHaveBeenCalled();
		});
	});
});
