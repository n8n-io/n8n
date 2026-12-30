import type { ModuleRegistry } from '@n8n/backend-common';
import { GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE } from '@n8n/db';
import { Container } from '@n8n/di';
import type {
	CredentialsRepository,
	Project,
	ProjectRelationRepository,
	SharedWorkflowRepository,
	SharedWorkflow,
	User,
	WorkflowDependencyRepository,
	WorkflowRepository,
} from '@n8n/db';
import { chunkIds } from '@n8n/db';
import type { DataTableRepository } from '@n8n/backend-module-data-table';
import {
	type CredentialsFinderService,
	type McpServerUsageProviderProxy,
	type RoleService,
} from '@n8n/backend-services';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { mock } from 'vitest-mock-extended';

import type { AgentUsageProviderProxy } from '../agent-usage-provider-proxy.service';
import { SkillAccessService, SkillsGate } from '@/modules/skills';

import { WorkflowDependencyQueryService } from '../workflow-dependency-query.service';

describe('WorkflowDependencyQueryService', () => {
	const dependencyRepository = mock<WorkflowDependencyRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const workflowRepository = mock<WorkflowRepository>();
	const dataTableRepository = mock<DataTableRepository>();
	const workflowFinderService = mock<WorkflowFinderService>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const roleService = mock<RoleService>();
	const agentUsageProvider = mock<AgentUsageProviderProxy>();
	const mcpServerUsageProvider = mock<McpServerUsageProviderProxy>();
	const moduleRegistry = mock<ModuleRegistry>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();

	const service = new WorkflowDependencyQueryService(
		dependencyRepository,
		credentialsRepository,
		workflowRepository,
		dataTableRepository,
		workflowFinderService,
		credentialsFinderService,
		projectRelationRepository,
		roleService,
		agentUsageProvider,
		mcpServerUsageProvider,
		moduleRegistry,
		sharedWorkflowRepository,
	);

	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		vi.clearAllMocks();
		agentUsageProvider.findAgentUsages.mockResolvedValue([]);
		mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([]);
	});

	describe('getWorkflowsCallingAgent', () => {
		it('returns only the caller workflows the user can read', async () => {
			dependencyRepository.findWorkflowsCallingAgent.mockResolvedValue([
				{ workflowId: 'wf-1', workflowName: 'Lead enrichment', published: true },
				{ workflowId: 'wf-2', workflowName: 'Weekly digest', published: false },
			]);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-2']));

			const result = await service.getWorkflowsCallingAgent(user, 'agent-1', 'project-1');

			expect(result).toEqual({
				workflows: [{ workflowId: 'wf-2', workflowName: 'Weekly digest', published: false }],
				inaccessibleCount: 1,
			});
		});

		it('counts the callers the user cannot read without returning them', async () => {
			dependencyRepository.findWorkflowsCallingAgent.mockResolvedValue([
				{ workflowId: 'wf-1', workflowName: 'Secret 1', published: true },
				{ workflowId: 'wf-2', workflowName: 'Secret 2', published: true },
				{ workflowId: 'wf-3', workflowName: 'Secret 3', published: false },
				{ workflowId: 'wf-4', workflowName: 'Secret 4', published: true },
			]);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());

			const result = await service.getWorkflowsCallingAgent(user, 'agent-1', 'project-1');

			expect(result).toEqual({ workflows: [], inaccessibleCount: 4 });
		});
	});

	describe('getResourceDependencies', () => {
		const mockCredentialDep = () => {
			credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(['cred-1']),
			);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));
			dependencyRepository.findDependenciesForResources.mockResolvedValue([
				mock({ workflowId: 'wf-1', dependencyType: 'credentialId', dependencyKey: 'cred-1' }),
			]);
			credentialsRepository.find.mockResolvedValue([mock({ id: 'cred-1', name: 'Test Cred' })]);
		};

		it("includes the workflow's owning project id for a credential used in it", async () => {
			mockCredentialDep();
			workflowRepository.find.mockResolvedValue([
				mock({
					id: 'wf-1',
					name: 'Test Workflow',
					isArchived: false,
					shared: [mock({ role: 'workflow:owner', project: mock({ id: 'project-1' }) })],
				}),
			]);

			const result = await service.getResourceDependencies(['cred-1'], 'credential', user);

			expect(workflowRepository.find).toHaveBeenCalledWith(
				expect.objectContaining({ relations: { shared: { project: true } } }),
			);
			expect(result['cred-1'].dependencies).toContainEqual({
				id: 'wf-1',
				name: 'Test Workflow',
				type: 'workflowParent',
				projectId: 'project-1',
			});
		});

		it("omits the project id when the workflow's owning project cannot be resolved", async () => {
			mockCredentialDep();
			workflowRepository.find.mockResolvedValue([
				mock({
					id: 'wf-1',
					name: 'Test Workflow',
					isArchived: false,
					shared: [] as SharedWorkflow[],
				}),
			]);

			const result = await service.getResourceDependencies(['cred-1'], 'credential', user);

			expect(result['cred-1'].dependencies).toContainEqual({
				id: 'wf-1',
				name: 'Test Workflow',
				type: 'workflowParent',
				projectId: undefined,
			});
		});

		it('does not request the owner-project relation for a workflow dependency lookup', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['wf-1', 'wf-2']),
			);
			dependencyRepository.findDependenciesForResources.mockResolvedValue([
				mock({ workflowId: 'wf-2', dependencyType: 'workflowCall', dependencyKey: 'wf-1' }),
			]);
			workflowRepository.find.mockResolvedValue([
				mock({ id: 'wf-1', name: 'Sub-workflow', shared: [] as SharedWorkflow[] }),
				mock({ id: 'wf-2', name: 'Parent', shared: [] as SharedWorkflow[] }),
			]);

			await service.getResourceDependencies(['wf-1'], 'workflow', user);

			expect(workflowRepository.find).toHaveBeenCalledWith(
				expect.objectContaining({ select: ['id', 'name', 'isArchived'] }),
			);
			expect(workflowRepository.find).not.toHaveBeenCalledWith(
				expect.objectContaining({ relations: expect.anything() }),
			);
		});
	});

	describe('custom MCP servers that use a workflow', () => {
		const salesTools = { id: 'server-1', name: 'Sales tools', projectId: 'project-1' };
		const supportDesk = { id: 'server-2', name: 'Support desk', projectId: 'project-2' };

		beforeEach(() => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));
			dependencyRepository.findDependenciesForResources.mockResolvedValue([]);
			mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([
				{ serverId: 'server-1', resourceId: 'wf-1', versions: ['draft', 'published'] },
				{ serverId: 'server-2', resourceId: 'wf-1', versions: ['draft'] },
			]);
			mcpServerUsageProvider.findMcpServerSummaries.mockResolvedValue([salesTools, supportDesk]);
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['wf-1', mock<Project>({ id: 'project-1' })]]),
			);
		});

		it('counts the servers that use each workflow', async () => {
			const result = await service.getDependencyCounts(['wf-1'], 'workflow', user);

			expect(result['wf-1'].mcpServerUsage).toBe(2);
			expect(mcpServerUsageProvider.findMcpServerUsages).toHaveBeenCalledWith('workflow', ['wf-1']);
		});

		it.each([
			['a published server', ['project-2'], 'server-2', 1],
			['a server whose only draft has the tool', ['project-1'], 'server-1', 0],
		] as const)(
			'names the servers of readable projects, and counts %s in another project as affected by an unpublish',
			async (_case, readableProjects, namedServerId, affectedCount) => {
				const member = mock<User>({ id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				roleService.rolesWithScope.mockResolvedValue(['project:editor']);
				projectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([
					...readableProjects,
				]);

				const result = await service.getResourceDependencies(['wf-1'], 'workflow', member);

				expect(result['wf-1'].dependencies.map((dependency) => dependency.id)).toEqual([
					namedServerId,
				]);
				expect(result['wf-1'].inaccessibleCount).toBe(1);
				expect(result['wf-1'].inaccessibleAffectedCount ?? 0).toBe(affectedCount);
				expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['mcpServer:read']);
			},
		);

		it('names every server for a global scope', async () => {
			const owner = mock<User>({ id: 'owner-1', role: GLOBAL_OWNER_ROLE });

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', owner);

			expect(result['wf-1'].dependencies).toEqual([
				{
					id: 'server-1',
					name: 'Sales tools',
					type: 'mcpServerUsage',
					projectId: 'project-1',
					versions: ['draft', 'published'],
				},
				{
					id: 'server-2',
					name: 'Support desk',
					type: 'mcpServerUsage',
					projectId: 'project-2',
					versions: ['draft'],
					moved: true,
				},
			]);
			expect(result['wf-1'].inaccessibleCount).toBe(0);
		});

		it('leaves the servers out when the caller asks for it, also out of the counts', async () => {
			const owner = mock<User>({ id: 'owner-1', role: GLOBAL_OWNER_ROLE });

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', owner, {
				includeMcpServers: false,
			});

			expect(result).toEqual({});
			expect(mcpServerUsageProvider.findMcpServerUsages).not.toHaveBeenCalled();
		});

		it('marks a server in another project as moved, and does not count it as affected by an unpublish', async () => {
			const member = mock<User>({ id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([
				{ serverId: 'server-2', resourceId: 'wf-1', versions: ['draft', 'published'] },
			]);
			roleService.rolesWithScope.mockResolvedValue(['project:editor']);
			projectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue(['project-1']);

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', member);

			expect(result['wf-1']).toEqual({ dependencies: [], inaccessibleCount: 1 });
		});

		it('drops a server that no longer exists', async () => {
			const owner = mock<User>({ id: 'owner-1', role: GLOBAL_OWNER_ROLE });
			mcpServerUsageProvider.findMcpServerSummaries.mockResolvedValue([salesTools]);

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', owner);

			expect(result['wf-1']).toEqual({
				dependencies: [
					{
						id: 'server-1',
						name: 'Sales tools',
						type: 'mcpServerUsage',
						projectId: 'project-1',
						versions: ['draft', 'published'],
					},
				],
				inaccessibleCount: 0,
			});
		});
	});

	describe('agents and skills as the requested resource', () => {
		const owner = mock<User>({ id: 'owner-1', role: GLOBAL_OWNER_ROLE });
		const copywriter = { id: 'agent-1', name: 'Copywriter', projectId: 'project-1' };
		const salesTools = { id: 'server-1', name: 'Sales tools', projectId: 'project-1' };

		beforeEach(() => {
			agentUsageProvider.findAgentSummaries.mockResolvedValue([copywriter]);
			mcpServerUsageProvider.findMcpServerSummaries.mockResolvedValue([salesTools]);
			dependencyRepository.findWorkflowsCallingAgents.mockResolvedValue([]);
		});

		it('lists the workflows of the project that call the agent, and the servers that use it', async () => {
			dependencyRepository.findWorkflowsCallingAgents.mockResolvedValue([
				{
					agentId: 'agent-1',
					workflowId: 'wf-1',
					ownerProjectId: 'project-1',
					publishedVersionId: null,
				},
				// Another project owns this workflow, so it cannot run the agent.
				{
					agentId: 'agent-1',
					workflowId: 'wf-2',
					ownerProjectId: 'project-2',
					publishedVersionId: null,
				},
			]);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));
			workflowRepository.find.mockResolvedValue([
				mock({
					id: 'wf-1',
					name: 'Lead intake',
					isArchived: false,
					shared: [] as SharedWorkflow[],
				}),
			]);
			mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([
				{ serverId: 'server-1', resourceId: 'agent-1', versions: ['draft', 'published'] },
			]);

			const result = await service.getResourceDependencies(['agent-1'], 'agent', owner);

			expect(result['agent-1'].dependencies).toEqual([
				{ ...salesTools, type: 'mcpServerUsage', versions: ['draft', 'published'] },
				{ id: 'wf-1', name: 'Lead intake', type: 'workflowParent', projectId: undefined },
			]);
			expect(result['agent-1'].inaccessibleCount).toBe(0);
			expect(dependencyRepository.findDependenciesForResources).not.toHaveBeenCalled();
			expect(mcpServerUsageProvider.findMcpServerUsages).toHaveBeenCalledWith('agent', ['agent-1']);
		});

		it('reads nothing for an agent in a project where the user cannot read agents', async () => {
			const member = mock<User>({ id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			roleService.rolesWithScope.mockResolvedValue(['project:viewer']);
			projectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue(['project-2']);

			await expect(service.getResourceDependencies(['agent-1'], 'agent', member)).resolves.toEqual(
				{},
			);
			expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['agent:read']);
			expect(dependencyRepository.findWorkflowsCallingAgents).not.toHaveBeenCalled();
		});

		it('lists the agents and the servers that use a skill that the user can read', async () => {
			moduleRegistry.isActive.mockImplementation((name) => name === 'skills');
			Container.set(SkillsGate, mock<SkillsGate>({ isEnabled: true }));
			const skillAccess = mock<SkillAccessService>();
			skillAccess.filterReadable.mockResolvedValue(['skill-1']);
			// An instance skill: every server can serve it.
			skillAccess.findProjectIds.mockResolvedValue(new Map([['skill-1', null]]));
			Container.set(SkillAccessService, skillAccess);
			agentUsageProvider.findAgentUsages.mockResolvedValue([
				{ agentId: 'agent-1', resourceId: 'skill-1' },
			]);
			mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([
				{ serverId: 'server-1', resourceId: 'skill-1', versions: ['draft'] },
			]);

			const result = await service.getResourceDependencies(['skill-1'], 'skill', owner);

			expect(result['skill-1'].dependencies).toEqual([
				{ ...copywriter, type: 'agentUsage' },
				{ ...salesTools, type: 'mcpServerUsage', versions: ['draft'] },
			]);
			expect(skillAccess.filterReadable).toHaveBeenCalledWith(owner, ['skill-1']);
			expect(agentUsageProvider.findAgentUsages).toHaveBeenCalledWith('skill', ['skill-1']);
		});

		it.each([
			['an agent of another project', 'agent' as const, 'agent-1'],
			['a project skill of another project', 'skill' as const, 'skill-1'],
		])('marks a server that uses %s as moved', async (_case, resourceType, resourceId) => {
			moduleRegistry.isActive.mockImplementation((name) => name === 'skills');
			Container.set(SkillsGate, mock<SkillsGate>({ isEnabled: true }));
			const skillAccess = mock<SkillAccessService>();
			skillAccess.filterReadable.mockResolvedValue(['skill-1']);
			skillAccess.findProjectIds.mockResolvedValue(new Map([['skill-1', 'project-1']]));
			Container.set(SkillAccessService, skillAccess);
			const otherProjectServer = { id: 'server-2', name: 'Support desk', projectId: 'project-2' };
			mcpServerUsageProvider.findMcpServerSummaries.mockResolvedValue([otherProjectServer]);
			mcpServerUsageProvider.findMcpServerUsages.mockResolvedValue([
				{ serverId: 'server-2', resourceId, versions: ['published'] },
			]);

			const result = await service.getResourceDependencies([resourceId], resourceType, owner);

			expect(result[resourceId].dependencies).toEqual([
				{ ...otherProjectServer, type: 'mcpServerUsage', versions: ['published'], moved: true },
			]);
		});

		it('reads no skill while the skills module is off', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			await expect(service.getResourceDependencies(['skill-1'], 'skill', owner)).resolves.toEqual(
				{},
			);
		});
	});

	describe('getResourceDependencies with a credential the user cannot see', () => {
		beforeEach(() => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));
			credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());
			dependencyRepository.findDependenciesForResources.mockResolvedValue([
				mock({ workflowId: 'wf-1', dependencyType: 'credentialId', dependencyKey: 'cred-1' }),
			]);
			credentialsRepository.find.mockResolvedValue([mock({ id: 'cred-1', name: 'Personal Cred' })]);
			credentialsFinderService.findUnusableCredentialsForUser.mockResolvedValue([
				mock({ id: 'cred-1' }),
			]);
		});

		it('lists its name as unavailable when asked to', async () => {
			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user, {
				listUnavailableCredentials: true,
			});

			expect(result['wf-1']).toEqual({
				dependencies: [
					{ id: 'cred-1', name: 'Personal Cred', type: 'credentialId', unavailable: true },
				],
				inaccessibleCount: 0,
			});
		});

		it('lists a credential the user can see but cannot use as unavailable', async () => {
			credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(['cred-1']),
			);

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user, {
				listUnavailableCredentials: true,
			});

			expect(result['wf-1'].dependencies).toEqual([
				{ id: 'cred-1', name: 'Personal Cred', type: 'credentialId', unavailable: true },
			]);
		});

		it('lists a credential the user can use as a normal dependency', async () => {
			credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(['cred-1']),
			);
			credentialsFinderService.findUnusableCredentialsForUser.mockResolvedValue([]);

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user, {
				listUnavailableCredentials: true,
			});

			expect(result['wf-1'].dependencies).toEqual([
				{ id: 'cred-1', name: 'Personal Cred', type: 'credentialId' },
			]);
		});

		it('counts it as hidden when not asked to list it', async () => {
			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user);

			expect(result['wf-1']).toEqual({
				dependencies: [],
				inaccessibleCount: 1,
				inaccessibleCountByType: { credentialId: 1 },
			});
		});
	});

	describe('getFolderDependencies', () => {
		// This block stubs `getResourceDependencies` on the shared service instance, so the spy has
		// to be undone for the suite above, which exercises it for real.
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('queries every chunk and deduplicates dependencies across them', async () => {
			// One id more than a single batch holds, so the loop has to run more than once.
			const workflowIds = Array.from({ length: 10_001 }, (_, index) => `wf-${index}`);
			const chunks = chunkIds(workflowIds);
			// Guard the fixture: the point of the test is lost if this is a single batch.
			expect(chunks.length).toBeGreaterThan(1);

			workflowFinderService.findAllWorkflowIdsForUser.mockResolvedValue(workflowIds);

			const sharedTable = { type: 'dataTableId' as const, id: 'dt-shared', name: 'Customers' };
			const getResourceDependencies = vi
				.spyOn(service, 'getResourceDependencies')
				.mockImplementation(async (ids) => ({
					// Every chunk reports the same table plus one of its own.
					[ids[0]]: {
						dependencies: [
							sharedTable,
							{ type: 'dataTableId' as const, id: `dt-${ids.length}`, name: `Table ${ids.length}` },
						],
						inaccessibleCount: 0,
					},
				}));

			const result = await service.getFolderDependencies('project-1', 'folder-1', user);

			expect(getResourceDependencies).toHaveBeenCalledTimes(chunks.length);
			// Each id is queried exactly once, in order — no chunk dropped or repeated.
			expect(getResourceDependencies.mock.calls.flatMap(([ids]) => ids)).toEqual(workflowIds);

			expect(result.filter((dep) => dep.id === sharedTable.id)).toHaveLength(1);
			expect(result.map((dep) => dep.id).sort()).toEqual(
				[sharedTable.id, ...chunks.map((chunk) => `dt-${chunk.length}`)].sort(),
			);
		});

		it.each([
			['draft first', ['draft'], ['published']],
			['published first', ['published'], ['draft']],
		] as const)(
			'lists a server once with the versions of all its links in the folder (%s)',
			async (_order, firstVersions, secondVersions) => {
				workflowFinderService.findAllWorkflowIdsForUser.mockResolvedValue(['wf-1', 'wf-2']);
				const server = (versions: readonly ('draft' | 'published')[]) => ({
					type: 'mcpServerUsage' as const,
					id: 'server-1',
					name: 'Sales tools',
					projectId: 'project-1',
					versions: [...versions],
				});
				vi.spyOn(service, 'getResourceDependencies').mockResolvedValue({
					'wf-1': { dependencies: [server(firstVersions)], inaccessibleCount: 0 },
					'wf-2': { dependencies: [server(secondVersions)], inaccessibleCount: 0 },
				});

				await expect(service.getFolderDependencies('project-1', 'folder-1', user)).resolves.toEqual(
					[{ ...server([]), versions: ['draft', 'published'] }],
				);
			},
		);

		it('does not query when the folder holds no workflows the user can read', async () => {
			workflowFinderService.findAllWorkflowIdsForUser.mockResolvedValue([]);
			const getResourceDependencies = vi.spyOn(service, 'getResourceDependencies');

			await expect(service.getFolderDependencies('project-1', 'folder-1', user)).resolves.toEqual(
				[],
			);
			expect(getResourceDependencies).not.toHaveBeenCalled();
		});
	});

	describe('getResourceDependencies with versions', () => {
		const row = (
			workflowId: string,
			dependencyType: 'workflowCall' | 'credentialId',
			dependencyKey: string,
			publishedVersionId: string | null,
		) => ({ workflowId, dependencyType, dependencyKey, publishedVersionId });

		beforeEach(() => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['wf-1', 'wf-2', 'wf-3']),
			);
			credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(['cred-1']),
			);
			credentialsRepository.find.mockResolvedValue([mock({ id: 'cred-1', name: 'Cred' })]);
			workflowRepository.find.mockResolvedValue([
				mock({ id: 'wf-1', name: 'Target', shared: [] as SharedWorkflow[] }),
				mock({ id: 'wf-2', name: 'Caller A', shared: [] as SharedWorkflow[] }),
				mock({ id: 'wf-3', name: 'Caller B', shared: [] as SharedWorkflow[] }),
			]);
			dependencyRepository.findDependenciesForResources.mockResolvedValue([
				// wf-2 calls wf-1 from its draft and its published version.
				row('wf-2', 'workflowCall', 'wf-1', null),
				row('wf-2', 'workflowCall', 'wf-1', 'pub-2'),
				// wf-3 calls wf-1 only from its published version.
				row('wf-3', 'workflowCall', 'wf-1', 'pub-3'),
				// wf-1 uses cred-1 only in its draft.
				row('wf-1', 'credentialId', 'cred-1', null),
			]);
		});

		it('labels each link with the versions that hold it', async () => {
			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user, {
				includeVersions: true,
			});

			expect(result['wf-1'].dependencies).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: 'wf-2',
						type: 'workflowParent',
						versions: ['draft', 'published'],
					}),
					expect.objectContaining({ id: 'wf-3', type: 'workflowParent', versions: ['published'] }),
					expect.objectContaining({ id: 'cred-1', type: 'credentialId', versions: ['draft'] }),
				]),
			);
		});

		it('marks a workflow item whose workflow is archived', async () => {
			workflowRepository.find.mockResolvedValue([
				mock({ id: 'wf-1', name: 'Target', isArchived: false, shared: [] as SharedWorkflow[] }),
				mock({ id: 'wf-2', name: 'Caller A', isArchived: false, shared: [] as SharedWorkflow[] }),
				mock({ id: 'wf-3', name: 'Caller B', isArchived: true, shared: [] as SharedWorkflow[] }),
			]);

			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user);

			const byId = Object.fromEntries(result['wf-1'].dependencies.map((d) => [d.id, d]));
			expect(byId['wf-3']).toMatchObject({ archived: true });
			expect(byId['wf-2']).not.toHaveProperty('archived');
			expect(byId['cred-1']).not.toHaveProperty('archived');
		});

		it('leaves the versions out unless asked', async () => {
			const result = await service.getResourceDependencies(['wf-1'], 'workflow', user);

			for (const dependency of result['wf-1'].dependencies) {
				expect(dependency).not.toHaveProperty('versions');
			}
		});
	});

	describe('canReadResource', () => {
		it('is false for a data table that does not exist', async () => {
			dataTableRepository.existsBy.mockResolvedValue(false);

			await expect(service.canReadResource('dt-1', 'dataTable', user)).resolves.toBe(false);
		});

		it('checks access for a workflow', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));

			await expect(service.canReadResource('wf-1', 'workflow', user)).resolves.toBe(true);
			await expect(service.canReadResource('wf-2', 'workflow', user)).resolves.toBe(false);
		});
	});
});
