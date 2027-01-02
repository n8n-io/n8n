import type { Logger, LicenseState } from '@n8n/backend-common';
import { ModuleRegistry } from '@n8n/backend-common';
import { EngineConfig, WorkflowsConfig } from '@n8n/config';
import type {
	EntityManager,
	Folder,
	Project,
	ProjectRepository,
	Role,
	Transaction,
	TransactionRunner,
	User,
	WorkflowRepository,
} from '@n8n/db';
import { Person, WorkflowEntity } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import type { SecurityContext } from '@n8n/permissions';
import type { INode } from 'n8n-workflow';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import type { CredentialsFinderService, EventService } from '@n8n/backend-services';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { UninspectableSubworkflowSourceError } from '@/errors/uninspectable-subworkflow-source.error';
import type { ExternalHooks, WorkflowLifecycleHookActor } from '@/external-hooks';
import type { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import type { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import type { NodeTypes } from '@/node-types';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { ProjectService } from '@/services/project.service.ee';
import type { FolderService } from '@/services/folder.service';
import * as WorkflowHelpers from '@/workflow-helpers';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { NodeGroupRulesFlagGate } from '@/workflows/node-group-rules-flag-gate';
import {
	type WorkflowCreateBatchContext,
	WorkflowCreationService,
} from '@/workflows/workflow-creation.service';
import { WorkflowEngineDefaults } from '@/workflows/workflow-engine-defaults';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import type { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import type { EnterpriseWorkflowService } from '@/workflows/workflow.service.ee';
import { ALL_RULES_RELAXED, NO_RULES_RELAXED } from './node-group-rules.test-data';

vi.mock('@/permissions.ee/check-access');
vi.mock('@/workflow-helpers');
vi.mock('@/generic-helpers');

describe('WorkflowCreationService', () => {
	const userHasScopesMock = vi.mocked(userHasScopes);

	let workflowCreationService: WorkflowCreationService;
	let credentialsFinderServiceMock: MockProxy<CredentialsFinderService>;
	let enterpriseWorkflowServiceMock: MockProxy<EnterpriseWorkflowService>;
	let licenseStateMock: MockProxy<LicenseState>;
	let projectServiceMock: MockProxy<ProjectService>;
	let projectRepositoryMock: MockProxy<ProjectRepository>;
	let folderServiceMock: MockProxy<FolderService>;
	let workflowValidationServiceMock: MockProxy<WorkflowValidationService>;
	let instanceRedactionEnforcementServiceMock: MockProxy<InstanceRedactionEnforcementService>;
	let workflowHistoryServiceMock: MockProxy<WorkflowHistoryService>;
	let externalHooksMock: MockProxy<ExternalHooks>;
	let eventServiceMock: MockProxy<EventService>;
	let workflowFinderServiceMock: MockProxy<WorkflowFinderService>;
	let workflowHookContextServiceMock: MockProxy<WorkflowHookContextService>;
	let mcpSettingsService: MockProxy<McpSettingsService>;
	let policyEnforcementServiceMock: MockProxy<PolicyEnforcementService>;
	let workflowRepositoryMock: MockProxy<WorkflowRepository>;
	let txRunner: MockProxy<TransactionRunner>;
	let nodeGroupRulesFlagGateMock: MockProxy<NodeGroupRulesFlagGate>;
	let loggerMock: MockProxy<Logger>;
	let engineConfig: EngineConfig;
	let workflowsConfig: WorkflowsConfig;
	let moduleRegistry: ModuleRegistry;

	beforeEach(() => {
		vi.clearAllMocks();

		loggerMock = mock<Logger>();
		credentialsFinderServiceMock = mock<CredentialsFinderService>();
		enterpriseWorkflowServiceMock = mock<EnterpriseWorkflowService>();
		licenseStateMock = mock<LicenseState>();
		projectServiceMock = mock<ProjectService>();
		projectRepositoryMock = mock<ProjectRepository>();
		folderServiceMock = mock<FolderService>();
		workflowValidationServiceMock = mock<WorkflowValidationService>();
		instanceRedactionEnforcementServiceMock = mock<InstanceRedactionEnforcementService>();
		workflowHistoryServiceMock = mock<WorkflowHistoryService>();
		externalHooksMock = mock<ExternalHooks>();
		eventServiceMock = mock<EventService>();
		workflowFinderServiceMock = mock<WorkflowFinderService>();
		workflowHookContextServiceMock = mock<WorkflowHookContextService>();
		workflowValidationServiceMock.validateCredentialNodeRestrictions.mockReturnValue({
			isValid: true,
		});
		enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
			ids: new Set(),
			hasUnresolved: false,
			hasUninspectableSource: false,
		});

		// Default: no active floor. Tests opt into a floor explicitly.
		instanceRedactionEnforcementServiceMock.get.mockResolvedValue('off');

		mcpSettingsService = mock<McpSettingsService>();

		// Stands in for the dummy always-allow check: with no policy backend registered the
		// real service clears every save, so this is what production does by default.
		policyEnforcementServiceMock = mock<PolicyEnforcementService>();
		policyEnforcementServiceMock.enforceWorkflowSave.mockResolvedValue(mock());

		workflowRepositoryMock = mock<WorkflowRepository>();
		txRunner = mock<TransactionRunner>();

		// Default: the user is outside the rollout, so today's group rules apply.
		nodeGroupRulesFlagGateMock = mock<NodeGroupRulesFlagGate>();
		nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(NO_RULES_RELAXED);

		// Default: engine v1 for new workflows, and the engine-v2 module is not active.
		engineConfig = new EngineConfig();
		workflowsConfig = new WorkflowsConfig();
		moduleRegistry = new ModuleRegistry(mock(), mock(), mock(), mock(), mock());

		workflowCreationService = new WorkflowCreationService(
			loggerMock,
			mock(), // sharedWorkflowRepository
			mock(), // tagService
			workflowHistoryServiceMock,
			externalHooksMock, // externalHooks
			projectServiceMock,
			eventServiceMock,
			workflowFinderServiceMock, // workflowFinderService
			licenseStateMock,
			projectRepositoryMock,
			mock(), // tagRepository
			credentialsFinderServiceMock,
			folderServiceMock,
			enterpriseWorkflowServiceMock,
			mock<NodeTypes>(),
			workflowValidationServiceMock,
			instanceRedactionEnforcementServiceMock,
			workflowHookContextServiceMock,
			mcpSettingsService,
			policyEnforcementServiceMock,
			workflowRepositoryMock,
			nodeGroupRulesFlagGateMock,
			mock(),
			new WorkflowEngineDefaults(engineConfig, moduleRegistry),
			workflowsConfig,
			mock(), // workflowCustomFields
			mock(), // workflowIndexService
			txRunner,
		);
	});

	describe('prepareBatchContext()', () => {
		it('resolves import-wide reads once and folders by unique id', async () => {
			const user = mock<User>();
			const project = { id: 'project-1' } as Project;
			const folder = { id: 'folder-1', homeProject: project, resourceType: 'workflow' } as Folder;
			projectServiceMock.getProjectWithScope.mockResolvedValue(project);
			folderServiceMock.getFoldersByIds.mockResolvedValue([folder]);
			credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(false);
			enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
				ids: new Set(['source-credential']),
				hasUnresolved: false,
				hasUninspectableSource: false,
			});

			const context = await workflowCreationService.prepareBatchContext(
				user,
				project.id,
				['folder-1', 'folder-1'],
				[makeWorkflow(), makeWorkflow()],
				new Map([['source-credential', 'target-credential']]),
			);

			expect(projectServiceMock.getProjectWithScope).toHaveBeenCalledTimes(1);
			expect(folderServiceMock.getFoldersByIds).toHaveBeenCalledWith(['folder-1'], undefined);
			expect(mcpSettingsService.getAutoExposeNewWorkflows).toHaveBeenCalledTimes(1);
			expect(credentialsFinderServiceMock.findCredentialIdsWithScopeForUser).toHaveBeenCalledTimes(
				1,
			);
			expect(credentialsFinderServiceMock.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
				[],
				user,
				['credential:read'],
				{ excludeSeeOnlyRoles: true },
			);
			expect(context.allowedCredentialIds).toEqual(new Set(['target-credential']));
			expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).not.toHaveBeenCalled();
		});

		it('allows a credential that a package import leaves unresolved only while no credential has its id', async () => {
			const user = mock<User>();
			const project = { id: 'project-1' } as Project;
			projectServiceMock.getProjectWithScope.mockResolvedValue(project);
			folderServiceMock.getFoldersByIds.mockResolvedValue([]);
			credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(['usable']),
			);
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(false);
			enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
				ids: new Set(['usable', 'missing', 'exists-without-access', 'not-allowed']),
				hasUnresolved: false,
				hasUninspectableSource: false,
			});
			enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValue(['missing']);

			const context = await workflowCreationService.prepareBatchContext(
				user,
				project.id,
				[],
				[makeWorkflow()],
				new Map(),
				new Set(['missing', 'exists-without-access', 'not-referenced']),
			);

			expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).toHaveBeenCalledWith([
				'missing',
				'exists-without-access',
			]);
			expect(context.allowedCredentialIds).toEqual(new Set(['usable', 'missing']));
			expect(context.missingCredentialIds).toEqual(new Set(['missing']));
		});

		it('checks the credentials of a team project import the same way a run does', async () => {
			const user = mock<User>();
			const project = { id: 'project-1', type: 'team' } as Project;
			projectServiceMock.getProjectWithScope.mockResolvedValue(project);
			folderServiceMock.getFoldersByIds.mockResolvedValue([]);
			credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(false);
			enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
				ids: new Set(['credential-1']),
				hasUnresolved: false,
				hasUninspectableSource: false,
			});

			await workflowCreationService.prepareBatchContext(
				user,
				project.id,
				[],
				[makeWorkflow()],
				new Map(),
			);

			expect(credentialsFinderServiceMock.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
				['credential-1'],
				user,
				['credential:read'],
				{ ignoreGlobalOverride: true, excludeSeeOnlyRoles: true },
			);
		});

		it.each([new Error('cache down'), 'cache down'])(
			'disables auto-exposure and logs the cause when the setting lookup rejects with %s',
			async (error) => {
				const project = mock<Project>({ id: 'project-1' });
				projectServiceMock.getProjectWithScope.mockResolvedValue(project);
				folderServiceMock.getFoldersByIds.mockResolvedValue([]);
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());
				mcpSettingsService.getAutoExposeNewWorkflows.mockRejectedValue(error);

				const context = await workflowCreationService.prepareBatchContext(
					mock<User>(),
					project.id,
					[],
					[],
					new Map(),
				);

				expect(context.autoExposeNewWorkflows).toBe(false);
				expect(loggerMock.warn).toHaveBeenCalledExactlyOnceWith(
					'Failed to resolve auto-expose setting for new workflow',
					{ cause: 'cache down' },
				);
			},
		);
	});

	function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
		const workflow = new WorkflowEntity();
		workflow.name = 'Test';
		workflow.nodes = [];
		workflow.connections = {};
		Object.assign(workflow, overrides);
		return workflow;
	}

	function setupTransactionMocks(
		options: {
			personalProjectId?: string;
		} = {},
	) {
		const transactionManager = {
			save: vi.fn().mockRejectedValue(new Error('Stopping for test')),
		};
		const transaction = mock<Transaction>();

		// The create body still hands the manager to its co-writers; only the workflow row
		// itself goes through the token-gated repository method.
		workflowRepositoryMock.runInTransaction.mockImplementation(
			async (ctx, fn) =>
				await fn(transactionManager as unknown as EntityManager, { ...ctx, trx: transaction }),
		);
		txRunner.run.mockImplementation(async (ctx, fn) => await fn({ ...ctx, trx: transaction }));
		workflowRepositoryMock.createContent.mockRejectedValue(new Error('Stopping for test'));

		if (options.personalProjectId) {
			projectRepositoryMock.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: options.personalProjectId,
			} as never);
		}

		return { transactionManager, transaction };
	}

	/** A minimal workflow that carries one group, so the save path reads the flag. */
	function makeGroupedWorkflow(): WorkflowEntity {
		const workflow = new WorkflowEntity();
		workflow.name = 'Test';
		workflow.nodes = [];
		workflow.connections = {};
		workflow.nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: [] }];
		return workflow;
	}

	describe('createWorkflowsFromImport()', () => {
		function createBatchContext(): WorkflowCreateBatchContext {
			return {
				project: mock<Project>({ id: 'project-1' }),
				allowedCredentialIds: new Set(),
				checkedCredentialIds: new Set(),
				missingCredentialIds: new Set(),
				credentialResolutionCache: new Map(),
				redactionFloor: 'off',
				autoExposeNewWorkflows: true,
			};
		}

		it('rejects a nested import before the create hook runs', async () => {
			await expect(
				workflowCreationService.createWorkflowsFromImport(
					mock<User>(),
					[{ workflow: makeWorkflow(), sourceWorkflowId: 'first' }],
					createBatchContext(),
					false,
					{ trx: mock<Transaction>() },
				),
			).rejects.toThrow('Workflow imports must start outside a transaction');
			expect(externalHooksMock.run).not.toHaveBeenCalled();
		});

		it('runs an after-create hook registered while the import commits', async () => {
			const batch = createBatchContext();
			const entries = ['first', 'second'].map((id) => ({
				workflow: makeWorkflow({ id }),
				sourceWorkflowId: id,
			}));
			projectServiceMock.getProjectWithScope.mockResolvedValue(batch.project);
			folderServiceMock.getFoldersByIds.mockResolvedValue([]);
			workflowFinderServiceMock.findNewWorkflowMetadataForUser.mockResolvedValue(
				new Map(entries.map(({ workflow }) => [workflow.id, workflow])),
			);
			const created: string[] = [];
			txRunner.run.mockImplementation(async (ctx, work) => {
				const result = await work({ ...ctx, trx: mock<Transaction>() });
				externalHooksMock.hasHook.mockImplementation((name) => name === 'workflow.afterCreate');
				externalHooksMock.run.mockImplementation(async (name, args) => {
					if (name === 'workflow.afterCreate' && args) created.push((args[0] as WorkflowEntity).id);
				});
				return result;
			});

			await workflowCreationService.createWorkflowsFromImport(mock<User>(), entries, batch, false);

			expect(created).toEqual(['first', 'second']);
		});

		it('keeps the login and transaction for the project access check', async () => {
			const { transaction } = setupTransactionMocks();
			const user = mock<User>();
			const security = mock<SecurityContext>({ subIdentityId: 'login-1' });
			const entries = ['first', 'second'].map((sourceWorkflowId) => ({
				workflow: makeWorkflow(),
				sourceWorkflowId,
			}));
			projectServiceMock.getProjectWithScope.mockResolvedValue(null);

			await expect(
				workflowCreationService.createWorkflowsFromImport(
					user,
					entries,
					createBatchContext(),
					'other',
					{ security },
				),
			).rejects.toThrow(ForbiddenError);
			expect(projectServiceMock.getProjectWithScope).toHaveBeenCalledWith(
				user,
				'project-1',
				['workflow:create'],
				{ security, trx: transaction },
			);
			expect(workflowRepositoryMock.createManyWithOwner).not.toHaveBeenCalled();
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		it('rejects the batch if a folder changes projects while workflow settings are resolved', async () => {
			setupTransactionMocks();
			const batch = createBatchContext();
			let homeProject = batch.project;
			const entries = [
				{
					workflow: makeWorkflow({ id: 'first', settings: { redactionPolicy: 'all' } }),
					sourceWorkflowId: 'first',
				},
				{
					workflow: makeWorkflow({ id: 'second' }),
					sourceWorkflowId: 'second',
					parentFolderId: 'folder-1',
				},
			];
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			projectServiceMock.getProjectWithScope.mockImplementation(async (_user, _id, scopes) => {
				if (scopes.includes('workflow:enableRedaction')) {
					homeProject = mock<Project>({ id: 'project-2' });
				}
				return batch.project;
			});
			folderServiceMock.getFoldersByIds.mockImplementation(async () => [
				mock<Folder>({ id: 'folder-1', homeProject, resourceType: 'workflow' }),
			]);
			workflowFinderServiceMock.findNewWorkflowMetadataForUser.mockResolvedValue(
				new Map(entries.map(({ workflow }) => [workflow.id, workflow])),
			);

			await expect(
				workflowCreationService.createWorkflowsFromImport(mock<User>(), entries, batch, false),
			).rejects.toThrow(ConflictError);
			expect(workflowRepositoryMock.createManyWithOwner).not.toHaveBeenCalled();
			expect(eventServiceMock.emit).not.toHaveBeenCalled();
		});

		it.each([
			{ allowed: true, expected: 'all' },
			{ allowed: false, expected: undefined },
		])(
			'applies batch settings with redaction access set to $allowed',
			async ({ allowed, expected }) => {
				const batch = createBatchContext();
				const trx = mock<Transaction>();
				const entries = ['first', 'second'].map((id) => ({
					workflow: makeWorkflow({ id, settings: { redactionPolicy: 'all' } }),
					sourceWorkflowId: id,
				}));
				txRunner.run.mockImplementation(async (ctx, work) => {
					const result = await work({ ...ctx, trx });
					expect(eventServiceMock.emit).not.toHaveBeenCalled();
					return result;
				});
				licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
				projectServiceMock.getProjectWithScope.mockImplementation(
					async (_user, _id, scopes, ctx) => {
						if (scopes.includes('workflow:create')) return batch.project;
						return allowed && scopes.includes('workflow:enableRedaction') && ctx?.trx === trx
							? batch.project
							: null;
					},
				);
				folderServiceMock.getFoldersByIds.mockResolvedValue([]);
				workflowFinderServiceMock.findNewWorkflowMetadataForUser.mockResolvedValue(
					new Map(entries.map(({ workflow }) => [workflow.id, workflow])),
				);

				const saved = await workflowCreationService.createWorkflowsFromImport(
					mock<User>(),
					entries,
					batch,
					false,
				);

				expect(saved.map((workflow) => workflow.settings?.redactionPolicy)).toEqual([
					expected,
					expected,
				]);
				expect(saved.map((workflow) => workflow.settings?.availableInMCP)).toEqual([true, true]);
				expect(eventServiceMock.emit).toHaveBeenCalledTimes(2);
			},
		);
	});

	describe('createWorkflow()', () => {
		it.each([false, 'other'] as const)(
			'rechecks project access in the workflow transaction with publicApi=%s',
			async (publicApi) => {
				const user = mock<User>();
				const project = mock<Project>({ id: 'project-1' });
				const { transaction } = setupTransactionMocks();
				projectServiceMock.getProjectWithScope.mockImplementation(
					async (_user, _id, _scopes, ctx) => (ctx?.trx === transaction ? null : project),
				);

				await expect(
					workflowCreationService.createWorkflow(user, makeWorkflow(), {
						projectId: project.id,
						publicApi,
					}),
				).rejects.toThrow(publicApi ? ForbiddenError : BadRequestError);

				expect(projectServiceMock.getProjectWithScope).toHaveBeenNthCalledWith(
					2,
					user,
					project.id,
					['workflow:create'],
					expect.objectContaining({ trx: transaction }),
				);
				expect(workflowRepositoryMock.createContent).not.toHaveBeenCalled();
				expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
			},
		);

		it('relaxes the group rules for a user inside the rollout', async () => {
			nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(ALL_RULES_RELAXED);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = makeGroupedWorkflow();

			// The transaction mock stops the create after validation, which is all this asserts.
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow();

			expect(nodeGroupRulesFlagGateMock.getEnabledRules).toHaveBeenCalledWith(user);
			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual(ALL_RULES_RELAXED);
		});

		it('keeps the group rules for a user outside the rollout', async () => {
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = makeGroupedWorkflow();

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow();

			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual(NO_RULES_RELAXED);
		});

		it('does not read the flag for a workflow without groups', async () => {
			nodeGroupRulesFlagGateMock.getEnabledRules.mockResolvedValue(ALL_RULES_RELAXED);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			setupTransactionMocks();

			const newWorkflow = makeGroupedWorkflow();
			newWorkflow.nodeGroups = [];

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow();

			expect(nodeGroupRulesFlagGateMock.getEnabledRules).not.toHaveBeenCalled();
			const [, , options] = vi.mocked(WorkflowHelpers.validateWorkflowNodeGroups).mock.calls[0];
			expect(options).toEqual({});
		});

		it.each(['__proto__', 'constructor', 'prototype'])(
			'rejects the reserved workflow id "%s" before any other work',
			async (id) => {
				await expect(
					workflowCreationService.createWorkflow(mock<User>(), makeWorkflow({ id }), {
						projectId: 'project-1',
					}),
				).rejects.toThrow(BadRequestError);

				expect(projectServiceMock.getProjectWithScope).not.toHaveBeenCalled();
				expect(workflowRepositoryMock.createContent).not.toHaveBeenCalled();
			},
		);

		describe('preset workflow id', () => {
			const createWithId = async (id: string, source?: 'import') =>
				await workflowCreationService.createWorkflow(mock<User>(), makeWorkflow({ id }), {
					projectId: 'project-1',
					source,
				});

			// The project lookup is the first step after the id check, so a rejection there means the id passed.
			beforeEach(() => {
				projectServiceMock.getProjectWithScope.mockRejectedValue(new Error('id accepted'));
			});

			it('accepts a generated id when custom ids are disabled', async () => {
				await expect(createWithId('a1B2c3D4e5F6g7H8')).rejects.toThrow('id accepted');
			});

			it.each(['550e8400-e29b-41d4-a716-446655440000', 'my-workflow', '115'])(
				'rejects the custom id "%s" when custom ids are disabled',
				async (id) => {
					await expect(createWithId(id)).rejects.toThrow('Custom workflow ids are disabled');
					expect(projectServiceMock.getProjectWithScope).not.toHaveBeenCalled();
				},
			);

			it('accepts a custom id in the source format when custom ids are enabled', async () => {
				workflowsConfig.allowCustomIds = true;

				await expect(createWithId('my-workflow')).rejects.toThrow('id accepted');
			});

			it.each(['../etc', '-abc', 'a.b', 'con'])(
				'rejects the id "%s" when custom ids are enabled',
				async (id) => {
					workflowsConfig.allowCustomIds = true;

					await expect(createWithId(id)).rejects.toThrow('Invalid workflow id');
				},
			);

			it('accepts a source-format id from a package import when custom ids are disabled', async () => {
				await expect(
					createWithId('550e8400-e29b-41d4-a716-446655440000', 'import'),
				).rejects.toThrow('id accepted');
			});

			it.each(['../etc', '-abc', 'a.b', 'nul'])(
				'rejects the id "%s" from a package import',
				async (id) => {
					await expect(createWithId(id, 'import')).rejects.toThrow('Invalid workflow id');
				},
			);
		});

		it('should throw BadRequestError for invalid workflow structure', async () => {
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			vi.mocked(WorkflowHelpers.validateWorkflowStructure).mockImplementationOnce(() => {
				throw new BadRequestError('Workflow structure is invalid. nodes[0].type: Required');
			});

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.name = 'Test';
			newWorkflow.nodes = [{ name: 'Start', position: [0, 0], parameters: {} }] as never;
			newWorkflow.connections = {};

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow('Workflow structure is invalid.');
		});

		it('passes source and version metadata to the initial history version', async () => {
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			const { transactionManager } = setupTransactionMocks();
			transactionManager.save.mockImplementation(async (entity: unknown) => entity);
			workflowRepositoryMock.createContent.mockImplementation(async (workflow) => workflow);
			workflowHistoryServiceMock.saveVersion.mockRejectedValue(new Error('Stopping for test'));

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.name = 'Test';
			newWorkflow.nodes = [];
			newWorkflow.connections = {};

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, {
					projectId: 'project-1',
					source: 'n8n-mcp',
					versionName: 'Initial Slack alert workflow',
					versionDescription: 'Posts to #ops when the webhook fires',
				}),
			).rejects.toThrow('Stopping for test');

			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledWith(
				user,
				newWorkflow,
				newWorkflow.id,
				false,
				'n8n-mcp',
				transactionManager,
				{
					name: 'Initial Slack alert workflow',
					description: 'Posts to #ops when the webhook fires',
				},
			);
		});

		describe('credential retrieval', () => {
			it('should fetch only credential ids referenced by the workflow', async () => {
				/**
				 * Arrange
				 */
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(['credential-1']),
					hasUnresolved: false,
					hasUninspectableSource: false,
				});
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(
					new Set(['credential-1']),
				);
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(() => {
					throw new Error('Stopping for test');
				});
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);

				const user = mock<User>();
				const newWorkflow = new WorkflowEntity();

				/**
				 * Act
				 */
				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
				).rejects.toThrow();

				/**
				 * Assert
				 */
				expect(credentialsFinderServiceMock.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
					['credential-1'],
					user,
					['credential:read'],
					{ excludeSeeOnlyRoles: true },
				);
			});

			it.each([
				['team', [{ ignoreGlobalOverride: true, excludeSeeOnlyRoles: true }]],
				['personal', [{ excludeSeeOnlyRoles: true }]],
			] as const)(
				'should check the credentials of a new %s project workflow the same way a run does',
				async (type, extraArgs) => {
					enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
						ids: new Set(['credential-1']),
						hasUnresolved: false,
						hasUninspectableSource: false,
					});
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(
						new Set(),
					);
					licenseStateMock.isSharingLicensed.mockReturnValue(true);
					enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(
						() => {
							throw new Error('Stopping for test');
						},
					);
					projectServiceMock.getProjectWithScope.mockResolvedValue({
						id: 'project-1',
						type,
					} as never);
					const user = mock<User>();

					await expect(
						workflowCreationService.createWorkflow(user, new WorkflowEntity(), {
							projectId: 'project-1',
						}),
					).rejects.toThrow();

					expect(
						credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
					).toHaveBeenCalledWith(['credential-1'], user, ['credential:read'], ...extraArgs);
				},
			);

			it('should skip credential lookup when the workflow references none', async () => {
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(() => {
					throw new Error('Stopping for test');
				});
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);

				await expect(
					workflowCreationService.createWorkflow(mock<User>(), new WorkflowEntity(), {
						projectId: 'project-1',
					}),
				).rejects.toThrow();

				expect(
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
				).not.toHaveBeenCalled();
			});

			it('should reject unresolved credential references', async () => {
				const user = mock<User>();
				const newWorkflow = new WorkflowEntity();
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(['credential-1']),
					hasUnresolved: true,
					hasUninspectableSource: false,
				});
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValue(
					new Set(['credential-1']),
				);
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(
					(_workflow, allowedCredentialIds) => {
						expect(allowedCredentialIds).toEqual(new Set());
						throw new Error('Unresolved credential');
					},
				);

				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, {
						projectId: 'project-1',
					}),
				).rejects.toThrow(
					'The workflow you are trying to save contains credentials that are not shared with you',
				);
			});

			it('should pass full credential access to the source check', async () => {
				const user = mock<User>();
				const newWorkflow = new WorkflowEntity();
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(),
					hasUnresolved: false,
					hasUninspectableSource: true,
				});
				enterpriseWorkflowServiceMock.canUseEveryCredential.mockReturnValue(true);
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(() => {
					throw new Error('Stopping for test');
				});

				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
				).rejects.toThrow();

				expect(enterpriseWorkflowServiceMock.canUseEveryCredential).toHaveBeenCalledWith(user);
				expect(
					enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser,
				).toHaveBeenCalledWith(newWorkflow, new Set(), { allowUninspectableSource: true });
			});

			it('should preserve the source error message for a restricted user', async () => {
				const user = mock<User>();
				const newWorkflow = new WorkflowEntity();
				const node = { name: 'Sub' } as INode;
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(),
					hasUnresolved: false,
					hasUninspectableSource: true,
				});
				enterpriseWorkflowServiceMock.canUseEveryCredential.mockReturnValue(false);
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(() => {
					throw new UninspectableSubworkflowSourceError(node);
				});

				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
				).rejects.toThrow(
					/'Sub' node loads its sub-workflow from a source that is resolved only when the workflow runs/,
				);

				expect(
					enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser,
				).toHaveBeenCalledWith(newWorkflow, new Set(), { allowUninspectableSource: false });
			});
		});

		describe('with a credential that a package import leaves unresolved', () => {
			const NOT_SHARED_MESSAGE =
				'The workflow you are trying to save contains credentials that are not shared with you';
			const user = mock<User>();
			const project = { id: 'project-1' } as Project;

			/** A batch whose workflows reference `absent-credential`, which no credential has yet. */
			async function prepareBatchWithAbsentCredential() {
				projectServiceMock.getProjectWithScope.mockResolvedValue(project);
				folderServiceMock.getFoldersByIds.mockResolvedValue([]);
				mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(false);
				licenseStateMock.isSharingLicensed.mockReturnValue(true);
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(['absent-credential']),
					hasUnresolved: false,
					hasUninspectableSource: false,
				});
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValueOnce(
					new Set(),
				);
				enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValueOnce([
					'absent-credential',
				]);
				// The rule of the real guard: the user can use every referenced credential.
				enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(
					(_workflow, allowed) => {
						const allowedIds = Array.isArray(allowed) ? allowed.map(({ id }) => id) : [...allowed];
						if (!allowedIds.includes('absent-credential')) throw new Error('Not allowed');
					},
				);
				setupTransactionMocks();

				return await workflowCreationService.prepareBatchContext(
					user,
					project.id,
					[],
					[makeWorkflow()],
					new Map(),
					new Set(['absent-credential']),
				);
			}

			it('keeps a credential that is still absent when the workflow is created', async () => {
				const batchContext = await prepareBatchWithAbsentCredential();
				enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValueOnce([
					'absent-credential',
				]);
				const newWorkflow = makeWorkflow();

				// The transaction mock stops the create at the write, after every check.
				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, { batchContext }),
				).rejects.toThrow('Stopping for test');

				// One read for the batch and one for this create.
				expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).toHaveBeenCalledTimes(2);
				expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).toHaveBeenLastCalledWith([
					'absent-credential',
				]);
				expect(WorkflowHelpers.replaceInvalidCredentials).toHaveBeenCalledWith(
					newWorkflow,
					project.id,
					batchContext.credentialResolutionCache,
					new Set(['absent-credential']),
				);
				// Only the batch preparation read the access of the user.
				expect(
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
				).toHaveBeenCalledTimes(1);
				expect(batchContext.allowedCredentialIds).toEqual(new Set(['absent-credential']));
				expect(workflowRepositoryMock.createContent).toHaveBeenCalled();
			});

			it('checks the access to a credential that exists when the workflow is created, and refuses a credential that the user cannot use', async () => {
				const batchContext = await prepareBatchWithAbsentCredential();
				batchContext.credentialResolutionCache.set('key', { id: 'absent-credential', name: 'A' });
				enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValueOnce([]);
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValueOnce(
					new Set(),
				);
				const newWorkflow = makeWorkflow();

				await expect(
					workflowCreationService.createWorkflow(user, newWorkflow, { batchContext }),
				).rejects.toThrow(NOT_SHARED_MESSAGE);

				expect(
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
				).toHaveBeenLastCalledWith(['absent-credential'], user, ['credential:read'], {
					excludeSeeOnlyRoles: true,
				});
				// The reference resolves as every other reference does: no allowance and no cached value.
				expect(WorkflowHelpers.replaceInvalidCredentials).toHaveBeenCalledWith(
					newWorkflow,
					project.id,
					new Map(),
					new Set(),
				);
				expect(batchContext.missingCredentialIds).toEqual(new Set());
				expect(batchContext.allowedCredentialIds).toEqual(new Set());
				expect(workflowRepositoryMock.createContent).not.toHaveBeenCalled();
			});

			it('creates the workflow when the user can use the credential that exists now', async () => {
				const batchContext = await prepareBatchWithAbsentCredential();
				enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValueOnce([]);
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValueOnce(
					new Set(['absent-credential']),
				);

				await expect(
					workflowCreationService.createWorkflow(user, makeWorkflow(), { batchContext }),
				).rejects.toThrow('Stopping for test');

				expect(
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
				).toHaveBeenLastCalledWith(['absent-credential'], user, ['credential:read'], {
					excludeSeeOnlyRoles: true,
				});
				expect(batchContext.missingCredentialIds).toEqual(new Set());
				expect(batchContext.allowedCredentialIds).toEqual(new Set(['absent-credential']));
				expect(workflowRepositoryMock.createContent).toHaveBeenCalled();
			});

			it('checks the access to a credential that a reference without an id resolves to', async () => {
				const batchContext = await prepareBatchWithAbsentCredential();
				// The workflow names no id of the batch before the resolution, and one after it.
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValueOnce({
					ids: new Set(),
					hasUnresolved: false,
					hasUninspectableSource: false,
				});
				enterpriseWorkflowServiceMock.findMissingCredentialIds.mockResolvedValueOnce([]);
				credentialsFinderServiceMock.findCredentialIdsWithScopeForUser.mockResolvedValueOnce(
					new Set(),
				);

				await expect(
					workflowCreationService.createWorkflow(user, makeWorkflow(), { batchContext }),
				).rejects.toThrow(NOT_SHARED_MESSAGE);

				expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).toHaveBeenCalledTimes(2);
				expect(
					credentialsFinderServiceMock.findCredentialIdsWithScopeForUser,
				).toHaveBeenLastCalledWith(['absent-credential'], user, ['credential:read'], {
					excludeSeeOnlyRoles: true,
				});
				expect(workflowRepositoryMock.createContent).not.toHaveBeenCalled();
			});

			it('does not check again for a workflow that references no such credential', async () => {
				const batchContext = await prepareBatchWithAbsentCredential();
				enterpriseWorkflowServiceMock.collectCredentialReferences.mockReturnValue({
					ids: new Set(),
					hasUnresolved: false,
					hasUninspectableSource: false,
				});

				await expect(
					workflowCreationService.createWorkflow(user, makeWorkflow(), { batchContext }),
				).rejects.toThrow('Stopping for test');

				// Only the batch preparation read which ids are absent.
				expect(enterpriseWorkflowServiceMock.findMissingCredentialIds).toHaveBeenCalledTimes(1);
				expect(batchContext.missingCredentialIds).toEqual(new Set(['absent-credential']));
			});
		});

		it('should throw BadRequestError when user lacks access to credentials in workflow', async () => {
			/**
			 * Arrange
			 */
			licenseStateMock.isSharingLicensed.mockReturnValue(true);
			enterpriseWorkflowServiceMock.validateCredentialPermissionsToUser.mockImplementation(() => {
				throw new Error('User does not have access');
			});
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.name = 'Test';
			newWorkflow.nodes = [];
			newWorkflow.connections = {};

			/**
			 * Act & Assert
			 */
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow(
				'The workflow you are trying to save contains credentials that are not shared with you',
			);
		});

		describe('lifecycle hook actor', () => {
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

			it('forwards the acting user to the create hook', async () => {
				licenseStateMock.isSharingLicensed.mockReturnValue(false);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				setupTransactionMocks();

				const newWorkflow = new WorkflowEntity();
				newWorkflow.name = 'Test';
				newWorkflow.nodes = [];
				newWorkflow.connections = {};

				await expect(
					workflowCreationService.createWorkflow(makeActingUser(), newWorkflow, {
						projectId: 'project-1',
					}),
				).rejects.toThrow('Stopping for test');

				expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.create', [
					newWorkflow,
					workflowHookContextServiceMock,
					expectedActor,
				]);
			});

			it('forwards the acting user to the afterCreate hook', async () => {
				licenseStateMock.isSharingLicensed.mockReturnValue(false);
				licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				const { transactionManager } = setupTransactionMocks();
				transactionManager.save.mockImplementation(async (entity: unknown) => entity);
				workflowRepositoryMock.createContent.mockImplementation(async (workflow) => workflow);
				workflowHistoryServiceMock.saveVersion.mockResolvedValue(undefined as never);

				const savedWorkflow = new WorkflowEntity();
				savedWorkflow.id = 'workflow-1';
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(savedWorkflow);

				const newWorkflow = new WorkflowEntity();
				newWorkflow.name = 'Test';
				newWorkflow.nodes = [];
				newWorkflow.connections = {};

				await workflowCreationService.createWorkflow(makeActingUser(), newWorkflow, {
					projectId: 'project-1',
				});

				expect(externalHooksMock.run).toHaveBeenCalledWith('workflow.afterCreate', [
					savedWorkflow,
					workflowHookContextServiceMock,
					expectedActor,
				]);
			});
		});

		describe('login id on the created event', () => {
			const arrangeSuccessfulCreate = () => {
				licenseStateMock.isSharingLicensed.mockReturnValue(false);
				licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
				projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
				const { transactionManager } = setupTransactionMocks();
				transactionManager.save.mockImplementation(async (entity: unknown) => entity);
				workflowRepositoryMock.createContent.mockImplementation(async (workflow) => workflow);
				workflowHistoryServiceMock.saveVersion.mockResolvedValue(undefined as never);
				workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(new WorkflowEntity());

				const newWorkflow = new WorkflowEntity();
				newWorkflow.name = 'Test';
				newWorkflow.nodes = [];
				newWorkflow.connections = {};
				return newWorkflow;
			};

			it('passes the login id to the workflow-created event', async () => {
				const newWorkflow = arrangeSuccessfulCreate();

				await workflowCreationService.createWorkflow(
					mock<User>(),
					newWorkflow,
					{ projectId: 'project-1' },
					{ security: mock<SecurityContext>({ subIdentityId: 'login-1' }) },
				);

				expect(eventServiceMock.emit).toHaveBeenCalledWith(
					'workflow-created',
					expect.objectContaining({ loginId: 'login-1' }),
				);
			});

			it('emits no login id without a context', async () => {
				const newWorkflow = arrangeSuccessfulCreate();

				await workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				});

				const call = eventServiceMock.emit.mock.calls.find(([name]) => name === 'workflow-created');
				expect(call?.[1]).toMatchObject({ loginId: undefined });
			});
		});
	});

	describe('policy enforcement on create', () => {
		const arrangeSuccessfulCreate = () => {
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			const { transactionManager } = setupTransactionMocks();
			transactionManager.save.mockImplementation(async (entity: unknown) => entity);
			workflowRepositoryMock.createContent.mockImplementation(async (workflow) => workflow);
			workflowHistoryServiceMock.saveVersion.mockResolvedValue(undefined as never);
			workflowFinderServiceMock.findWorkflowForUser.mockResolvedValue(
				makeWorkflow({ id: 'workflow-1' }),
			);
			return { transactionManager };
		};

		it('enforces the save with no stored workflow and the resolved project', async () => {
			arrangeSuccessfulCreate();
			const newWorkflow = makeWorkflow({ name: 'My workflow' });

			await workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
				projectId: 'project-1',
			});

			expect(policyEnforcementServiceMock.enforceWorkflowSave).toHaveBeenCalledExactlyOnceWith(
				{
					workflow: { id: null, name: 'My workflow', nodes: [] },
					storedWorkflow: null,
					projectId: 'project-1',
				},
				expect.anything(),
			);
		});

		it("falls back to the user's personal project when no project is given", async () => {
			arrangeSuccessfulCreate();
			projectRepositoryMock.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: 'personal-project',
			} as never);

			await workflowCreationService.createWorkflow(mock<User>(), makeWorkflow());

			expect(policyEnforcementServiceMock.enforceWorkflowSave).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'personal-project' }),
				expect.anything(),
			);
		});

		it('creates the workflow unchanged when the check clears', async () => {
			arrangeSuccessfulCreate();

			const savedWorkflow = await workflowCreationService.createWorkflow(
				mock<User>(),
				makeWorkflow(),
				{ projectId: 'project-1' },
			);

			expect(workflowRepositoryMock.createContent).toHaveBeenCalled();
			expect(savedWorkflow.id).toBe('workflow-1');
		});

		it('threads the minted clearance into the sealed write', async () => {
			arrangeSuccessfulCreate();
			const cleared = mock<PolicyCleared<'workflowSave'>>();
			policyEnforcementServiceMock.enforceWorkflowSave.mockResolvedValue(cleared);
			const newWorkflow = makeWorkflow();

			await workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
				projectId: 'project-1',
			});

			expect(workflowRepositoryMock.createContent).toHaveBeenCalledWith(
				newWorkflow,
				expect.objectContaining({ policyCleared: cleared }),
			);
		});

		it('writes the workflow, its owner row and its history version in one transaction', async () => {
			const { transactionManager } = arrangeSuccessfulCreate();

			await workflowCreationService.createWorkflow(mock<User>(), makeWorkflow(), {
				projectId: 'project-1',
			});

			expect(workflowRepositoryMock.runInTransaction).toHaveBeenCalledTimes(1);
			expect(workflowRepositoryMock.createContent).toHaveBeenCalledTimes(1);
			expect(transactionManager.save).toHaveBeenCalledTimes(1);
			expect(workflowHistoryServiceMock.saveVersion).toHaveBeenCalledTimes(1);
			expect(workflowHistoryServiceMock.saveVersion.mock.calls[0][5]).toBe(transactionManager);
		});

		it('writes no history version when the caller skips it', async () => {
			arrangeSuccessfulCreate();

			await workflowCreationService.createWorkflow(mock<User>(), makeWorkflow(), {
				projectId: 'project-1',
				skipHistoryVersion: true,
			});

			expect(workflowRepositoryMock.createContent).toHaveBeenCalledTimes(1);
			expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
		});

		it('persists nothing when the check throws', async () => {
			arrangeSuccessfulCreate();
			const violation = new Error('blocked by policy');
			policyEnforcementServiceMock.enforceWorkflowSave.mockRejectedValue(violation);

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), makeWorkflow(), {
					projectId: 'project-1',
				}),
			).rejects.toThrow(violation);

			expect(workflowRepositoryMock.createContent).not.toHaveBeenCalled();
			expect(workflowHistoryServiceMock.saveVersion).not.toHaveBeenCalled();
		});

		it('runs the external hook before enforcing, so hook mutations are covered', async () => {
			arrangeSuccessfulCreate();
			const callOrder: string[] = [];
			externalHooksMock.run.mockImplementation(async (hookName: string) => {
				callOrder.push(hookName);
			});
			policyEnforcementServiceMock.enforceWorkflowSave.mockImplementation(async () => {
				callOrder.push('enforceWorkflowSave');
				return await mock();
			});

			await workflowCreationService.createWorkflow(mock<User>(), makeWorkflow(), {
				projectId: 'project-1',
			});

			expect(callOrder).toEqual(['workflow.create', 'enforceWorkflowSave', 'workflow.afterCreate']);
		});
	});

	describe('redaction policy scope enforcement on create', () => {
		it('should check enableRedaction and strip redactionPolicy when user lacks it', async () => {
			/**
			 * Arrange
			 */
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			userHasScopesMock.mockResolvedValue(false);
			const { transactionManager } = setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'all' };

			/**
			 * Act
			 */
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow('Stopping for test');

			/**
			 * Assert
			 */
			expect(userHasScopesMock).toHaveBeenCalledWith(
				user,
				['workflow:enableRedaction'],
				false,
				{ projectId: 'project-1' },
				transactionManager,
			);

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBeUndefined();
		});

		it('should check enableRedaction and preserve redactionPolicy when user has it', async () => {
			/**
			 * Arrange
			 */
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			userHasScopesMock.mockResolvedValue(true);
			const { transactionManager } = setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'all' };

			/**
			 * Act
			 */
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow('Stopping for test');

			/**
			 * Assert
			 */
			expect(userHasScopesMock).toHaveBeenCalledWith(
				user,
				['workflow:enableRedaction'],
				false,
				{ projectId: 'project-1' },
				transactionManager,
			);

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('all');
		});

		it('should not check scope when redactionPolicy is none (default, harmless)', async () => {
			/**
			 * Arrange
			 */
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'none' };

			/**
			 * Act
			 */
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow('Stopping for test');

			/**
			 * Assert
			 */
			expect(userHasScopesMock).not.toHaveBeenCalled();

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('none');
		});

		it('should resolve projectId from personal project when projectId not provided', async () => {
			/**
			 * Arrange
			 */
			projectServiceMock.getProjectWithScope.mockResolvedValue({
				id: 'personal-project-789',
			} as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
			userHasScopesMock.mockResolvedValue(false);
			const { transactionManager } = setupTransactionMocks({
				personalProjectId: 'personal-project-789',
			});

			const user = mock<User>({ id: 'user-456' });
			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'all' };

			/**
			 * Act
			 */
			await expect(workflowCreationService.createWorkflow(user, newWorkflow, {})).rejects.toThrow(
				'Stopping for test',
			);

			/**
			 * Assert
			 */
			expect(projectRepositoryMock.getPersonalProjectForUserOrFail).toHaveBeenCalledWith(
				'user-456',
			);
			expect(userHasScopesMock).toHaveBeenCalledWith(
				user,
				['workflow:enableRedaction'],
				false,
				{ projectId: 'personal-project-789' },
				transactionManager,
			);
		});

		it('should not check scope when settings has no redactionPolicy', async () => {
			/**
			 * Arrange
			 */
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' }; // No redactionPolicy

			/**
			 * Act
			 */
			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, { projectId: 'project-1' }),
			).rejects.toThrow('Stopping for test');

			/**
			 * Assert
			 */
			expect(userHasScopesMock).not.toHaveBeenCalled();
		});
	});

	describe('redaction policy floor enforcement on create', () => {
		beforeEach(() => {
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(true);
		});

		it('seeds non-manual when floor is production-only and no policy is provided', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('production');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('non-manual');
			expect(savedEntity.settings?.executionOrder).toBe('v1');
		});

		it('seeds all when floor is production+manual and no policy is provided', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('all');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('all');
			expect(savedEntity.settings?.executionOrder).toBe('v1');
		});

		it('does not seed when floor is not enforced', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('off');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBeUndefined();
			expect(savedEntity.settings?.executionOrder).toBe('v1');
		});

		it('does not seed when user lacks workflow:enableRedaction', async () => {
			userHasScopesMock.mockResolvedValue(false);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('production');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBeUndefined();
			expect(savedEntity.settings?.executionOrder).toBe('v1');
		});

		it('does not seed when the effective floor is off', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('off');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { executionOrder: 'v1' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBeUndefined();
			expect(savedEntity.settings?.executionOrder).toBe('v1');
		});

		it('clamps a none policy up to non-manual when the floor requires production redaction', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('production');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'none' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('non-manual');
		});

		it('replaces a manual-only policy with the floor seed when the floor requires production redaction', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('production');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'manual-only' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('non-manual');
		});

		it('accepts a stricter-than-floor policy unchanged', async () => {
			userHasScopesMock.mockResolvedValue(true);
			instanceRedactionEnforcementServiceMock.get.mockResolvedValue('production');
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'all' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBe('all');
		});

		it('drops redactionPolicy when the instance lacks the data-redaction license', async () => {
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
			setupTransactionMocks();

			const newWorkflow = new WorkflowEntity();
			newWorkflow.settings = { redactionPolicy: 'all' };

			await expect(
				workflowCreationService.createWorkflow(mock<User>(), newWorkflow, {
					projectId: 'project-1',
				}),
			).rejects.toThrow('Stopping for test');

			expect(instanceRedactionEnforcementServiceMock.get).not.toHaveBeenCalled();
			const savedEntity = workflowRepositoryMock.createContent.mock.calls[0][0];
			expect(savedEntity.settings?.redactionPolicy).toBeUndefined();
		});
	});

	describe('when user cannot create in the target project', () => {
		it('throws NotFoundError when the target project does not exist', async () => {
			projectServiceMock.getProjectWithScope.mockResolvedValue(null);
			projectRepositoryMock.exists.mockResolvedValue(false);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.nodes = [];
			newWorkflow.connections = {};

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, {
					projectId: 'missing-project',
				}),
			).rejects.toBeInstanceOf(NotFoundError);

			expect(projectRepositoryMock.exists).toHaveBeenCalledWith({
				where: { id: 'missing-project' },
			});
		});

		it('throws BadRequestError when the project exists but user lacks workflow:create there', async () => {
			projectServiceMock.getProjectWithScope.mockResolvedValue(null);
			projectRepositoryMock.exists.mockResolvedValue(true);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.nodes = [];
			newWorkflow.connections = {};

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, {
					projectId: 'other-project',
				}),
			).rejects.toBeInstanceOf(BadRequestError);
		});

		it('throws ForbiddenError for the same case when publicApi is true', async () => {
			projectServiceMock.getProjectWithScope.mockResolvedValue(null);
			projectRepositoryMock.exists.mockResolvedValue(true);
			setupTransactionMocks();

			const user = mock<User>();
			const newWorkflow = new WorkflowEntity();
			newWorkflow.nodes = [];
			newWorkflow.connections = {};

			await expect(
				workflowCreationService.createWorkflow(user, newWorkflow, {
					projectId: 'other-project',
					publicApi: 'other',
				}),
			).rejects.toBeInstanceOf(ForbiddenError);
		});
	});

	describe('auto-expose new workflows in MCP', () => {
		const user = mock<User>();

		beforeEach(() => {
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
			const { transactionManager } = setupTransactionMocks();
			transactionManager.save.mockImplementation(async (entity: unknown) => entity);
			workflowRepositoryMock.createContent.mockImplementation(async (workflow) => workflow);
			workflowHistoryServiceMock.saveVersion.mockResolvedValue(undefined as never);
			workflowFinderServiceMock.findWorkflowForUser.mockImplementation(
				async () => new WorkflowEntity(),
			);
		});

		it('seeds availableInMCP when unset and the setting is on', async () => {
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(true);
			const workflow = makeWorkflow({ settings: {} });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expect(workflow.settings?.availableInMCP).toBe(true);
		});

		it('seeds availableInMCP when settings is entirely absent', async () => {
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(true);
			const workflow = makeWorkflow({ settings: undefined });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expect(workflow.settings?.availableInMCP).toBe(true);
		});

		it.each([
			{ explicitValue: false, settingValue: true },
			{ explicitValue: true, settingValue: false },
		])(
			'respects an explicit $explicitValue from the caller over a setting of $settingValue',
			async ({ explicitValue, settingValue }) => {
				mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(settingValue);
				const workflow = makeWorkflow({ settings: { availableInMCP: explicitValue } });

				await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

				expect(workflow.settings?.availableInMCP).toBe(explicitValue);
			},
		);

		it('does not seed when the setting is off', async () => {
			mcpSettingsService.getAutoExposeNewWorkflows.mockResolvedValue(false);
			const workflow = makeWorkflow({ settings: {} });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expect(workflow.settings?.availableInMCP).toBeUndefined();
		});

		it('still creates the workflow when reading the auto-expose setting throws', async () => {
			mcpSettingsService.getAutoExposeNewWorkflows.mockRejectedValue(new Error('cache down'));
			const workflow = makeWorkflow({ settings: {} });

			await expect(
				workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' }),
			).resolves.not.toThrow();

			expect(workflow.settings?.availableInMCP).toBeUndefined();
			expect(loggerMock.warn).toHaveBeenCalledWith(
				'Failed to resolve auto-expose setting for new workflow',
				{ cause: 'cache down' },
			);
		});

		it('still creates the workflow when the auto-expose setting lookup rejects with a non-Error', async () => {
			mcpSettingsService.getAutoExposeNewWorkflows.mockRejectedValue('cache down');
			const workflow = makeWorkflow({ settings: {} });

			await expect(
				workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' }),
			).resolves.not.toThrow();

			expect(workflow.settings?.availableInMCP).toBeUndefined();
			expect(loggerMock.warn).toHaveBeenCalledWith(
				'Failed to resolve auto-expose setting for new workflow',
				{ cause: 'cache down' },
			);
		});
	});

	describe('default engine', () => {
		const user = mock<User>();

		const activateEngineV2Module = () =>
			vi.spyOn(moduleRegistry, 'isActive').mockImplementation((name) => name === 'engine-v2');

		// A copy taken at save time, so a stamp applied after the save does not pass.
		let savedSettings: WorkflowEntity['settings'];

		const expectSavedSettings = (settings: WorkflowEntity['settings']) => {
			expect(workflowRepositoryMock.createContent).toHaveBeenCalledTimes(1);
			expect(savedSettings).toStrictEqual(settings);
		};

		beforeEach(() => {
			projectServiceMock.getProjectWithScope.mockResolvedValue({ id: 'project-1' } as never);
			licenseStateMock.isSharingLicensed.mockReturnValue(false);
			licenseStateMock.isDataRedactionLicensed.mockReturnValue(false);
			const { transactionManager } = setupTransactionMocks();
			transactionManager.save.mockImplementation(async (entity: unknown) => entity);
			savedSettings = undefined;
			workflowRepositoryMock.createContent.mockImplementation(async (workflow) => {
				savedSettings = structuredClone(workflow.settings);
				return workflow;
			});
			workflowHistoryServiceMock.saveVersion.mockResolvedValue(undefined as never);
			workflowFinderServiceMock.findWorkflowForUser.mockImplementation(
				async () => new WorkflowEntity(),
			);
		});

		it('saves a workflow without an engine on v2 when the default is v2 and the module is active', async () => {
			engineConfig.defaultType = 'v2';
			activateEngineV2Module();
			const workflow = makeWorkflow({ settings: { executionOrder: 'v1' } });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expectSavedSettings({ executionOrder: 'v1', engineType: 'v2' });
		});

		it.each([
			{ engineType: 'v1' as const, defaultType: 'v2' as const },
			{ engineType: 'v2' as const, defaultType: 'v1' as const },
		])(
			'keeps an explicit $engineType when the default is $defaultType',
			async ({ engineType, defaultType }) => {
				engineConfig.defaultType = defaultType;
				activateEngineV2Module();
				const workflow = makeWorkflow({ settings: { engineType } });

				await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

				expectSavedSettings({ engineType });
			},
		);

		it('writes no engine when the default is v2 but the module is not active', async () => {
			engineConfig.defaultType = 'v2';
			const workflow = makeWorkflow({ settings: { executionOrder: 'v1' } });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expectSavedSettings({ executionOrder: 'v1' });
		});

		it('writes no engine when the default is v1', async () => {
			engineConfig.defaultType = 'v1';
			activateEngineV2Module();
			const workflow = makeWorkflow({ settings: { executionOrder: 'v1' } });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expectSavedSettings({ executionOrder: 'v1' });
		});

		it('adds no settings when the workflow has none and the default is v1', async () => {
			engineConfig.defaultType = 'v1';
			activateEngineV2Module();
			const workflow = makeWorkflow({ settings: undefined });

			await workflowCreationService.createWorkflow(user, workflow, { projectId: 'project-1' });

			expectSavedSettings(undefined);
		});
	});
});
