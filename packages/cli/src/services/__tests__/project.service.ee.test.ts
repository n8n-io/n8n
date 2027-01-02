import type { AgentsConfig } from '@n8n/config';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { AgentProjectDeletionRepository } from '@/modules/agents/repositories/agent-project-deletion.repository';
import type { AgentSessionStopService } from '@/modules/agents/agent-session-stop.service';
import type { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import type { ProjectRelation } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	type CredentialsFinderService,
	type EventService,
	type ProjectMutationHooksProxy,
	type RoleService,
} from '@n8n/backend-services';
import {
	type FolderRepository,
	type Project,
	type ProjectRepository,
	type RoleRepository,
	type Role,
	type Transaction,
	type SharedCredentialsRepository,
	type SharedWorkflowRepository,
	type ProjectRelationRepository,
	type SharedCredentials,
	type SharedWorkflow,
	type User,
	type UserRepository,
	ProjectRelation as ProjectRelationEntity,
	PROJECT_ADMIN_ROLE,
	PROJECT_VIEWER_ROLE,
} from '@n8n/db';
import { PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import type { SecurityContext } from '@n8n/permissions';
import type { EntityManager } from '@n8n/typeorm';
import type { Mocked } from 'vitest';
import { mock, mockReset } from 'vitest-mock-extended';

import type { OwnershipService } from '../ownership.service';
import { ProjectService } from '../project.service.ee';
import type { ServiceAccountProjects } from '../service-account-projects';

import type { ICredentialConnectionStatusProvider } from '@/credentials/credential-connection-status-provider.interface';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import type { AgentChatAttachmentService } from '@/modules/agents/agent-chat-attachment.service';
import { AgentProjectCleanupService } from '@/modules/agents/agent-project-cleanup.service';
import type { AgentServiceAccountService } from '@/modules/agents/agent-service-account.service';
import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import type { AgentTestChatService } from '@/modules/agents/agent-test-chat.service';
import type { AgentKnowledgeService } from '@/modules/agents/agent-knowledge.service';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import type { KnowledgeProjectDeletionService } from '@/modules/knowledge/collections/knowledge-project-deletion.service';
import type { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import type { OwnershipTransferService } from '@/services/ownership-transfer/ownership-transfer.service';
import type { UserManagementMailer } from '@/user-management/email';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

describe('ProjectService', () => {
	const manager = mock<EntityManager>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const projectRepository = mock<ProjectRepository>({ manager });
	const projectRelationRepository = mock<ProjectRelationRepository>({ manager });
	const roleService = mock<RoleService>();
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const folderRepository = mock<FolderRepository>();
	const moduleRegistry = mock<ModuleRegistry>({ entities: [] });
	const agentRepository = mock<AgentRepository>();
	const agentServiceAccount = mock<AgentServiceAccountService>();
	const agentKnowledgeService = mock<AgentKnowledgeService>();
	const agentExecutionService = mock<AgentExecutionService>();
	const agentTestChatService = mock<AgentTestChatService>();
	const agentChatAttachmentService = mock<AgentChatAttachmentService>();
	const ownershipService = mock<OwnershipService>();
	const logger = mock<Logger>();
	const eventService = mock<EventService>();
	const userManagementMailer = mock<UserManagementMailer>();
	const userRepository = mock<UserRepository>();
	const roleRepository = mock<RoleRepository>();
	const user = mock<User>({ id: 'actor-user', role: mock({ slug: 'global:owner' }) });
	const projectMutationHooks = mock<ProjectMutationHooksProxy>();
	projectMutationHooks.beforeProjectDeleted.mockResolvedValue(async () => {});
	const transactions = mock<TransactionRunner>();
	const agentsConfig = mock<AgentsConfig>({ serviceAccountsEnabled: false });
	const serviceAccountProjects = mock<ServiceAccountProjects>();
	transactions.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	const workflowFinderService = mock<WorkflowFinderService>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const projectService = new ProjectService(
		sharedWorkflowRepository,
		projectRepository,
		projectRelationRepository,
		roleService,
		sharedCredentialsRepository,
		folderRepository,
		mock(), // licenseState
		moduleRegistry,
		ownershipService,
		logger,
		eventService,
		userManagementMailer,
		userRepository,
		roleRepository,
		transactions,
		agentsConfig,
		serviceAccountProjects,
		projectMutationHooks,
		workflowFinderService,
		credentialsFinderService,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		agentServiceAccount.deleteForAgent.mockImplementation(
			async (_agent, _actor, _transferId, _ctx, cleanUp) => await cleanUp(),
		);
		projectRelationRepository.find.mockResolvedValue([]);
		userRepository.findManyByIds.mockResolvedValue([]);
	});

	const instanceUser = (id: string, slug: string, disabled = false) =>
		mock<User>({ id, disabled, role: mock({ slug }) });

	describe('getProjectWithScope', () => {
		it('uses the same transaction to load roles and check project membership', async () => {
			const member = mock<User>({ id: 'member', role: mock({ scopes: [] }) });
			const ctx = { trx: mock<Transaction>() };
			const project = mock<Project>({ id: 'project-1' });
			roleRepository.findAll.mockResolvedValueOnce([PROJECT_ADMIN_ROLE]);
			roleService.rolesWithScope.mockImplementationOnce(async (_namespace, _scopes, loadRoles) => {
				expect(await loadRoles?.()).toEqual([PROJECT_ADMIN_ROLE]);
				return ['project:admin'];
			});
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);

			expect(
				await projectService.getProjectWithScope(member, project.id, ['workflow:create'], ctx),
			).toBe(project);
			expect(roleRepository.findAll).toHaveBeenCalledWith(ctx);
			expect(projectRepository.findOneWithUserRoles).toHaveBeenCalledWith(
				project.id,
				member.id,
				['project:admin'],
				ctx,
			);
		});

		it('uses the transaction for global access without loading project roles', async () => {
			const owner = mock<User>({ role: mock<Role>({ scopes: [{ slug: 'workflow:create' }] }) });
			const ctx = { trx: mock<Transaction>() };

			await projectService.getProjectWithScope(owner, 'project-1', ['workflow:create'], ctx);

			expect(roleService.rolesWithScope).not.toHaveBeenCalled();
			expect(projectRepository.findOneWithUserRoles).toHaveBeenCalledWith(
				'project-1',
				owner.id,
				undefined,
				ctx,
			);
		});
	});

	describe('getShareableProjectsAndCount', () => {
		const admin = { id: 'admin-user', role: { scopes: [{ slug: 'project:read' }] } } as any;
		const member = { id: 'member-user', role: { scopes: [] } } as any;
		const options = { skip: 0, take: 10 };

		beforeEach(() => {
			projectRepository.findAllProjectsAndCount.mockResolvedValue([[], 0]);
			projectRepository.getShareableProjectsAndCount.mockResolvedValue([[], 0]);
			projectRelationRepository.findAllByUser.mockResolvedValue([
				mock<ProjectRelationEntity>({ projectId: 'team-1' }),
			]);
			serviceAccountProjects.findAccountIdsInProjects.mockResolvedValue(['agent-in-team']);
		});

		afterEach(() => {
			vi.unstubAllEnvs();
			agentsConfig.serviceAccountsEnabled = false;
		});

		/** The list options that reached the repository, for an admin or for a member. */
		const listed = () =>
			projectRepository.findAllProjectsAndCount.mock.calls[0]?.[0] ??
			projectRepository.getShareableProjectsAndCount.mock.calls[0]?.[1];

		it('offers no service account with both switches off', async () => {
			await projectService.getShareableProjectsAndCount(member, {
				...options,
				includeServiceAccounts: true,
			});

			expect(listed()).toEqual({
				...options,
				serviceAccounts: { agents: false, standalone: false },
			});
		});

		it('offers standalone accounts, like people, without being asked', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SERVICE_ACCOUNTS', 'true');

			await projectService.getShareableProjectsAndCount(member, options);

			expect(listed()).toEqual({
				...options,
				serviceAccounts: { agents: false, standalone: true },
			});
		});

		it('offers a member the agents of their own projects next to the standalone accounts', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SERVICE_ACCOUNTS', 'true');
			agentsConfig.serviceAccountsEnabled = true;

			await projectService.getShareableProjectsAndCount(member, {
				...options,
				includeServiceAccounts: true,
			});

			expect(listed()).toEqual({
				...options,
				serviceAccounts: { agents: false, standalone: true, accountIds: ['agent-in-team'] },
			});
		});

		it('offers an admin every account when both kinds are shareable', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SERVICE_ACCOUNTS', 'true');
			agentsConfig.serviceAccountsEnabled = true;

			await projectService.getShareableProjectsAndCount(admin, {
				...options,
				includeServiceAccounts: true,
			});

			expect(listed()).toEqual({ ...options, serviceAccounts: undefined });
			expect(projectRelationRepository.findAllByUser).not.toHaveBeenCalled();
		});

		it('offers an admin only the agent accounts with the service accounts flag off', async () => {
			agentsConfig.serviceAccountsEnabled = true;

			await projectService.getShareableProjectsAndCount(admin, {
				...options,
				includeServiceAccounts: true,
			});

			// A filter on the kind, not a list of every agent account.
			expect(listed()).toEqual({
				...options,
				serviceAccounts: { agents: true, standalone: false },
			});
			expect(projectRelationRepository.findAllByUser).not.toHaveBeenCalled();
		});
	});

	describe('getAccessibleProjectsAndCount', () => {
		const options = { skip: 0, take: 10, search: 'test' };

		it('should call findAllProjectsAndCount for admin users', async () => {
			const adminUser = {
				id: 'admin-user',
				role: { scopes: [{ slug: 'project:read' }] },
			} as any;

			const expected: [Project[], number] = [[mock<Project>({ id: 'p1', name: 'Project 1' })], 1];
			projectRepository.findAllProjectsAndCount.mockResolvedValueOnce(expected);

			const result = await projectService.getAccessibleProjectsAndCount(adminUser, options);

			// With both service account switches off, no personal project of an account shows.
			expect(projectRepository.findAllProjectsAndCount).toHaveBeenCalledWith({
				...options,
				serviceAccounts: { agents: false, standalone: false },
			});
			expect(result).toEqual({ projects: expected[0], count: expected[1] });
		});

		it('should call getAccessibleProjectsAndCount for non-admin users', async () => {
			const memberUser = {
				id: 'member-user',
				role: { scopes: [] },
			} as any;

			const expected: [Project[], number] = [[mock<Project>({ id: 'p2', name: 'Project 2' })], 1];
			projectRepository.getAccessibleProjectsAndCount.mockResolvedValueOnce(expected);

			const result = await projectService.getAccessibleProjectsAndCount(memberUser, options);

			expect(projectRepository.getAccessibleProjectsAndCount).toHaveBeenCalledWith('member-user', {
				...options,
				serviceAccounts: { agents: false, standalone: false },
			});
			expect(result).toEqual({ projects: expected[0], count: expected[1] });
		});
	});

	describe('getProjectsAndCount', () => {
		it('orders the page by creation time, then id, so cursor pages are stable', async () => {
			projectRepository.findAndCount.mockResolvedValueOnce([[], 0]);

			await projectService.getProjectsAndCount({ offset: 20, limit: 10 });

			expect(projectRepository.findAndCount).toHaveBeenCalledWith({
				skip: 20,
				take: 10,
				order: { createdAt: 'ASC', id: 'ASC' },
			});
		});
	});

	describe('addUsersToProject', () => {
		it('throws if called with a personal project', async () => {
			// ARRANGE
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ type: 'personal', projectRelations: [] }),
			);
			roleService.isRoleLicensed.mockReturnValueOnce(true);

			// ACT & ASSERT
			const result = projectService.addUsersToProject({
				user,
				projectId,
				relations: [{ userId: '1234', role: 'project:admin' }],
			});
			await expect(result).rejects.toThrow(ForbiddenError);
			await expect(result).rejects.toThrow("Personal projects can't have members.");
			expect(projectRelationRepository.save).not.toHaveBeenCalled();
		});

		it('throws if trying to add a personalOwner to a team project', async () => {
			// ARRANGE
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ type: 'team', projectRelations: [] }),
			);
			roleService.isRoleLicensed.mockReturnValueOnce(true);

			// ACT & ASSERT
			await expect(
				projectService.addUsersToProject({
					user,
					projectId,
					relations: [{ userId: '1234', role: PROJECT_OWNER_ROLE_SLUG }],
				}),
			).rejects.toThrowError("Can't add a personalOwner to a team project.");
		});

		it('notifies only the newly added users, not existing members', async () => {
			// ARRANGE
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					name: 'Team Project',
					type: 'team',
					// `existing` is already a member; `newcomer` is not.
					projectRelations: [mock<ProjectRelationEntity>({ userId: 'existing' })],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);

			// ACT
			await projectService.addUsersToProject({
				user,
				projectId,
				relations: [
					{ userId: 'existing', role: 'project:admin' },
					{ userId: 'newcomer', role: 'project:viewer' },
				],
				publicApi: 'editor_ui',
			});

			// ASSERT: mailer called once, only for the newcomer
			expect(userManagementMailer.notifyProjectShared).toHaveBeenCalledTimes(1);
			expect(userManagementMailer.notifyProjectShared).toHaveBeenCalledWith({
				sharer: user,
				newSharees: [{ userId: 'newcomer', role: 'project:viewer' }],
				project: { id: projectId, name: 'Team Project' },
				publicApi: 'editor_ui',
				ctx: {},
			});
		});

		it('skips instance owners and admins and saves the rest', async () => {
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, name: 'Team Project', type: 'team', projectRelations: [] }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([
				instanceUser('admin', 'global:admin'),
				instanceUser('member', 'global:member'),
			]);

			await projectService.addUsersToProject({
				user,
				projectId,
				relations: [
					{ userId: 'admin', role: 'project:viewer' },
					{ userId: 'member', role: 'project:viewer' },
				],
			});

			expect(projectRelationRepository.save).toHaveBeenCalledWith([
				{ projectId, userId: 'member', role: { slug: 'project:viewer' } },
			]);
			expect(userManagementMailer.notifyProjectShared).toHaveBeenCalledTimes(1);
			expect(userManagementMailer.notifyProjectShared).toHaveBeenCalledWith({
				sharer: user,
				newSharees: [{ userId: 'member', role: 'project:viewer' }],
				project: { id: projectId, name: 'Team Project' },
				publicApi: false,
				ctx: {},
			});
		});

		it('does not notify when no users are new', async () => {
			// ARRANGE
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					name: 'Team Project',
					type: 'team',
					projectRelations: [mock<ProjectRelationEntity>({ userId: 'existing' })],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);

			// ACT
			await projectService.addUsersToProject({
				user,
				projectId,
				relations: [{ userId: 'existing', role: 'project:admin' }],
			});

			// ASSERT
			expect(userManagementMailer.notifyProjectShared).not.toHaveBeenCalled();
		});

		describe('operation context on the share notification', () => {
			const projectId = '12345';

			beforeEach(() => {
				projectRepository.findOne.mockResolvedValueOnce(
					mock<Project>({
						id: projectId,
						name: 'Team Project',
						type: 'team',
						projectRelations: [],
					}),
				);
				roleService.isRoleLicensed.mockReturnValue(true);
			});

			it('passes the operation context to the share notification', async () => {
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				await projectService.addUsersToProject(
					{ user, projectId, relations: [{ userId: 'newcomer', role: 'project:viewer' }] },
					ctx,
				);

				expect(userManagementMailer.notifyProjectShared).toHaveBeenCalledWith(
					expect.objectContaining({ ctx }),
				);
			});

			it('passes an empty operation context when none is given', async () => {
				await projectService.addUsersToProject({
					user,
					projectId,
					relations: [{ userId: 'newcomer', role: 'project:viewer' }],
				});

				expect(userManagementMailer.notifyProjectShared.mock.calls[0][0].ctx).toEqual({});
			});
		});
	});

	describe('syncProjectRelations', () => {
		const projectId = '12345';
		const mockRelations: ProjectRelation[] = [
			{ userId: 'user1', role: 'project:admin' },
			{ userId: 'user2', role: 'project:viewer' },
		];

		beforeEach(() => {
			manager.transaction.mockImplementation(async (arg1: unknown, arg2?: unknown) => {
				const runInTransaction = (arg2 ?? arg1) as (
					entityManager: EntityManager,
				) => Promise<unknown>;
				return await runInTransaction(manager);
			});
		});

		it('should successfully sync project relations', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					type: 'team',
					projectRelations: [],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);

			sharedCredentialsRepository.find.mockResolvedValueOnce([
				mock<SharedCredentials>({ credentialsId: 'cred1' }),
				mock<SharedCredentials>({ credentialsId: 'cred2' }),
			]);

			await projectService.syncProjectRelations(projectId, mockRelations);

			expect(projectRepository.findOne).toHaveBeenCalledWith({
				where: { id: projectId },
				relations: { projectRelations: { role: true } },
			});

			expect(manager.delete).toHaveBeenCalled();
			expect(manager.insert).toHaveBeenCalled();
		});

		it('should throw error if project not found', async () => {
			projectRepository.findOne.mockResolvedValueOnce(null);

			await expect(projectService.syncProjectRelations(projectId, mockRelations)).rejects.toThrow(
				`Could not find project with ID: ${projectId}`,
			);
		});

		it('should throw error if unlicensed role is used', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					type: 'team',
					projectRelations: [],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(false);

			await expect(projectService.syncProjectRelations(projectId, mockRelations)).rejects.toThrow(
				'Your instance is not licensed to use role "project:admin"',
			);
		});

		it('should not throw error for existing role even if unlicensed', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: projectId,
					type: 'team',
					projectRelations: [{ userId: 'user1', role: PROJECT_ADMIN_ROLE }],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(false);

			sharedCredentialsRepository.find.mockResolvedValueOnce([]);

			await expect(
				projectService.syncProjectRelations(projectId, [
					{ userId: 'user1', role: 'project:admin' },
				]),
			).resolves.not.toThrow();
		});

		describe('cleanup for orphaned credential entries', () => {
			let mockProxy: Mocked<ICredentialConnectionStatusProvider>;

			beforeEach(() => {
				mockProxy = mock<ICredentialConnectionStatusProvider>();
				Object.defineProperty(projectService, 'connectionStatusProxy', {
					configurable: true,
					get: async () => mockProxy,
				});
			});

			it('calls cleanupOrphanedEntriesForUsers with the IDs of removed members', async () => {
				// ARRANGE — project has two members; incoming relations keep only user1
				projectRepository.findOne.mockResolvedValueOnce(
					Object.assign(mock<Project>(), {
						id: projectId,
						type: 'team',
						projectRelations: [
							{ userId: 'user1', role: PROJECT_ADMIN_ROLE },
							{ userId: 'user2', role: PROJECT_VIEWER_ROLE },
						],
					}),
				);
				roleService.isRoleLicensed.mockReturnValue(true);

				// ACT
				await projectService.syncProjectRelations(projectId, [
					{ userId: 'user1', role: 'project:admin' },
				]);

				// ASSERT — user2 was removed → cleanup must run for user2
				expect(mockProxy.cleanupOrphanedEntriesForUsers).toHaveBeenCalledWith(['user2'], manager);
			});

			it('calls cleanupOrphanedEntriesForUsers with union of removed and role-changed IDs', async () => {
				// ARRANGE — user2 removed, user3 role changed
				projectRepository.findOne.mockResolvedValueOnce(
					Object.assign(mock<Project>(), {
						id: projectId,
						type: 'team',
						projectRelations: [
							{ userId: 'user1', role: PROJECT_ADMIN_ROLE },
							{ userId: 'user2', role: PROJECT_VIEWER_ROLE },
							{ userId: 'user3', role: PROJECT_VIEWER_ROLE },
						],
					}),
				);
				roleService.isRoleLicensed.mockReturnValue(true);

				// ACT — user2 dropped, user3 role changed viewer → admin
				await projectService.syncProjectRelations(projectId, [
					{ userId: 'user1', role: 'project:admin' },
					{ userId: 'user3', role: 'project:admin' },
				]);

				// ASSERT — both user2 (removed) and user3 (role changed) are in the set
				expect(mockProxy.cleanupOrphanedEntriesForUsers).toHaveBeenCalledWith(
					expect.arrayContaining(['user2', 'user3']),
					manager,
				);
				const [affectedIds] = mockProxy.cleanupOrphanedEntriesForUsers.mock.calls[0] as [
					string[],
					EntityManager,
				];
				expect(affectedIds).toHaveLength(2);
			});

			it('does not call cleanupOrphanedEntriesForUsers when no members are affected', async () => {
				// ARRANGE — incoming relations are identical to current ones
				projectRepository.findOne.mockResolvedValueOnce(
					Object.assign(mock<Project>(), {
						id: projectId,
						type: 'team',
						projectRelations: [
							{ userId: 'user1', role: PROJECT_ADMIN_ROLE },
							{ userId: 'user2', role: PROJECT_VIEWER_ROLE },
						],
					}),
				);
				roleService.isRoleLicensed.mockReturnValue(true);

				// ACT — no changes; same users, same roles
				await projectService.syncProjectRelations(projectId, [
					{ userId: 'user1', role: 'project:admin' },
					{ userId: 'user2', role: 'project:viewer' },
				]);

				// ASSERT — no affected users → cleanup must not be called
				expect(mockProxy.cleanupOrphanedEntriesForUsers).not.toHaveBeenCalled();
			});
		});
	});

	describe('addUsersWithConflictSemantics', () => {
		it('treats an instance owner as already having access and adds the rest', async () => {
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, name: 'Team Project', type: 'team', projectRelations: [] }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([instanceUser('owner', 'global:owner')]);

			const result = await projectService.addUsersWithConflictSemantics(user, projectId, [
				{ userId: 'owner', role: 'project:viewer' },
				{ userId: 'member', role: 'project:viewer' },
			]);

			expect(result.added).toEqual([{ userId: 'member', role: 'project:viewer' }]);
			expect(result.conflicts).toEqual([]);
			expect(projectRelationRepository.insert).toHaveBeenCalledWith([
				{ projectId, userId: 'member', role: { slug: 'project:viewer' } },
			]);
		});

		it('does not report a conflict for an instance admin who holds another role', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: '12345',
					type: 'team',
					projectRelations: [{ userId: 'admin', role: PROJECT_VIEWER_ROLE }],
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([instanceUser('admin', 'global:admin')]);

			const result = await projectService.addUsersWithConflictSemantics(user, '12345', [
				{ userId: 'admin', role: 'project:editor' },
			]);

			expect(result).toMatchObject({ added: [], conflicts: [] });
			expect(projectRelationRepository.insert).not.toHaveBeenCalled();
		});

		it('adds a disabled instance admin like any other user', async () => {
			const projectId = '12345';
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, name: 'Team Project', type: 'team', projectRelations: [] }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([
				instanceUser('disabled-admin', 'global:admin', true),
			]);

			const result = await projectService.addUsersWithConflictSemantics(user, projectId, [
				{ userId: 'disabled-admin', role: 'project:editor' },
			]);

			expect(result.added).toEqual([{ userId: 'disabled-admin', role: 'project:editor' }]);
			expect(projectRelationRepository.insert).toHaveBeenCalledWith([
				{ projectId, userId: 'disabled-admin', role: { slug: 'project:editor' } },
			]);
		});
	});

	describe('deleteUserFromProject', () => {
		let mockProxy: Mocked<ICredentialConnectionStatusProvider>;

		beforeEach(() => {
			mockProxy = mock<ICredentialConnectionStatusProvider>();
			Object.defineProperty(projectService, 'connectionStatusProxy', {
				configurable: true,
				get: async () => mockProxy,
			});
			manager.transaction.mockImplementation(async (arg1: unknown, arg2?: unknown) => {
				const runInTransaction = (arg2 ?? arg1) as (
					entityManager: EntityManager,
				) => Promise<unknown>;
				return await runInTransaction(manager);
			});
		});

		it('calls cleanupOrphanedEntriesForUsers with the removed userId', async () => {
			// ARRANGE
			const projectId = 'proj-1';
			const userId = 'user-to-remove';
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: projectId,
					type: 'team',
					projectRelations: [
						{ userId, role: PROJECT_VIEWER_ROLE },
						{ userId: 'owner', role: PROJECT_ADMIN_ROLE },
					],
				}),
			);

			// ACT
			await projectService.deleteUserFromProject(user, projectId, userId);

			// ASSERT — member removed → cleanup must run inside the same transaction
			expect(mockProxy.cleanupOrphanedEntriesForUsers).toHaveBeenCalledWith([userId], manager);
		});

		it('throws when trying to remove the project owner', async () => {
			// ARRANGE
			const projectId = 'proj-1';
			const ownerId = 'owner-user';
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: projectId,
					type: 'team',
					projectRelations: [
						{ userId: ownerId, role: { ...PROJECT_ADMIN_ROLE, slug: PROJECT_OWNER_ROLE_SLUG } },
					],
				}),
			);

			// ACT & ASSERT
			await expect(projectService.deleteUserFromProject(user, projectId, ownerId)).rejects.toThrow(
				'Project owner cannot be removed from the project',
			);
			expect(mockProxy.cleanupOrphanedEntriesForUsers).not.toHaveBeenCalled();
		});

		it('throws when trying to remove an instance admin', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: 'proj-1',
					type: 'team',
					projectRelations: [{ userId: 'admin', role: PROJECT_ADMIN_ROLE }],
				}),
			);
			userRepository.findManyByIds.mockResolvedValueOnce([instanceUser('admin', 'global:admin')]);

			await expect(projectService.deleteUserFromProject(user, 'proj-1', 'admin')).rejects.toThrow(
				"This user has access through their instance role and can't be removed from the project.",
			);
			expect(manager.delete).not.toHaveBeenCalled();
		});

		it('throws a forbidden error for a personal project', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				Object.assign(mock<Project>(), {
					id: 'proj-1',
					type: 'personal',
					projectRelations: [{ userId: 'member', role: PROJECT_VIEWER_ROLE }],
				}),
			);

			const result = projectService.deleteUserFromProject(user, 'proj-1', 'member');
			await expect(result).rejects.toThrow(ForbiddenError);
			await expect(result).rejects.toThrow("Personal projects can't have members.");
			expect(manager.delete).not.toHaveBeenCalled();
		});
	});

	describe('updateProject', () => {
		beforeEach(() => {
			vi.clearAllMocks();
			ownershipService.invalidateWorkflowProjectCacheForProject.mockResolvedValue(undefined);
		});

		it('should trim whitespace from tag keys on save', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', {
				name: 'My Project',
				customTelemetryTags: [
					{ key: '  env  ', value: 'production' },
					{ key: 'team ', value: 'backend' },
				],
			});

			expect(projectRepository.update).toHaveBeenCalledWith(
				{ id: 'proj-1', type: 'team' },
				expect.objectContaining({
					customTelemetryTags: [
						{ key: 'env', value: 'production' },
						{ key: 'team', value: 'backend' },
					],
				}),
			);
		});

		it('should filter out tags with empty keys after trimming', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', {
				name: 'My Project',
				customTelemetryTags: [
					{ key: '   ', value: 'ignored' },
					{ key: 'region', value: 'us-east' },
				],
			});

			expect(projectRepository.update).toHaveBeenCalledWith(
				{ id: 'proj-1', type: 'team' },
				expect.objectContaining({
					customTelemetryTags: [{ key: 'region', value: 'us-east' }],
				}),
			);
		});

		it('should save undefined customTelemetryTags when not provided', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', { name: 'My Project' });

			expect(projectRepository.update).toHaveBeenCalledWith(
				{ id: 'proj-1', type: 'team' },
				expect.objectContaining({ customTelemetryTags: undefined }),
			);
		});

		it('should invalidate workflow project cache after a successful update', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', { name: 'Updated' });

			expect(ownershipService.invalidateWorkflowProjectCacheForProject).toHaveBeenCalledWith(
				'proj-1',
			);
		});

		it('should throw NotFoundError when project is not found', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 0 } as never);
			projectRepository.findOneBy.mockResolvedValueOnce(null);

			await expect(
				projectService.updateProject(user, 'missing-proj', { name: 'Ghost' }),
			).rejects.toThrow('Could not find project with ID: missing-proj');
		});

		it('throws a forbidden error for a personal project', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 0 } as never);
			projectRepository.findOneBy.mockResolvedValueOnce(
				mock<Project>({ id: 'personal-proj', type: 'personal' }),
			);

			const result = projectService.updateProject(user, 'personal-proj', { name: 'Renamed' });
			await expect(result).rejects.toThrow(ForbiddenError);
			await expect(result).rejects.toThrow("Personal projects can't be updated.");
			expect(projectRepository.findOneBy).toHaveBeenCalledWith({ id: 'personal-proj' });
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('emits team-project-updated with the otel tag count when tags are provided', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', {
				name: 'My Project',
				customTelemetryTags: [
					{ key: 'env', value: 'production' },
					{ key: 'team', value: 'backend' },
				],
			});

			expect(eventService.emit).toHaveBeenCalledWith('team-project-updated', {
				userId: 'actor-user',
				role: 'global:owner',
				projectId: 'proj-1',
				otelProjectCustomTagsCount: 2,
			});
		});

		it('emits team-project-updated without the otel tag count when tags are omitted', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 1 } as never);

			await projectService.updateProject(user, 'proj-1', { name: 'My Project' });

			expect(eventService.emit).toHaveBeenCalledWith('team-project-updated', {
				userId: 'actor-user',
				role: 'global:owner',
				projectId: 'proj-1',
			});
		});

		it('does not emit when the project is not found', async () => {
			projectRepository.update.mockResolvedValueOnce({ affected: 0 } as never);

			await expect(
				projectService.updateProject(user, 'missing-proj', { name: 'Ghost' }),
			).rejects.toThrow();

			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('changeUserRoleInProject', () => {
		const projectId = '12345';
		const mockRelations = [
			{ userId: 'user1', role: { slug: 'project:admin' } },
			{ userId: 'user2', role: { slug: 'project:viewer' } },
		];

		let mockProxy: Mocked<ICredentialConnectionStatusProvider>;

		beforeEach(() => {
			mockProxy = mock<ICredentialConnectionStatusProvider>();
			Object.defineProperty(projectService, 'connectionStatusProxy', {
				configurable: true,
				get: async () => mockProxy,
			});
			manager.transaction.mockImplementation(async (arg1: unknown, arg2?: unknown) => {
				const runInTransaction = (arg2 ?? arg1) as (
					entityManager: EntityManager,
				) => Promise<unknown>;
				return await runInTransaction(manager);
			});
		});

		it('throws when trying to change the role of an instance admin', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, type: 'team', projectRelations: mockRelations }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([instanceUser('user1', 'global:owner')]);

			await expect(
				projectService.changeUserRoleInProject(user, projectId, 'user1', 'project:viewer'),
			).rejects.toThrow(ForbiddenError);
			expect(manager.update).not.toHaveBeenCalled();
		});

		it('throws a forbidden error for an instance admin with no relation to the project', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, type: 'team', projectRelations: mockRelations }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			userRepository.findManyByIds.mockResolvedValueOnce([instanceUser('admin', 'global:admin')]);

			await expect(
				projectService.changeUserRoleInProject(user, projectId, 'admin', 'project:viewer'),
			).rejects.toThrow(ForbiddenError);
			expect(manager.update).not.toHaveBeenCalled();
		});

		it('should successfully change the user role in the project', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					type: 'team',
					projectRelations: mockRelations,
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);
			projectRelationRepository.find.mockResolvedValue(mockRelations as never);

			await projectService.changeUserRoleInProject(user, projectId, 'user2', 'project:admin');

			expect(projectRepository.findOne).toHaveBeenCalledWith({
				where: { id: projectId },
				relations: { projectRelations: { role: true } },
			});

			expect(manager.update).toHaveBeenCalledWith(
				ProjectRelationEntity,
				{ projectId, userId: 'user2' },
				{ role: { slug: 'project:admin' } },
			);
			expect(mockProxy.cleanupOrphanedEntriesForUsers).toHaveBeenCalledWith(['user2'], manager);

			expect(eventService.emit).toHaveBeenCalledWith('team-project-updated', {
				userId: 'actor-user',
				role: 'global:owner',
				members: [
					{ userId: 'user1', role: 'project:admin' },
					{ userId: 'user2', role: 'project:viewer' },
				],
				projectId,
			});
		});

		it('should throw if the user is not part of the project', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({
					id: projectId,
					type: 'team',
					projectRelations: mockRelations,
				}),
			);
			roleService.isRoleLicensed.mockReturnValue(true);

			await expect(
				projectService.changeUserRoleInProject(user, projectId, 'user3', 'project:admin'),
			).rejects.toThrow(`Could not find project with ID: ${projectId}`);

			expect(projectRepository.findOne).toHaveBeenCalledWith({
				where: { id: projectId },
				relations: { projectRelations: { role: true } },
			});
		});

		it('should throw if the role to be set is `project:personalOwner`', async () => {
			await expect(
				projectService.changeUserRoleInProject(user, projectId, 'user2', PROJECT_OWNER_ROLE_SLUG),
			).rejects.toThrow('Personal owner cannot be added to a team project.');
		});

		it('should throw if the project does not exist', async () => {
			projectRepository.findOne.mockResolvedValueOnce(null);
			roleService.isRoleLicensed.mockReturnValue(true);

			await expect(
				projectService.changeUserRoleInProject(user, projectId, 'user2', 'project:admin'),
			).rejects.toThrow(`Could not find project with ID: ${projectId}`);

			expect(projectRepository.findOne).toHaveBeenCalledWith({
				where: { id: projectId },
				relations: { projectRelations: { role: true } },
			});
		});

		it('throws a forbidden error for a personal project', async () => {
			projectRepository.findOne.mockResolvedValueOnce(
				mock<Project>({ id: projectId, type: 'personal', projectRelations: mockRelations }),
			);
			roleService.isRoleLicensed.mockReturnValue(true);

			const result = projectService.changeUserRoleInProject(
				user,
				projectId,
				'user2',
				'project:admin',
			);
			await expect(result).rejects.toThrow(ForbiddenError);
			await expect(result).rejects.toThrow("Personal projects can't have members.");
			expect(manager.update).not.toHaveBeenCalled();
		});
	});

	describe('createTeamProject', () => {
		it('runs the project mutation hooks for the new project', async () => {
			const project = mock<Project>({ id: 'new-project' });
			projectRepository.insertTeamProjectWithAdmin.mockResolvedValueOnce(project);

			const created = await projectService.createTeamProject(user, { name: 'Team' });

			expect(created).toBe(project);
			expect(projectMutationHooks.afterTeamProjectCreated).toHaveBeenCalledExactlyOnceWith(
				'new-project',
			);
		});
	});

	describe('deleteProject', () => {
		const user = {
			id: 'user-1',
			role: { slug: 'global:owner', scopes: [{ slug: 'project:delete' }] },
		} as any;

		const variablesService = { updateCache: vi.fn() };

		beforeEach(() => {
			Object.defineProperty(projectService, 'workflowService', {
				configurable: true,
				get: async () => ({ delete: vi.fn() }),
			});
			Object.defineProperty(projectService, 'credentialsService', {
				configurable: true,
				get: async () => ({ delete: vi.fn() }),
			});
			Object.defineProperty(projectService, 'variablesService', {
				configurable: true,
				get: async () => variablesService,
			});
		});

		it('refreshes the variables cache after the project is removed', async () => {
			// ARRANGE
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockReturnValue(false);
			projectRelationRepository.findBy.mockResolvedValueOnce([]);

			// ACT
			await projectService.deleteProject(user, project.id);

			// ASSERT
			expect(variablesService.updateCache).toHaveBeenCalledTimes(1);
			expect(projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0]).toBeLessThan(
				variablesService.updateCache.mock.invocationCallOrder[0],
			);
		});

		it('does not refresh the variables cache when the user lacks the project:delete scope', async () => {
			// ARRANGE
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(null);

			// ACT & ASSERT
			await expect(projectService.deleteProject(user, 'project-1')).rejects.toThrow();
			expect(projectRepository.removeProjectForDeletion).not.toHaveBeenCalled();
			expect(variablesService.updateCache).not.toHaveBeenCalled();
		});

		it('still finishes the delete when the variables cache refresh fails', async () => {
			// ARRANGE
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockReturnValue(false);
			projectRelationRepository.findBy.mockResolvedValueOnce([]);
			variablesService.updateCache.mockRejectedValueOnce(new Error('cache unavailable'));

			// ACT
			await projectService.deleteProject(user, project.id);

			// ASSERT
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to refresh the variables cache on project delete',
				expect.objectContaining({ projectId: project.id, error: 'cache unavailable' }),
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'team-project-deleted',
				expect.objectContaining({ projectId: project.id }),
			);
		});

		it('calls cleanupOrphanedEntriesForUsers with member IDs after project is deleted', async () => {
			// ARRANGE
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			const mockProxy = mock<ICredentialConnectionStatusProvider>();
			Object.defineProperty(projectService, 'connectionStatusProxy', {
				configurable: true,
				get: async () => mockProxy,
			});
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockReturnValue(false);
			// Two members in the project
			projectRelationRepository.findBy.mockResolvedValueOnce([
				{ userId: 'member-1' },
				{ userId: 'member-2' },
			] as never);

			// ACT
			await projectService.deleteProject(user, project.id);

			// ASSERT — project removed first, then cleanup for former members
			expect(projectRepository.removeProjectForDeletion).toHaveBeenCalledWith(
				project,
				expect.anything(),
			);
			expect(mockProxy.cleanupOrphanedEntriesForUsers).toHaveBeenCalledWith([
				'member-1',
				'member-2',
			]);
			expect(projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0]).toBeLessThan(
				mockProxy.cleanupOrphanedEntriesForUsers.mock.invocationCallOrder[0],
			);

			expect(eventService.emit).toHaveBeenCalledWith('team-project-deleted', {
				userId: 'user-1',
				role: 'global:owner',
				projectId: project.id,
				removalType: 'delete',
				targetProjectId: undefined,
			});
		});

		it('skips credential cleanup when the project had no members', async () => {
			// ARRANGE
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			const mockProxy = mock<ICredentialConnectionStatusProvider>();
			Object.defineProperty(projectService, 'connectionStatusProxy', {
				configurable: true,
				get: async () => mockProxy,
			});
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockReturnValue(false);
			projectRelationRepository.findBy.mockResolvedValueOnce([]);

			// ACT
			await projectService.deleteProject(user, project.id);

			// ASSERT — no members → cleanup must not be called
			expect(projectRepository.removeProjectForDeletion).toHaveBeenCalledWith(
				project,
				expect.anything(),
			);
			expect(mockProxy.cleanupOrphanedEntriesForUsers).not.toHaveBeenCalled();
		});

		it('cleans agent knowledge files before project deletion cascades agent files', async () => {
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			Object.defineProperty(projectService, 'agentProjectCleanupService', {
				configurable: true,
				get: async () =>
					new AgentProjectCleanupService(
						agentRepository,
						agentKnowledgeService,
						agentExecutionService,
						agentChatAttachmentService,
						agentTestChatService,
						logger,
						mock<AgentProjectDeletionRepository>(),
						mock<AgentSessionStopService>(),
						mock<AgentExecutionRepository>(),
						agentServiceAccount,
						mock(),
					),
			});
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockImplementation((moduleName) => moduleName === 'agents');
			projectRelationRepository.findBy.mockResolvedValueOnce([]);
			agentRepository.findByProjectId.mockResolvedValueOnce([
				{ id: 'agent-1' },
				{ id: 'agent-2' },
			] as never);

			await projectService.deleteProject(user, project.id);

			expect(agentRepository.findByProjectId).toHaveBeenCalledWith(project.id);
			expect(agentServiceAccount.deleteForAgent).toHaveBeenCalledWith(
				{ id: 'agent-1' },
				user,
				undefined,
				{},
				expect.any(Function),
				{ source: 'project-deletion' },
			);
			expect(agentChatAttachmentService.deleteByProject).toHaveBeenCalledWith(project.id);
			expect(agentChatAttachmentService.deleteByProject.mock.invocationCallOrder[0]).toBeLessThan(
				projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0],
			);
			expect(agentKnowledgeService.deleteAllFilesForAgent).toHaveBeenCalledWith(
				project.id,
				'agent-1',
			);
			expect(agentKnowledgeService.deleteAllFilesForAgent).toHaveBeenCalledWith(
				project.id,
				'agent-2',
			);
			expect(agentKnowledgeService.deleteAllFilesForAgent.mock.invocationCallOrder[1]).toBeLessThan(
				projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0],
			);
			expect(agentKnowledgeService.destroyKnowledgeSandbox).toHaveBeenCalledWith(
				project.id,
				'agent-1',
			);
			expect(agentKnowledgeService.destroyKnowledgeSandbox).toHaveBeenCalledWith(
				project.id,
				'agent-2',
			);
			expect(agentExecutionService.deleteExecutionLogsForProject).toHaveBeenCalledWith(project.id);
			expect(agentTestChatService.clearAllTestChatMessages).toHaveBeenCalledWith('agent-1');
			expect(agentTestChatService.clearAllTestChatMessages).toHaveBeenCalledWith('agent-2');
			expect(agentExecutionService.deleteMemoryThreadsForProject).toHaveBeenCalledWith(project.id);
			expect(
				agentExecutionService.deleteExecutionLogsForProject.mock.invocationCallOrder[0],
			).toBeLessThan(
				agentExecutionService.deleteMemoryThreadsForProject.mock.invocationCallOrder[0],
			);
			expect(
				agentExecutionService.deleteMemoryThreadsForProject.mock.invocationCallOrder[0],
			).toBeLessThan(projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0]);
		});

		it('deletes the knowledge file content of the project in the delete transaction and after the commit', async () => {
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			const knowledgeProjectDeletion = mock<KnowledgeProjectDeletionService>();
			const filesStoredOutsideDatabase = [
				{ storedAt: 's3' as const, storageKey: 'knowledge-collections/c1/files/f1/content' },
			];

			knowledgeProjectDeletion.completeProjectDeletion.mockResolvedValue(
				filesStoredOutsideDatabase,
			);

			Object.defineProperty(projectService, 'knowledgeProjectDeletionService', {
				configurable: true,
				get: async () => knowledgeProjectDeletion,
			});

			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockImplementation((moduleName) => moduleName === 'knowledge');
			projectRelationRepository.findBy.mockResolvedValueOnce([]);

			await projectService.deleteProject(user, project.id);

			expect(knowledgeProjectDeletion.beginProjectDeletion).toHaveBeenCalledWith(project.id);
			expect(knowledgeProjectDeletion.completeProjectDeletion).toHaveBeenCalledWith(
				project.id,
				expect.anything(),
			);

			expect(knowledgeProjectDeletion.deleteStoredFiles).toHaveBeenCalledWith(
				project.id,
				filesStoredOutsideDatabase,
			);

			const beginOrder = knowledgeProjectDeletion.beginProjectDeletion.mock.invocationCallOrder[0];
			const completeOrder =
				knowledgeProjectDeletion.completeProjectDeletion.mock.invocationCallOrder[0];
			const removeOrder = projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0];
			const contentOrder = knowledgeProjectDeletion.deleteStoredFiles.mock.invocationCallOrder[0];

			expect(beginOrder).toBeLessThan(completeOrder);
			expect(completeOrder).toBeLessThan(removeOrder);
			expect(removeOrder).toBeLessThan(contentOrder);
		});

		describe('operation context on the cascaded deletes', () => {
			const workflowDelete = vi.fn();
			const credentialDelete = vi.fn();

			beforeEach(() => {
				Object.defineProperty(projectService, 'workflowService', {
					configurable: true,
					get: async () => ({ delete: workflowDelete }),
				});
				Object.defineProperty(projectService, 'credentialsService', {
					configurable: true,
					get: async () => ({ delete: credentialDelete }),
				});
				const project = mock<Project>({ id: 'project-1', type: 'team' });
				projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
				projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
				sharedWorkflowRepository.find.mockReset();
				sharedCredentialsRepository.find.mockReset();
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					mock<SharedWorkflow>({ workflowId: 'workflow-1' }),
				]);
				sharedCredentialsRepository.find.mockResolvedValueOnce([
					mock<SharedCredentials>({
						credentialsId: 'credential-1',
						credentials: { id: 'credential-1', isResolvable: false },
					}),
				]);
				moduleRegistry.isActive.mockReturnValue(false);
				projectRelationRepository.findBy.mockResolvedValueOnce([]);
			});

			it('passes the operation context to the workflow and credential deletes', async () => {
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				await projectService.deleteProject(user, 'project-1', {}, ctx);

				expect(workflowDelete).toHaveBeenCalledWith(
					user,
					'workflow-1',
					true,
					{ publicApi: false },
					ctx,
				);
				expect(credentialDelete).toHaveBeenCalledWith(user, 'credential-1', {}, ctx);
			});

			it('runs the deletion hooks as the caller, then their callback', async () => {
				const afterProjectDeleted = vi.fn();
				projectMutationHooks.beforeProjectDeleted.mockResolvedValueOnce(afterProjectDeleted);
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				await projectService.deleteProject(user, 'project-1', {}, ctx);

				expect(projectMutationHooks.beforeProjectDeleted).toHaveBeenCalledExactlyOnceWith(
					{ projectId: 'project-1', userId: user.id, loginId: 'login-1' },
					expect.anything(),
				);
				expect(afterProjectDeleted).toHaveBeenCalledOnce();
			});

			it('passes an empty operation context when none is given', async () => {
				await projectService.deleteProject(user, 'project-1');

				expect(workflowDelete.mock.calls[0][4]).toEqual({});
				expect(credentialDelete.mock.calls[0][3]).toEqual({});
			});
		});

		describe('migrating end-user credentials', () => {
			// all scopes deleteProject needs, so both project lookups short-circuit on global scope
			const migratingUser = {
				id: 'user-1',
				role: {
					slug: 'global:owner',
					scopes: [
						{ slug: 'project:delete' },
						{ slug: 'credential:create' },
						{ slug: 'workflow:create' },
						{ slug: 'dataTable:create' },
						{ slug: 'folder:create' },
					],
				},
			} as any;
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			const endUserCredential = mock<SharedCredentials>({
				credentialsId: 'credential-1',
				credentials: mock<SharedCredentials['credentials']>({
					id: 'credential-1',
					name: 'End-user credential',
					isResolvable: true,
				}),
			});

			const ownershipTransferService = mock<OwnershipTransferService>();

			beforeEach(() => {
				Object.defineProperty(projectService, 'connectionStatusProxy', {
					configurable: true,
					get: async () => mock<ICredentialConnectionStatusProvider>(),
				});
				Object.defineProperty(projectService, 'ownershipTransferService', {
					configurable: true,
					get: async () => ownershipTransferService,
				});
				ownershipTransferService.enforceTransferPolicy.mockResolvedValue(undefined);
				// reset first: `vi.clearAllMocks()` leaves any unconsumed `...Once` queues behind
				projectRepository.findOneWithUserRoles.mockReset();
				sharedWorkflowRepository.find.mockReset();
				sharedCredentialsRepository.find.mockReset();
				projectRelationRepository.findBy.mockReset();
				projectRepository.removeProjectForDeletion.mockResolvedValue(project);
				sharedWorkflowRepository.find.mockResolvedValue([]);
				sharedCredentialsRepository.find.mockResolvedValue([endUserCredential]);
				moduleRegistry.isActive.mockReturnValue(false);
				projectRelationRepository.findBy.mockResolvedValue([]);
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockImplementation(
					async (ids) => new Set(ids),
				);
				credentialsFinderService.findCredentialIdsWithScopeForUser.mockImplementation(
					async (ids) => new Set(ids),
				);
			});

			it('rejects a migration into a personal project before anything is migrated', async () => {
				// ARRANGE — source team project, target personal project
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(mock<Project>({ id: 'personal-1', type: 'personal' }));

				// ACT
				const deletion = projectService.deleteProject(migratingUser, project.id, {
					migrateToProject: 'personal-1',
				});

				// ASSERT — rejected, naming the offending credential
				await expect(deletion).rejects.toThrow(BadRequestError);
				await expect(deletion).rejects.toThrow('"End-user credential"');

				// nothing moved, project still there
				expect(sharedWorkflowRepository.makeOwner).not.toHaveBeenCalled();
				expect(sharedCredentialsRepository.makeOwner).not.toHaveBeenCalled();
				expect(projectRepository.removeProjectForDeletion).not.toHaveBeenCalled();
			});

			it('migrates end-user credentials into a team project', async () => {
				// ARRANGE — source and target are both team projects
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(mock<Project>({ id: 'team-2', type: 'team' }));

				// ACT
				await projectService.deleteProject(migratingUser, project.id, {
					migrateToProject: 'team-2',
				});

				// ASSERT
				expect(sharedCredentialsRepository.makeOwner).toHaveBeenCalledWith(
					['credential-1'],
					'team-2',
				);
				expect(projectRepository.removeProjectForDeletion).toHaveBeenCalledWith(
					project,
					expect.anything(),
				);

				expect(eventService.emit).toHaveBeenCalledWith('team-project-deleted', {
					userId: 'user-1',
					role: 'global:owner',
					projectId: project.id,
					removalType: 'transfer',
					targetProjectId: 'team-2',
				});
			});

			it('checks the target project policy before anything is migrated', async () => {
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(mock<Project>({ id: 'team-2', type: 'team' }));

				await projectService.deleteProject(migratingUser, project.id, {
					migrateToProject: 'team-2',
				});

				expect(ownershipTransferService.enforceTransferPolicy).toHaveBeenCalledExactlyOnceWith(
					project.id,
					'team-2',
					{ kind: 'user', user: migratingUser },
				);
				expect(
					ownershipTransferService.enforceTransferPolicy.mock.invocationCallOrder[0],
				).toBeLessThan(sharedCredentialsRepository.makeOwner.mock.invocationCallOrder[0]);
			});

			it('rejects the migration and moves nothing when the policy check throws', async () => {
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(mock<Project>({ id: 'team-2', type: 'team' }));
				const violation = new Error('blocked by policy');
				ownershipTransferService.enforceTransferPolicy.mockRejectedValue(violation);

				await expect(
					projectService.deleteProject(migratingUser, project.id, { migrateToProject: 'team-2' }),
				).rejects.toThrow(violation);

				expect(sharedWorkflowRepository.makeOwner).not.toHaveBeenCalled();
				expect(sharedCredentialsRepository.makeOwner).not.toHaveBeenCalled();
				expect(folderRepository.transferAllFoldersToProject).not.toHaveBeenCalled();
				expect(projectRepository.removeProjectForDeletion).not.toHaveBeenCalled();
			});

			it('skips the policy check when the project is deleted without a target', async () => {
				projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
				sharedCredentialsRepository.find.mockResolvedValue([]);

				await projectService.deleteProject(migratingUser, project.id);

				expect(ownershipTransferService.enforceTransferPolicy).not.toHaveBeenCalled();
			});

			it('finishes the transfer when the workflow project cache invalidation fails', async () => {
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(mock<Project>({ id: 'team-2', type: 'team' }));
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					mock<SharedWorkflow>({ workflowId: 'workflow-1' }),
				]);
				ownershipService.invalidateWorkflowProjectCacheByIds.mockRejectedValueOnce(
					new Error('cache unavailable'),
				);

				await projectService.deleteProject(migratingUser, project.id, {
					migrateToProject: 'team-2',
				});

				expect(ownershipService.invalidateWorkflowProjectCacheByIds).toHaveBeenCalledWith([
					'workflow-1',
				]);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('workflow project cache'),
					expect.objectContaining({ projectId: project.id }),
				);
				expect(variablesService.updateCache).toHaveBeenCalledTimes(1);
				expect(eventService.emit).toHaveBeenCalledWith(
					'team-project-deleted',
					expect.objectContaining({ projectId: project.id, removalType: 'transfer' }),
				);
			});
		});

		describe('move permissions on a transfer', () => {
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			const targetProject = mock<Project>({ id: 'team-2', type: 'team' });
			const ownedCredential = mock<SharedCredentials>({
				credentialsId: 'credential-1',
				credentials: mock<SharedCredentials['credentials']>({
					id: 'credential-1',
					isResolvable: false,
				}),
			});
			const ownershipTransferService = mock<OwnershipTransferService>();

			beforeEach(() => {
				Object.defineProperty(projectService, 'connectionStatusProxy', {
					configurable: true,
					get: async () => mock<ICredentialConnectionStatusProvider>(),
				});
				Object.defineProperty(projectService, 'ownershipTransferService', {
					configurable: true,
					get: async () => ownershipTransferService,
				});
				ownershipTransferService.enforceTransferPolicy.mockResolvedValue(undefined);
				projectRepository.findOneWithUserRoles.mockReset();
				sharedWorkflowRepository.find.mockReset();
				sharedCredentialsRepository.find.mockReset();
				projectRelationRepository.findBy.mockReset();
				projectRepository.findOneWithUserRoles
					.mockResolvedValueOnce(project)
					.mockResolvedValueOnce(targetProject);
				projectRepository.removeProjectForDeletion.mockResolvedValue(project);
				sharedWorkflowRepository.find.mockResolvedValue([
					mock<SharedWorkflow>({ workflowId: 'workflow-1' }),
					mock<SharedWorkflow>({ workflowId: 'workflow-2' }),
				]);
				sharedCredentialsRepository.find.mockResolvedValue([ownedCredential]);
				moduleRegistry.isActive.mockReturnValue(false);
				projectRelationRepository.findBy.mockResolvedValue([]);
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockImplementation(
					async (ids) => new Set(ids),
				);
				credentialsFinderService.findCredentialIdsWithScopeForUser.mockImplementation(
					async (ids) => new Set(ids),
				);
			});

			const expectNothingMoved = () => {
				expect(sharedWorkflowRepository.makeOwner).not.toHaveBeenCalled();
				expect(sharedCredentialsRepository.makeOwner).not.toHaveBeenCalled();
				expect(folderRepository.transferAllFoldersToProject).not.toHaveBeenCalled();
				expect(projectRepository.removeProjectForDeletion).not.toHaveBeenCalled();
			};

			it('requires folder:create on the target project', async () => {
				await projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' });

				expect(roleService.rolesWithScope).toHaveBeenCalledWith(
					'project',
					expect.arrayContaining(['folder:create']),
					expect.any(Function),
				);
			});

			it('checks workflow:move and credential:move on every owned resource', async () => {
				await projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' });

				expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
					['workflow-1', 'workflow-2'],
					user,
					['workflow:move'],
				);
				expect(credentialsFinderService.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
					['credential-1'],
					user,
					['credential:move'],
				);
				expect(sharedWorkflowRepository.makeOwner).toHaveBeenCalledWith(
					['workflow-1', 'workflow-2'],
					'team-2',
				);
				expect(sharedCredentialsRepository.makeOwner).toHaveBeenCalledWith(
					['credential-1'],
					'team-2',
				);
				expect(projectRepository.removeProjectForDeletion).toHaveBeenCalled();
			});

			it('refuses the transfer and moves nothing when the user cannot move a workflow', async () => {
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
					new Set(['workflow-1']),
				);

				await expect(
					projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
				).rejects.toThrow(ForbiddenError);

				expectNothingMoved();
			});

			it('refuses the transfer and moves nothing when the user cannot move a credential', async () => {
				credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());

				await expect(
					projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
				).rejects.toThrow(ForbiddenError);

				expectNothingMoved();
			});

			it.each([
				{ case: 'no workflows', workflows: [], credentials: [ownedCredential] },
				{
					case: 'no credentials',
					workflows: [mock<SharedWorkflow>({ workflowId: 'workflow-1' })],
					credentials: [],
				},
				{ case: 'no workflows and no credentials', workflows: [], credentials: [] },
			])('transfers the project when it has $case', async ({ workflows, credentials }) => {
				sharedWorkflowRepository.find.mockResolvedValue(workflows);
				sharedCredentialsRepository.find.mockResolvedValue(credentials);
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
					new Set(workflows.map((sw) => sw.workflowId)),
				);
				credentialsFinderService.findCredentialIdsWithScopeForUser.mockResolvedValue(
					new Set(credentials.map((sc) => sc.credentialsId)),
				);

				await expect(
					projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
				).resolves.toBeUndefined();

				expect(projectRepository.removeProjectForDeletion).toHaveBeenCalled();
			});

			it('does not check move permissions when the project is deleted without a target', async () => {
				projectRepository.findOneWithUserRoles.mockReset();
				projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);

				await projectService.deleteProject(user, project.id);

				expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
				expect(credentialsFinderService.findCredentialIdsWithScopeForUser).not.toHaveBeenCalled();
			});

			describe('knowledge collections', () => {
				const catalog = mock<KnowledgeCollectionCatalogService>();
				const knowledgeProjectDeletion = mock<KnowledgeProjectDeletionService>();
				const afterCollectionsMoved = vi.fn();
				// The projects where the user can edit agents.
				let canEditAgentsIn: Set<string>;

				beforeEach(() => {
					canEditAgentsIn = new Set([project.id, targetProject.id]);
					// The block setup answers the first two project lookups. Later lookups check agent permissions.
					projectRepository.findOneWithUserRoles.mockImplementation(async (projectId) =>
						canEditAgentsIn.has(projectId) ? mock<Project>({ id: projectId }) : null,
					);
					mockReset(catalog);
					mockReset(knowledgeProjectDeletion);
					afterCollectionsMoved.mockReset();
					Object.defineProperty(projectService, 'knowledgeCollectionCatalogService', {
						configurable: true,
						get: async () => catalog,
					});
					Object.defineProperty(projectService, 'knowledgeProjectDeletionService', {
						configurable: true,
						get: async () => knowledgeProjectDeletion,
					});
					moduleRegistry.isActive.mockImplementation((moduleName) => moduleName === 'knowledge');
					knowledgeProjectDeletion.completeProjectDeletion.mockResolvedValue([]);
					catalog.transferAllInProject.mockResolvedValue(afterCollectionsMoved);
				});

				it('sends the collection events after the project is deleted', async () => {
					catalog.hasSharedCollections.mockResolvedValue(true);

					await projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' });

					const removeOrder =
						projectRepository.removeProjectForDeletion.mock.invocationCallOrder[0];
					const sendOrder = afterCollectionsMoved.mock.invocationCallOrder[0];
					expect(removeOrder).toBeLessThan(sendOrder);
				});

				it('refuses the transfer when the user cannot edit agents in the target project', async () => {
					catalog.hasSharedCollections.mockResolvedValue(true);
					canEditAgentsIn.delete(targetProject.id);

					await expect(
						projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
					).rejects.toThrow('permission to edit agents in the target project');

					expectNothingMoved();
					expect(catalog.transferAllInProject).not.toHaveBeenCalled();
				});

				it('refuses the transfer when the user cannot edit agents in the deleted project', async () => {
					catalog.hasSharedCollections.mockResolvedValue(true);
					canEditAgentsIn.delete(project.id);

					await expect(
						projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
					).rejects.toThrow('permission to edit agents in this project');

					expectNothingMoved();
					expect(catalog.transferAllInProject).not.toHaveBeenCalled();
				});

				it('deletes the project without permission to edit agents when there are no collections to move', async () => {
					catalog.hasSharedCollections.mockResolvedValue(false);
					canEditAgentsIn.clear();

					await projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' });

					expect(projectRepository.removeProjectForDeletion).toHaveBeenCalled();
				});

				it('still moves a collection that was created after the checks', async () => {
					catalog.hasSharedCollections.mockResolvedValue(false);

					await projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' });

					expect(catalog.transferAllInProject).toHaveBeenCalledWith(
						project.id,
						'team-2',
						expect.anything(),
						{ sourceIsBeingDeleted: true },
					);
				});

				it('refuses the delete before anything moves when the target project is being deleted', async () => {
					catalog.hasSharedCollections.mockResolvedValue(true);
					catalog.assertCanReceiveCollections.mockRejectedValue(
						new BadRequestError('This project is being deleted.'),
					);

					await expect(
						projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
					).rejects.toThrow('This project is being deleted.');

					expectNothingMoved();
				});

				it('sends the collection events also when other work after the save fails', async () => {
					catalog.hasSharedCollections.mockResolvedValue(true);
					projectMutationHooks.beforeProjectDeleted.mockResolvedValueOnce(async () => {
						throw new Error('Hook failed');
					});

					await expect(
						projectService.deleteProject(user, project.id, { migrateToProject: 'team-2' }),
					).resolves.toBeUndefined();

					expect(afterCollectionsMoved).toHaveBeenCalledOnce();
				});
			});
		});

		it('destroys agent sandboxes even when knowledge file cleanup fails', async () => {
			const project = mock<Project>({ id: 'project-1', type: 'team' });
			Object.defineProperty(projectService, 'agentProjectCleanupService', {
				configurable: true,
				get: async () =>
					new AgentProjectCleanupService(
						agentRepository,
						agentKnowledgeService,
						agentExecutionService,
						agentChatAttachmentService,
						agentTestChatService,
						logger,
						mock<AgentProjectDeletionRepository>(),
						mock<AgentSessionStopService>(),
						mock<AgentExecutionRepository>(),
						agentServiceAccount,
						mock(),
					),
			});
			projectRepository.findOneWithUserRoles.mockResolvedValueOnce(project);
			projectRepository.removeProjectForDeletion.mockResolvedValueOnce(project);
			sharedWorkflowRepository.find.mockResolvedValueOnce([]);
			sharedCredentialsRepository.find.mockResolvedValueOnce([]);
			moduleRegistry.isActive.mockImplementation((moduleName) => moduleName === 'agents');
			projectRelationRepository.findBy.mockResolvedValueOnce([]);
			agentRepository.findByProjectId.mockResolvedValueOnce([{ id: 'agent-1' }] as never);
			agentKnowledgeService.deleteAllFilesForAgent.mockRejectedValueOnce(new Error('storage down'));

			await expect(projectService.deleteProject(user, project.id)).resolves.toBeUndefined();

			expect(agentKnowledgeService.destroyKnowledgeSandbox).toHaveBeenCalledWith(
				project.id,
				'agent-1',
			);
			expect(agentExecutionService.deleteExecutionLogsForProject).toHaveBeenCalledWith(project.id);
			expect(projectRepository.removeProjectForDeletion).toHaveBeenCalledWith(
				project,
				expect.anything(),
			);
		});
	});

	describe('findExistingProjectIds', () => {
		it('returns an empty set without querying when no ids are given', async () => {
			const result = await projectService.findExistingProjectIds([]);

			expect(result.size).toBe(0);
			expect(projectRepository.findExistingIds).not.toHaveBeenCalled();
		});

		it('returns the ids that exist in the database, unscoped by access', async () => {
			projectRepository.findExistingIds.mockResolvedValueOnce(['proj-1']);

			const result = await projectService.findExistingProjectIds(['proj-1', 'proj-missing']);

			expect(result).toEqual(new Set(['proj-1']));
		});
	});

	describe('findUserIdsByProjectId', () => {
		it('delegates to the project relation repository', async () => {
			projectRelationRepository.findUserIdsByProjectId.mockResolvedValueOnce(['user-1', 'user-2']);

			const result = await projectService.findUserIdsByProjectId('project-1');

			expect(projectRelationRepository.findUserIdsByProjectId).toHaveBeenCalledWith('project-1');
			expect(result).toEqual(['user-1', 'user-2']);
		});
	});
});
