import type { LicenseState } from '@n8n/backend-common';
import type {
	EventService,
	RoleService,
	WorkflowMutationHooksProxy,
	WorkflowPublishGuardProxy,
	ExecutionBlockedWorkflowsProviderProxy,
} from '@n8n/backend-services';
import type { GlobalConfig, WorkflowsConfig } from '@n8n/config';
import type {
	Transaction,
	OperationContext,
	Project,
	Role,
	TagEntity,
	User,
	WorkflowRepository,
	WorkflowPublishHistoryRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublishedVersionRepository,
	WorkflowTagMappingRepository,
} from '@n8n/db';
import { Person, WorkflowEntity, WorkflowHistory } from '@n8n/db';
import type { Scope, SecurityContext } from '@n8n/permissions';
import type { EntityManager } from '@n8n/typeorm';
import { QueryFailedError } from '@n8n/typeorm';
import type { IConnections, INode } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { ActiveWorkflowManager } from '@/active-workflow-manager';
import {
	BadRequestError,
	ConflictError,
	NotFoundError,
	UnprocessableRequestError,
} from '@n8n/errors';
import { WorkflowActivationBadRequestError } from '@/errors/response-errors/workflow-activation-bad-request.error';
import { WorkflowDeactivationBadRequestError } from '@/errors/response-errors/workflow-deactivation-bad-request.error';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import type { SharedWorkflowRepository } from '@n8n/db';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { ExternalHooks, WorkflowLifecycleHookActor } from '@/external-hooks';
import type { RedactionEnforcementService } from '@/modules/redaction/redaction-enforcement.service';
import type { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';
import type { PolicyCleared } from '@n8n/decorators';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';
import type { WorkflowScheduledJobOwner } from '@/scheduling/workflow-scheduled-job-owner';
import type { OwnershipService } from '@/services/ownership.service';

import type { TagService } from '@/services/tag.service';
import type { WebhookService } from '@/webhooks/webhook.service';
import * as WorkflowHelpers from '@/workflow-helpers';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import type { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';

import type { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import type { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';
import type { NodeGroupRulesFlagGate } from '@/workflows/node-group-rules-flag-gate';

import { WorkflowService } from '@/workflows/workflow.service';
import { ALL_RULES_RELAXED, NO_RULES_RELAXED } from './node-group-rules.test-data';

vi.mock('@/permissions.ee/check-access');
vi.mock('@/workflow-helpers');
vi.mock('@/generic-helpers');

const serviceAccountCtx = (): OperationContext => ({
	security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
});

describe('WorkflowService', () => {
	describe('getMany()', () => {
		let workflowService: WorkflowService;
		let workflowRepositoryMock: MockProxy<{
			getManyAndCountWithSharingSubquery: Mock;
			getWorkflowsAndFoldersWithCountWithSharingSubquery: Mock;
			findCallableSubworkflows: Mock;
			countWithSharingSubquery: Mock;
		}>;
		let roleServiceMock: MockProxy<RoleService>;
		let webhookServiceMock: MockProxy<WebhookService>;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let globalConfigMock: MockProxy<GlobalConfig>;
		let workflowPublicationStatusServiceMock: MockProxy<WorkflowPublicationStatusService>;
		let executionBlockedWorkflowsProviderMock: MockProxy<ExecutionBlockedWorkflowsProviderProxy>;

		beforeEach(() => {
			workflowRepositoryMock = mock();
			workflowRepositoryMock.getManyAndCountWithSharingSubquery.mockResolvedValue({
				workflows: [],
				count: 0,
			});

			roleServiceMock = mock<RoleService>();
			roleServiceMock.rolesWithScope.mockResolvedValue(['project:viewer']);

			webhookServiceMock = mock<WebhookService>();

			workflowFinderServiceMock = mock<WorkflowFinderService>();

			globalConfigMock = mock<GlobalConfig>({
				workflows: mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
			});
			workflowPublicationStatusServiceMock = mock<WorkflowPublicationStatusService>();
			executionBlockedWorkflowsProviderMock = mock<ExecutionBlockedWorkflowsProviderProxy>();

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock as never, // workflowRepository
				mock(), // workflowTagMappingRepository
				mock(), // ownershipService
				mock(), // tagService
				mock(), // workflowHistoryService
				mock(), // externalHooks
				mock(), // activeWorkflowManager
				roleServiceMock, // roleService
				mock(), // projectService
				mock(), // executionPersistence
				mock(), // eventService
				globalConfigMock, // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				webhookServiceMock, // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				workflowPublicationStatusServiceMock, // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				executionBlockedWorkflowsProviderMock, // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test('should use default "workflow:read" scope when requiredScopes is not provided', async () => {
			const user = mock<User>();

			await workflowService.getMany(user);

			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('project', ['workflow:read']);
			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('workflow', ['workflow:read']);
			expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.objectContaining({
					scopes: ['workflow:read'],
					projectRoles: expect.any(Array),
					workflowRoles: expect.any(Array),
				}),
				undefined,
			);
		});

		test('should use provided requiredScopes when specified', async () => {
			const user = mock<User>();
			const customScopes: Scope[] = ['workflow:update'];

			await workflowService.getMany(user, undefined, { requiredScopes: customScopes });

			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('project', customScopes);
			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('workflow', customScopes);
			expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.objectContaining({
					scopes: customScopes,
					projectRoles: expect.any(Array),
					workflowRoles: expect.any(Array),
				}),
				undefined,
			);
		});

		test('should use provided requiredScopes with multiple scopes', async () => {
			const user = mock<User>();
			const customScopes: Scope[] = ['workflow:read', 'workflow:update'];

			await workflowService.getMany(user, undefined, { requiredScopes: customScopes });

			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('project', customScopes);
			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('workflow', customScopes);
			expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.objectContaining({
					scopes: customScopes,
					projectRoles: expect.any(Array),
					workflowRoles: expect.any(Array),
				}),
				undefined,
			);
		});

		test('should use "workflow:execute" scope when required', async () => {
			const user = mock<User>();
			const executeScope: Scope[] = ['workflow:execute'];

			await workflowService.getMany(user, undefined, { requiredScopes: executeScope });

			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('project', executeScope);
			expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('workflow', executeScope);
			expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.objectContaining({
					scopes: executeScope,
					projectRoles: expect.any(Array),
					workflowRoles: expect.any(Array),
				}),
				undefined,
			);
		});

		describe('getCallableSubworkflows', () => {
			test('should query with read roles and the Execute Workflow Trigger node type', async () => {
				const user = mock<User>();
				workflowRepositoryMock.findCallableSubworkflows.mockResolvedValue({
					workflows: [],
					count: 0,
				});

				await workflowService.getCallableSubworkflows(user, 'parent-wf-id', {
					query: 'search',
					skip: 10,
					take: 5,
				});

				expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('project', ['workflow:read']);
				expect(roleServiceMock.rolesWithScope).toHaveBeenCalledWith('workflow', ['workflow:read']);
				expect(workflowRepositoryMock.findCallableSubworkflows).toHaveBeenCalledWith(
					user,
					{
						scopes: ['workflow:read'],
						projectRoles: ['project:viewer'],
						workflowRoles: ['project:viewer'],
					},
					'parent-wf-id',
					{
						query: 'search',
						triggerNodeTypes: ['n8n-nodes-base.executeWorkflowTrigger'],
						skip: 10,
						take: 5,
					},
				);
			});

			test('should return minimal rows with the project name for team projects only', async () => {
				workflowRepositoryMock.findCallableSubworkflows.mockResolvedValue({
					count: 2,
					workflows: [
						{
							id: 'team-wf',
							name: 'Team',
							activeVersionId: 'version-1',
							isArchived: false,
							nodes: [{ type: 'n8n-nodes-base.code' }],
							shared: [{ project: { type: 'team', name: 'Team Project' } }],
						},
						{
							id: 'personal-wf',
							name: 'Personal',
							activeVersionId: null,
							isArchived: true,
							shared: [{ project: { type: 'personal', name: 'Jane <jane@example.com>' } }],
						},
					],
				});

				const result = await workflowService.getCallableSubworkflows(mock<User>(), 'parent-wf-id', {
					skip: 0,
					take: 10,
				});

				expect(result).toEqual({
					count: 2,
					data: [
						{
							id: 'team-wf',
							name: 'Team',
							active: true,
							isArchived: false,
							projectName: 'Team Project',
						},
						{ id: 'personal-wf', name: 'Personal', active: false, isArchived: true },
					],
				});
			});
		});

		describe('getMany publicationStatus enrichment', () => {
			const user = mock<User>();

			beforeEach(() => {
				workflowRepositoryMock.getManyAndCountWithSharingSubquery.mockResolvedValue({
					workflows: [{ id: 'wf-1' }, { id: 'wf-2' }],
					count: 2,
				});
			});

			it('attaches publicationStatus when the caller opts in and the publication service flag is on', async () => {
				globalConfigMock.workflows.useWorkflowPublicationService = true;
				workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds.mockResolvedValue(
					new Map([['wf-1', 'partial']]),
				);

				const { workflows } = await workflowService.getMany(
					user,
					{},
					{ includePublicationStatus: true },
				);

				expect(workflows.find((w) => w.id === 'wf-1')).toMatchObject({
					publicationStatus: 'partial',
				});
				expect(workflows.find((w) => w.id === 'wf-2')).not.toHaveProperty('publicationStatus');
			});

			it('is a no-op when the flag is off', async () => {
				globalConfigMock.workflows.useWorkflowPublicationService = false;

				const { workflows } = await workflowService.getMany(
					user,
					{},
					{ includePublicationStatus: true },
				);

				expect(
					workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds,
				).not.toHaveBeenCalled();
				expect(workflows.every((w) => !('publicationStatus' in w))).toBe(true);
			});

			it('is a no-op when the caller does not opt in, even with the flag on', async () => {
				globalConfigMock.workflows.useWorkflowPublicationService = true;

				const { workflows } = await workflowService.getMany(user, {});

				expect(
					workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds,
				).not.toHaveBeenCalled();
				expect(workflows.every((w) => !('publicationStatus' in w))).toBe(true);
			});

			it('returns the list unenriched when the status lookup fails', async () => {
				globalConfigMock.workflows.useWorkflowPublicationService = true;
				workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds.mockRejectedValue(
					new Error('table is locked'),
				);

				const { workflows, count } = await workflowService.getMany(
					user,
					{},
					{
						includePublicationStatus: true,
					},
				);

				expect(count).toBe(2);
				expect(workflows).toHaveLength(2);
				expect(workflows.every((w) => !('publicationStatus' in w))).toBe(true);
			});

			it('enriches the workflow row and leaves folder rows untouched on the folder list path', async () => {
				globalConfigMock.workflows.useWorkflowPublicationService = true;
				workflowRepositoryMock.getWorkflowsAndFoldersWithCountWithSharingSubquery.mockResolvedValue(
					[
						[
							{ id: 'folder-1', resource: 'folder' },
							{ id: 'wf-1', resource: 'workflow' },
						],
						2,
					],
				);
				// Only the workflow id has a settled status; the folder id never matches.
				workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds.mockResolvedValue(
					new Map([['wf-1', 'published']]),
				);

				const { workflows } = await workflowService.getMany(
					user,
					{},
					{
						includeFolders: true,
						includePublicationStatus: true,
					},
				);

				// Folder ids are never fed to the aggregate query.
				expect(
					workflowPublicationStatusServiceMock.getListStatusesByWorkflowIds,
				).toHaveBeenCalledWith(['wf-1']);

				expect(workflows.find((w) => w.id === 'wf-1')).toMatchObject({
					resource: 'workflow',
					publicationStatus: 'published',
				});

				const folder = workflows.find((w) => w.id === 'folder-1');
				expect(folder).toMatchObject({ resource: 'folder' });
				expect(folder).not.toHaveProperty('publicationStatus');
			});
		});

		describe("won't execute filter", () => {
			const restrictedNodeFilter = { filter: { executionBlockedBy: ['restrictedNode'] } };
			const nodeQuery = { query: 'SELECT 1', parameters: {} };
			const missingQuery = { query: 'SELECT 3', parameters: {} };

			test('keeps the folders when no node type is restricted', async () => {
				executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds.mockResolvedValue({
					anyCause: null,
					byCause: { restrictedNode: null },
				});
				const folder = { id: 'folder-1', resource: 'folder' };
				workflowRepositoryMock.getWorkflowsAndFoldersWithCountWithSharingSubquery.mockResolvedValue(
					[[folder], 1],
				);

				const result = await workflowService.getMany(mock<User>(), restrictedNodeFilter, {
					includeFolders: true,
				});

				expect(result).toEqual({ workflows: [folder], count: 1 });
				expect(
					workflowRepositoryMock.getWorkflowsAndFoldersWithCountWithSharingSubquery,
				).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					{
						...restrictedNodeFilter,
						workflowIdsIn: null,
					},
					undefined,
				);
			});

			test('limits the list query to the restricted workflow ids', async () => {
				executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds.mockResolvedValue({
					anyCause: nodeQuery,
					byCause: { restrictedNode: nodeQuery },
				});

				await workflowService.getMany(mock<User>(), restrictedNodeFilter);

				expect(
					executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds,
				).toHaveBeenCalledWith(['restrictedNode']);
				expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					{ ...restrictedNodeFilter, workflowIdsIn: nodeQuery },
				);
			});

			test('gives the count of the list to the only selected cause that can match', async () => {
				const filter = {
					filter: { executionBlockedBy: ['restrictedNode', 'missingCredential'] },
				};
				executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds.mockResolvedValue({
					anyCause: missingQuery,
					byCause: { restrictedNode: null, missingCredential: missingQuery },
				});
				workflowRepositoryMock.getManyAndCountWithSharingSubquery.mockResolvedValue({
					workflows: [],
					count: 2,
				});

				const result = await workflowService.getMany(mock<User>(), filter);

				expect(result.executionBlockedCounts).toEqual({ restrictedNode: 0, missingCredential: 2 });
				expect(workflowRepositoryMock.countWithSharingSubquery).not.toHaveBeenCalled();
			});

			test('counts each selected cause with the other filters of the list', async () => {
				const filter = {
					filter: {
						query: 'report',
						executionBlockedBy: ['missingCredential', 'restrictedNode', 'restrictedCredential'],
					},
				};
				executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds.mockResolvedValue({
					anyCause: { query: 'SELECT 1 UNION ALL SELECT 3', parameters: {} },
					byCause: {
						restrictedNode: nodeQuery,
						restrictedCredential: null,
						missingCredential: missingQuery,
					},
				});
				workflowRepositoryMock.getManyAndCountWithSharingSubquery.mockResolvedValue({
					workflows: [],
					count: 3,
				});
				workflowRepositoryMock.countWithSharingSubquery.mockImplementation(
					async (_user: User, _sharing: unknown, options?: { workflowIdsIn?: unknown }) =>
						options?.workflowIdsIn === nodeQuery ? 1 : 2,
				);

				const result = await workflowService.getMany(mock<User>(), filter);

				expect(result.executionBlockedCounts).toEqual({
					restrictedNode: 1,
					restrictedCredential: 0,
					missingCredential: 2,
				});
				expect(workflowRepositoryMock.countWithSharingSubquery).toHaveBeenCalledTimes(2);
				expect(workflowRepositoryMock.countWithSharingSubquery).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					{ filter: filter.filter, workflowIdsIn: missingQuery },
				);
			});

			test('does not filter the list when no known cause is selected', async () => {
				const unknownFilter = { filter: { executionBlockedBy: ['unknown'] } };

				const result = await workflowService.getMany(mock<User>(), unknownFilter);

				expect(
					executionBlockedWorkflowsProviderMock.findExecutionBlockedWorkflowIds,
				).not.toHaveBeenCalled();
				expect(workflowRepositoryMock.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					unknownFilter,
				);
				expect(result).not.toHaveProperty('executionBlockedCounts');
			});
		});
	});

	describe('workflow updates', () => {
		const userHasScopesMock = vi.mocked(userHasScopes);
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let workflowHistoryServiceMock: MockProxy<WorkflowHistoryService>;
		let workflowTagMappingRepositoryMock: MockProxy<WorkflowTagMappingRepository>;
		let licenseStateMock: MockProxy<LicenseState>;
		let redactionEnforcementServiceMock: MockProxy<RedactionEnforcementService>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let eventServiceMock: MockProxy<EventService>;
		let workflowHookContextServiceMock: MockProxy<WorkflowHookContextService>;
		let nodeGroupRulesFlagGateMock: MockProxy<NodeGroupRulesFlagGate>;
		let workflowRepositoryMock: MockProxy<{
			update: Mock;
			updateContent: Mock;
			get: Mock;
		}>;

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			workflowHistoryServiceMock = mock<WorkflowHistoryService>();
			workflowTagMappingRepositoryMock = mock<WorkflowTagMappingRepository>();
			workflowRepositoryMock = mock();
			licenseStateMock = mock<LicenseState>();
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			redactionEnforcementServiceMock = mock<RedactionEnforcementService>();
			externalHooksMock = mock<ExternalHooks>();
			eventServiceMock = mock<EventService>();
			workflowHookContextServiceMock = mock<WorkflowHookContextService>();

			const ownershipServiceMock = mock<OwnershipService>();
			ownershipServiceMock.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);

			// Default: the user is outside both rollouts, so today's group rules apply.
			nodeGroupRulesFlagGateMock = mock<NodeGroupRulesFlagGate>();
			nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(NO_RULES_RELAXED);

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock as never, // workflowRepository
				workflowTagMappingRepositoryMock, // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				workflowHistoryServiceMock, // workflowHistoryService
				externalHooksMock, // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				eventServiceMock, // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				licenseStateMock, // licenseState
				mock(), // projectRepository
				redactionEnforcementServiceMock, // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				workflowHookContextServiceMock, // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				nodeGroupRulesFlagGateMock, // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);

			vi.clearAllMocks();

			// Pass settings through removeDefaultValues unchanged
			vi.mocked(WorkflowHelpers.removeDefaultValues).mockImplementation((settings) => settings);
		});

		function setupExistingWorkflow(settings: Record<string, unknown> = {}) {
			const existingWorkflow = mock<WorkflowEntity>({
				id: 'workflow-1',
				isArchived: false,
				versionId: 'v1',
				nodes: [],
				connections: {},
				settings,
				activeVersionId: undefined as unknown as string,
				tags: [],
			});
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(existingWorkflow);
			workflowRepositoryMock.get.mockResolvedValue(existingWorkflow);
			return existingWorkflow;
		}

		function createUpdateData(settings: Record<string, unknown>) {
			return { settings } as unknown as WorkflowEntity;
		}

		it.each(['update', 'publish'])(
			'rejects a nested import before a workflow %s',
			async (action) => {
				const ctx = { trx: mock<Transaction>() };
				const user = mock<User>();
				const workflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow-1',
					nodes: [],
					connections: {},
				});
				externalHooksMock.hasHook.mockReturnValue(true);
				const result =
					action === 'update'
						? workflowService.updateWorkflowsFromImport(
								user,
								'project-1',
								[{ workflowId: workflow.id, update: workflow, allowArchivedUpdate: false }],
								false,
								ctx,
							)
						: workflowService.republishFromImport(user, [workflow], 'project-1', false, ctx);

				await expect(result).rejects.toThrow('Workflow imports must start outside a transaction');
				expect(eventServiceMock.emit).not.toHaveBeenCalled();
			},
		);

		test('saves edits from a hook registered while the import reads the workflows', async () => {
			const original = setupExistingWorkflow();
			original.shared = [mock({ role: 'workflow:owner', projectId: 'project-1' })];
			original.nodes = [
				{
					id: 'one',
					name: 'First',
					type: 'test',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			];
			const update = Object.assign(new WorkflowEntity(), {
				nodes: structuredClone(original.nodes),
				connections: {},
			});
			workflowFinderServiceMock.findWorkflowsByIdsForUser.mockImplementation(async () => {
				externalHooksMock.hasHook.mockImplementation((name) => name === 'workflow.update');
				externalHooksMock.run.mockImplementation(async (name, args) => {
					if (name === 'workflow.update' && args) {
						(args[0] as WorkflowEntity).nodes[0].parameters.message = 'From hook';
					}
				});
				return [original];
			});

			await workflowService.updateWorkflowsFromImport(
				mock<User>(),
				'project-1',
				[{ workflowId: original.id, update, allowArchivedUpdate: false }],
				false,
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					nodes: [expect.objectContaining({ parameters: { message: 'From hook' } })],
				}),
				expect.anything(),
			);
		});

		test('stops before a late update hook can change a partially prepared import', async () => {
			const original = setupExistingWorkflow();
			original.shared = [mock({ role: 'workflow:owner', projectId: 'project-1' })];
			workflowFinderServiceMock.findWorkflowsByIdsForUser.mockResolvedValue([original]);
			redactionEnforcementServiceMock.assertPolicyChangeAllowed.mockImplementationOnce(async () => {
				externalHooksMock.hasHook.mockImplementation((name) => name === 'workflow.update');
			});
			const update = Object.assign(new WorkflowEntity(), { nodes: [], connections: {} });

			await expect(
				workflowService.updateWorkflowsFromImport(
					mock<User>(),
					'project-1',
					[{ workflowId: original.id, update, allowArchivedUpdate: false }],
					false,
				),
			).rejects.toThrow(ConflictError);
			expect(externalHooksMock.run).not.toHaveBeenCalled();
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		test('prepares the effective workflow without saving it', async () => {
			const original = setupExistingWorkflow();
			externalHooksMock.run.mockImplementation(async (hook, args) => {
				if (hook === 'workflow.update') {
					const data = args?.[0] as WorkflowEntity;
					data.nodes[0].name = 'Prepared node';
				}
			});

			const prepared = await workflowService.prepareUpdate(
				mock<User>(),
				Object.assign(new WorkflowEntity(), {
					nodes: [mock<INode>({ name: 'Submitted node' })],
				}),
				original.id,
				{ source: 'n8n-ai' },
			);

			expect(prepared.workflow).toMatchObject({
				id: original.id,
				nodes: [expect.objectContaining({ name: 'Prepared node' })],
				connections: original.connections,
			});
			expect(prepared.previousWorkflow).toBe(original);
			expect(workflowRepositoryMock.updateContent).not.toHaveBeenCalled();
			expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
			expect(externalHooksMock.run).not.toHaveBeenCalledWith(
				'workflow.afterUpdate',
				expect.anything(),
			);
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		test('saves in the supplied transaction and runs hooks and events only when finished', async () => {
			const original = setupExistingWorkflow();
			const user = mock<User>();
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const prepared = await workflowService.prepareUpdate(
				user,
				Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
				original.id,
				{ source: 'n8n-ai', tagIds: ['tag-1'] },
			);

			const saved = await workflowService.savePreparedUpdate(prepared, ctx);

			expect(workflowTagMappingRepositoryMock.overwriteTaggings).toHaveBeenCalledWith(
				original.id,
				['tag-1'],
				ctx,
			);
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				user,
				prepared.workflow,
				original.id,
				false,
				'n8n-ai',
				undefined,
				undefined,
				{ ctx, propagateErrors: false },
			);
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				original.id,
				expect.anything(),
				expect.objectContaining({ trx: ctx.trx }),
			);
			expect(workflowRepositoryMock.get).toHaveBeenCalledWith(
				{ id: original.id },
				{ relations: ['tags', 'activeVersion'] },
				ctx,
			);
			expect(externalHooksMock.run).not.toHaveBeenCalledWith(
				'workflow.afterUpdate',
				expect.anything(),
			);
			expect(eventServiceMock.emit).not.toHaveBeenCalled();

			await expect(workflowService.finishUpdate(prepared, saved)).resolves.toBe(saved);

			expect(externalHooksMock.run).toHaveBeenCalledWith(
				'workflow.afterUpdate',
				expect.arrayContaining([saved]),
			);
			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-saved',
				expect.objectContaining({ user, workflow: saved, previousWorkflow: original }),
			);
		});

		test('does not save workflow content when required history persistence fails', async () => {
			const original = setupExistingWorkflow();
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const prepared = await workflowService.prepareUpdate(
				mock<User>(),
				Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
				original.id,
			);
			const error = new Error('History unavailable');
			workflowHistoryServiceMock.saveVersion.mockRejectedValueOnce(error);

			await expect(
				workflowService.savePreparedUpdate(prepared, ctx, {
					propagateVersionHistoryErrors: true,
				}),
			).rejects.toBe(error);
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				prepared.user,
				prepared.workflow,
				original.id,
				false,
				'ui',
				undefined,
				undefined,
				{ ctx, propagateErrors: true },
			);

			expect(workflowRepositoryMock.updateContent).not.toHaveBeenCalled();
			expect(externalHooksMock.run).not.toHaveBeenCalledWith(
				'workflow.afterUpdate',
				expect.anything(),
			);
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		test('can require history persistence without a transaction', async () => {
			const original = setupExistingWorkflow();
			const prepared = await workflowService.prepareUpdate(
				mock<User>(),
				Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
				original.id,
				{ versionName: 'Suggested fix', versionDescription: 'Update the node' },
			);

			await workflowService.savePreparedUpdate(
				prepared,
				{},
				{
					propagateVersionHistoryErrors: true,
				},
			);

			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				prepared.user,
				prepared.workflow,
				original.id,
				false,
				'ui',
				undefined,
				{ name: 'Suggested fix', description: 'Update the node' },
				{ ctx: {}, propagateErrors: true },
			);
		});

		test('returns the save error without running after-save hooks or events', async () => {
			const original = setupExistingWorkflow();
			const error = new Error('Workflow persistence failed');
			workflowRepositoryMock.updateContent.mockRejectedValueOnce(error);

			await expect(
				workflowService.update(
					mock<User>(),
					Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
					original.id,
				),
			).rejects.toBe(error);

			expect(workflowRepositoryMock.get).not.toHaveBeenCalled();
			expect(externalHooksMock.run).not.toHaveBeenCalledWith(
				'workflow.afterUpdate',
				expect.anything(),
			);
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		describe('login id', () => {
			test('passes the login id to the workflow-saved event', async () => {
				const original = setupExistingWorkflow();

				await workflowService.update(
					mock<User>(),
					Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
					original.id,
					{ forceSave: true },
					serviceAccountCtx(),
				);

				expect(eventServiceMock.emit).toHaveBeenCalledWith(
					'workflow-saved',
					expect.objectContaining({ loginId: 'login-1' }),
				);
			});

			test('passes no login id to the workflow-saved event without a context', async () => {
				const original = setupExistingWorkflow();

				await workflowService.update(
					mock<User>(),
					Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
					original.id,
					{ forceSave: true },
				);

				expect(eventServiceMock.emit).toHaveBeenCalledWith(
					'workflow-saved',
					expect.objectContaining({ loginId: undefined }),
				);
			});

			test('passes the context to the publication a save triggers', async () => {
				const original = setupExistingWorkflow();
				original.activeVersionId = 'v1';
				userHasScopesMock.mockResolvedValue(true);
				const activateSpy = vi
					.spyOn(workflowService, 'activateWorkflow')
					.mockResolvedValue(mock<WorkflowEntity>());
				const ctx = serviceAccountCtx();

				await workflowService.update(
					mock<User>(),
					Object.assign(new WorkflowEntity(), { nodes: [mock<INode>()] }),
					original.id,
					{ forceSave: true, publishIfActive: true },
					ctx,
				);

				expect(activateSpy).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					original.id,
					expect.anything(),
					ctx,
				);
				expect(activateSpy.mock.calls[0][2]?.versionId).not.toBe('v1');
			});

			test('passes the context when a settings change re-applies the published version', async () => {
				const original = setupExistingWorkflow({ executionOrder: 'v0' });
				original.activeVersionId = 'v1';
				const activateSpy = vi
					.spyOn(workflowService, 'activateWorkflow')
					.mockResolvedValue(mock<WorkflowEntity>());
				const ctx = serviceAccountCtx();

				await workflowService.update(
					mock<User>(),
					createUpdateData({ executionOrder: 'v1' }),
					original.id,
					{ forceSave: true },
					ctx,
				);

				expect(activateSpy).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					original.id,
					{
						versionId: 'v1',
						source: 'ui',
						publicApi: false,
						publishHistory: 'none',
					},
					ctx,
				);
			});
		});

		test('saves metadata without creating a history version', async () => {
			const original = setupExistingWorkflow();
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const prepared = await workflowService.prepareUpdate(
				mock<User>(),
				Object.assign(new WorkflowEntity(), { name: 'Renamed workflow' }),
				original.id,
			);

			await workflowService.savePreparedUpdate(prepared, ctx, {
				propagateVersionHistoryErrors: true,
			});

			expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				original.id,
				expect.objectContaining({ name: 'Renamed workflow', updatedAt: expect.any(Date) }),
				expect.objectContaining({ trx: ctx.trx }),
			);
			expect(workflowRepositoryMock.updateContent.mock.calls[0][1]).not.toHaveProperty('versionId');
		});

		test('forwards the workflow hook context to workflow.update and workflow.afterUpdate', async () => {
			setupExistingWorkflow();

			const user = mock<User>();
			await workflowService.update(
				user,
				{ nodes: [], connections: {} } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			const updateCall = externalHooksMock.run.mock.calls.find(
				([hookName]) => hookName === 'workflow.update',
			);
			const afterUpdateCall = externalHooksMock.run.mock.calls.find(
				([hookName]) => hookName === 'workflow.afterUpdate',
			);
			expect(updateCall?.[1]?.[1]).toBe(workflowHookContextServiceMock);
			expect(afterUpdateCall?.[1]?.[1]).toBe(workflowHookContextServiceMock);
		});

		test('should save new version when nodeGroups change', async () => {
			setupExistingWorkflow();

			const user = mock<User>();
			await workflowService.update(
				user,
				{
					nodes: [],
					connections: {},
					nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: [] }],
				} as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					versionId: expect.not.stringMatching('v1'),
				}),
				expect.anything(),
			);
		});

		test('should not save new version when nodeGroups are unchanged', async () => {
			const nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: [] }];
			const existingWorkflow = {
				id: 'workflow-1',
				isArchived: false,
				versionId: 'v1',
				nodes: [],
				connections: {},
				nodeGroups,
				settings: {},
				activeVersionId: undefined,
				tags: [],
			} as unknown as WorkflowEntity;
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(existingWorkflow);
			workflowRepositoryMock.get.mockResolvedValue(existingWorkflow);

			const user = mock<User>();
			await workflowService.update(
				user,
				{
					nodes: [],
					connections: {},
					nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: [] }],
				} as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					versionId: 'v1',
				}),
				expect.anything(),
			);
		});

		test('validates the existing nodeGroups (full) when the graph changes but groups are omitted', async () => {
			const existingNodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['n1'] }];
			const existingWorkflow = setupExistingWorkflow();
			existingWorkflow.nodeGroups = existingNodeGroups;

			// The getNodeType callback being passed through is the signal that full checks ran.
			const getNodeTypeStub = vi.fn();
			vi.mocked(WorkflowHelpers.makeGetNodeTypeForGrouping).mockReturnValue(getNodeTypeStub);

			// Change the nodes so validation runs; omit nodeGroups so they are backfilled.
			const changedNodes = [
				{ id: 'n1', name: 'N1', type: 't', typeVersion: 1, position: [0, 0], parameters: {} },
			];
			const user = mock<User>();
			await workflowService.update(
				user,
				{ nodes: changedNodes } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(WorkflowHelpers.validateWorkflowNodeGroups).toHaveBeenCalledWith(
				expect.objectContaining({
					nodes: changedNodes,
					nodeGroups: existingNodeGroups,
				}),
				getNodeTypeStub,
				expect.anything(),
			);
		});

		test('relaxes the group rules for a user inside the rollout', async () => {
			nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(ALL_RULES_RELAXED);
			const existingWorkflow = setupExistingWorkflow();
			existingWorkflow.nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['n1'] }];

			const changedNodes = [
				{ id: 'n1', name: 'N1', type: 't', typeVersion: 1, position: [0, 0], parameters: {} },
			];
			const user = mock<User>();
			await workflowService.update(
				user,
				{ nodes: changedNodes } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(nodeGroupRulesFlagGateMock.getEnabledRules).toHaveBeenCalledWith(user);
			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual(ALL_RULES_RELAXED);
		});

		test('keeps the group rules for a user outside the rollout', async () => {
			const existingWorkflow = setupExistingWorkflow();
			existingWorkflow.nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['n1'] }];

			const changedNodes = [
				{ id: 'n1', name: 'N1', type: 't', typeVersion: 1, position: [0, 0], parameters: {} },
			];

			await workflowService.update(
				mock<User>(),
				{ nodes: changedNodes } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual(NO_RULES_RELAXED);
		});

		test('does not read the flag for a workflow without groups', async () => {
			nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(ALL_RULES_RELAXED);
			setupExistingWorkflow();

			const changedNodes = [
				{ id: 'n1', name: 'N1', type: 't', typeVersion: 1, position: [0, 0], parameters: {} },
			];
			await workflowService.update(
				mock<User>(),
				{ nodes: changedNodes } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(nodeGroupRulesFlagGateMock.getEnabledRules).not.toHaveBeenCalled();
			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual({});
		});

		test('skips nodeGroup validation on a metadata-only edit (nodes/connections/groups unchanged)', async () => {
			const existingWorkflow = setupExistingWorkflow();
			existingWorkflow.nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['n1'] }];

			const user = mock<User>();
			await workflowService.update(
				user,
				{ name: 'Renamed workflow' } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(WorkflowHelpers.validateWorkflowNodeGroups).not.toHaveBeenCalled();
		});

		test('skips structure validation on a metadata-only edit so legacy graphs stay editable', async () => {
			setupExistingWorkflow();

			const user = mock<User>();
			await workflowService.update(
				user,
				{ name: 'Renamed workflow' } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(WorkflowHelpers.validateWorkflowStructure).not.toHaveBeenCalled();
		});

		test('backfills existing nodeGroups into the saved history version when omitted', async () => {
			const existingNodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['n1'] }];
			const existingWorkflow = setupExistingWorkflow();
			existingWorkflow.nodeGroups = existingNodeGroups;

			const user = mock<User>();
			// Change nodes (forces a new version) while omitting nodeGroups.
			await workflowService.update(
				user,
				{
					nodes: [
						{ id: 'n1', name: 'N1', type: 't', typeVersion: 1, position: [0, 0], parameters: {} },
					],
				} as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			// The history version must record the live (effective) groups, not empty.
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ nodeGroups: existingNodeGroups }),
				'workflow-1',
				false,
				'ui',
				undefined,
				undefined,
				{ ctx: {}, propagateErrors: false },
			);
		});

		test('should throw BadRequestError for invalid workflow structure', async () => {
			setupExistingWorkflow();
			vi.mocked(WorkflowHelpers.validateWorkflowStructure).mockImplementationOnce(() => {
				throw new BadRequestError('Workflow structure is invalid. nodes[0].position: Required');
			});

			const user = mock<User>();

			await expect(
				workflowService.update(
					user,
					{
						nodes: [{ name: 'Start', type: 'n8n-nodes-base.manualTrigger', parameters: {} }],
					} as unknown as WorkflowEntity,
					'workflow-1',
					{ forceSave: true },
				),
			).rejects.toThrow('Workflow structure is invalid.');
		});

		test('should strip redactionPolicy when user lacks scope and value is changing', async () => {
			setupExistingWorkflow({ redactionPolicy: 'none' });
			userHasScopesMock.mockResolvedValue(false);

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'all' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['workflow:enableRedaction'], false, {
				projectId: 'project-1',
			});
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.not.objectContaining({ redactionPolicy: 'all' }),
				}),
				expect.anything(),
			);
		});

		test('should preserve redactionPolicy when user has scope and value is changing', async () => {
			setupExistingWorkflow({ redactionPolicy: 'none' });
			userHasScopesMock.mockResolvedValue(true);

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'all' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['workflow:enableRedaction'], false, {
				projectId: 'project-1',
			});
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.objectContaining({ redactionPolicy: 'all' }),
				}),
				expect.anything(),
			);
		});

		test('should not check scope when redactionPolicy value is unchanged', async () => {
			setupExistingWorkflow({ redactionPolicy: 'all' });

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'all' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(userHasScopesMock).not.toHaveBeenCalled();
		});

		test('should not check scope when redactionPolicy is not in incoming settings', async () => {
			setupExistingWorkflow({ redactionPolicy: 'all' });

			const user = mock<User>();
			await workflowService.update(user, createUpdateData({ executionOrder: 'v1' }), 'workflow-1', {
				forceSave: true,
			});

			expect(userHasScopesMock).not.toHaveBeenCalled();
		});

		test('should strip redactionPolicy when instance lacks data-redaction license', async () => {
			setupExistingWorkflow({ redactionPolicy: 'none' });
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'all' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.not.objectContaining({ redactionPolicy: 'all' }),
				}),
				expect.anything(),
			);
		});

		test('should not strip redactionPolicy when instance has data-redaction license', async () => {
			setupExistingWorkflow({ redactionPolicy: 'none' });
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			userHasScopesMock.mockResolvedValue(true);

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'all' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.objectContaining({ redactionPolicy: 'all' }),
				}),
				expect.anything(),
			);
		});

		test('should reject update with 422 when redactionPolicy change violates the instance floor', async () => {
			setupExistingWorkflow({ redactionPolicy: 'none' });
			redactionEnforcementServiceMock.assertPolicyChangeAllowed.mockRejectedValueOnce(
				new UnprocessableRequestError(
					'Workflow redaction policy cannot be weaker than the instance floor.',
				),
			);

			const user = mock<User>();
			await expect(
				workflowService.update(user, createUpdateData({ redactionPolicy: 'all' }), 'workflow-1', {
					forceSave: true,
				}),
			).rejects.toThrow(UnprocessableRequestError);

			expect(redactionEnforcementServiceMock.assertPolicyChangeAllowed).toHaveBeenCalledWith(
				'none',
				'all',
			);
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
		});

		test('should not call enforcement check with payload value when settings are absent', async () => {
			setupExistingWorkflow({ redactionPolicy: 'all' });

			const user = mock<User>();
			await workflowService.update(
				user,
				{ name: 'renamed' } as unknown as WorkflowEntity,
				'workflow-1',
				{ forceSave: true },
			);

			expect(redactionEnforcementServiceMock.assertPolicyChangeAllowed).toHaveBeenCalledWith(
				'all',
				undefined,
			);
		});

		test('preserves a below-floor stored redactionPolicy when an unrelated setting changes (ENT-35)', async () => {
			// Floor enforced, workflow stored below the floor. A save that only changes another
			// field must not overwrite the stored policy — the field is absent from the payload,
			// enforcement is consulted with `undefined`, and the merge keeps the stored value.
			setupExistingWorkflow({ redactionPolicy: 'none', timezone: 'UTC' });

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ timezone: 'Europe/Berlin' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(redactionEnforcementServiceMock.assertPolicyChangeAllowed).toHaveBeenCalledWith(
				'none',
				undefined,
			);
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.objectContaining({
						redactionPolicy: 'none',
						timezone: 'Europe/Berlin',
					}),
				}),
				expect.anything(),
			);
		});

		test('allows a save that re-sends the unchanged below-floor redactionPolicy verbatim (ENT-35)', async () => {
			// Mirrors the editor sending the user's own stored value for a floor-locked channel:
			// incoming === current, so enforcement allows it and the stored value is preserved.
			setupExistingWorkflow({ redactionPolicy: 'none' });

			const user = mock<User>();
			await workflowService.update(
				user,
				createUpdateData({ redactionPolicy: 'none' }),
				'workflow-1',
				{ forceSave: true },
			);

			expect(redactionEnforcementServiceMock.assertPolicyChangeAllowed).toHaveBeenCalledWith(
				'none',
				'none',
			);
			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					settings: expect.objectContaining({ redactionPolicy: 'none' }),
				}),
				expect.anything(),
			);
		});

		describe('directional scope enforcement', () => {
			test('should require enableRedaction for upgrade (none → all)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'none' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'all' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:enableRedaction']),
					false,
					expect.any(Object),
				);
				expect(userHasScopesMock).not.toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should require disableRedaction for downgrade (all → none)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'all' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'none' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
				expect(userHasScopesMock).not.toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:enableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should require disableRedaction for partial downgrade (all → non-manual)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'all' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'non-manual' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should require disableRedaction for partial downgrade (all → manual-only)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'all' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'manual-only' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should require both scopes for mixed transition (non-manual → manual-only)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'non-manual' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'manual-only' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:enableRedaction', 'workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should require both scopes for mixed transition (manual-only → non-manual)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'manual-only' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'non-manual' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(
					user,
					expect.arrayContaining(['workflow:enableRedaction', 'workflow:disableRedaction']),
					false,
					expect.any(Object),
				);
			});

			test('should strip policy when user lacks required scope', async () => {
				setupExistingWorkflow({ redactionPolicy: 'all' });
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'non-manual' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
					'workflow-1',
					expect.objectContaining({
						settings: expect.not.objectContaining({ redactionPolicy: 'non-manual' }),
					}),
					expect.anything(),
				);
			});

			test('should preserve policy when user has required scope', async () => {
				setupExistingWorkflow({ redactionPolicy: 'all' });
				userHasScopesMock.mockResolvedValue(true);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'non-manual' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
					'workflow-1',
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'non-manual' }),
					}),
					expect.anything(),
				);
			});

			test('should strip policy when user has only disableRedaction for mixed transition (non-manual → manual-only)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'non-manual' });
				userHasScopesMock.mockImplementation(
					async (_user, scopes) =>
						Array.isArray(scopes) &&
						scopes.includes('workflow:disableRedaction') &&
						!scopes.includes('workflow:enableRedaction'),
				);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'manual-only' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
					'workflow-1',
					expect.objectContaining({
						settings: expect.not.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
					expect.anything(),
				);
			});

			test('should strip policy when user has only enableRedaction for mixed transition (non-manual → manual-only)', async () => {
				setupExistingWorkflow({ redactionPolicy: 'non-manual' });
				userHasScopesMock.mockImplementation(
					async (_user, scopes) =>
						Array.isArray(scopes) &&
						scopes.includes('workflow:enableRedaction') &&
						!scopes.includes('workflow:disableRedaction'),
				);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactionPolicy: 'manual-only' }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
					'workflow-1',
					expect.objectContaining({
						settings: expect.not.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
					expect.anything(),
				);
			});
		});

		describe('redactCallerExecutions', () => {
			beforeEach(async () => {
				// Use the real default removal, which drops `redactCallerExecutions: true`.
				const actual = await vi.importActual<typeof WorkflowHelpers>('@/workflow-helpers');
				vi.mocked(WorkflowHelpers.removeDefaultValues).mockImplementation(
					actual.removeDefaultValues,
				);
			});

			// `mock()` does not keep `false` values in nested objects, so set the stored
			// settings on the mock after it is made.
			function setupStoredCallerRedaction(redactCallerExecutions?: boolean) {
				const existingWorkflow = setupExistingWorkflow();
				existingWorkflow.settings =
					redactCallerExecutions === undefined ? {} : { redactCallerExecutions };
			}

			const savedSettings = () => workflowRepositoryMock.updateContent.mock.calls[0][1].settings;

			test('requires disableRedaction to turn the setting off', async () => {
				setupStoredCallerRedaction(undefined);
				userHasScopesMock.mockResolvedValue(true);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactCallerExecutions: false }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(user, ['workflow:disableRedaction'], false, {
					projectId: 'project-1',
				});
				expect(savedSettings()).toEqual(expect.objectContaining({ redactCallerExecutions: false }));
			});

			test('strips the setting when the user cannot turn it off', async () => {
				setupStoredCallerRedaction(undefined);
				userHasScopesMock.mockResolvedValue(false);

				await workflowService.update(
					mock<User>(),
					createUpdateData({ redactCallerExecutions: false }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(savedSettings()).not.toHaveProperty('redactCallerExecutions');
			});

			test('requires enableRedaction to turn the setting back on', async () => {
				setupStoredCallerRedaction(false);
				userHasScopesMock.mockResolvedValue(false);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactCallerExecutions: true }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(user, ['workflow:enableRedaction'], false, {
					projectId: 'project-1',
				});
				expect(savedSettings()).toEqual(expect.objectContaining({ redactCallerExecutions: false }));
			});

			test('requires enableRedaction for a non-boolean value that turns the setting on', async () => {
				setupStoredCallerRedaction(false);
				userHasScopesMock.mockImplementation(
					async (_user, scopes) =>
						Array.isArray(scopes) &&
						scopes.includes('workflow:disableRedaction') &&
						!scopes.includes('workflow:enableRedaction'),
				);

				const user = mock<User>();
				await workflowService.update(
					user,
					createUpdateData({ redactCallerExecutions: null }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).toHaveBeenCalledWith(user, ['workflow:enableRedaction'], false, {
					projectId: 'project-1',
				});
				expect(savedSettings()).toEqual(expect.objectContaining({ redactCallerExecutions: false }));
			});

			test('clears the stored value for a non-boolean value that turns the setting on', async () => {
				setupStoredCallerRedaction(false);
				userHasScopesMock.mockResolvedValue(true);

				await workflowService.update(
					mock<User>(),
					createUpdateData({ redactCallerExecutions: null }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(savedSettings()).not.toHaveProperty('redactCallerExecutions');
			});

			test('does not check scopes or change settings when the effective value does not change', async () => {
				// Not set means on, so sending `true` changes nothing.
				setupStoredCallerRedaction(undefined);

				const prepared = await workflowService.prepareUpdate(
					mock<User>(),
					createUpdateData({ redactCallerExecutions: true }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(userHasScopesMock).not.toHaveBeenCalled();
				expect(prepared.changes.settings).not.toHaveProperty('redactCallerExecutions');
				expect(prepared.settingsChanged).toBe(false);
			});

			test('strips a change when the instance lacks the data-redaction license', async () => {
				setupStoredCallerRedaction(undefined);
				licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
				userHasScopesMock.mockResolvedValue(true);

				await workflowService.update(
					mock<User>(),
					createUpdateData({ redactCallerExecutions: false }),
					'workflow-1',
					{ forceSave: true },
				);

				expect(savedSettings()).not.toHaveProperty('redactCallerExecutions');
			});
		});
	});

	describe('workflow.activate hook', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let workflowHistoryServiceMock: MockProxy<WorkflowHistoryService>;
		let workflowRepositoryMock: MockProxy<WorkflowRepository>;
		let workflowPublishHistoryRepositoryMock: MockProxy<WorkflowPublishHistoryRepository>;
		let outboxRepositoryMock: MockProxy<WorkflowPublicationOutboxRepository>;
		let globalConfigMock: MockProxy<GlobalConfig>;
		let activeWorkflowManagerMock: MockProxy<ActiveWorkflowManager>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let eventServiceMock: MockProxy<EventService>;
		let workflowHookContextServiceMock: MockProxy<WorkflowHookContextService>;
		let workflowPublishGuardMock: MockProxy<WorkflowPublishGuardProxy>;
		let workflowMutationHooksMock: MockProxy<WorkflowMutationHooksProxy>;
		let policyEnforcementServiceMock: MockProxy<PolicyEnforcementService>;
		let ownershipServiceMock: MockProxy<OwnershipService>;

		const WORKFLOW_ID = 'workflow-1';
		const PREVIOUS_VERSION_ID = 'v1';
		const TARGET_VERSION_ID = 'v2';

		function makeWorkflowEntity(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
			const workflow = new WorkflowEntity();
			workflow.id = WORKFLOW_ID;
			workflow.name = 'My workflow';
			workflow.isArchived = false;
			workflow.versionId = TARGET_VERSION_ID;
			workflow.activeVersionId = PREVIOUS_VERSION_ID;
			workflow.active = true;
			workflow.nodes = [{ name: 'Draft node' } as INode];
			workflow.connections = { Draft: {} } as IConnections;
			workflow.settings = {};
			workflow.updatedAt = new Date();
			workflow.activeVersion = makeActiveVersion();
			Object.assign(workflow, overrides);
			return workflow;
		}

		function makeVersionToActivate(): WorkflowHistory {
			const version = new WorkflowHistory();
			version.versionId = TARGET_VERSION_ID;
			version.nodes = [{ name: 'Activated node' } as INode];
			version.connections = { Activated: {} } as IConnections;
			return version;
		}

		function makeActiveVersion(): WorkflowHistory {
			const version = new WorkflowHistory();
			version.versionId = PREVIOUS_VERSION_ID;
			version.nodes = [{ name: 'Active node' } as INode];
			version.connections = { Active: {} } as IConnections;
			return version;
		}

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			workflowHistoryServiceMock = mock<WorkflowHistoryService>();
			workflowRepositoryMock = mock();
			workflowPublishHistoryRepositoryMock = mock();
			outboxRepositoryMock = mock();
			globalConfigMock = mock<GlobalConfig>({
				workflows: mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
			});
			activeWorkflowManagerMock = mock();
			externalHooksMock = mock<ExternalHooks>();
			externalHooksMock.hasHook.mockImplementation((name) => name === 'workflow.activate');
			eventServiceMock = mock<EventService>();
			workflowHookContextServiceMock = mock<WorkflowHookContextService>();
			workflowPublishGuardMock = mock<WorkflowPublishGuardProxy>();
			workflowMutationHooksMock = mock<WorkflowMutationHooksProxy>();
			// Stands in for the dummy always-allow check: with no backend registered the
			// real service clears every publish.
			policyEnforcementServiceMock = mock<PolicyEnforcementService>();
			policyEnforcementServiceMock.hasChecksFor.mockReturnValue(true);
			ownershipServiceMock = mock<OwnershipService>();
			ownershipServiceMock.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);

			workflowRepositoryMock.create.mockImplementation(
				(data) => Object.assign(new WorkflowEntity(), data) as WorkflowEntity,
			);

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock, // workflowRepository
				mock(), // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				workflowHistoryServiceMock, // workflowHistoryService
				externalHooksMock, // externalHooks
				activeWorkflowManagerMock, // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				eventServiceMock, // eventService
				globalConfigMock, // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				workflowPublishHistoryRepositoryMock, // workflowPublishHistoryRepository
				outboxRepositoryMock, // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				workflowHookContextServiceMock, // workflowHookContextService
				workflowPublishGuardMock, // workflowPublishGuard
				workflowMutationHooksMock, // workflowMutationHooks
				policyEnforcementServiceMock, // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);

			// Bypass validation internals
			const internals = workflowService as unknown as {
				_detectWebhookConflicts: () => Promise<void>;
				_validateNodes: () => Promise<void>;
				_validateDynamicCredentials: () => Promise<void>;
				_validatePublisherCredentialAccess: () => Promise<void>;
				_validateSubWorkflowReferences: () => Promise<void>;
				_validateTriggerNodeIds: () => void;
			};
			vi.spyOn(internals, '_detectWebhookConflicts').mockResolvedValue(undefined);
			vi.spyOn(internals, '_validateNodes').mockResolvedValue(undefined);
			vi.spyOn(internals, '_validateDynamicCredentials').mockResolvedValue(undefined);
			vi.spyOn(internals, '_validatePublisherCredentialAccess').mockResolvedValue(undefined);
			vi.spyOn(internals, '_validateSubWorkflowReferences').mockResolvedValue(undefined);
			vi.spyOn(internals, '_validateTriggerNodeIds').mockReturnValue(undefined);
		});

		test.each([
			['current publication path', false],
			['outbox publication path', true],
		] as const)(
			'does not start the %s when an open review blocks a first publication',
			async (_path, useWorkflowPublicationService) => {
				globalConfigMock.workflows.useWorkflowPublicationService = useWorkflowPublicationService;
				const workflow = makeWorkflowEntity({ active: false, activeVersionId: null });
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
				workflowPublishGuardMock.assertCanPublish.mockRejectedValue(
					new WorkflowPublishBlockedError({
						reason: 'review_pending',
						workflowReviewRequestId: 'review-1',
					}),
				);

				await expect(
					workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
						versionId: TARGET_VERSION_ID,
					}),
				).rejects.toBeInstanceOf(WorkflowPublishBlockedError);

				expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
				expect(activeWorkflowManagerMock.add).not.toHaveBeenCalled();
				expect(outboxRepositoryMock.enqueue).not.toHaveBeenCalled();
				expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
			},
		);

		test('keeps the previous version running when an open review blocks a replacement', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
			workflowPublishGuardMock.assertCanPublish.mockRejectedValue(
				new WorkflowPublishBlockedError({
					reason: 'changes_requested',
					workflowReviewRequestId: 'review-1',
				}),
			);

			await expect(
				workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				}),
			).rejects.toBeInstanceOf(WorkflowPublishBlockedError);

			expect(workflow.activeVersionId).toBe(PREVIOUS_VERSION_ID);
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
		});

		test('checks for an open review after the activation hook has accepted the version', async () => {
			const workflow = makeWorkflowEntity({ active: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
			workflowPublishGuardMock.assertCanPublish.mockRejectedValue(
				new WorkflowPublishBlockedError({
					reason: 'review_pending',
					workflowReviewRequestId: 'review-1',
				}),
			);

			await expect(
				workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID),
			).rejects.toBeInstanceOf(WorkflowPublishBlockedError);

			expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.activate', expect.any(Array));
			expect(externalHooksMock.run.mock.invocationCallOrder[0]).toBeLessThan(
				workflowPublishGuardMock.assertCanPublish.mock.invocationCallOrder[0],
			);
		});

		test('does not check workflow reviews when re-applying the published version', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeActiveVersion());
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);
			externalHooksMock.run.mockResolvedValue(undefined);
			vi.spyOn(
				workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
				'_addToActiveWorkflowManager',
			).mockResolvedValue(undefined);
			workflowPublishGuardMock.assertCanPublish.mockRejectedValue(
				new WorkflowPublishBlockedError({
					reason: 'review_pending',
					workflowReviewRequestId: 'review-1',
				}),
			);

			await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
				versionId: PREVIOUS_VERSION_ID,
			});

			expect(workflowPublishGuardMock.assertCanPublish).not.toHaveBeenCalled();
		});

		test('does not check publisher credential access when re-applying the published version', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeActiveVersion());
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);
			externalHooksMock.run.mockResolvedValue(undefined);
			vi.spyOn(
				workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
				'_addToActiveWorkflowManager',
			).mockResolvedValue(undefined);
			const internals = workflowService as unknown as {
				_validatePublisherCredentialAccess: () => Promise<void>;
			};

			await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
				versionId: PREVIOUS_VERSION_ID,
			});

			// A settings-only save re-applies the already-active version to re-register triggers.
			// It must not re-check credential access for whoever is just editing a setting.
			expect(internals._validatePublisherCredentialAccess).not.toHaveBeenCalled();
		});

		test('checks publisher credential access when activating a new version', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);
			externalHooksMock.run.mockResolvedValue(undefined);
			vi.spyOn(
				workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
				'_addToActiveWorkflowManager',
			).mockResolvedValue(undefined);
			const internals = workflowService as unknown as {
				_validatePublisherCredentialAccess: () => Promise<void>;
			};

			await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
				versionId: TARGET_VERSION_ID,
			});

			expect(internals._validatePublisherCredentialAccess).toHaveBeenCalled();
		});

		test('does not check workflow reviews while unpublishing', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.deactivateWorkflow(mock<User>(), WORKFLOW_ID);

			expect(workflowPublishGuardMock.assertCanPublish).not.toHaveBeenCalled();
		});

		test('fires the afterWorkflowPublished lifecycle hook once activation is committed', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);
			externalHooksMock.run.mockResolvedValue(undefined);
			vi.spyOn(
				workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
				'_addToActiveWorkflowManager',
			).mockResolvedValue(undefined);

			await workflowService.activateWorkflow(mock<User>({ id: 'user-1' }), WORKFLOW_ID, {
				versionId: TARGET_VERSION_ID,
			});

			expect(workflowMutationHooksMock.afterWorkflowPublished).toHaveBeenCalledExactlyOnceWith({
				workflowId: WORKFLOW_ID,
				versionId: TARGET_VERSION_ID,
				userId: 'user-1',
			});
		});

		test('does not fire the afterWorkflowPublished lifecycle hook while unpublishing', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.deactivateWorkflow(mock<User>(), WORKFLOW_ID);

			expect(workflowMutationHooksMock.afterWorkflowPublished).not.toHaveBeenCalled();
		});

		test('republish blocked by hook leaves previous active version untouched', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			const versionToActivate = makeVersionToActivate();
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);

			externalHooksMock.run.mockRejectedValue(new Error('Publish gate rejected'));

			const user = mock<User>();

			await expect(
				workflowService.activateWorkflow(user, WORKFLOW_ID, { versionId: TARGET_VERSION_ID }),
			).rejects.toBeInstanceOf(WorkflowActivationBadRequestError);

			expect(workflow.active).toBe(true);
			expect(workflow.activeVersionId).toBe(PREVIOUS_VERSION_ID);
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
		});

		test('first-time activate blocked by hook leaves the workflow row untouched', async () => {
			const workflow = makeWorkflowEntity({ active: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());

			externalHooksMock.run.mockRejectedValue(new Error('Publish gate rejected'));

			const user = mock<User>();

			await expect(
				workflowService.activateWorkflow(user, WORKFLOW_ID, { versionId: TARGET_VERSION_ID }),
			).rejects.toBeInstanceOf(WorkflowActivationBadRequestError);

			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.add).not.toHaveBeenCalled();
		});

		test('hook receives a candidate workflow targeting the activation version', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			const versionToActivate = makeVersionToActivate();
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);

			externalHooksMock.run.mockResolvedValue(undefined);

			vi.spyOn(
				workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
				'_addToActiveWorkflowManager',
			).mockResolvedValue(undefined);

			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			await workflowService.activateWorkflow(person, WORKFLOW_ID, {
				versionId: TARGET_VERSION_ID,
			});

			expect(workflowPublishGuardMock.assertCanPublish).toHaveBeenCalledWith(WORKFLOW_ID, {
				versionId: TARGET_VERSION_ID,
				fromSourceControlPull: false,
			});
			expect(externalHooksMock.run).toHaveBeenCalledTimes(1);
			const [hookName, hookArgs] = externalHooksMock.run.mock.calls[0] as [
				string,
				[WorkflowEntity, WorkflowHookContextService, WorkflowLifecycleHookActor],
			];
			expect(hookName).toBe('workflow.activate');
			const [candidate, context, actor] = hookArgs;
			expect(candidate.active).toBe(true);
			expect(candidate.activeVersionId).toBe(TARGET_VERSION_ID);
			expect(candidate.activeVersion).toBe(versionToActivate);
			expect(candidate.nodes).toBe(versionToActivate.nodes);
			expect(candidate.connections).toBe(versionToActivate.connections);
			expect(actor).toEqual({
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: 'global:admin',
			});
			expect(context).toBe(workflowHookContextServiceMock);
		});

		test('with the publication outbox enabled, updates the version, writes history, enqueues and emits events without touching the active workflow manager', async () => {
			globalConfigMock.workflows.useWorkflowPublicationService = true;

			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			const versionToActivate = makeVersionToActivate();
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);
			workflowRepositoryMock.findOne.mockResolvedValue(workflow);
			externalHooksMock.run.mockResolvedValue(undefined);

			const trx = mock<EntityManager>();
			const managerMock = mock<EntityManager>();
			(managerMock.transaction as unknown as Mock).mockImplementation(
				async (runInTransaction: (entityManager: EntityManager) => Promise<unknown>) =>
					await runInTransaction(trx),
			);
			Object.defineProperty(workflowRepositoryMock, 'manager', {
				value: managerMock,
				configurable: true,
			});

			const addToActiveWorkflowManagerSpy = vi.spyOn(
				workflowService as never,
				'_addToActiveWorkflowManager',
			);

			const user = mock<User>({ id: 'user-1' });

			await workflowService.activateWorkflow(user, WORKFLOW_ID, {
				versionId: TARGET_VERSION_ID,
			});

			// activeVersionId + active are updated inside the transaction
			expect(trx.update).toHaveBeenCalledWith(
				WorkflowEntity,
				{ id: WORKFLOW_ID },
				expect.objectContaining({ active: true, activeVersionId: TARGET_VERSION_ID }),
			);
			// the outbox record is enqueued in the same transaction
			expect(outboxRepositoryMock.enqueue).toHaveBeenCalledWith(
				WORKFLOW_ID,
				TARGET_VERSION_ID,
				'publish',
				trx,
			);
			// publish-history records (deactivated for the previous version, activated for the
			// target) are written in the same transaction
			expect(workflowPublishHistoryRepositoryMock.addRecord).toHaveBeenCalledWith(
				expect.objectContaining({ event: 'deactivated', versionId: PREVIOUS_VERSION_ID }),
				trx,
			);
			expect(workflowPublishHistoryRepositoryMock.addRecord).toHaveBeenCalledWith(
				expect.objectContaining({ event: 'activated', versionId: TARGET_VERSION_ID }),
				trx,
			);
			expect(eventServiceMock.emit).toHaveBeenNthCalledWith(1, 'workflow-deactivated', {
				user,
				workflowId: WORKFLOW_ID,
				workflow,
				publicApi: false,
				deactivatedVersionId: PREVIOUS_VERSION_ID,
				source: 'ui',
			});
			expect(eventServiceMock.emit).toHaveBeenNthCalledWith(2, 'workflow-activated', {
				user,
				workflowId: WORKFLOW_ID,
				workflow: expect.objectContaining({
					active: true,
					activeVersionId: TARGET_VERSION_ID,
					activeVersion: versionToActivate,
					nodes: versionToActivate.nodes,
					connections: versionToActivate.connections,
				}),
				previousActiveVersionId: PREVIOUS_VERSION_ID,
				publicApi: false,
				source: 'ui',
			});
			// trigger reapplication is deferred to the consumer
			expect(addToActiveWorkflowManagerSpy).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.add).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
		});

		describe('login id', () => {
			const arrangeOutboxTransaction = () => {
				const managerMock = mock<EntityManager>();
				(managerMock.transaction as unknown as Mock).mockImplementation(
					async (runInTransaction: (entityManager: EntityManager) => Promise<unknown>) =>
						await runInTransaction(mock<EntityManager>()),
				);
				Object.defineProperty(workflowRepositoryMock, 'manager', {
					value: managerMock,
					configurable: true,
				});
			};

			test.each([
				['current publication path', false],
				['outbox publication path', true],
			] as const)(
				'passes the login id and the previous version to the publish events on the %s',
				async (_path, useWorkflowPublicationService) => {
					globalConfigMock.workflows.useWorkflowPublicationService = useWorkflowPublicationService;
					if (useWorkflowPublicationService) arrangeOutboxTransaction();
					const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
					workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
					workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
					workflowRepositoryMock.findOne.mockResolvedValue(workflow);
					externalHooksMock.run.mockResolvedValue(undefined);

					await workflowService.activateWorkflow(
						mock<User>(),
						WORKFLOW_ID,
						{
							versionId: TARGET_VERSION_ID,
							source: 'api',
							publicApi: 'other',
						},
						serviceAccountCtx(),
					);

					expect(eventServiceMock.emit).toHaveBeenCalledWith(
						'workflow-deactivated',
						expect.objectContaining({
							deactivatedVersionId: PREVIOUS_VERSION_ID,
							loginId: 'login-1',
						}),
					);
					expect(eventServiceMock.emit).toHaveBeenCalledWith(
						'workflow-activated',
						expect.objectContaining({
							publicApi: 'other',
							loginId: 'login-1',
							previousActiveVersionId: PREVIOUS_VERSION_ID,
						}),
					);
				},
			);

			test('passes no login id to the activated event without a context', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: null });
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
				workflowRepositoryMock.findOne.mockResolvedValue(
					makeWorkflowEntity({ activeVersionId: TARGET_VERSION_ID }),
				);
				externalHooksMock.run.mockResolvedValue(undefined);

				await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				});

				expect(eventServiceMock.emit).toHaveBeenCalledWith(
					'workflow-activated',
					expect.objectContaining({ loginId: undefined }),
				);
				expect(eventServiceMock.emit).not.toHaveBeenCalledWith(
					'workflow-deactivated',
					expect.anything(),
				);
			});

			test('passes the login id to the deactivated event when unpublishing', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
				externalHooksMock.run.mockResolvedValue(undefined);

				await workflowService.deactivateWorkflow(
					mock<User>(),
					WORKFLOW_ID,
					{ source: 'api' },
					serviceAccountCtx(),
				);

				expect(eventServiceMock.emit).toHaveBeenCalledExactlyOnceWith(
					'workflow-deactivated',
					expect.objectContaining({
						deactivatedVersionId: PREVIOUS_VERSION_ID,
						loginId: 'login-1',
					}),
				);
			});
		});

		test('deactivating through the outbox clears the active version without routing through the leader', async () => {
			globalConfigMock.workflows.useWorkflowPublicationService = true;

			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			const trx = mock<EntityManager>();
			const managerMock = mock<EntityManager>();
			(managerMock.transaction as unknown as Mock).mockImplementation(
				async (runInTransaction: (entityManager: EntityManager) => Promise<unknown>) =>
					await runInTransaction(trx),
			);
			Object.defineProperty(workflowRepositoryMock, 'manager', {
				value: managerMock,
				configurable: true,
			});

			const user = mock<User>({ id: 'user-1' });

			await workflowService.deactivateWorkflow(user, WORKFLOW_ID);

			expect(trx.update).toHaveBeenCalledWith(
				WorkflowEntity,
				{ id: WORKFLOW_ID },
				expect.objectContaining({ active: false, activeVersionId: null }),
			);
			// in-memory teardown is left to the leader, not run here
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
		});

		test('deactivation blocked by hook leaves the workflow published', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			externalHooksMock.run.mockRejectedValue(new Error('Code freeze in effect'));

			const user = mock<User>();

			await expect(workflowService.deactivateWorkflow(user, WORKFLOW_ID)).rejects.toBeInstanceOf(
				WorkflowDeactivationBadRequestError,
			);

			expect(workflow.active).toBe(true);
			expect(workflow.activeVersionId).toBe(PREVIOUS_VERSION_ID);
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
			expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
		});

		test('hook receives the active version being deactivated and the acting user', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			const activeVersion = workflow.activeVersion as WorkflowHistory;
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			externalHooksMock.run.mockResolvedValue(undefined);

			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			await workflowService.deactivateWorkflow(person, WORKFLOW_ID);

			expect(externalHooksMock.run).toHaveBeenCalledTimes(1);
			const [hookName, hookArgs] = externalHooksMock.run.mock.calls[0] as [
				string,
				[WorkflowEntity, WorkflowHookContextService, WorkflowLifecycleHookActor],
			];
			expect(hookName).toBe('workflow.deactivate');
			const [candidate, context, actor] = hookArgs;
			expect(candidate.activeVersionId).toBe(PREVIOUS_VERSION_ID);
			expect(candidate.versionId).toBe(PREVIOUS_VERSION_ID);
			expect(candidate.activeVersion).toBeNull();
			expect(candidate.nodes).toBe(activeVersion.nodes);
			expect(candidate.connections).toBe(activeVersion.connections);
			expect(actor).toEqual({
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: 'global:admin',
			});
			expect(context).toBe(workflowHookContextServiceMock);
		});

		test('hook is not given the draft when it differs from the active version', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			externalHooksMock.run.mockResolvedValue(undefined);

			await workflowService.deactivateWorkflow(mock<User>(), WORKFLOW_ID);

			const [, hookArgs] = externalHooksMock.run.mock.calls[0] as [
				string,
				[WorkflowEntity, WorkflowHookContextService, WorkflowLifecycleHookActor],
			];
			expect(hookArgs[0].nodes).not.toBe(workflow.nodes);
			expect(hookArgs[0].connections).not.toBe(workflow.connections);
		});

		test('still deactivates when the active version cannot be read', async () => {
			const workflow = makeWorkflowEntity({
				activeVersionId: PREVIOUS_VERSION_ID,
				activeVersion: null,
			});
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			externalHooksMock.run.mockResolvedValue(undefined);

			await workflowService.deactivateWorkflow(mock<User>(), WORKFLOW_ID);

			expect(externalHooksMock.run).toHaveBeenCalledTimes(1);
			expect(workflowRepositoryMock.update).toHaveBeenCalledWith(
				WORKFLOW_ID,
				expect.objectContaining({ active: false, activeVersionId: null }),
			);
		});

		test('does not run the hook when the workflow is already inactive', async () => {
			const workflow = makeWorkflowEntity({ active: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			const user = mock<User>();

			await workflowService.deactivateWorkflow(user, WORKFLOW_ID);

			expect(externalHooksMock.run).not.toHaveBeenCalled();
		});

		describe('policy enforcement', () => {
			const arrangeSuccessfulActivation = (workflow: WorkflowEntity) => {
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
				workflowRepositoryMock.findOne.mockResolvedValue(workflow);
				externalHooksMock.run.mockResolvedValue(undefined);
				vi.spyOn(
					workflowService as unknown as { _addToActiveWorkflowManager: () => Promise<void> },
					'_addToActiveWorkflowManager',
				).mockResolvedValue(undefined);
			};

			test('enforces the publish with the version being activated and the owning project', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				const versionToActivate = makeVersionToActivate();
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);

				await workflowService.activateWorkflow(mock<User>({ id: 'user-1' }), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				});

				expect(policyEnforcementServiceMock.enforceWorkflowPublish).toHaveBeenCalledExactlyOnceWith(
					{
						workflow: {
							id: WORKFLOW_ID,
							name: workflow.name,
							nodes: versionToActivate.nodes,
						},
						projectId: 'project-1',
					},
					{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
				);
			});

			// The candidate shares its node array with the version row, so an in-place
			// mutation would otherwise be policed even though it is never persisted.
			test('polices the version even when the hook mutates the nodes in place', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				const versionToActivate = makeVersionToActivate();
				const originalNodes = [...versionToActivate.nodes];
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);

				externalHooksMock.run.mockImplementation(async (_name, args) => {
					const [candidate] = args as unknown as [WorkflowEntity];
					candidate.nodes.push({ name: 'Injected by hook' } as INode);
				});

				await workflowService.activateWorkflow(mock<User>({ id: 'user-1' }), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				});

				expect(policyEnforcementServiceMock.enforceWorkflowPublish).toHaveBeenCalledWith(
					expect.objectContaining({
						workflow: expect.objectContaining({ nodes: originalNodes }),
					}),
					{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
				);
			});

			// Only the version row gets registered, so a hook that rewrites the candidate
			// changes a graph that never runs.
			test('polices the version being published, not a hook-mutated candidate', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				const versionToActivate = makeVersionToActivate();
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(versionToActivate);

				externalHooksMock.run.mockImplementation(async (_name, args) => {
					const [candidate] = args as unknown as [WorkflowEntity];
					candidate.nodes = [{ name: 'Rewritten by hook' } as INode];
				});

				await workflowService.activateWorkflow(mock<User>({ id: 'user-1' }), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				});

				expect(policyEnforcementServiceMock.enforceWorkflowPublish).toHaveBeenCalledWith(
					expect.objectContaining({
						workflow: expect.objectContaining({ nodes: versionToActivate.nodes }),
					}),
					{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
				);
			});

			// Unlike the review gate: re-applying the current version still re-registers.
			test('enforces when re-applying the already-published version', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(makeActiveVersion());

				await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
					versionId: PREVIOUS_VERSION_ID,
				});

				expect(workflowPublishGuardMock.assertCanPublish).not.toHaveBeenCalled();
				expect(policyEnforcementServiceMock.enforceWorkflowPublish).toHaveBeenCalledTimes(1);
			});

			test.each([
				['current publication path', false],
				['outbox publication path', true],
			] as const)(
				'publishes nothing on the %s when policy blocks the version',
				async (_path, useWorkflowPublicationService) => {
					globalConfigMock.workflows.useWorkflowPublicationService = useWorkflowPublicationService;
					const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
					arrangeSuccessfulActivation(workflow);
					workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
					policyEnforcementServiceMock.enforceWorkflowPublish.mockRejectedValue(
						new PolicyViolationError([
							{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked' },
						]),
					);

					await expect(
						workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
							versionId: TARGET_VERSION_ID,
						}),
					).rejects.toBeInstanceOf(PolicyViolationError);

					expect(workflow.activeVersionId).toBe(PREVIOUS_VERSION_ID);
					expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
					expect(activeWorkflowManagerMock.add).not.toHaveBeenCalled();
					expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
					expect(outboxRepositoryMock.enqueue).not.toHaveBeenCalled();
					expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
					expect(workflowMutationHooksMock.afterWorkflowPublished).not.toHaveBeenCalled();
				},
			);

			test('does not enforce while unpublishing', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

				await workflowService.deactivateWorkflow(mock<User>(), WORKFLOW_ID);

				expect(policyEnforcementServiceMock.enforceWorkflowPublish).not.toHaveBeenCalled();
			});

			// An unevaluated project rule is not a passed one, so the lookup is unguarded.
			test('propagates a failed ownership lookup instead of policing a null scope', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
				ownershipServiceMock.getWorkflowProjectCached.mockRejectedValue(new Error('no owner row'));

				await expect(
					workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
						versionId: TARGET_VERSION_ID,
					}),
				).rejects.toThrow('no owner row');

				expect(policyEnforcementServiceMock.enforceWorkflowPublish).not.toHaveBeenCalled();
			});

			// A feature that is merely absent must not cost a lookup on every publish.
			test('does not resolve ownership when no check is registered', async () => {
				const workflow = makeWorkflowEntity({ activeVersionId: PREVIOUS_VERSION_ID });
				arrangeSuccessfulActivation(workflow);
				workflowHistoryServiceMock.getVersion.mockResolvedValue(makeVersionToActivate());
				policyEnforcementServiceMock.hasChecksFor.mockReturnValue(false);

				await workflowService.activateWorkflow(mock<User>(), WORKFLOW_ID, {
					versionId: TARGET_VERSION_ID,
				});

				expect(ownershipServiceMock.getWorkflowProjectCached).not.toHaveBeenCalled();
				expect(policyEnforcementServiceMock.enforceWorkflowPublish).not.toHaveBeenCalled();
			});
		});
	});

	describe('deactivateWorkflowAsSystem()', () => {
		let workflowService: WorkflowService;
		let workflowRepositoryMock: MockProxy<WorkflowRepository>;
		let workflowPublishHistoryRepositoryMock: MockProxy<WorkflowPublishHistoryRepository>;
		let globalConfigMock: MockProxy<GlobalConfig>;
		let activeWorkflowManagerMock: MockProxy<ActiveWorkflowManager>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let workflowIndexServiceMock: MockProxy<WorkflowIndexService>;
		let eventServiceMock: MockProxy<EventService>;

		const WORKFLOW_ID = 'workflow-1';
		const ACTIVE_VERSION_ID = 'v1';

		function makeWorkflowEntity(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
			const workflow = new WorkflowEntity();
			workflow.id = WORKFLOW_ID;
			workflow.name = 'My workflow';
			workflow.versionId = 'v2';
			workflow.activeVersionId = ACTIVE_VERSION_ID;
			workflow.active = true;
			workflow.nodes = [];
			workflow.connections = {};
			workflow.updatedAt = new Date();
			Object.assign(workflow, overrides);
			return workflow;
		}

		beforeEach(() => {
			workflowRepositoryMock = mock();
			workflowPublishHistoryRepositoryMock = mock();
			globalConfigMock = mock<GlobalConfig>({
				workflows: mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
			});
			activeWorkflowManagerMock = mock();
			externalHooksMock = mock<ExternalHooks>();
			workflowIndexServiceMock = mock<WorkflowIndexService>();
			eventServiceMock = mock<EventService>();

			workflowRepositoryMock.create.mockImplementation(
				(data) => Object.assign(new WorkflowEntity(), data) as WorkflowEntity,
			);

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock, // workflowRepository
				mock(), // workflowTagMappingRepository
				mock(), // ownershipService
				mock(), // tagService
				mock(), // workflowHistoryService
				externalHooksMock, // externalHooks
				activeWorkflowManagerMock, // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				eventServiceMock, // eventService
				globalConfigMock, // globalConfig
				mock(), // folderRepository
				mock(), // workflowFinderService
				workflowPublishHistoryRepositoryMock, // workflowPublishHistoryRepository
				mock(), // outboxRepository
				mock(), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				workflowIndexServiceMock,
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test('removes the published dependency index after teardown', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(makeWorkflowEntity());

			await workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard');

			expect(workflowIndexServiceMock.removePublishedDependenciesForWorkflow).toHaveBeenCalledWith(
				WORKFLOW_ID,
			);
			expect(workflowRepositoryMock.update.mock.invocationCallOrder[0]).toBeLessThan(
				workflowIndexServiceMock.removePublishedDependenciesForWorkflow.mock.invocationCallOrder[0],
			);
		});

		test('emits workflow-deactivated-by-system with the reason after teardown', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(makeWorkflowEntity());

			await workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard');

			expect(eventServiceMock.emit).toHaveBeenCalledExactlyOnceWith(
				'workflow-deactivated-by-system',
				{
					workflowId: WORKFLOW_ID,
					workflowName: 'My workflow',
					deactivatedVersionId: ACTIVE_VERSION_ID,
					reason: 'memory-guard',
				},
			);
			expect(workflowRepositoryMock.update.mock.invocationCallOrder[0]).toBeLessThan(
				eventServiceMock.emit.mock.invocationCallOrder[0],
			);
		});

		test('proceeds with deactivation when the workflow.deactivate hook fails', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(makeWorkflowEntity());
			externalHooksMock.run.mockRejectedValue(new Error('Code freeze in effect'));

			await expect(
				workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard'),
			).resolves.toBeUndefined();

			expect(activeWorkflowManagerMock.remove).toHaveBeenCalledWith(WORKFLOW_ID);
			expect(workflowRepositoryMock.update).toHaveBeenCalledWith(
				WORKFLOW_ID,
				expect.objectContaining({ active: false, activeVersionId: null }),
			);
			expect(workflowPublishHistoryRepositoryMock.addRecord).toHaveBeenCalledWith({
				workflowId: WORKFLOW_ID,
				versionId: ACTIVE_VERSION_ID,
				event: 'deactivated',
				userId: null,
			});
		});

		test('calls the workflow.deactivate hook with the workflow and the hook context only', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(makeWorkflowEntity());

			await workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard');

			expect(externalHooksMock.run).toHaveBeenCalledExactlyOnceWith('workflow.deactivate', [
				expect.objectContaining({ id: WORKFLOW_ID }),
				expect.anything(),
			]);
		});

		test('does nothing when the workflow does not exist', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(null);

			await workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard');

			expect(externalHooksMock.run).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
			expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
		});

		test('does nothing when the workflow is not published', async () => {
			workflowRepositoryMock.findOne.mockResolvedValue(
				makeWorkflowEntity({ active: false, activeVersionId: null }),
			);

			await workflowService.deactivateWorkflowAsSystem(WORKFLOW_ID, 'memory-guard');

			expect(externalHooksMock.run).not.toHaveBeenCalled();
			expect(activeWorkflowManagerMock.remove).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
			expect(workflowPublishHistoryRepositoryMock.addRecord).not.toHaveBeenCalled();
			expect(
				workflowIndexServiceMock.removePublishedDependenciesForWorkflow,
			).not.toHaveBeenCalled();
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});
	});

	describe('delete()', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let workflowRepositoryMock: MockProxy<WorkflowRepository>;
		let executionPersistenceMock: MockProxy<ExecutionPersistence>;
		let globalConfigMock: MockProxy<GlobalConfig>;
		let activeWorkflowManagerMock: MockProxy<ActiveWorkflowManager>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let workflowPublishedVersionRepositoryMock: MockProxy<WorkflowPublishedVersionRepository>;
		let workflowMutationHooksMock: MockProxy<WorkflowMutationHooksProxy>;
		let ownershipServiceMock: MockProxy<OwnershipService>;
		let sharedWorkflowRepositoryMock: MockProxy<SharedWorkflowRepository>;
		let deleteEventServiceMock: MockProxy<EventService>;
		let workflowScheduledJobOwnerMock: MockProxy<WorkflowScheduledJobOwner>;
		let durableJobProvisionerMock: MockProxy<DurableJobProvisioner>;
		let trxMock: MockProxy<EntityManager>;

		const WORKFLOW_ID = 'workflow-1';
		const WORKFLOW_OWNER_REF = { ownerType: 'workflow', ownerId: WORKFLOW_ID };

		function makeWorkflowEntity(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
			const workflow = new WorkflowEntity();
			workflow.id = WORKFLOW_ID;
			workflow.name = 'My workflow';
			workflow.isArchived = false;
			workflow.active = false;
			workflow.activeVersionId = null;
			Object.assign(workflow, overrides);
			return workflow;
		}

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			ownershipServiceMock = mock<OwnershipService>();
			sharedWorkflowRepositoryMock = mock<SharedWorkflowRepository>();
			deleteEventServiceMock = mock<EventService>();
			workflowRepositoryMock = mock();
			executionPersistenceMock = mock();
			activeWorkflowManagerMock = mock();
			externalHooksMock = mock<ExternalHooks>();
			workflowMutationHooksMock = mock<WorkflowMutationHooksProxy>();
			workflowPublishedVersionRepositoryMock = mock<WorkflowPublishedVersionRepository>();
			workflowPublishedVersionRepositoryMock.getPublishedVersionId.mockResolvedValue(null);
			workflowScheduledJobOwnerMock = mock<WorkflowScheduledJobOwner>();
			workflowScheduledJobOwnerMock.ref.mockReturnValue(WORKFLOW_OWNER_REF);
			durableJobProvisionerMock = mock<DurableJobProvisioner>();
			globalConfigMock = mock<GlobalConfig>({
				workflows: mock<WorkflowsConfig>({ useWorkflowPublicationService: true }),
			});

			trxMock = mock<EntityManager>();
			workflowRepositoryMock.runInTransaction.mockImplementation(
				async (ctx, runInTransaction) => await runInTransaction(trxMock, ctx),
			);

			workflowService = new WorkflowService(
				mock(), // logger
				sharedWorkflowRepositoryMock, // sharedWorkflowRepository
				workflowRepositoryMock, // workflowRepository
				mock(), // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				mock(), // workflowHistoryService
				externalHooksMock, // externalHooks
				activeWorkflowManagerMock, // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				executionPersistenceMock, // executionPersistence
				deleteEventServiceMock, // eventService
				globalConfigMock, // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				mock(), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				workflowScheduledJobOwnerMock, // workflowScheduledJobOwner
				durableJobProvisionerMock, // durableJobProvisioner
				workflowPublishedVersionRepositoryMock, // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				workflowMutationHooksMock, // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test("emits the deleted workflow's name and owning project, captured before the cascade", async () => {
			const user = mock<User>({ id: 'user-1' });
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			sharedWorkflowRepositoryMock.getWorkflowOwningProject.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);

			await workflowService.delete(user, WORKFLOW_ID);

			expect(deleteEventServiceMock.emit).toHaveBeenCalledWith('workflow-deleted', {
				user,
				workflowId: WORKFLOW_ID,
				workflowName: 'My workflow',
				projectId: 'project-1',
				publicApi: false,
			});
		});

		test('passes the login id to the workflow-deleted event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(
				mock<User>({ id: 'user-1' }),
				WORKFLOW_ID,
				false,
				undefined,
				serviceAccountCtx(),
			);

			expect(deleteEventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ loginId: 'login-1' }),
			);
		});

		test('deleteForPublicApi forwards the context to the workflow-deleted event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.deleteForPublicApi(
				mock<User>({ id: 'user-1' }),
				WORKFLOW_ID,
				'other',
				serviceAccountCtx(),
			);

			expect(deleteEventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ publicApi: 'other', loginId: 'login-1' }),
			);
		});

		test('deletes the workflow even when resolving its project throws', async () => {
			const user = mock<User>({ id: 'user-1' });
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			// The lookup exists only to attribute an activity entry, so it must not fail the delete.
			sharedWorkflowRepositoryMock.getWorkflowOwningProject.mockRejectedValue(
				new Error('db is gone'),
			);

			await expect(workflowService.delete(user, WORKFLOW_ID)).resolves.toBeDefined();

			expect(deleteEventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ projectId: undefined }),
			);
		});

		test('deletes the workflow even when no owning project can be resolved', async () => {
			const user = mock<User>({ id: 'user-1' });
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			// An unowned workflow must not turn a delete into a failure just to record it.
			sharedWorkflowRepositoryMock.getWorkflowOwningProject.mockResolvedValue(undefined);

			await expect(workflowService.delete(user, WORKFLOW_ID)).resolves.toBeDefined();

			expect(deleteEventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ projectId: undefined }),
			);
		});

		test('throws ConflictError when deleting a published workflow', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: 'v1' });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await expect(workflowService.delete(mock<User>(), WORKFLOW_ID, true)).rejects.toBeInstanceOf(
				ConflictError,
			);

			expect(trxMock.delete).not.toHaveBeenCalled();
		});

		test('throws ConflictError while the published-version mapping still exists', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			// The unpublish outbox record has not been consumed yet.
			workflowPublishedVersionRepositoryMock.getPublishedVersionId.mockResolvedValue('v1');

			await expect(workflowService.delete(mock<User>(), WORKFLOW_ID)).rejects.toThrowError(
				'Workflow is still being unpublished. Please try again in a few moments.',
			);

			expect(trxMock.delete).not.toHaveBeenCalled();
		});

		test('deletes a workflow whose active version was set while publication service was off', async () => {
			globalConfigMock.workflows.useWorkflowPublicationService = false;
			const workflow = makeWorkflowEntity({ active: true, activeVersionId: 'v1' });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(activeWorkflowManagerMock.remove).toHaveBeenCalledWith(WORKFLOW_ID);
			expect(trxMock.delete).toHaveBeenCalledWith(WorkflowEntity, { id: WORKFLOW_ID });
		});

		test('deletes an unpublished workflow when publication service is on', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(trxMock.delete).toHaveBeenCalledWith(WorkflowEntity, { id: WORKFLOW_ID });
		});

		// Nothing in the database removes a workflow's scheduled jobs with it, so the
		// delete has to do it in the same transaction as the row delete. A deprovision
		// of its own would strip the schedules of a workflow that survives a failed
		// delete.
		test('deprovisions the scheduled jobs the workflow owned in the row delete transaction', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(workflowScheduledJobOwnerMock.ref).toHaveBeenCalledWith(WORKFLOW_ID);
			expect(
				durableJobProvisionerMock.deprovisionOwnerInTransaction,
			).toHaveBeenCalledExactlyOnceWith(trxMock, WORKFLOW_OWNER_REF);
			expect(durableJobProvisionerMock.deprovisionOwner).not.toHaveBeenCalled();
			expect(
				durableJobProvisionerMock.deprovisionOwnerInTransaction.mock.invocationCallOrder[0],
			).toBeLessThan(trxMock.delete.mock.invocationCallOrder[0]);
		});

		test('deprovisions no scheduled jobs when deletion is rejected', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: 'v1' });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await expect(workflowService.delete(mock<User>(), WORKFLOW_ID, true)).rejects.toBeInstanceOf(
				ConflictError,
			);

			expect(durableJobProvisionerMock.deprovisionOwnerInTransaction).not.toHaveBeenCalled();
		});

		test('runs the beforeWorkflowDeleted lifecycle hook before the row delete', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>({ id: 'user-1' }), WORKFLOW_ID, true);

			expect(workflowMutationHooksMock.beforeWorkflowDeleted).toHaveBeenCalledExactlyOnceWith(
				WORKFLOW_ID,
				'user-1',
			);
			expect(
				workflowMutationHooksMock.beforeWorkflowDeleted.mock.invocationCallOrder[0],
			).toBeLessThan(trxMock.delete.mock.invocationCallOrder[0]);
		});

		test('does not run the beforeWorkflowDeleted lifecycle hook when deletion is rejected', async () => {
			const workflow = makeWorkflowEntity({ activeVersionId: 'v1' });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await expect(workflowService.delete(mock<User>(), WORKFLOW_ID, true)).rejects.toBeInstanceOf(
				ConflictError,
			);

			expect(workflowMutationHooksMock.beforeWorkflowDeleted).not.toHaveBeenCalled();
		});

		// The hook captures rows the cascade will destroy, so it must run before any
		// destructive step — not just before the row delete.
		test('runs the beforeWorkflowDeleted lifecycle hook before the executions are purged', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(
				workflowMutationHooksMock.beforeWorkflowDeleted.mock.invocationCallOrder[0],
			).toBeLessThan(executionPersistenceMock.hardDeleteByWorkflowId.mock.invocationCallOrder[0]);
		});

		// It cleans up rows the cascade orphaned, which cannot be found until the row is gone.
		test('runs the afterWorkflowsDeleted lifecycle hook once the row is deleted', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(workflowMutationHooksMock.afterWorkflowsDeleted).toHaveBeenCalledExactlyOnceWith([
				WORKFLOW_ID,
			]);
			expect(
				workflowMutationHooksMock.afterWorkflowsDeleted.mock.invocationCallOrder[0],
			).toBeGreaterThan(trxMock.delete.mock.invocationCallOrder[0]);
		});

		test('deletes the workflow executions before the workflow itself', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(executionPersistenceMock.hardDeleteByWorkflowId).toHaveBeenCalledWith(WORKFLOW_ID);
			expect(
				executionPersistenceMock.hardDeleteByWorkflowId.mock.invocationCallOrder[0],
			).toBeLessThan(trxMock.delete.mock.invocationCallOrder[0]);
		});

		test('invalidates the cached project for the deleted workflow', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(ownershipServiceMock.invalidateWorkflowProjectCacheByIds).toHaveBeenCalledWith([
				WORKFLOW_ID,
			]);
		});

		test('does not invalidate the cached project when the workflow is not found', async () => {
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(null);

			await workflowService.delete(mock<User>(), WORKFLOW_ID, true);

			expect(ownershipServiceMock.invalidateWorkflowProjectCacheByIds).not.toHaveBeenCalled();
		});

		test('forwards the acting user to the delete and afterDelete hooks', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			await workflowService.delete(person, WORKFLOW_ID, true);

			const expectedActor: WorkflowLifecycleHookActor = {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: 'global:admin',
			};
			expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.delete', [
				WORKFLOW_ID,
				expectedActor,
			]);
			expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.afterDelete', [
				WORKFLOW_ID,
				expectedActor,
			]);
		});
	});

	describe('update() hook', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let ownershipServiceMock: MockProxy<OwnershipService>;
		let licenseStateMock: MockProxy<LicenseState>;
		let workflowRepositoryMock: MockProxy<{
			update: Mock;
			updateContent: Mock;
			get: Mock;
		}>;

		const WORKFLOW_ID = 'workflow-1';

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			externalHooksMock = mock<ExternalHooks>();
			ownershipServiceMock = mock<OwnershipService>();
			ownershipServiceMock.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);
			licenseStateMock = mock<LicenseState>();
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			workflowRepositoryMock = mock();

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock as never, // workflowRepository
				mock(), // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				mock(), // workflowHistoryService
				externalHooksMock, // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				mock(), // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				licenseStateMock, // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test('forwards the acting user to the update and afterUpdate hooks', async () => {
			const workflow = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				isArchived: false,
				versionId: 'v1',
				nodes: [],
				connections: {},
				settings: {},
				activeVersionId: undefined as unknown as string,
				tags: [],
			});
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowRepositoryMock.get.mockResolvedValue(workflow);

			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			await workflowService.update(
				person,
				{ nodes: [], connections: {} } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			const expectedActor: WorkflowLifecycleHookActor = {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: 'global:admin',
			};
			const updateCall = externalHooksMock.run.mock.calls.find((c) => c[0] === 'workflow.update');
			const afterUpdateCall = externalHooksMock.run.mock.calls.find(
				(c) => c[0] === 'workflow.afterUpdate',
			);
			expect(updateCall?.[1]?.[2]).toEqual(expectedActor);
			expect(afterUpdateCall?.[1]?.[2]).toEqual(expectedActor);
		});

		// Bulk import paths (e.g. the n8n-packages workflow importer) pass entities
		// that may carry `isArchived` from the imported payload. Archiving must only
		// happen through `archive()`, which runs its side effects (review auto-close,
		// events) — so `update()` must never persist the flag. If this test breaks,
		// those import paths silently gain an archive bypass.
		test('does not persist isArchived from the update payload', async () => {
			const workflow = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				isArchived: false,
				versionId: 'v1',
				nodes: [],
				connections: {},
				settings: {},
				activeVersionId: undefined as unknown as string,
				tags: [],
			});
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			workflowRepositoryMock.get.mockResolvedValue(workflow);

			const user = mock<User>({
				id: 'user-1',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			await workflowService.update(
				user,
				{ nodes: [], connections: {}, isArchived: true } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				WORKFLOW_ID,
				expect.not.objectContaining({ isArchived: expect.anything() }),
				expect.anything(),
			);
		});
	});

	describe('update() policy enforcement', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let ownershipServiceMock: MockProxy<OwnershipService>;
		let workflowHistoryServiceMock: MockProxy<WorkflowHistoryService>;
		let policyEnforcementServiceMock: MockProxy<PolicyEnforcementService>;
		let workflowRepositoryMock: MockProxy<{
			update: Mock;
			updateContent: Mock;
			get: Mock;
		}>;

		const WORKFLOW_ID = 'workflow-1';
		const storedNodes = [{ name: 'Start' }] as unknown as INode[];

		const makeStoredWorkflow = () =>
			mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Stored name',
				isArchived: false,
				versionId: 'v1',
				nodes: storedNodes,
				connections: {},
				settings: {},
				activeVersionId: undefined as unknown as string,
				tags: [],
			});

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			externalHooksMock = mock<ExternalHooks>();
			ownershipServiceMock = mock<OwnershipService>();
			ownershipServiceMock.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);
			workflowHistoryServiceMock = mock<WorkflowHistoryService>();
			workflowRepositoryMock = mock();

			const licenseStateMock = mock<LicenseState>();
			licenseStateMock.isSharingLicensed.mockReturnValue(false);

			// Stands in for the dummy always-allow check: with no policy backend registered
			// the real service clears every save, so this is what production does by default.
			policyEnforcementServiceMock = mock<PolicyEnforcementService>();
			policyEnforcementServiceMock.enforceWorkflowSave.mockResolvedValue(mock());

			const storedWorkflow = makeStoredWorkflow();
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(storedWorkflow);
			workflowRepositoryMock.get.mockResolvedValue(storedWorkflow);

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock as never, // workflowRepository
				mock(), // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				workflowHistoryServiceMock, // workflowHistoryService
				externalHooksMock, // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				mock(), // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				licenseStateMock, // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				policyEnforcementServiceMock, // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		it('enforces the save with the submitted workflow, the stored one, and the owning project', async () => {
			const submittedNodes = [{ name: 'Start' }, { name: 'Slack' }] as unknown as INode[];

			await workflowService.update(
				mock<User>({ id: 'user-1' }),
				{ name: 'New name', nodes: submittedNodes, connections: {} } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(policyEnforcementServiceMock.enforceWorkflowSave).toHaveBeenCalledExactlyOnceWith(
				{
					workflow: { id: WORKFLOW_ID, name: 'New name', nodes: submittedNodes },
					storedWorkflow: { id: WORKFLOW_ID, name: 'Stored name', nodes: storedNodes },
					projectId: 'project-1',
				},
				{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
			);
		});

		// A partial update (e.g. renaming only) omits `nodes` entirely. The check still needs
		// the effective graph, otherwise it would see an empty workflow and clear anything.
		it('falls back to the stored name and nodes for a partial update', async () => {
			await workflowService.update(
				mock<User>({ id: 'user-1' }),
				{ settings: { timezone: 'Europe/Berlin' } } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(policyEnforcementServiceMock.enforceWorkflowSave).toHaveBeenCalledExactlyOnceWith(
				{
					workflow: { id: WORKFLOW_ID, name: 'Stored name', nodes: storedNodes },
					storedWorkflow: { id: WORKFLOW_ID, name: 'Stored name', nodes: storedNodes },
					projectId: 'project-1',
				},
				{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
			);
		});

		it('updates the workflow unchanged when the check clears', async () => {
			await workflowService.update(
				mock<User>({ id: 'user-1' }),
				{ nodes: [], connections: {} } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledTimes(1);
		});

		// The content write must go through the token-gated `updateContent`, carrying the
		// clearance minted by `enforceWorkflowSave` on the context.
		it('persists the content through updateContent carrying the policy clearance', async () => {
			const cleared = mock<PolicyCleared<'workflowSave'>>();
			policyEnforcementServiceMock.enforceWorkflowSave.mockResolvedValue(cleared);

			await workflowService.update(
				mock<User>({ id: 'user-1' }),
				{ nodes: [], connections: {} } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(workflowRepositoryMock.updateContent).toHaveBeenCalledWith(
				WORKFLOW_ID,
				expect.anything(),
				{ policyCleared: cleared },
			);
		});

		it('persists nothing when the check throws', async () => {
			const violation = new Error('blocked by policy');
			policyEnforcementServiceMock.enforceWorkflowSave.mockRejectedValue(violation);

			await expect(
				workflowService.update(
					mock<User>({ id: 'user-1' }),
					{ nodes: [], connections: {} } as unknown as WorkflowEntity,
					WORKFLOW_ID,
				),
			).rejects.toThrow(violation);

			expect(workflowRepositoryMock.updateContent).not.toHaveBeenCalled();
			expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
		});

		it('runs the external hook before enforcing, so hook mutations are covered', async () => {
			const callOrder: string[] = [];
			externalHooksMock.run.mockImplementation(async (hookName: string) => {
				callOrder.push(hookName);
			});
			policyEnforcementServiceMock.enforceWorkflowSave.mockImplementation(async () => {
				callOrder.push('enforceWorkflowSave');
				return await mock();
			});

			await workflowService.update(
				mock<User>({ id: 'user-1' }),
				{ nodes: [], connections: {} } as unknown as WorkflowEntity,
				WORKFLOW_ID,
			);

			expect(callOrder.slice(0, 2)).toEqual(['workflow.update', 'enforceWorkflowSave']);
		});
	});

	describe('archive() and unarchive() hooks', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let workflowRepositoryMock: MockProxy<WorkflowRepository>;
		let externalHooksMock: MockProxy<ExternalHooks>;
		let workflowMutationHooksMock: MockProxy<WorkflowMutationHooksProxy>;
		let eventServiceMock: MockProxy<EventService>;
		let workflowHistoryServiceMock: MockProxy<WorkflowHistoryService>;

		const WORKFLOW_ID = 'workflow-1';

		const expectedActor: WorkflowLifecycleHookActor = {
			id: 'user-1',
			email: 'actor@example.com',
			firstName: 'Ada',
			lastName: 'Lovelace',
			role: 'global:admin',
		};

		function makeActingUser() {
			return Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});
		}

		function makeWorkflowEntity(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
			const workflow = new WorkflowEntity();
			workflow.id = WORKFLOW_ID;
			workflow.name = 'My workflow';
			workflow.isArchived = false;
			workflow.active = false;
			workflow.activeVersionId = null;
			Object.assign(workflow, overrides);
			return workflow;
		}

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			workflowRepositoryMock = mock();
			externalHooksMock = mock<ExternalHooks>();
			workflowMutationHooksMock = mock<WorkflowMutationHooksProxy>();
			eventServiceMock = mock<EventService>();
			workflowHistoryServiceMock = mock<WorkflowHistoryService>();

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock, // workflowRepository
				mock(), // workflowTagMappingRepository
				mock(), // ownershipService
				mock(), // tagService
				workflowHistoryServiceMock, // workflowHistoryService
				externalHooksMock, // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				eventServiceMock, // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				mock(), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				workflowMutationHooksMock, // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test('forwards the acting user to the afterArchive hook', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.archive(makeActingUser(), WORKFLOW_ID);

			expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.afterArchive', [
				WORKFLOW_ID,
				expectedActor,
			]);
		});

		test('forwards the acting user to the afterUnarchive hook', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.unarchive(makeActingUser(), WORKFLOW_ID);

			expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.afterUnarchive', [
				WORKFLOW_ID,
				expectedActor,
			]);
		});

		test('runs the afterWorkflowArchived lifecycle hook on archive', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.archive(makeActingUser(), WORKFLOW_ID);

			expect(workflowMutationHooksMock.afterWorkflowArchived).toHaveBeenCalledExactlyOnceWith(
				WORKFLOW_ID,
				'user-1',
			);
		});

		test('runs no lifecycle hook when archiving is skipped or on unarchive', async () => {
			const archived = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(archived);

			await workflowService.archive(makeActingUser(), WORKFLOW_ID, { skipArchived: true });
			await workflowService.unarchive(makeActingUser(), WORKFLOW_ID);

			expect(workflowMutationHooksMock.afterWorkflowArchived).not.toHaveBeenCalled();
			expect(workflowMutationHooksMock.beforeWorkflowDeleted).not.toHaveBeenCalled();
			expect(workflowMutationHooksMock.afterWorkflowsTransferred).not.toHaveBeenCalled();
		});

		test('passes the login id to the workflow-archived event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.archive(makeActingUser(), WORKFLOW_ID, {}, serviceAccountCtx());

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-archived',
				expect.objectContaining({ workflowId: WORKFLOW_ID, loginId: 'login-1' }),
			);
		});

		test('passes the login id to the workflow-unarchived event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.unarchive(makeActingUser(), WORKFLOW_ID, {}, serviceAccountCtx());

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-unarchived',
				expect.objectContaining({ workflowId: WORKFLOW_ID, loginId: 'login-1' }),
			);
		});

		test('passes the source to the workflow-archived event and the history version', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			const user = makeActingUser();

			await workflowService.archive(user, WORKFLOW_ID, { source: 'n8n-ai' });

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-archived',
				expect.objectContaining({ workflowId: WORKFLOW_ID, source: 'n8n-ai' }),
			);
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				user,
				workflow,
				WORKFLOW_ID,
				false,
				'n8n-ai',
			);
		});

		test('passes the source to the workflow-unarchived event and the history version', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);
			const user = makeActingUser();

			await workflowService.unarchive(user, WORKFLOW_ID, { source: 'n8n-ai' });

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-unarchived',
				expect.objectContaining({ workflowId: WORKFLOW_ID, source: 'n8n-ai' }),
			);
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				user,
				workflow,
				WORKFLOW_ID,
				false,
				'n8n-ai',
			);
		});

		test('archiveForPublicApi forwards the context to the workflow-archived event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: false, activeVersionId: null });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.archiveForPublicApi(
				makeActingUser(),
				WORKFLOW_ID,
				'other',
				serviceAccountCtx(),
			);

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-archived',
				expect.objectContaining({ publicApi: 'other', loginId: 'login-1' }),
			);
		});

		test('unarchiveForPublicApi forwards the context to the workflow-unarchived event', async () => {
			const workflow = makeWorkflowEntity({ isArchived: true });
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(workflow);

			await workflowService.unarchiveForPublicApi(
				makeActingUser(),
				WORKFLOW_ID,
				'other',
				serviceAccountCtx(),
			);

			expect(eventServiceMock.emit).toHaveBeenCalledWith(
				'workflow-unarchived',
				expect.objectContaining({ publicApi: 'other', loginId: 'login-1' }),
			);
		});
	});

	describe('updateWorkflowTags()', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let workflowTagMappingRepositoryMock: MockProxy<WorkflowTagMappingRepository>;
		let tagServiceMock: MockProxy<TagService>;

		const WORKFLOW_ID = 'workflow-1';
		const user = mock<User>({ id: 'user-1' });

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			workflowTagMappingRepositoryMock = mock<WorkflowTagMappingRepository>();
			tagServiceMock = mock<TagService>();

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				mock(), // workflowRepository
				workflowTagMappingRepositoryMock, // workflowTagMappingRepository
				mock(), // ownershipService
				tagServiceMock, // tagService
				mock(), // workflowHistoryService
				mock(), // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				mock(), // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				mock(), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				mock(), // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);
		});

		test('checks workflow:update and does not overwrite tags when the user cannot access the workflow', async () => {
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(null);

			await expect(
				workflowService.updateWorkflowTags(user, WORKFLOW_ID, ['tag-1']),
			).rejects.toThrow(NotFoundError);

			expect(workflowFinderServiceMock.findWorkflowForUser).toHaveBeenCalledWith(
				WORKFLOW_ID,
				user,
				['workflow:update'],
			);
			expect(workflowTagMappingRepositoryMock.overwriteTaggings).not.toHaveBeenCalled();
			expect(tagServiceMock.getAllByWorkflowId).not.toHaveBeenCalled();
		});

		test('overwrites tag mappings when the user can update the workflow', async () => {
			const tags = [mock<TagEntity>({ id: 'tag-1' })];
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(mock<WorkflowEntity>());
			tagServiceMock.getAllByWorkflowId.mockResolvedValue(tags);

			const result = await workflowService.updateWorkflowTags(user, WORKFLOW_ID, ['tag-1']);

			expect(workflowTagMappingRepositoryMock.overwriteTaggings).toHaveBeenCalledWith(WORKFLOW_ID, [
				'tag-1',
			]);
			expect(result).toBe(tags);
		});

		test('maps missing tag constraint failures to NotFoundError', async () => {
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(mock<WorkflowEntity>());
			workflowTagMappingRepositoryMock.overwriteTaggings.mockRejectedValue(
				new QueryFailedError('INSERT', [], new Error('FK')),
			);

			await expect(
				workflowService.updateWorkflowTags(user, WORKFLOW_ID, ['missing-tag']),
			).rejects.toThrow('Some tags not found');
		});
	});

	describe('update() error workflow reference', () => {
		let workflowService: WorkflowService;
		let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
		let errorWorkflowValidationServiceMock: MockProxy<ErrorWorkflowValidationService>;
		let workflowRepositoryMock: MockProxy<{
			update: Mock;
			updateContent: Mock;
			get: Mock;
		}>;

		const user = mock<User>({ id: 'user-1' });

		beforeEach(() => {
			workflowFinderServiceMock = mock<WorkflowFinderService>();
			errorWorkflowValidationServiceMock = mock<ErrorWorkflowValidationService>();
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue(undefined);
			workflowRepositoryMock = mock();

			const ownershipServiceMock = mock<OwnershipService>();
			ownershipServiceMock.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1' }),
			);

			workflowService = new WorkflowService(
				mock(), // logger
				mock(), // sharedWorkflowRepository
				workflowRepositoryMock as never, // workflowRepository
				mock(), // workflowTagMappingRepository
				ownershipServiceMock, // ownershipService
				mock(), // tagService
				mock(), // workflowHistoryService
				mock(), // externalHooks
				mock(), // activeWorkflowManager
				mock(), // roleService
				mock(), // projectService
				mock(), // executionPersistence
				mock(), // eventService
				mock(), // globalConfig
				mock(), // folderRepository
				workflowFinderServiceMock, // workflowFinderService
				mock(), // workflowPublishHistoryRepository
				mock(), // outboxRepository
				Object.assign(mock<WorkflowValidationService>(), {
					validateCredentialNodeRestrictions: () => ({ isValid: true }),
				}), // workflowValidationService
				mock(), // nodeTypes
				mock(), // webhookService
				mock(), // licenseState
				mock(), // projectRepository
				mock(), // redactionEnforcementService
				mock(), // workflowPublicationNotifier
				mock(), // workflowScheduledJobOwner
				mock(), // durableJobProvisioner
				mock(), // workflowPublishedVersionRepository
				mock(), // workflowHookContextService
				mock(), // workflowPublishGuard
				mock(), // workflowMutationHooks
				mock(), // policyEnforcementService
				mock(), // workflowPublicationStatusService
				mock(), // nodeGroupRulesFlagGate
				errorWorkflowValidationServiceMock, // errorWorkflowValidationService
				mock(), // executionBlockedWorkflowsProvider
				mock(),
				mock(), // projectScopeService
				mock(),
				mock(), // WorkflowVersionedSettingsService
				mock<CustomFieldValuesProxyService>({
					listFilter: async (filter) => filter,
				}), // customFieldValues
				mock(), // txRunner
			);

			vi.mocked(WorkflowHelpers.removeDefaultValues).mockImplementation((settings) => settings);
		});

		const setupExistingWorkflow = (settings: Record<string, unknown> = {}) => {
			const existingWorkflow = mock<WorkflowEntity>({
				id: 'workflow-1',
				isArchived: false,
				versionId: 'v1',
				nodes: [],
				connections: {},
				settings,
				activeVersionId: undefined as unknown as string,
				tags: [],
			});
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(existingWorkflow);
			workflowRepositoryMock.get.mockResolvedValue(existingWorkflow);
		};

		const update = async (
			settings: Record<string, unknown>,
			options: { allowUnresolvedErrorWorkflow?: boolean } = {},
		) =>
			await workflowService.update(user, { settings } as unknown as WorkflowEntity, 'workflow-1', {
				forceSave: true,
				...options,
			});

		it('validates a newly set reference against the acting user', async () => {
			setupExistingWorkflow();

			await update({ errorWorkflow: 'err-wf' });

			expect(errorWorkflowValidationServiceMock.findProblem).toHaveBeenCalledWith(
				expect.objectContaining({
					errorWorkflowId: 'err-wf',
					parentWorkflowId: 'workflow-1',
					user,
				}),
			);
		});

		it('passes the engine the workflow has after the write', async () => {
			setupExistingWorkflow({ engineType: 'v2' });

			await update({ errorWorkflow: 'err-wf' });

			expect(errorWorkflowValidationServiceMock.findProblem).toHaveBeenCalledWith(
				expect.objectContaining({ parentEngineType: 'v2' }),
			);
		});

		it.each([
			['not-found', 'does not exist or you do not have access to it'],
			['not-published', 'has no published version'],
			['no-error-trigger', 'no active Error Trigger node'],
			['caller-policy', 'does not allow this workflow to call it'],
			['engine-mismatch', 'can only use an error workflow on engine v2'],
		] as const)('rejects the write when the reference is %s', async (reason, message) => {
			setupExistingWorkflow();
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue({
				reason,
				name: 'Error Handler',
				errorTriggerType: 'n8n-nodes-base.errorTrigger',
			} as never);

			await expect(update({ errorWorkflow: 'err-wf' })).rejects.toThrow(BadRequestError);
			await expect(update({ errorWorkflow: 'err-wf' })).rejects.toThrow(message);
			expect(workflowRepositoryMock.update).not.toHaveBeenCalled();
		});

		// The message must read the same whether the workflow is missing or merely
		// unreadable, otherwise the endpoint reports which ids exist.
		it('does not distinguish a missing workflow from an unreadable one', async () => {
			setupExistingWorkflow();
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue({ reason: 'not-found' });

			await expect(update({ errorWorkflow: 'err-wf' })).rejects.toThrow(
				'The selected error workflow does not exist or you do not have access to it.',
			);
		});

		// The setting is unversioned, so an existing workflow whose handler was since
		// archived or restricted must stay saveable.
		it('does not re-check a reference the write leaves unchanged', async () => {
			setupExistingWorkflow({ errorWorkflow: 'err-wf' });

			await update({ errorWorkflow: 'err-wf', timezone: 'UTC' });

			expect(errorWorkflowValidationServiceMock.findProblem).not.toHaveBeenCalled();
		});

		it('re-checks an unchanged reference when the write switches the workflow to engine v2', async () => {
			setupExistingWorkflow({ errorWorkflow: 'err-wf' });
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue({
				reason: 'engine-mismatch',
				name: 'Error Handler',
			});

			await expect(update({ engineType: 'v2' })).rejects.toThrow('engine v2');
			expect(errorWorkflowValidationServiceMock.findProblem).toHaveBeenCalledWith(
				expect.objectContaining({ errorWorkflowId: 'err-wf', parentEngineType: 'v2' }),
			);
		});

		it('keeps a stale reference saveable when the write switches the workflow to engine v2', async () => {
			setupExistingWorkflow({ errorWorkflow: 'err-wf' });
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue({
				reason: 'not-published',
				name: 'Error Handler',
			});

			await expect(update({ engineType: 'v2' })).resolves.toBeDefined();
		});

		it('does not check the reference when the workflow already runs on engine v2', async () => {
			setupExistingWorkflow({ errorWorkflow: 'err-wf', engineType: 'v2' });

			await update({ engineType: 'v2', timezone: 'UTC' });

			expect(errorWorkflowValidationServiceMock.findProblem).not.toHaveBeenCalled();
		});

		it.each([
			['no settings key', {}],
			['a cleared reference', { errorWorkflow: 'DEFAULT' }],
			['an expression', { errorWorkflow: '={{ $json.handler }}' }],
		])('skips validation for %s', async (_label, settings) => {
			setupExistingWorkflow();

			await update(settings);

			expect(errorWorkflowValidationServiceMock.findProblem).not.toHaveBeenCalled();
		});

		it('validates a reference that replaces a different one', async () => {
			setupExistingWorkflow({ errorWorkflow: 'old-err-wf' });

			await update({ errorWorkflow: 'new-err-wf' });

			expect(errorWorkflowValidationServiceMock.findProblem).toHaveBeenCalledWith(
				expect.objectContaining({ errorWorkflowId: 'new-err-wf' }),
			);
		});

		// A package import points at a handler the same import still has to create and
		// publish, so none of the four problems is decidable while it writes.
		it('skips validation for a package import', async () => {
			setupExistingWorkflow();
			errorWorkflowValidationServiceMock.findProblem.mockResolvedValue({ reason: 'not-found' });

			await expect(
				update({ errorWorkflow: 'err-wf' }, { allowUnresolvedErrorWorkflow: true }),
			).resolves.toBeDefined();

			expect(errorWorkflowValidationServiceMock.findProblem).not.toHaveBeenCalled();
		});
	});
});
