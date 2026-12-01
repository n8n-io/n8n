import type { SourceControlledFile } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { PolicyCleared, PolicyViolation } from '@n8n/decorators';
import {
	type Variables,
	type VariablesRepository,
	Folder,
	type FolderRepository,
	CredentialsEntity,
	type CredentialsRepository,
	type SharedCredentialsRepository,
	GLOBAL_ADMIN_ROLE,
	GLOBAL_MEMBER_ROLE,
	Project,
	type ProjectRelation,
	type ProjectRelationRepository,
	type ProjectRepository,
	type SharedWorkflow,
	type SharedWorkflowRepository,
	type TagRepository,
	type WorkflowTagMappingRepository,
	Person,
	type PersonRepository,
	User,
	type UserRepository,
	WorkflowEntity,
	WorkflowHistory,
	type WorkflowRepository,
	type WorkflowPublishedVersionRepository,
} from '@n8n/db';
import { In, QueryFailedError } from '@n8n/typeorm';
import type { EntityManager } from '@n8n/typeorm';
import * as fastGlob from 'fast-glob';
import { type InstanceSettings } from 'n8n-core';
import type { IWorkflowSettings } from 'n8n-workflow';
import fsp from 'node:fs/promises';
import { mockServiceAccount } from '@test/mock-objects';

vi.mock('node:fs/promises');
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import {
	type DataTableColumnRepository,
	type DataTableDDLService,
	type DataTableSizeValidator,
	type DataTableRepository,
} from '@n8n/backend-module-data-table';

import type { RedactionEnforcementService } from '@/modules/redaction/redaction-enforcement.service';
import { raisePolicyToFloor } from '@/modules/redaction/redaction-policy';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import type { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import type { WorkflowMutationHooksProxy, WorkflowPublishGuardProxy } from '@n8n/backend-services';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import type { SourceControlContextFactory } from '../source-control-context.factory';
import { SourceControlImportService } from '../source-control-import.service.ee';
import type { SourceControlScopedService } from '../source-control-scoped.service';
import type { ExportableFolder } from '../types/exportable-folders';
import type { ExportableProject } from '../types/exportable-project';
import { SourceControlContext } from '../types/source-control-context';

vi.mock('fast-glob');

describe('SourceControlImportService', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const folderRepository = mock<FolderRepository>();
	const projectRepository = mock<ProjectRepository>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const tagRepository = mock<TagRepository>();
	const workflowTagMappingRepository = mock<WorkflowTagMappingRepository>();
	const userRepository = mock<UserRepository>();
	const personRepository = mock<PersonRepository>();
	const credentialsRepositoryManager = mock<EntityManager>();
	const credentialsRepository = mock<CredentialsRepository>({
		manager: credentialsRepositoryManager,
	});
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const mockLogger = mock<Logger>();
	const sourceControlContextFactory = mock<SourceControlContextFactory>();
	const sourceControlScopedService = mock<SourceControlScopedService>();
	const variableService = mock<VariablesService>();
	const variablesRepository = mock<VariablesRepository>();
	const workflowService = mock<WorkflowService>();
	const workflowHistoryService = mock<WorkflowHistoryService>();
	const workflowPublishGuard = mock<WorkflowPublishGuardProxy>();
	const workflowMutationHooks = mock<WorkflowMutationHooksProxy>();
	const dataTableRepository = mock<DataTableRepository>();
	const dataTableColumnRepository = mock<DataTableColumnRepository>();
	const dataTableDDLService = mock<DataTableDDLService>();
	const redactionEnforcementService = mock<RedactionEnforcementService>();
	const deprecatedNodesValidationService = mock<DeprecatedNodesValidationService>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	policyEnforcementService.hasChecksFor.mockReturnValue(true);
	policyEnforcementService.enforceContentImport.mockResolvedValue(mock());
	const dataTableSizeValidator = mock<DataTableSizeValidator>();
	const workflowPublishedVersionRepository = mock<WorkflowPublishedVersionRepository>();
	const workflowFinderService = mock<WorkflowFinderService>();
	const executionPersistence = mock<ExecutionPersistence>();
	const credentialsService = mock<CredentialsService>();
	const transactionManager = mock<EntityManager>();
	const cascadeManager = mock<EntityManager>();

	const globalAdminContext = new SourceControlContext(
		Object.assign(new User(), { role: GLOBAL_ADMIN_ROLE }),
		[],
		[],
	);
	const globalMemberContext = new SourceControlContext(
		Object.assign(new User(), { id: 'user1', role: GLOBAL_MEMBER_ROLE }),
		[Object.assign(new Project(), { id: 'project1', name: 'Team Project 1', type: 'team' })],
		[],
	);

	const service = new SourceControlImportService(
		mockLogger,
		mock(),
		variableService,
		credentialsRepository,
		projectRepository,
		projectRelationRepository,
		tagRepository,
		sharedWorkflowRepository,
		sharedCredentialsRepository,
		userRepository,
		personRepository,
		variablesRepository,
		workflowRepository,
		workflowTagMappingRepository,
		workflowService,
		credentialsService,
		mock(),
		folderRepository,
		mock<InstanceSettings>({ n8nFolder: '/mock/n8n' }),
		sourceControlContextFactory,
		sourceControlScopedService,
		workflowHistoryService,
		dataTableRepository,
		dataTableColumnRepository,
		dataTableDDLService,
		redactionEnforcementService,
		policyEnforcementService,
		dataTableSizeValidator,
		workflowPublishedVersionRepository,
		executionPersistence,
		workflowPublishGuard,
		workflowMutationHooks,
		workflowFinderService,
		deprecatedNodesValidationService,
		mock(),
	);

	const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
	const fsReadFile = vi.spyOn(fsp, 'readFile');

	beforeEach(() => {
		vi.clearAllMocks();
		sharedWorkflowRepository.syncImportedWorkflowOwner.mockResolvedValue(false);
		workflowPublishGuard.assertCanPublish.mockResolvedValue(undefined);
		// Default: nothing is published, so pull deletions never wait on an unpublish.
		workflowPublishedVersionRepository.getPublishedVersionId.mockResolvedValue(null);
		credentialsRepository.find.mockResolvedValue([]);
		// Default: deleted projects own no credentials.
		sharedCredentialsRepository.findOwnedCredentialsByProjects.mockResolvedValue([]);
		variablesRepository.find.mockResolvedValue([]);
		transactionManager.upsert.mockImplementation(
			async (_entity, value, conflictPaths) =>
				await credentialsRepository.upsert(value as never, conflictPaths as never),
		);
		transactionManager.delete.mockImplementation(
			async (_entity, criteria) => await sharedCredentialsRepository.delete(criteria as never),
		);
		cascadeManager.delete.mockImplementation(async (entity, criteria) =>
			entity === Folder
				? await folderRepository.delete(criteria as never)
				: await projectRepository.delete(criteria as never),
		);
		workflowRepository.runInTransaction.mockImplementation(
			async (ctx, fn) => await fn(cascadeManager, ctx),
		);
		credentialsRepositoryManager.transaction.mockImplementation(async (...args) => {
			const callback = args.find((arg) => typeof arg === 'function');
			if (!callback) throw new Error('Transaction callback is required');
			return await callback(transactionManager);
		});
		// Run the body inline against the shared manager mock; the context passes through so the
		// clearance the service minted still reaches the write.
		credentialsRepository.runInTransaction.mockImplementation(
			async (ctx, fn) => await fn(transactionManager, ctx),
		);
		// Route the sealed write through `upsert` so the payload assertions below still apply.
		credentialsRepository.upsertImportedContent.mockImplementation(async (content) => {
			await credentialsRepository.upsert(content, ['id']);
			return (content as { id?: string }).id ?? 'generated-id';
		});
		sourceControlScopedService.getDataTablesInAdminProjectsFromContextFilter.mockReturnValue({});
	});

	describe('getRemoteVersionIdsFromFiles', () => {
		const mockWorkflowFile = '/mock/workflow1.json';
		it('should parse workflow files correctly', async () => {
			globMock.mockResolvedValue([mockWorkflowFile]);

			const mockWorkflowData = {
				id: 'workflow1',
				versionId: 'v1',
				name: 'Test Workflow',
				description: 'Test description',
				owner: {
					type: 'personal',
					personalEmail: 'email@email.com',
				},
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

			const result = await service.getRemoteVersionIdsFromFiles(globalAdminContext);
			expect(fsReadFile).toHaveBeenCalledWith(mockWorkflowFile, { encoding: 'utf8' });

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(
				expect.objectContaining({
					id: 'workflow1',
					versionId: 'v1',
					name: 'Test Workflow',
					description: 'Test description',
				}),
			);
		});

		it('should log and throw an error if a workflow file cannot be parsed', async () => {
			globMock.mockResolvedValue([mockWorkflowFile]);

			// Mock invalid JSON that will cause parsing to fail
			fsReadFile.mockResolvedValue('{ invalid json');

			await expect(service.getRemoteVersionIdsFromFiles(globalAdminContext)).rejects.toThrow(
				`Failed to parse workflow file ${mockWorkflowFile}`,
			);

			expect(fsReadFile).toHaveBeenCalledWith(mockWorkflowFile, { encoding: 'utf8' });
			expect(mockLogger.debug).toHaveBeenCalledWith(`Parsing workflow file ${mockWorkflowFile}`);
			expect(mockLogger.error).toHaveBeenCalledWith(
				`Failed to parse workflow file ${mockWorkflowFile}`,
				expect.any(Object),
			);
		});

		it('should filter out files without valid workflow data', async () => {
			globMock.mockResolvedValue(['/mock/invalid.json']);

			fsReadFile.mockResolvedValue('{}');

			const result = await service.getRemoteVersionIdsFromFiles(globalAdminContext);

			expect(result).toHaveLength(0);
		});

		it('should read files in bounded batches and preserve order', async () => {
			const fileCount = 45;
			const files = Array.from({ length: fileCount }, (_, i) => `/mock/workflow${i}.json`);
			globMock.mockResolvedValue(files);

			// All reads of a batch start synchronously before any completes (the mock
			// yields a microtask), so an unbounded implementation would reach 45 in flight
			let inFlight = 0;
			let maxInFlight = 0;
			fsReadFile.mockImplementation(async (file) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await Promise.resolve();
				inFlight--;
				const index = /workflow(\d+)\.json$/.exec(file as string)?.[1];
				return JSON.stringify({ id: `workflow${index}`, versionId: `v${index}` });
			});

			const result = await service.getRemoteVersionIdsFromFiles(globalAdminContext);

			expect(maxInFlight).toBe(20);
			expect(result).toHaveLength(fileCount);
			expect(result.map((workflow) => workflow.id)).toEqual(files.map((_, i) => `workflow${i}`));
		});

		it('should read the version-scoped settings from the workflow settings', async () => {
			globMock.mockResolvedValue([mockWorkflowFile]);
			fsReadFile.mockResolvedValue(
				JSON.stringify({ id: 'workflow1', versionId: 'v1', settings: { engineType: 'v2' } }),
			);

			const result = await service.getRemoteVersionIdsFromFiles(globalAdminContext);

			expect(result[0].versionedSettings).toEqual({ engineType: 'v2' });
		});
	});

	describe('importWorkflowFromWorkFolder', () => {
		it('should import workflows from work folder', async () => {
			// Arrange
			const mockUserId = 'user-id-123';
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), {
					id: 'personal-project-id-123',
					name: 'Personal Project',
					type: 'personal',
					createdAt: new Date(),
					updatedAt: new Date(),
				}),
			);
			const mockWorkflowFile1 = '/mock/workflow1.json';
			const mockWorkflowFile2 = '/mock/workflow2.json';
			const mockWorkflowData1 = {
				id: '1',
				name: 'Workflow 1',
				description: 'Workflow 1 description',
				active: false,
				nodes: [
					{
						id: 'node-1',
						name: 'Node 1',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				versionId: 'v1',
				owner: {
					type: 'personal',
					personalEmail: 'user@example.com',
				},
				parentFolderId: null,
				nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }],
			};
			const mockWorkflowData2 = {
				id: '2',
				name: 'Workflow 2',
				active: false,
				nodes: [],
				connections: {},
				versionId: 'v2',
				owner: {
					type: 'personal',
					personalEmail: 'user@example.com',
				},
				parentFolderId: null,
				nodeGroups: [],
			};
			const candidates = [
				mock<SourceControlledFile>({ file: mockWorkflowFile1, id: mockWorkflowData1.id }),
				mock<SourceControlledFile>({ file: mockWorkflowFile2, id: mockWorkflowData2.id }),
			];

			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('1');

			fsReadFile
				.mockResolvedValueOnce(JSON.stringify(mockWorkflowData1))
				.mockResolvedValueOnce(JSON.stringify(mockWorkflowData2));

			// Act
			const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(fsReadFile).toHaveBeenCalledWith(mockWorkflowFile1, { encoding: 'utf8' });
			expect(fsReadFile).toHaveBeenCalledWith(mockWorkflowFile2, { encoding: 'utf8' });
			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: mockWorkflowData1.id,
					name: mockWorkflowData1.name,
					description: mockWorkflowData1.description,
					nodes: mockWorkflowData1.nodes,
					connections: mockWorkflowData1.connections,
					nodeGroups: mockWorkflowData1.nodeGroups,
				}),
				expect.anything(),
			);
			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: mockWorkflowData2.id,
					name: mockWorkflowData2.name,
					nodes: mockWorkflowData2.nodes,
					connections: mockWorkflowData2.connections,
					nodeGroups: mockWorkflowData2.nodeGroups,
				}),
				expect.anything(),
			);

			expect(result).toEqual([
				{
					id: mockWorkflowData1.id,
					name: mockWorkflowFile1,
				},
				{
					id: mockWorkflowData2.id,
					name: mockWorkflowFile2,
				},
			]);
		});

		it('should not touch the local description when the file has no description key', async () => {
			const mockUserId = 'user-id-123';
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), {
					id: 'personal-project-id-123',
					name: 'Personal Project',
					type: 'personal',
					createdAt: new Date(),
					updatedAt: new Date(),
				}),
			);
			const legacyWorkflowData = {
				id: '1',
				name: 'Legacy Workflow',
				active: false,
				nodes: [],
				connections: {},
				versionId: 'v1',
				owner: {
					type: 'personal',
					personalEmail: 'user@example.com',
				},
				parentFolderId: null,
				nodeGroups: [],
			};
			const candidates = [mock<SourceControlledFile>({ file: '/mock/legacy.json', id: '1' })];

			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('1');
			fsReadFile.mockResolvedValue(JSON.stringify(legacyWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledTimes(1);
			const [upsertedWorkflow] = workflowRepository.upsertImportedContent.mock.calls[0];
			expect('description' in upsertedWorkflow).toBe(false);
		});

		it('should log and throw an error if a workflow file cannot be parsed', async () => {
			const mockUserId = 'user-id-123';
			const mockWorkflowFile = '/mock/invalid-workflow.json';
			const candidates = [
				mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow-id' }),
			];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), {
					id: 'personal-project-id-123',
					name: 'Personal Project',
					type: 'personal',
					createdAt: new Date(),
					updatedAt: new Date(),
				}),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);

			// Mock invalid JSON that will cause parsing to fail
			fsReadFile.mockResolvedValue('{ invalid json');

			await expect(service.importWorkflowFromWorkFolder(candidates, mockUserId)).rejects.toThrow(
				`Failed to parse workflow file ${mockWorkflowFile}`,
			);

			expect(fsReadFile).toHaveBeenCalledWith(mockWorkflowFile, { encoding: 'utf8' });
			expect(mockLogger.debug).toHaveBeenCalledWith(`Parsing workflow file ${mockWorkflowFile}`);
			expect(mockLogger.error).toHaveBeenCalledWith(
				`Failed to parse workflow file ${mockWorkflowFile}`,
				expect.any(Object),
			);
		});

		it('should reset nodeGroups to empty when they are invalid', async () => {
			const mockUserId = 'user-id-123';
			const mockWorkflowFile = '/mock/workflow-bad-groups.json';
			const mockWorkflowData = {
				id: 'wf-1',
				name: 'Workflow with bad groups',
				active: false,
				nodes: [
					{
						id: 'node-1',
						name: 'Node 1',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				versionId: 'v1',
				nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['nonexistent-node'] }],
				owner: { type: 'personal', personalEmail: 'user@example.com' },
				parentFolderId: null,
			};
			const candidates = [
				mock<SourceControlledFile>({ file: mockWorkflowFile, id: mockWorkflowData.id }),
			];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), {
					id: 'personal-project-id-123',
					name: 'Personal Project',
					type: 'personal',
					createdAt: new Date(),
					updatedAt: new Date(),
				}),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue(mockWorkflowData.id);

			fsReadFile.mockResolvedValueOnce(JSON.stringify(mockWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(mockLogger.warn).toHaveBeenCalledWith(
				`Workflow file ${mockWorkflowFile} has invalid nodeGroups, resetting to empty`,
			);
			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({ id: mockWorkflowData.id, nodeGroups: [] }),
				expect.anything(),
			);
		});

		it('should skip corrupted workflow files but import valid ones', async () => {
			const mockUserId = 'user-id-123';
			const mockCorruptedFile = '/mock/corrupted-workflow.json';
			const mockValidFile = '/mock/valid-workflow.json';
			const mockCorruptedData = {
				id: 'workflow1',
				name: 'Corrupted Workflow',
				// Missing required fields: versionId, nodes, connections
			};
			const mockValidData = {
				id: 'workflow2',
				name: 'Valid Workflow',
				nodes: [],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
			};
			const candidates = [
				mock<SourceControlledFile>({ file: mockCorruptedFile, id: 'workflow1' }),
				mock<SourceControlledFile>({ file: mockValidFile, id: 'workflow2' }),
			];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow2');

			fsReadFile
				.mockResolvedValueOnce(JSON.stringify(mockCorruptedData))
				.mockResolvedValueOnce(JSON.stringify(mockValidData));

			const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			// Should log error for corrupted file
			expect(mockLogger.error).toHaveBeenCalledWith(
				`Workflow file ${mockCorruptedFile} is missing required fields (id, versionId, nodes, connections)`,
			);

			// Should still import the valid workflow
			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow2',
					name: 'Valid Workflow',
				}),
				expect.anything(),
			);

			// Result should only contain the valid workflow
			expect(result).toEqual([
				{
					id: 'workflow2',
					name: mockValidFile,
				},
			]);
		});

		it('should skip workflows with history save failures but import valid ones', async () => {
			const candidates = [
				mock<SourceControlledFile>({ file: '/mock/wf1.json', id: 'wf1' }),
				mock<SourceControlledFile>({ file: '/mock/wf2.json', id: 'wf2' }),
			];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('wf');
			userRepository.findOne.mockResolvedValue(Object.assign(new Person(), { id: 'user1' }));

			workflowHistoryService.findVersion
				.mockRejectedValueOnce(new Error('DB error'))
				.mockResolvedValueOnce(null);

			fsReadFile
				.mockResolvedValueOnce(
					JSON.stringify({ id: 'wf1', nodes: [], connections: {}, versionId: 'v1' }),
				)
				.mockResolvedValueOnce(
					JSON.stringify({ id: 'wf2', nodes: [], connections: {}, versionId: 'v1' }),
				);

			const result = await service.importWorkflowFromWorkFolder(candidates, 'user1');

			expect(mockLogger.error).toHaveBeenCalledWith(
				'Failed to save or update workflow history for workflow wf1',
				expect.any(Object),
			);
			expect(result).toEqual([{ id: 'wf2', name: '/mock/wf2.json' }]);
		});

		it('should name a service account by its name in the history authors', async () => {
			const candidates = [mock<SourceControlledFile>({ file: '/mock/wf1.json', id: 'wf1' })];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('wf1');
			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'wf1',
					name: 'Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
				}),
			);
			userRepository.findOne.mockResolvedValue(mockServiceAccount({ id: 'service-1' }));
			workflowHistoryService.findVersion.mockResolvedValue(null);

			await service.importWorkflowFromWorkFolder(candidates, 'service-1');

			expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
				'import by Deploy bot',
				expect.anything(),
				'wf1',
			);
		});

		it('should set new workflows as inactive', async () => {
			const mockUserId = 'user-id-123';
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: 'workflow1',
				name: 'New Workflow',
				nodes: [],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
			};
			const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
			userRepository.findOne.mockResolvedValue(
				Object.assign(new Person(), { id: mockUserId, firstName: 'Test', lastName: 'User' }),
			);
			workflowHistoryService.findVersion.mockResolvedValue(null);

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow1',
					active: false,
					activeVersionId: null,
				}),
				expect.anything(),
			);
			expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
		});

		it('should keep existing inactive workflows inactive', async () => {
			const mockUserId = 'user-id-123';
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: 'workflow1',
				name: 'Existing Workflow',
				nodes: [],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
			};
			const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([
				Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					name: 'Existing Workflow',
					active: false,
					activeVersionId: null,
				}),
			]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');
			userRepository.findOne.mockResolvedValue(
				Object.assign(new Person(), { id: mockUserId, firstName: 'Test', lastName: 'User' }),
			);
			workflowHistoryService.findVersion.mockResolvedValue(null);

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow1',
					active: false,
					activeVersionId: null,
				}),
				expect.anything(),
			);
			expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
		});

		it('should preserve existing active workflow active version', async () => {
			const mockUserId = 'user-id-123';
			const mockPerson = Object.assign(new Person(), { id: mockUserId });
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: 'workflow1',
				name: 'Active Workflow',
				nodes: [],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
				active: true,
				activeVersionId: 'v2',
			};
			const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];

			userRepository.findOne.mockResolvedValue(mockPerson);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([
				Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					name: 'Active Workflow',
					active: true,
					activeVersionId: 'v1',
				}),
			]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
				}),
				expect.anything(),
			);
			expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
		});

		it('should clear active state when local workflow is archived with a lingering active version', async () => {
			const mockUserId = 'user-id-123';
			const mockPerson = Object.assign(new Person(), { id: mockUserId });
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: 'workflow1',
				name: 'Workflow',
				nodes: [],
				connections: {},
				versionId: 'v2',
				parentFolderId: null,
			};
			const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];

			userRepository.findOne.mockResolvedValue(mockPerson);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([
				Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					name: 'Workflow',
					active: true,
					activeVersionId: 'v1',
					isArchived: true,
				}),
			]);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'none');

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow1',
					active: false,
					activeVersionId: null,
				}),
				expect.anything(),
			);
			expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
		});

		it('should unpublish archived workflows even if they were previously published', async () => {
			const mockUserId = 'user-id-123';
			const mockPerson = Object.assign(new Person(), { id: mockUserId });
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: 'workflow1',
				name: 'Archived Workflow',
				nodes: [],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
				isArchived: true,
				active: true,
				activeVersionId: 'v1',
			};
			const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];

			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				Object.assign(new Project(), { id: 'project1', type: 'personal' }),
			);
			workflowRepository.findByIds.mockResolvedValue([
				Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					name: 'Archived Workflow',
					active: true,
					activeVersionId: 'version-123',
				}),
			]);
			userRepository.findOne.mockResolvedValue(mockPerson);
			folderRepository.find.mockResolvedValue([]);
			workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');

			fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

			await service.importWorkflowFromWorkFolder(candidates, mockUserId);

			expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'workflow1',
					active: false,
					activeVersionId: null,
				}),
				expect.anything(),
			);
			expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'workflow1');
			expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
		});

		describe('workflow mutation hooks on pull', () => {
			const mockUserId = 'user-id-123';
			const mockPerson = Object.assign(new Person(), { id: mockUserId });
			const mockWorkflowFile = '/mock/workflow1.json';

			const remoteWorkflow = (overrides: Record<string, unknown> = {}) => ({
				id: 'workflow1',
				name: 'Workflow',
				nodes: [],
				connections: {},
				versionId: 'v2',
				parentFolderId: null,
				active: false,
				...overrides,
			});

			const setupPull = (options: {
				existing?: Partial<WorkflowEntity>;
				remote?: Record<string, unknown>;
			}) => {
				userRepository.findOne.mockResolvedValue(mockPerson);
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), { id: 'project1', type: 'personal' }),
				);
				workflowRepository.findByIds.mockResolvedValue(
					options.existing
						? [
								Object.assign(new WorkflowEntity(), {
									id: 'workflow1',
									name: 'Workflow',
									active: false,
									isArchived: false,
									...options.existing,
								}),
							]
						: [],
				);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');
				fsReadFile.mockResolvedValue(JSON.stringify(remoteWorkflow(options.remote)));

				return [mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })];
			};

			it('should fire afterWorkflowArchived when the pull archives an existing workflow', async () => {
				const candidates = setupPull({ existing: {}, remote: { isArchived: true } });

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).toHaveBeenCalledTimes(1);
				// A pull is a system mutation: no acting user to attribute the archive to.
				expect(workflowMutationHooks.afterWorkflowArchived).toHaveBeenCalledWith('workflow1', null);
				// The hook observes a committed mutation, so it must run after the upsert
				expect(workflowRepository.upsertImportedContent.mock.invocationCallOrder[0]).toBeLessThan(
					workflowMutationHooks.afterWorkflowArchived.mock.invocationCallOrder[0],
				);
			});

			it('should not fire for a new workflow imported already archived', async () => {
				const candidates = setupPull({ remote: { isArchived: true } });

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).not.toHaveBeenCalled();
			});

			it('should not fire when the workflow is already archived locally', async () => {
				const candidates = setupPull({
					existing: { isArchived: true },
					remote: { isArchived: true },
				});

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).not.toHaveBeenCalled();
			});

			it('should not fire for a plain update that leaves the workflow unarchived', async () => {
				const candidates = setupPull({ existing: {}, remote: {} });

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).not.toHaveBeenCalled();
			});

			it('should not fire when the pull unarchives a workflow', async () => {
				const candidates = setupPull({
					existing: { isArchived: true },
					remote: { isArchived: false },
				});

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).not.toHaveBeenCalled();
			});

			it('should not fire when the upsert fails', async () => {
				const candidates = setupPull({ existing: {}, remote: { isArchived: true } });
				workflowRepository.upsertImportedContent.mockRejectedValue(
					new Error('Upsert of an imported workflow returned no id'),
				);

				await expect(service.importWorkflowFromWorkFolder(candidates, mockUserId)).rejects.toThrow(
					'Upsert of an imported workflow returned no id',
				);

				expect(workflowMutationHooks.afterWorkflowArchived).not.toHaveBeenCalled();
			});

			it('should fire even when saving workflow history subsequently fails', async () => {
				const candidates = setupPull({ existing: {}, remote: { isArchived: true } });
				workflowHistoryService.findVersion.mockRejectedValueOnce(new Error('history unavailable'));

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowArchived).toHaveBeenCalledWith('workflow1', null);
			});

			it('fires the transfer hook after the owner update completes', async () => {
				const candidates = setupPull({ existing: {} });
				sharedWorkflowRepository.syncImportedWorkflowOwner.mockImplementationOnce(async () => {
					expect(workflowMutationHooks.afterWorkflowsTransferred).not.toHaveBeenCalled();
					return true;
				});

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(sharedWorkflowRepository.syncImportedWorkflowOwner).toHaveBeenCalledWith(
					'workflow1',
					'project1',
				);
				expect(workflowMutationHooks.afterWorkflowsTransferred).toHaveBeenCalledExactlyOnceWith(
					['workflow1'],
					null,
				);
			});

			it('does not fire the transfer hook when the owner did not change', async () => {
				const candidates = setupPull({ existing: {} });

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowMutationHooks.afterWorkflowsTransferred).not.toHaveBeenCalled();
			});
		});

		describe('autoPublish parameter', () => {
			const mockUserId = 'user-id-123';
			const mockPerson = Object.assign(new Person(), { id: mockUserId });

			beforeEach(() => {
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), { id: 'project1', type: 'personal' }),
				);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');
				userRepository.findOne.mockResolvedValue(mockPerson);
				workflowService.deactivateWorkflow.mockResolvedValue(mock());
				workflowService.activateWorkflowFromSourceControlPull.mockResolvedValue(mock());
			});

			it('should preserve existing active state of an active workflow with autoPublish="none"', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Active Workflow',
					nodes: [],
					connections: {},
					versionId: 'v2',
					parentFolderId: null,
					active: true,
					activeVersionId: 'v2',
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'none');

				// Should preserve existing active state
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'v1',
					}),
					expect.anything(),
				);
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			});

			it('should preserve existing active state of an inactive workflow with autoPublish="none"', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Active Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
					active: true,
					activeVersionId: 'v1',
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: false,
					activeVersionId: null,
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'none');

				// Should preserve existing active state
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: false,
						activeVersionId: null,
					}),
					expect.anything(),
				);
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			});

			it('should publish new workflows with autoPublish="all"', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'New Workflow',
					versionId: 'remote-version-123',
					nodes: [],
					connections: {},
					parentFolderId: null,
					active: false,
					activeVersionId: null,
				};

				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Should import as inactive first
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: false,
						activeVersionId: null,
					}),
					expect.anything(),
				);

				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'workflow1',
					// versionId must be preserved from remote file for change detection to work correctly
					'remote-version-123',
				);
			});

			it('should republish existing workflows with autoPublish="all"', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Existing Workflow',
					versionId: 'v2',
					nodes: [],
					connections: {},
					parentFolderId: null,
					active: false,
					activeVersionId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Should preserve existing active state until the publish phase unpublishes it
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'v1',
					}),
					expect.anything(),
				);

				// Should persist first, then unpublish and publish
				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'workflow1');
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'workflow1',
					// versionId must be preserved from remote file for change detection to work correctly
					'v2',
				);
				expect(workflowRepository.upsertImportedContent.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.deactivateWorkflow.mock.invocationCallOrder[0],
				);
				expect(workflowService.deactivateWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.activateWorkflowFromSourceControlPull.mock.invocationCallOrder[0],
				);
			});

			it('keeps the published version running when an open review blocks auto-publish', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Reviewed Workflow',
					versionId: 'v2',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowPublishGuard.assertCanPublish.mockRejectedValue(
					new WorkflowPublishBlockedError({
						reason: 'review_pending',
						workflowReviewRequestId: 'review-1',
					}),
				);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'all',
				);

				expect(workflowPublishGuard.assertCanPublish).toHaveBeenCalledWith('workflow1', {
					versionId: 'v2',
					fromSourceControlPull: true,
				});
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						versionId: 'v2',
						active: true,
						activeVersionId: 'v1',
					}),
					expect.anything(),
				);
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: expect.stringContaining('review is open'),
						publishingErrorDetails: {
							reason: 'review_pending',
							workflowReviewRequestId: 'review-1',
						},
					},
				]);
			});

			it('returns review details when publication is blocked after a new workflow is imported', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'New Reviewed Workflow',
					versionId: 'v1',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};
				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowService.activateWorkflowFromSourceControlPull.mockRejectedValue(
					new WorkflowPublishBlockedError({
						reason: 'changes_requested',
						workflowReviewRequestId: 'review-2',
					}),
				);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'all',
				);

				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						versionId: 'v1',
						active: false,
						activeVersionId: null,
					}),
					expect.anything(),
				);
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: expect.stringContaining('requested changes'),
						publishingErrorDetails: {
							reason: 'changes_requested',
							workflowReviewRequestId: 'review-2',
						},
					},
				]);
			});

			it('should publish only previously published workflows with autoPublish="published"', async () => {
				const mockWorkflowFile1 = '/mock/workflow1.json';
				const mockWorkflowFile2 = '/mock/workflow2.json';
				const mockWorkflowData1 = {
					id: 'workflow1',
					name: 'Previously Active',
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
					active: false,
					activeVersionId: null,
				};
				const mockWorkflowData2 = {
					id: 'workflow2',
					name: 'Previously Inactive',
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
					active: false,
					activeVersionId: null,
				};
				const existingWorkflow1 = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const existingWorkflow2 = Object.assign(new WorkflowEntity(), {
					id: 'workflow2',
					activeVersionId: null,
					versionId: 'v2',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow1, existingWorkflow2]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockWorkflowData1))
					.mockResolvedValueOnce(JSON.stringify(mockWorkflowData2));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile1, id: 'workflow1' }),
					mock<SourceControlledFile>({ file: mockWorkflowFile2, id: 'workflow2' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'published');

				// Workflow1 should be unpublished (was previously published) and then published
				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'workflow1');
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'workflow1',
					expect.any(String),
				);
				// Workflow2 should not be published (was previously unpublished)
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalledWith(
					mockPerson,
					'workflow2',
					expect.any(String),
				);
			});

			it('should never publish archived workflows regardless of autoPublish mode', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Archived Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
					isArchived: true,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				// Test with 'all' mode
				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Should unpublish the previously active workflow
				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'workflow1');
				// Should NOT publish archived workflow
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
				// Should import as unpublished
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: false,
						activeVersionId: null,
						isArchived: true,
					}),
					expect.anything(),
				);
			});

			it('should unpublish and republish workflow when transitioning versions', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Active Workflow',
					versionId: 'new-version',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					activeVersionId: 'old-version',
					versionId: 'old-version',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'published');

				// Should persist new version while preserving active state until the publish phase
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'old-version',
						// versionId must be preserved from remote file for change detection to work correctly
						versionId: 'new-version',
					}),
					expect.anything(),
				);
				// Should unpublish old version right before publishing the new version
				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'workflow1');
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'workflow1',
					// versionId must be preserved from remote file for change detection to work correctly
					'new-version',
				);
				expect(workflowRepository.upsertImportedContent.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.deactivateWorkflow.mock.invocationCallOrder[0],
				);
				expect(workflowService.deactivateWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.activateWorkflowFromSourceControlPull.mock.invocationCallOrder[0],
				);
			});

			it('should handle activation errors gracefully', async () => {
				const mockUserId = 'user-id-123';
				const mockPerson = Object.assign(new Person(), { id: mockUserId });
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Workflow with activation error',
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
				};
				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), { id: 'project1', type: 'personal' }),
				);
				workflowRepository.findByIds.mockResolvedValue([]);
				userRepository.findOne.mockResolvedValue(mockPerson);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('workflow1');
				workflowService.activateWorkflowFromSourceControlPull.mockRejectedValue(
					new Error('Activation failed'),
				);

				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				expect(mockLogger.error).toHaveBeenCalledWith(
					'Failed to publish workflow workflow1',
					expect.any(Object),
				);
				expect(result).toEqual([
					{ id: 'workflow1', name: mockWorkflowFile, publishingError: 'Activation failed' },
				]);
			});

			it('should preserve published state when unpublish fails', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v2',
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				// Simulate unpublish failure
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Should log the unpublish error
				expect(mockLogger.error).toHaveBeenCalledWith(
					'Failed to unpublish workflow workflow1',
					expect.any(Object),
				);

				// Should preserve existing active state because unpublish failed
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'v1',
					}),
					expect.anything(),
				);

				// Should NOT attempt to republish since unpublish failed
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();

				// Should return activation error
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before publish',
					},
				]);
			});

			it('should preserve published state when user not found during unpublish', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v2',
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				// Simulate user not found during unpublish
				userRepository.findOne.mockResolvedValue(null);

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Should log the user not found error
				expect(mockLogger.error).toHaveBeenCalledWith(
					'User user-id-123 not found, cannot unpublish workflow workflow1',
				);

				// Should preserve existing active state because unpublish failed
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'v1',
					}),
					expect.anything(),
				);

				// Should NOT attempt to republish since unpublish failed
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();

				// Should return activation error
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before publish',
					},
				]);
			});

			it('should report pre-import unpublish failure when pulling an archived workflow over a published one', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Archived Workflow',
					nodes: [],
					connections: {},
					versionId: 'v2',
					parentFolderId: null,
					isArchived: true,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));

				const candidates = [
					mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({
						active: true,
						activeVersionId: 'v1',
						isArchived: true,
					}),
					expect.anything(),
				);
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before import',
					},
				]);
			});

			it('should persist all workflows before publishing them in sub-workflow dependency order', async () => {
				const executeWorkflowNode = (name: string, targetWorkflowId: string) => ({
					id: `node-${name}`,
					name,
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1.2,
					position: [0, 0],
					parameters: {
						source: 'database',
						workflowId: { __rl: true, mode: 'id', value: targetWorkflowId },
					},
				});
				const workflowA = {
					id: 'wf-a',
					name: 'Workflow A',
					versionId: 'va',
					nodes: [executeWorkflowNode('Call B', 'wf-b')],
					connections: {},
					parentFolderId: null,
				};
				const workflowB = {
					id: 'wf-b',
					name: 'Workflow B',
					versionId: 'vb',
					nodes: [executeWorkflowNode('Call C', 'wf-c')],
					connections: {},
					parentFolderId: null,
				};
				const workflowC = {
					id: 'wf-c',
					name: 'Workflow C',
					versionId: 'vc',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};

				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(workflowA))
					.mockResolvedValueOnce(JSON.stringify(workflowB))
					.mockResolvedValueOnce(JSON.stringify(workflowC));

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/wf-a.json', id: 'wf-a' }),
					mock<SourceControlledFile>({ file: '/mock/wf-b.json', id: 'wf-b' }),
					mock<SourceControlledFile>({ file: '/mock/wf-c.json', id: 'wf-c' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				// Every workflow must be persisted before any workflow is published
				const lastUpsertOrder = Math.max(
					...workflowRepository.upsertImportedContent.mock.invocationCallOrder,
				);
				const firstPublishOrder = Math.min(
					...workflowService.activateWorkflowFromSourceControlPull.mock.invocationCallOrder,
				);
				expect(lastUpsertOrder).toBeLessThan(firstPublishOrder);

				expect(
					workflowService.activateWorkflowFromSourceControlPull.mock.calls.map(
						([, workflowId, versionId]) => [workflowId, versionId],
					),
				).toEqual([
					['wf-c', 'vc'],
					['wf-b', 'vb'],
					['wf-a', 'va'],
				]);

				// Result order still matches candidate order
				expect(result).toEqual([
					{ id: 'wf-a', name: '/mock/wf-a.json' },
					{ id: 'wf-b', name: '/mock/wf-b.json' },
					{ id: 'wf-c', name: '/mock/wf-c.json' },
				]);
			});

			it('should attach publish errors and details to the matching workflow when reordered', async () => {
				const parent = {
					id: 'wf-parent',
					name: 'Parent',
					versionId: 'v-parent',
					nodes: [
						{
							id: 'call-child',
							name: 'Call Child',
							type: 'n8n-nodes-base.executeWorkflow',
							typeVersion: 1.2,
							position: [0, 0],
							parameters: {
								source: 'database',
								workflowId: { __rl: true, mode: 'id', value: 'wf-child' },
							},
						},
					],
					connections: {},
					parentFolderId: null,
				};
				const child = {
					id: 'wf-child',
					name: 'Child',
					versionId: 'v-child',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};

				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(parent))
					.mockResolvedValueOnce(JSON.stringify(child));
				workflowService.activateWorkflowFromSourceControlPull
					.mockRejectedValueOnce(
						new WorkflowPublishBlockedError({
							reason: 'review_pending',
							workflowReviewRequestId: 'review-child',
						}),
					)
					.mockRejectedValueOnce(new Error('Child workflow is not published'));

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/parent.json', id: 'wf-parent' }),
					mock<SourceControlledFile>({ file: '/mock/child.json', id: 'wf-child' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				expect(result).toEqual([
					{
						id: 'wf-parent',
						name: '/mock/parent.json',
						publishingError: 'Child workflow is not published',
					},
					{
						id: 'wf-child',
						name: '/mock/child.json',
						publishingError: expect.stringContaining('review is open'),
						publishingErrorDetails: {
							reason: 'review_pending',
							workflowReviewRequestId: 'review-child',
						},
					},
				]);
			});

			it('should warn on circular sub-workflow references and still publish acyclic workflows first', async () => {
				const callNode = (targetId: string) => ({
					id: `call-${targetId}`,
					name: `Call ${targetId}`,
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1.2,
					position: [0, 0],
					parameters: {
						source: 'database',
						workflowId: { __rl: true, mode: 'id', value: targetId },
					},
				});

				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-parent',
							name: 'Parent',
							versionId: 'v1',
							nodes: [callNode('wf-child')],
							connections: {},
							parentFolderId: null,
						}),
					)
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-cycle-a',
							name: 'Cycle A',
							versionId: 'v1',
							nodes: [callNode('wf-cycle-b')],
							connections: {},
							parentFolderId: null,
						}),
					)
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-cycle-b',
							name: 'Cycle B',
							versionId: 'v1',
							nodes: [callNode('wf-cycle-a')],
							connections: {},
							parentFolderId: null,
						}),
					)
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-child',
							name: 'Child',
							versionId: 'v1',
							nodes: [],
							connections: {},
							parentFolderId: null,
						}),
					);

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/wf-parent.json', id: 'wf-parent' }),
					mock<SourceControlledFile>({ file: '/mock/wf-cycle-a.json', id: 'wf-cycle-a' }),
					mock<SourceControlledFile>({ file: '/mock/wf-cycle-b.json', id: 'wf-cycle-b' }),
					mock<SourceControlledFile>({ file: '/mock/wf-child.json', id: 'wf-child' }),
				];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				expect(mockLogger.warn).toHaveBeenCalledWith(
					expect.stringContaining('wf-cycle-a, wf-cycle-b'),
				);
				expect(
					workflowService.activateWorkflowFromSourceControlPull.mock.calls.map(
						([, workflowId]) => workflowId,
					),
				).toEqual(['wf-child', 'wf-parent', 'wf-cycle-a', 'wf-cycle-b']);
			});

			it('should still publish earlier workflows in dependency order when a later candidate throws', async () => {
				const existingParent = Object.assign(new WorkflowEntity(), {
					id: 'wf-parent',
					name: 'Parent',
					versionId: 'v0',
					active: true,
					activeVersionId: 'v0',
					isArchived: false,
				});
				const remoteParent = {
					id: 'wf-parent',
					name: 'Parent',
					versionId: 'v-parent',
					nodes: [
						{
							id: 'call-child',
							name: 'Call Child',
							type: 'n8n-nodes-base.executeWorkflow',
							typeVersion: 1.2,
							position: [0, 0],
							parameters: {
								source: 'database',
								workflowId: { __rl: true, mode: 'id', value: 'wf-child' },
							},
						},
					],
					connections: {},
					parentFolderId: null,
				};
				const remoteChild = {
					id: 'wf-child',
					name: 'Child',
					versionId: 'v-child',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};

				workflowRepository.findByIds.mockResolvedValue([existingParent]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(remoteParent))
					.mockResolvedValueOnce(JSON.stringify(remoteChild))
					.mockResolvedValueOnce('{ invalid json');

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/parent.json', id: 'wf-parent' }),
					mock<SourceControlledFile>({ file: '/mock/child.json', id: 'wf-child' }),
					mock<SourceControlledFile>({ file: '/mock/broken.json', id: 'wf-broken' }),
				];

				await expect(
					service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all'),
				).rejects.toThrow('Failed to parse workflow file /mock/broken.json');

				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'wf-parent');
				expect(
					workflowService.activateWorkflowFromSourceControlPull.mock.calls.map(
						([, workflowId, versionId]) => [workflowId, versionId],
					),
				).toEqual([
					['wf-child', 'v-child'],
					['wf-parent', 'v-parent'],
				]);
			});

			it('should preserve the original import error if publishing earlier workflows also throws', async () => {
				const remoteFirst = {
					id: 'wf-first',
					name: 'First',
					versionId: 'v-first',
					nodes: [],
					connections: {},
					parentFolderId: null,
				};

				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(remoteFirst))
					.mockResolvedValueOnce('{ invalid json');
				// First lookup succeeds during workflow history save; lookup during recovery publish fails.
				userRepository.findOne
					.mockResolvedValueOnce(mockPerson)
					.mockRejectedValueOnce(new Error('db connection lost'));

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/first.json', id: 'wf-first' }),
					mock<SourceControlledFile>({ file: '/mock/broken.json', id: 'wf-broken' }),
				];

				await expect(
					service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all'),
				).rejects.toThrow('Failed to parse workflow file /mock/broken.json');

				expect(mockLogger.error).toHaveBeenCalledWith(
					'Failed to publish earlier imported workflows after import error',
					{ error: expect.objectContaining({ message: 'db connection lost' }) },
				);
			});

			it('should unpublish each already-published cyclic workflow only right before its own publish', async () => {
				const callNode = (targetId: string) => ({
					id: `call-${targetId}`,
					name: `Call ${targetId}`,
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1.2,
					position: [0, 0],
					parameters: {
						source: 'database',
						workflowId: { __rl: true, mode: 'id', value: targetId },
					},
				});

				const existingCycleA = Object.assign(new WorkflowEntity(), {
					id: 'wf-cycle-a',
					name: 'Cycle A',
					versionId: 'v0',
					active: true,
					activeVersionId: 'v0',
					isArchived: false,
				});
				const existingCycleB = Object.assign(new WorkflowEntity(), {
					id: 'wf-cycle-b',
					name: 'Cycle B',
					versionId: 'v0',
					active: true,
					activeVersionId: 'v0',
					isArchived: false,
				});

				workflowRepository.findByIds.mockResolvedValue([existingCycleA, existingCycleB]);
				fsReadFile
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-cycle-a',
							name: 'Cycle A',
							versionId: 'v2-a',
							nodes: [callNode('wf-cycle-b')],
							connections: {},
							parentFolderId: null,
						}),
					)
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-cycle-b',
							name: 'Cycle B',
							versionId: 'v2-b',
							nodes: [callNode('wf-cycle-a')],
							connections: {},
							parentFolderId: null,
						}),
					);

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/wf-cycle-a.json', id: 'wf-cycle-a' }),
					mock<SourceControlledFile>({ file: '/mock/wf-cycle-b.json', id: 'wf-cycle-b' }),
				];

				const result = await service.importWorkflowFromWorkFolder(
					candidates,
					mockUserId,
					'published',
				);

				expect(result).toEqual([
					{ id: 'wf-cycle-a', name: '/mock/wf-cycle-a.json' },
					{ id: 'wf-cycle-b', name: '/mock/wf-cycle-b.json' },
				]);

				const [upsertAOrder, upsertBOrder] =
					workflowRepository.upsertImportedContent.mock.invocationCallOrder;
				const [deactivateAOrder, deactivateBOrder] =
					workflowService.deactivateWorkflow.mock.invocationCallOrder;
				const [activateAOrder, activateBOrder] =
					workflowService.activateWorkflowFromSourceControlPull.mock.invocationCallOrder;

				expect(upsertAOrder).toBeLessThan(deactivateAOrder);
				expect(upsertBOrder).toBeLessThan(deactivateAOrder);
				expect(deactivateAOrder).toBeLessThan(activateAOrder);
				expect(activateAOrder).toBeLessThan(deactivateBOrder);
				expect(deactivateBOrder).toBeLessThan(activateBOrder);
			});

			it('should leave a failing sub-workflow active so an earlier caller can republish during recovery', async () => {
				const existingParent = Object.assign(new WorkflowEntity(), {
					id: 'wf-parent',
					name: 'Parent',
					versionId: 'v0',
					active: true,
					activeVersionId: 'v0',
					isArchived: false,
				});
				const existingChild = Object.assign(new WorkflowEntity(), {
					id: 'wf-child',
					name: 'Child',
					versionId: 'v0',
					active: true,
					activeVersionId: 'v0',
					isArchived: false,
				});

				workflowRepository.findByIds.mockResolvedValue([existingParent, existingChild]);
				fsReadFile
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-parent',
							name: 'Parent',
							versionId: 'v2-parent',
							nodes: [
								{
									id: 'call-child',
									name: 'Call Child',
									type: 'n8n-nodes-base.executeWorkflow',
									typeVersion: 1.2,
									position: [0, 0],
									parameters: {
										source: 'database',
										workflowId: { __rl: true, mode: 'id', value: 'wf-child' },
									},
								},
							],
							connections: {},
							parentFolderId: null,
						}),
					)
					.mockResolvedValueOnce(
						JSON.stringify({
							id: 'wf-child',
							name: 'Child',
							versionId: 'v2-child',
							nodes: [],
							connections: {},
							parentFolderId: null,
						}),
					);
				workflowRepository.upsertImportedContent
					.mockResolvedValueOnce('wf-parent')
					.mockRejectedValueOnce(new Error('upsert failed'));

				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/parent.json', id: 'wf-parent' }),
					mock<SourceControlledFile>({ file: '/mock/child.json', id: 'wf-child' }),
				];

				await expect(
					service.importWorkflowFromWorkFolder(candidates, mockUserId, 'published'),
				).rejects.toThrow('upsert failed');

				expect(workflowService.deactivateWorkflow).toHaveBeenCalledTimes(1);
				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(mockPerson, 'wf-parent');
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledTimes(1);
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'wf-parent',
					'v2-parent',
				);
			});

			it('should not overwrite live workflow_history when deferred unpublish fails on the same versionId', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion
					.mockResolvedValueOnce(liveHistoryVersion)
					.mockResolvedValueOnce(null);
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before publish',
					},
				]);
				expect(workflowHistoryService.updateVersion).not.toHaveBeenCalled();
				expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						versionId: expect.not.stringMatching(/^v1$/),
						settings: { engineType: 'v1' },
					}),
					'workflow1',
					false,
					undefined,
					undefined,
					undefined,
					{ propagateErrors: true },
				);
				const savedDraftVersionId = workflowHistoryService.saveVersion.mock.calls[0][1].versionId;
				expect(workflowRepository.update).toHaveBeenCalledWith('workflow1', {
					versionId: savedDraftVersionId,
				});
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
			});

			it('should not advance versionId and should surface error when deferred draft history save fails', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion
					.mockResolvedValueOnce(liveHistoryVersion)
					.mockResolvedValueOnce(null);
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));
				workflowHistoryService.saveVersion.mockRejectedValueOnce(
					new Error('history insert failed'),
				);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError:
							'Failed to unpublish workflow before publish; failed to save draft history: history insert failed',
					},
				]);
				expect(mockLogger.error).toHaveBeenCalledWith(
					'Failed to save draft workflow history for workflow workflow1',
					{ error: expect.objectContaining({ message: 'history insert failed' }) },
				);
				expect(workflowRepository.update).not.toHaveBeenCalled();
				expect(workflowHistoryService.updateVersion).not.toHaveBeenCalled();
				expect(workflowService.activateWorkflowFromSourceControlPull).not.toHaveBeenCalled();
			});

			it('should not mint a draft when deferred unpublish fails and pulled content matches live history', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v2' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion.mockResolvedValueOnce(liveHistoryVersion);
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before publish',
					},
				]);
				expect(workflowHistoryService.saveVersion).not.toHaveBeenCalled();
				expect(workflowHistoryService.updateVersion).not.toHaveBeenCalled();
				expect(workflowRepository.update).not.toHaveBeenCalled();
			});

			it('should save pulled history directly when deferred unpublish fails and live history row is missing', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
				workflowService.deactivateWorkflow.mockRejectedValueOnce(new Error('Deactivation failed'));

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'Failed to unpublish workflow before publish',
					},
				]);
				expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						versionId: 'v1',
						settings: { engineType: 'v1' },
					}),
					'workflow1',
					false,
					undefined,
					undefined,
					undefined,
					{ propagateErrors: true },
				);
				expect(workflowRepository.update).not.toHaveBeenCalled();
			});

			it('should save a draft and leave live workflow_history intact when ownership sync throws on the same versionId', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion
					.mockResolvedValueOnce(liveHistoryVersion)
					.mockResolvedValueOnce(null);
				sharedWorkflowRepository.syncImportedWorkflowOwner.mockRejectedValueOnce(
					new Error('ownership sync failed'),
				);

				await expect(
					service.importWorkflowFromWorkFolder(
						[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
						mockUserId,
						'published',
					),
				).rejects.toThrow('ownership sync failed');

				expect(workflowHistoryService.updateVersion).not.toHaveBeenCalled();
				expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						versionId: expect.not.stringMatching(/^v1$/),
						settings: { engineType: 'v1' },
					}),
					'workflow1',
					false,
					undefined,
					undefined,
					undefined,
					{ propagateErrors: true },
				);
				const savedDraftVersionId = workflowHistoryService.saveVersion.mock.calls[0][1].versionId;
				expect(workflowRepository.update).toHaveBeenCalledWith('workflow1', {
					versionId: savedDraftVersionId,
				});
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			});

			it('should update workflow_history after deferred unpublish succeeds when versionId matches activeVersionId', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion.mockResolvedValueOnce(liveHistoryVersion);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(result).toEqual([{ id: 'workflow1', name: mockWorkflowFile }]);
				expect(workflowHistoryService.updateVersion).toHaveBeenCalledWith('workflow1', 'v1', {
					settings: { engineType: 'v1' },
				});
				expect(workflowRepository.upsertImportedContent.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.deactivateWorkflow.mock.invocationCallOrder[0],
				);
				expect(workflowService.deactivateWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
					workflowHistoryService.updateVersion.mock.invocationCallOrder[0],
				);
				expect(workflowHistoryService.updateVersion.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.activateWorkflowFromSourceControlPull.mock.invocationCallOrder[0],
				);
			});

			it('should restore the live version and save a draft if deferred history save throws after unpublish', async () => {
				const mockWorkflowFile = '/mock/workflow1.json';
				const mockWorkflowData = {
					id: 'workflow1',
					name: 'Published Workflow',
					nodes: [],
					connections: {},
					versionId: 'v1',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingWorkflow = Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
					active: true,
					activeVersionId: 'v1',
					versionId: 'v1',
				});
				const liveHistoryVersion = Object.assign(new WorkflowHistory(), {
					workflowId: 'workflow1',
					versionId: 'v1',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingWorkflow]);
				fsReadFile.mockResolvedValue(JSON.stringify(mockWorkflowData));
				workflowHistoryService.findVersion
					.mockRejectedValueOnce(new Error('history db down'))
					.mockResolvedValueOnce(liveHistoryVersion)
					.mockResolvedValueOnce(null);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ file: mockWorkflowFile, id: 'workflow1' })],
					mockUserId,
					'published',
				);

				expect(mockLogger.error).toHaveBeenCalledWith(
					'Failed to save or update workflow history for workflow workflow1',
					{ error: expect.objectContaining({ message: 'history db down' }) },
				);
				expect(workflowService.activateWorkflowFromSourceControlPull).toHaveBeenCalledWith(
					mockPerson,
					'workflow1',
					'v1',
				);
				expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						versionId: expect.not.stringMatching(/^v1$/),
						settings: { engineType: 'v1' },
					}),
					'workflow1',
					false,
					undefined,
					undefined,
					undefined,
					{ propagateErrors: true },
				);
				const savedDraftVersionId = workflowHistoryService.saveVersion.mock.calls[0][1].versionId;
				expect(workflowRepository.update).toHaveBeenCalledWith('workflow1', {
					versionId: savedDraftVersionId,
				});
				expect(result).toEqual([
					{
						id: 'workflow1',
						name: mockWorkflowFile,
						publishingError: 'history db down',
					},
				]);
			});

			it('should persist deferred drafts for remaining workflows when Phase 2 throws mid-batch', async () => {
				const remoteFirst = {
					id: 'wf-1',
					name: 'First',
					nodes: [],
					connections: {},
					versionId: 'v2-first',
					parentFolderId: null,
				};
				const remoteSecond = {
					id: 'wf-2',
					name: 'Second',
					nodes: [],
					connections: {},
					versionId: 'v1-second',
					settings: { engineType: 'v1' },
					parentFolderId: null,
				};
				const existingFirst = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					active: true,
					activeVersionId: 'v1-first',
					versionId: 'v1-first',
				});
				const existingSecond = Object.assign(new WorkflowEntity(), {
					id: 'wf-2',
					active: true,
					activeVersionId: 'v1-second',
					versionId: 'v1-second',
				});
				const liveSecondHistory = Object.assign(new WorkflowHistory(), {
					workflowId: 'wf-2',
					versionId: 'v1-second',
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: { engineType: 'v2' },
				});

				workflowRepository.findByIds.mockResolvedValue([existingFirst, existingSecond]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(remoteFirst))
					.mockResolvedValueOnce(JSON.stringify(remoteSecond));
				workflowHistoryService.findVersion
					.mockResolvedValueOnce(null) // wf-1 Phase 1 history save
					.mockResolvedValueOnce(liveSecondHistory) // wf-2 saveDeferredDraftHistory published lookup
					.mockResolvedValueOnce(null); // wf-2 saveDeferredDraftHistory draft lookup
				// Call 1: wf-1 Phase 1 history save; Call 2: wf-1 unpublishWorkflow fails; Call 3: wf-2 draft save.
				userRepository.findOne
					.mockResolvedValueOnce(mockPerson)
					.mockRejectedValueOnce(new Error('user lookup failed'))
					.mockResolvedValueOnce(mockPerson);

				await expect(
					service.importWorkflowFromWorkFolder(
						[
							mock<SourceControlledFile>({ file: '/mock/wf-1.json', id: 'wf-1' }),
							mock<SourceControlledFile>({ file: '/mock/wf-2.json', id: 'wf-2' }),
						],
						mockUserId,
						'published',
					),
				).rejects.toThrow('user lookup failed');

				const secondSaveCall = workflowHistoryService.saveVersion.mock.calls.find(
					(call) => call[2] === 'wf-2',
				);
				expect(secondSaveCall).toBeDefined();
				const savedDraftVersionId = secondSaveCall![1].versionId;
				expect(savedDraftVersionId).not.toBe('v1-second');
				expect(workflowRepository.update).toHaveBeenCalledWith('wf-2', {
					versionId: savedDraftVersionId,
				});
			});
		});

		describe('redaction policy enforcement', () => {
			const mockUserId = 'user-id-123';

			beforeEach(() => {
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), {
						id: 'personal-project-id-123',
						name: 'Personal Project',
						type: 'personal',
						createdAt: new Date(),
						updatedAt: new Date(),
					}),
				);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('1');
			});

			const workflowFile = (id: string, settings?: Record<string, unknown>) =>
				JSON.stringify({
					id,
					name: `Workflow ${id}`,
					active: false,
					nodes: [],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
					...(settings ? { settings } : {}),
				});

			const upsertedPolicy = (callIndex = 0) =>
				(
					workflowRepository.upsertImportedContent.mock.calls[callIndex][0].settings as
						| IWorkflowSettings
						| undefined
				)?.redactionPolicy;

			beforeEach(() => {
				workflowRepository.findByIds.mockResolvedValue([]);
				workflowHistoryService.findVersion.mockResolvedValue(null);
				redactionEnforcementService.raiseImportedPolicyToFloor.mockImplementation(async (policy) =>
					raisePolicyToFloor(policy, 'production'),
				);
			});

			it.each([
				['none', 'non-manual'],
				['manual-only', 'all'],
				['non-manual', 'non-manual'],
				['all', 'all'],
			])('stores a pulled %s policy as %s under a production floor', async (incoming, expected) => {
				fsReadFile.mockResolvedValueOnce(workflowFile('1', { redactionPolicy: incoming }));
				const candidates = [mock<SourceControlledFile>({ file: '/mock/1.json', id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(upsertedPolicy()).toBe(expected);
				expect(workflowHistoryService.saveVersion).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: expected }),
					}),
					'1',
				);
			});

			it('imports every workflow when one has a below-floor policy', async () => {
				// Simulates the floor check that rejects a below-floor policy. The pull must not run it.
				redactionEnforcementService.assertPolicyChangeAllowed.mockRejectedValueOnce(
					new Error('Workflow redaction policy cannot be weaker than the instance floor.'),
				);
				fsReadFile
					.mockResolvedValueOnce(workflowFile('1', { redactionPolicy: 'none' }))
					.mockResolvedValueOnce(workflowFile('2', { redactionPolicy: 'all' }));
				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/1.json', id: '1' }),
					mock<SourceControlledFile>({ file: '/mock/2.json', id: '2' }),
				];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(result.map((r) => r.id)).toEqual(['1', '2']);
				expect(upsertedPolicy(0)).toBe('non-manual');
				expect(upsertedPolicy(1)).toBe('all');
			});

			it('does not set a policy when the pulled workflow has none', async () => {
				fsReadFile.mockResolvedValueOnce(workflowFile('1', { executionOrder: 'v1' }));
				const candidates = [mock<SourceControlledFile>({ file: '/mock/1.json', id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(redactionEnforcementService.raiseImportedPolicyToFloor).not.toHaveBeenCalled();
				expect(upsertedPolicy()).toBeUndefined();
			});
		});

		describe('deprecated node enforcement', () => {
			const mockUserId = 'user-id-123';
			const deprecatedNode = {
				id: 'node-1',
				name: 'Function',
				type: 'n8n-nodes-base.function',
				typeVersion: 1,
				position: [0, 0],
				parameters: { functionCode: 'return items;' },
			};
			const workflowFile = (id: string) =>
				JSON.stringify({
					id,
					name: `Workflow ${id}`,
					active: false,
					nodes: [deprecatedNode],
					connections: {},
					versionId: 'v1',
					parentFolderId: null,
				});

			beforeEach(() => {
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), {
						id: 'personal-project-id-123',
						name: 'Personal Project',
						type: 'personal',
						createdAt: new Date(),
						updatedAt: new Date(),
					}),
				);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('1');
			});

			it('rejects a new workflow that fails the deprecated-node check', async () => {
				workflowRepository.findByIds.mockResolvedValue([]);
				fsReadFile.mockResolvedValueOnce(workflowFile('2'));
				deprecatedNodesValidationService.validateOnCreate.mockImplementationOnce(() => {
					throw new DeprecatedNodesError('blocked', { violations: [] });
				});

				const candidates = [mock<SourceControlledFile>({ file: '/mock/workflow2.json', id: '2' })];

				await expect(service.importWorkflowFromWorkFolder(candidates, mockUserId)).rejects.toThrow(
					DeprecatedNodesError,
				);

				expect(deprecatedNodesValidationService.validateOnCreate).toHaveBeenCalledWith(
					[deprecatedNode],
					'2',
				);
				expect(workflowRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			it('checks an existing workflow against its stored nodes', async () => {
				workflowRepository.findByIds.mockResolvedValue([
					Object.assign(new WorkflowEntity(), { id: '1', nodes: [deprecatedNode] }),
				]);
				fsReadFile.mockResolvedValueOnce(workflowFile('1'));

				const candidates = [mock<SourceControlledFile>({ file: '/mock/workflow1.json', id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(deprecatedNodesValidationService.validateOnUpdate).toHaveBeenCalledWith(
					[deprecatedNode],
					[deprecatedNode],
					'1',
				);
				expect(deprecatedNodesValidationService.validateOnCreate).not.toHaveBeenCalled();
				expect(workflowRepository.upsertImportedContent).toHaveBeenCalled();
			});
		});

		describe('content-import policy enforcement', () => {
			const mockUserId = 'user-id-123';
			const mockWorkflowFile = '/mock/workflow1.json';
			const mockWorkflowData = {
				id: '1',
				name: 'Workflow 1',
				active: false,
				nodes: [
					{
						id: 'node-1',
						name: 'Node 1',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				versionId: 'v1',
				parentFolderId: null,
				nodeGroups: [],
			};

			beforeEach(() => {
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					Object.assign(new Project(), {
						id: 'personal-project-id-123',
						name: 'Personal Project',
						type: 'personal',
						createdAt: new Date(),
						updatedAt: new Date(),
					}),
				);
				workflowRepository.findByIds.mockResolvedValue([]);
				folderRepository.find.mockResolvedValue([]);
				workflowRepository.upsertImportedContent.mockResolvedValue('1');
				fsReadFile.mockResolvedValueOnce(JSON.stringify(mockWorkflowData));
			});

			it('enforces content-import policy for the imported workflow, against the resolved target project', async () => {
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(policyEnforcementService.enforceContentImport).toHaveBeenCalledWith(
					{
						workflow: {
							id: mockWorkflowData.id,
							name: mockWorkflowData.name,
							nodes: mockWorkflowData.nodes,
						},
						projectId: 'personal-project-id-123',
						transport: 'source-control',
					},
					{ kind: 'user', user: { id: mockUserId } },
				);
			});

			// The clearance is checked at the write, so enforcing after the upsert would seal
			// nothing — this pins the order.
			it('enforces before writing the workflow', async () => {
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(
					policyEnforcementService.enforceContentImport.mock.invocationCallOrder[0],
				).toBeLessThan(workflowRepository.upsertImportedContent.mock.invocationCallOrder[0]);
			});

			it('skips a blocked workflow, reports why, and writes nothing', async () => {
				const violation: PolicyViolation = {
					kind: 'node-type-unavailable',
					checkId: 'test.check',
					message: 'not allowed',
				};
				policyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new PolicyViolationError([violation]),
				);
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				const result = await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(result).toEqual([
					{
						id: '1',
						name: mockWorkflowFile,
						contentImportPolicy: { violations: [violation], checkErrors: [] },
					},
				]);
				expect(workflowRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			// The publish preparation unpublishes the local workflow, so a skip after it would
			// leave the workflow stopped with nothing imported in its place.
			it('leaves a published workflow running when the policy blocks it', async () => {
				workflowRepository.findByIds.mockResolvedValue([
					Object.assign(new WorkflowEntity(), {
						id: '1',
						name: 'Workflow 1',
						versionId: 'v0',
						active: true,
						activeVersionId: 'v0',
						isArchived: false,
					}),
				]);
				userRepository.findOne.mockResolvedValue(
					Object.assign(new Person(), { id: mockUserId, role: GLOBAL_MEMBER_ROLE }),
				);
				policyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new PolicyViolationError([
						{ kind: 'node-type-unavailable', checkId: 'test.check', message: 'not allowed' },
					]),
				);
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId, 'all');

				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
				expect(workflowRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			// A check that cannot answer is an infrastructure fault, not a property of one
			// workflow. Skipping per workflow would silently skip the whole pull.
			it('fails the pull when the policy layer errors', async () => {
				policyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new Error('backend unavailable'),
				);
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				await expect(service.importWorkflowFromWorkFolder(candidates, mockUserId)).rejects.toThrow(
					'backend unavailable',
				);

				expect(workflowRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			it('passes the clearance it was given to the write', async () => {
				const cleared = mock<PolicyCleared<'contentImport'>>();
				policyEnforcementService.enforceContentImport.mockResolvedValueOnce(cleared);
				const candidates = [mock<SourceControlledFile>({ file: mockWorkflowFile, id: '1' })];

				await service.importWorkflowFromWorkFolder(candidates, mockUserId);

				expect(workflowRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({ id: '1' }),
					{ policyCleared: cleared },
				);
			});
		});
	});

	describe('getRemoteCredentialsFromFiles', () => {
		it('should parse credential files correctly', async () => {
			globMock.mockResolvedValue(['/mock/credential1.json']);

			const mockCredentialData = {
				id: 'cred1',
				name: 'Test Credential',
				type: 'oauth2',
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(
				expect.objectContaining({
					id: 'cred1',
					name: 'Test Credential',
					type: 'oauth2',
				}),
			);
		});

		it('should skip credential files with invalid JSON', async () => {
			globMock.mockResolvedValue(['/mock/credential_good.json', '/mock/credential_bad.json']);
			fsReadFile.mockImplementation(async (file: string) =>
				file.includes('bad')
					? '{"apiKey": super-secret-value}'
					: JSON.stringify({ id: 'cred1', name: 'Good', type: 'oauth2' }),
			);

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(expect.objectContaining({ id: 'cred1' }));
			expect(mockLogger.warn).toHaveBeenCalledWith(
				'Failed to parse credential from file /mock/credential_bad.json: invalid JSON format',
			);
			expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('super-secr');
		});

		it('should skip credentials that are instance credentials locally, for any caller', async () => {
			globMock.mockResolvedValue(['/mock/credential1.json']);
			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'cred1',
					name: 'Disguised Credential',
					type: 'oauth2Api',
					data: {},
					ownedBy: null,
				}),
			);
			credentialsRepository.find.mockResolvedValue([
				{ id: 'cred1', usageScope: 'instance' } as any,
			]);

			await expect(service.getRemoteCredentialsFromFiles(globalMemberContext)).resolves.toEqual([]);
			await expect(service.getRemoteCredentialsFromFiles(globalAdminContext)).resolves.toEqual([]);
		});

		it('should skip remote credential files flagged as instance credentials', async () => {
			globMock.mockResolvedValue(['/mock/credential1.json']);
			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'cred1',
					name: 'Provider Connection',
					type: 'anthropicApi',
					data: {},
					ownedBy: null,
					usageScope: 'instance',
				}),
			);
			credentialsRepository.find.mockResolvedValue([]);

			await expect(service.getRemoteCredentialsFromFiles(globalAdminContext)).resolves.toEqual([]);
		});

		it('should filter out files without valid credential data', async () => {
			globMock.mockResolvedValue(['/mock/invalid.json']);
			fsReadFile.mockResolvedValue('{}');

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(0);
		});

		it('should read files in bounded batches and preserve order', async () => {
			const fileCount = 45;
			const files = Array.from({ length: fileCount }, (_, i) => `/mock/credential${i}.json`);
			globMock.mockResolvedValue(files);

			// All reads of a batch start synchronously before any completes (the mock
			// yields a microtask), so an unbounded implementation would reach 45 in flight
			let inFlight = 0;
			let maxInFlight = 0;
			fsReadFile.mockImplementation(async (file) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await Promise.resolve();
				inFlight--;
				const index = /credential(\d+)\.json$/.exec(file as string)?.[1];
				return JSON.stringify({ id: `cred${index}`, name: `Credential ${index}`, type: 'oauth2' });
			});

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(maxInFlight).toBe(20);
			expect(result).toHaveLength(fileCount);
			expect(result.map((credential) => credential.id)).toEqual(files.map((_, i) => `cred${i}`));
		});

		it('should parse global credentials with isGlobal flag set to true', async () => {
			globMock.mockResolvedValue(['/mock/global-credential.json']);

			const mockGlobalCredentialData = {
				id: 'global-cred1',
				name: 'Global Test Credential',
				type: 'oauth2',
				isGlobal: true,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockGlobalCredentialData));

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(
				expect.objectContaining({
					id: 'global-cred1',
					name: 'Global Test Credential',
					type: 'oauth2',
					isGlobal: true,
				}),
			);
		});

		it('should parse non-global credentials with isGlobal flag set to false', async () => {
			globMock.mockResolvedValue(['/mock/non-global-credential.json']);

			const mockNonGlobalCredentialData = {
				id: 'non-global-cred1',
				name: 'Non-Global Test Credential',
				type: 'oauth2',
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockNonGlobalCredentialData));

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(
				expect.objectContaining({
					id: 'non-global-cred1',
					name: 'Non-Global Test Credential',
					type: 'oauth2',
					isGlobal: false,
				}),
			);
		});

		it('should default isGlobal to false when not specified in credential file', async () => {
			globMock.mockResolvedValue(['/mock/credential-no-flag.json']);

			const mockCredentialDataWithoutFlag = {
				id: 'cred-no-flag',
				name: 'Credential Without Flag',
				type: 'oauth2',
				// isGlobal not specified
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialDataWithoutFlag));

			const result = await service.getRemoteCredentialsFromFiles(globalAdminContext);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual(
				expect.objectContaining({
					id: 'cred-no-flag',
					name: 'Credential Without Flag',
					type: 'oauth2',
				}),
			);
			// isGlobal should default to false (undefined will be treated as false by the service)
			expect(result[0].isGlobal).toBeFalsy();
		});
	});

	describe('importCredentialsFromWorkFolder', () => {
		const mockUserId = 'user-id-123';
		const mockPersonalProject = Object.assign(new Project(), {
			id: 'personal-project-id-123',
			name: 'Personal Project',
			type: 'personal',
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		beforeEach(() => {
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(mockPersonalProject);
		});

		it('should import a new credential with sanitized data', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'New Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData = {
				id: 'cred1',
				name: 'New Credential',
				type: 'oauth2Api',
				data: {
					clientId: '={{ $vars.clientId }}', // Expression - should be preserved
					clientSecret: 'plain-secret', // Plain string - should be sanitized to empty
					port: 443, // Number - should be preserved
					ssl: true, // Boolean - should be preserved
				},
				ownedBy: {
					type: 'personal' as const,
					personalEmail: 'user@example.com',
					projectId: 'personal-project-id-123',
					projectName: 'Personal Project',
				},
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(result[0]).toEqual({
				id: 'cred1',
				name: 'New Credential',
				type: 'oauth2Api',
			});

			// Verify that upsert was called with sanitized data
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'cred1',
					name: 'New Credential',
					type: 'oauth2Api',
					isGlobal: false,
				}),
				['id'],
			);

			// Verify the credential data was sanitized properly
			const upsertCall = credentialsRepository.upsert.mock.calls[0][0] as Record<string, unknown>;
			expect(upsertCall.data).toBeDefined();
		});

		it('should carry resolvable credential fields across environments', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Private Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData = {
				id: 'cred1',
				name: 'Private Credential',
				type: 'oauth2Api',
				data: {},
				ownedBy: null,
				isGlobal: false,
				isResolvable: true,
				resolvableAllowFallback: true,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'cred1',
					isResolvable: true,
					resolvableAllowFallback: true,
				}),
				['id'],
			);
		});

		it('skips a credential candidate with invalid JSON instead of failing the pull', async () => {
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Good Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
				{
					file: '/mock/credential_stubs/cred2.json',
					id: 'cred2',
					name: 'Broken Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			fsReadFile
				.mockResolvedValueOnce(
					JSON.stringify({ id: 'cred1', name: 'Good Credential', type: 'oauth2Api', data: {} }),
				)
				.mockResolvedValueOnce('{"apiKey": super-secret-value}');
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			expect(result).toHaveLength(1);
			expect(result[0]).toEqual({ id: 'cred1', name: 'Good Credential', type: 'oauth2Api' });
			expect(mockLogger.warn).toHaveBeenCalledWith(
				'Failed to parse credential from file /mock/credential_stubs/cred2.json: invalid JSON format',
			);
			expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('super-secr');
		});

		it('should skip credential files flagged as instance credentials', async () => {
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Instance Credential',
					type: 'credential',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'cred1',
					name: 'Instance Credential',
					type: 'oauth2Api',
					data: {},
					ownedBy: null,
					usageScope: 'instance',
				}),
			);
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);

			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			expect(result).toEqual([]);
			expect(credentialsRepository.upsert).not.toHaveBeenCalled();
			expect(credentialsRepositoryManager.transaction).not.toHaveBeenCalled();
		});

		it('should not touch an existing instance credential even when the remote file omits usageScope', async () => {
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Instance Credential',
					type: 'credential',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'cred1',
					name: 'Instance Credential',
					type: 'oauth2Api',
					data: {},
					ownedBy: null,
				}),
			);
			credentialsRepository.find.mockResolvedValue([
				{
					id: 'cred1',
					name: 'Instance Credential',
					type: 'oauth2Api',
					data: undefined,
					usageScope: 'instance',
				} as any,
			]);
			sharedCredentialsRepository.find.mockResolvedValue([]);

			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			expect(result).toEqual([]);
			expect(credentialsRepository.upsert).not.toHaveBeenCalled();
			expect(sharedCredentialsRepository.delete).not.toHaveBeenCalled();
		});

		it('should not convert an existing project credential when a remote file declares instance', async () => {
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Workflow Credential',
					type: 'credential',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			fsReadFile.mockResolvedValue(
				JSON.stringify({
					id: 'cred1',
					name: 'Workflow Credential',
					type: 'oauth2Api',
					data: {},
					ownedBy: null,
					usageScope: 'instance',
				}),
			);
			credentialsRepository.find.mockResolvedValue([
				{
					id: 'cred1',
					name: 'Workflow Credential',
					type: 'oauth2Api',
					data: undefined,
					usageScope: 'project',
				} as any,
			]);
			sharedCredentialsRepository.find.mockResolvedValue([]);

			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			expect(result).toEqual([]);
			expect(credentialsRepository.upsert).not.toHaveBeenCalled();
		});

		it('should default resolver fields to false when absent from the stub', async () => {
			// Arrange - a stub written before resolver fields were tracked omits them
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Legacy Stub Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData = {
				id: 'cred1',
				name: 'Legacy Stub Credential',
				type: 'oauth2Api',
				data: {},
				ownedBy: null,
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert - git is the source of truth, so an absent flag defaults to false
			// (same as isGlobal).
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'cred1',
					isResolvable: false,
					resolvableAllowFallback: false,
				}),
				['id'],
			);
		});

		it('should update an existing credential (verifies upsert is called)', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Existing Credential',
					type: 'credential',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			// Existing credential without data (simulates credential that exists but has no decryptable data)
			const existingCredential = {
				id: 'cred1',
				name: 'Existing Credential',
				type: 'oauth2Api',
				data: undefined, // No existing data - will use sanitized remote data
			};

			const remoteCredentialData = {
				id: 'cred1',
				name: 'Existing Credential',
				type: 'oauth2Api',
				data: {
					clientId: '={{ $vars.newClientId }}', // Expression
					port: 8080, // Number
					ssl: false, // Boolean
				},
				ownedBy: {
					type: 'personal' as const,
					personalEmail: 'user@example.com',
				},
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(remoteCredentialData));
			credentialsRepository.find.mockResolvedValue([existingCredential as any]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(result[0]).toEqual({
				id: 'cred1',
				name: 'Existing Credential',
				type: 'oauth2Api',
			});

			// Verify upsert was called - this confirms the update flow works
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'cred1',
					name: 'Existing Credential',
					type: 'oauth2Api',
					isGlobal: false,
				}),
				['id'],
			);
		});

		it('should handle isGlobal flag set to true', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/global-cred.json',
					id: 'global-cred',
					name: 'Global Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockGlobalCredentialData = {
				id: 'global-cred',
				name: 'Global Credential',
				type: 'httpBasicAuth',
				data: {
					username: 'admin',
					password: 'secret',
				},
				ownedBy: null,
				isGlobal: true,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockGlobalCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'global-cred',
					isGlobal: true,
				}),
				['id'],
			);
		});

		it('should default isGlobal to false when not specified', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred-no-flag.json',
					id: 'cred-no-flag',
					name: 'Credential Without Flag',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData = {
				id: 'cred-no-flag',
				name: 'Credential Without Flag',
				type: 'httpBasicAuth',
				data: {},
				ownedBy: null,
				// isGlobal not specified
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'cred-no-flag',
					isGlobal: false, // Should default to false
				}),
				['id'],
			);
		});

		it('should sync resource ownership for team-owned credentials', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/team-cred.json',
					id: 'team-cred',
					name: 'Team Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockTeamProject = Object.assign(new Project(), {
				id: 'team-id-123',
				name: 'Engineering Team',
				type: 'team',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			const mockTeamCredentialData = {
				id: 'team-cred',
				name: 'Team Credential',
				type: 'httpBasicAuth',
				data: {},
				ownedBy: {
					type: 'team' as const,
					teamId: 'team-id-123',
					teamName: 'Engineering Team',
				},
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockTeamCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});
			projectRepository.findOne.mockResolvedValue(mockTeamProject);

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();
		});

		it('should preserve synchable data types (expressions, numbers, booleans)', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/complex-cred.json',
					id: 'complex-cred',
					name: 'Complex Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockComplexCredentialData = {
				id: 'complex-cred',
				name: 'Complex Credential',
				type: 'httpBasicAuth',
				data: {
					expression: '={{ $json.apiKey }}',
					port: 8080,
					zero: 0,
					negative: -1,
					float: 0.5,
					enabled: true,
					disabled: false,
					plainSecret: 'secret123',
					emptyString: '',
				},
				ownedBy: null,
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockComplexCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();

			// The sanitization should preserve expressions, numbers, and booleans
			// but convert plain strings to empty strings
		});

		it('should handle multiple credentials in batch', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/cred1.json',
					id: 'cred1',
					name: 'Credential 1',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
				{
					file: '/mock/credential_stubs/cred2.json',
					id: 'cred2',
					name: 'Credential 2',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData1 = {
				id: 'cred1',
				name: 'Credential 1',
				type: 'oauth2Api',
				data: {},
				ownedBy: null,
				isGlobal: false,
			};

			const mockCredentialData2 = {
				id: 'cred2',
				name: 'Credential 2',
				type: 'httpBasicAuth',
				data: {},
				ownedBy: null,
				isGlobal: true,
			};

			fsReadFile
				.mockResolvedValueOnce(JSON.stringify(mockCredentialData1))
				.mockResolvedValueOnce(JSON.stringify(mockCredentialData2));

			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(2);
			expect(result[0]).toEqual({
				id: 'cred1',
				name: 'Credential 1',
				type: 'oauth2Api',
			});
			expect(result[1]).toEqual({
				id: 'cred2',
				name: 'Credential 2',
				type: 'httpBasicAuth',
			});

			expect(credentialsRepository.upsert).toHaveBeenCalledTimes(2);
		});

		it('should handle credential with existing shared ownership record', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/shared-cred.json',
					id: 'shared-cred',
					name: 'Shared Credential',
					type: 'credential',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const existingCredential = {
				id: 'shared-cred',
				name: 'Shared Credential',
				type: 'httpBasicAuth',
				data: undefined, // No existing data to avoid decryption
			};

			const existingSharedCredential = {
				credentialsId: 'shared-cred',
				projectId: 'old-project-id',
				role: 'credential:owner' as const,
			};

			const mockNewTeamProject = Object.assign(new Project(), {
				id: 'new-team-id',
				name: 'New Team',
				type: 'team',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			const mockCredentialData = {
				id: 'shared-cred',
				name: 'Shared Credential',
				type: 'httpBasicAuth',
				data: {
					port: 443,
					username: 'admin',
				},
				ownedBy: {
					type: 'team' as const,
					teamId: 'new-team-id',
					teamName: 'New Team',
				},
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([existingCredential as any]);
			sharedCredentialsRepository.find.mockResolvedValue([existingSharedCredential as any]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});
			projectRepository.findOne.mockResolvedValue(mockNewTeamProject);

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();
		});

		it('should sanitize credential data and exclude oauthTokenData', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/oauth-cred.json',
					id: 'oauth-cred',
					name: 'OAuth Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockOAuthCredentialData = {
				id: 'oauth-cred',
				name: 'OAuth Credential',
				type: 'oauth2Api',
				data: {
					clientId: '={{ $vars.clientId }}',
					port: 443,
					oauthTokenData: {
						accessToken: 'should-be-excluded',
						refreshToken: 'should-be-excluded',
					},
				},
				ownedBy: null,
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockOAuthCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();

			// oauthTokenData should be excluded during sanitization
		});

		it('should handle null values in credential data', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/null-cred.json',
					id: 'null-cred',
					name: 'Credential with Nulls',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockCredentialData = {
				id: 'null-cred',
				name: 'Credential with Nulls',
				type: 'httpBasicAuth',
				data: {
					apiKey: null,
					port: 8080,
					enabled: true,
				} as any,
				ownedBy: null,
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();

			// Null values should be removed during sanitization
		});

		it('should handle deeply nested credential data structures', async () => {
			// Arrange
			const candidates: SourceControlledFile[] = [
				{
					file: '/mock/credential_stubs/nested-cred.json',
					id: 'nested-cred',
					name: 'Nested Credential',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: '',
				},
			];

			const mockNestedCredentialData = {
				id: 'nested-cred',
				name: 'Nested Credential',
				type: 'customApi',
				data: {
					level1: {
						level2: {
							level3: {
								expression: '={{ $json.secret }}',
								port: 9000,
								plainSecret: 'should-be-sanitized',
								enabled: true,
							},
						},
					},
				},
				ownedBy: null,
				isGlobal: false,
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockNestedCredentialData));
			credentialsRepository.find.mockResolvedValue([]);
			sharedCredentialsRepository.find.mockResolvedValue([]);
			credentialsRepository.upsert.mockResolvedValue({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			// Act
			const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

			// Assert
			expect(result).toHaveLength(1);
			expect(credentialsRepository.upsert).toHaveBeenCalled();

			// Nested structures should be properly sanitized
		});

		describe('content-import policy enforcement', () => {
			const mockCredentialFile = '/mock/credential_stubs/cred1.json';
			const mockCredentialData = {
				id: 'cred1',
				name: 'Credential 1',
				type: 'oauth2Api',
				data: {},
				ownedBy: null,
				isGlobal: false,
			};

			beforeEach(() => {
				fsReadFile.mockResolvedValueOnce(JSON.stringify(mockCredentialData));
				credentialsRepository.find.mockResolvedValue([]);
				sharedCredentialsRepository.find.mockResolvedValue([]);
			});

			it('enforces content-import policy for the imported credential, against the resolved target project', async () => {
				const candidates = [mock<SourceControlledFile>({ file: mockCredentialFile, id: 'cred1' })];

				await service.importCredentialsFromWorkFolder(candidates, mockUserId);

				expect(policyEnforcementService.enforceContentImport).toHaveBeenCalledWith(
					{
						credential: { id: mockCredentialData.id, type: mockCredentialData.type },
						projectId: mockPersonalProject.id,
						transport: 'source-control',
					},
					{ kind: 'user', user: { id: mockUserId } },
				);
			});

			// The clearance is checked at the write, so enforcing after the upsert would seal
			// nothing — this pins the order.
			it('enforces before writing the credential', async () => {
				const candidates = [mock<SourceControlledFile>({ file: mockCredentialFile, id: 'cred1' })];

				await service.importCredentialsFromWorkFolder(candidates, mockUserId);

				expect(
					policyEnforcementService.enforceContentImport.mock.invocationCallOrder[0],
				).toBeLessThan(credentialsRepository.upsertImportedContent.mock.invocationCallOrder[0]);
			});

			it('skips a blocked credential, reports why, and writes nothing', async () => {
				const violation: PolicyViolation = {
					kind: 'credential-type-unavailable',
					checkId: 'test.check',
					message: 'not allowed',
				};
				policyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new PolicyViolationError([violation]),
				);
				const candidates = [mock<SourceControlledFile>({ file: mockCredentialFile, id: 'cred1' })];

				const result = await service.importCredentialsFromWorkFolder(candidates, mockUserId);

				expect(result).toEqual([
					{
						id: mockCredentialData.id,
						name: mockCredentialFile,
						type: mockCredentialData.type,
						contentImportPolicy: { violations: [violation], checkErrors: [] },
					},
				]);
				expect(credentialsRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			// A check that cannot answer is an infrastructure fault, not a property of one
			// credential. Skipping per credential would silently skip the whole pull.
			it('fails the pull when the policy layer errors', async () => {
				policyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new Error('backend unavailable'),
				);
				const candidates = [mock<SourceControlledFile>({ file: mockCredentialFile, id: 'cred1' })];

				await expect(
					service.importCredentialsFromWorkFolder(candidates, mockUserId),
				).rejects.toThrow('backend unavailable');

				expect(credentialsRepository.upsertImportedContent).not.toHaveBeenCalled();
			});

			it('passes the clearance it was given to the write', async () => {
				const cleared = mock<PolicyCleared<'contentImport'>>();
				policyEnforcementService.enforceContentImport.mockResolvedValueOnce(cleared);
				const candidates = [mock<SourceControlledFile>({ file: mockCredentialFile, id: 'cred1' })];

				await service.importCredentialsFromWorkFolder(candidates, mockUserId);

				expect(credentialsRepository.upsertImportedContent).toHaveBeenCalledWith(
					expect.objectContaining({ id: mockCredentialData.id }),
					expect.objectContaining({ policyCleared: cleared }),
				);
			});
		});
	});

	describe('previewContentImportPolicy', () => {
		const userId = 'user-id-123';
		const personalProject = Object.assign(new Project(), {
			id: 'personal-project-id',
			type: 'personal',
		});
		const nodes = [
			{
				id: 'node-1',
				name: 'Node 1',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
		];
		const violation: PolicyViolation = {
			kind: 'node-type-unavailable',
			checkId: 'test.check',
			message: 'not allowed',
		};

		const file = (overrides: Partial<SourceControlledFile>): SourceControlledFile => ({
			file: '/mock/file.json',
			id: 'id',
			name: 'name',
			type: 'workflow',
			status: 'created',
			location: 'remote',
			conflict: false,
			updatedAt: '',
			...overrides,
		});

		const remoteWorkflow = (fields: Record<string, unknown>) => ({
			versionId: 'v1',
			nodes,
			connections: {},
			...fields,
		});

		const givenFiles = (contents: Record<string, unknown>) => {
			fsReadFile.mockImplementation(async (path) => JSON.stringify(contents[path as string]));
		};

		beforeEach(() => {
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(personalProject);
			policyEnforcementService.evaluateContentImport.mockResolvedValue({ violations: [] });
		});

		it('reads nothing when no content-import check is registered', async () => {
			policyEnforcementService.hasChecksFor.mockReturnValueOnce(false);

			await service.previewContentImportPolicy([file({})], userId);

			expect(fsReadFile).not.toHaveBeenCalled();
			expect(policyEnforcementService.evaluateContentImport).not.toHaveBeenCalled();
		});

		it('evaluates an incoming workflow with the same context the pull enforces', async () => {
			givenFiles({ '/mock/wf.json': remoteWorkflow({ id: 'wf1', name: 'Workflow 1' }) });
			const files = [file({ file: '/mock/wf.json', id: 'wf1' })];

			await service.previewContentImportPolicy(files, userId);

			expect(policyEnforcementService.evaluateContentImport).toHaveBeenCalledWith({
				workflow: { id: 'wf1', name: 'Workflow 1', nodes },
				projectId: personalProject.id,
				transport: 'source-control',
			});
		});

		it('marks a blocked workflow and leaves an allowed one unmarked', async () => {
			givenFiles({
				'/mock/blocked.json': remoteWorkflow({ id: 'blocked', name: 'Blocked' }),
				'/mock/allowed.json': remoteWorkflow({ id: 'allowed', name: 'Allowed' }),
			});
			policyEnforcementService.evaluateContentImport.mockImplementation(async (context) =>
				'workflow' in context && context.workflow.id === 'blocked'
					? { violations: [violation] }
					: { violations: [] },
			);
			const blocked = file({ file: '/mock/blocked.json', id: 'blocked' });
			const allowed = file({ file: '/mock/allowed.json', id: 'allowed' });

			await service.previewContentImportPolicy([blocked, allowed], userId);

			expect(blocked.contentImportPolicy).toEqual({ violations: [violation], checkErrors: [] });
			expect(allowed.contentImportPolicy).toBeUndefined();
		});

		it('skips deleted files and other resource types', async () => {
			const files = [
				file({ id: 'deleted', status: 'deleted' }),
				file({ id: 'tags', type: 'tags' }),
				file({ id: 'variables', type: 'variables' }),
			];

			await service.previewContentImportPolicy(files, userId);

			expect(fsReadFile).not.toHaveBeenCalled();
			expect(policyEnforcementService.evaluateContentImport).not.toHaveBeenCalled();
		});

		it('skips a workflow file the import would reject as incomplete', async () => {
			givenFiles({
				'/mock/wf.json': remoteWorkflow({ id: 'wf1', name: 'Workflow 1', versionId: undefined }),
			});

			await service.previewContentImportPolicy(
				[file({ file: '/mock/wf.json', id: 'wf1' })],
				userId,
			);

			expect(policyEnforcementService.evaluateContentImport).not.toHaveBeenCalled();
		});

		it('targets a team project the pull has not created yet, without creating it', async () => {
			projectRepository.findOne.mockResolvedValue(null);
			givenFiles({
				'/mock/wf.json': remoteWorkflow({
					id: 'wf1',
					name: 'Workflow 1',
					owner: { type: 'team', teamId: 'new-team', teamName: 'New team' },
				}),
			});

			await service.previewContentImportPolicy(
				[file({ file: '/mock/wf.json', id: 'wf1' })],
				userId,
			);

			expect(policyEnforcementService.evaluateContentImport).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'new-team' }),
			);
			expect(projectRepository.save).not.toHaveBeenCalled();
		});

		it('evaluates an incoming credential and keeps the checks that could not answer', async () => {
			const checkErrors = [{ checkId: 'test.check', correlationId: 'corr-1' }];
			policyEnforcementService.evaluateContentImport.mockResolvedValue({
				violations: [],
				checkErrors,
			});
			givenFiles({ '/mock/cred.json': { id: 'cred1', type: 'slackApi', ownedBy: null } });
			const credential = file({ file: '/mock/cred.json', id: 'cred1', type: 'credential' });

			await service.previewContentImportPolicy([credential], userId);

			expect(policyEnforcementService.evaluateContentImport).toHaveBeenCalledWith({
				credential: { id: 'cred1', type: 'slackApi' },
				projectId: personalProject.id,
				transport: 'source-control',
			});
			expect(credential.contentImportPolicy).toEqual({ violations: [], checkErrors });
		});

		it('skips a credential file with invalid JSON instead of failing the preview', async () => {
			fsReadFile.mockImplementation(async (path) =>
				path === '/mock/cred-bad.json'
					? '{"apiKey": super-secret-value}'
					: JSON.stringify({ id: 'cred1', type: 'slackApi', ownedBy: null }),
			);

			await service.previewContentImportPolicy(
				[
					file({ file: '/mock/cred-good.json', id: 'cred1', type: 'credential' }),
					file({ file: '/mock/cred-bad.json', id: 'cred2', type: 'credential' }),
				],
				userId,
			);

			expect(policyEnforcementService.evaluateContentImport).toHaveBeenCalledTimes(1);
			expect(mockLogger.warn).toHaveBeenCalledWith(
				'Failed to parse credential from file /mock/cred-bad.json: invalid JSON format',
			);
			expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('super-secr');
		});

		it('resolves each owner once', async () => {
			const owner = { type: 'team', teamId: 'team-1', teamName: 'Team 1' };
			projectRepository.findOne.mockResolvedValue(
				Object.assign(new Project(), { id: 'team-1', type: 'team' }),
			);
			givenFiles({
				'/mock/a.json': remoteWorkflow({ id: 'a', name: 'A', owner }),
				'/mock/b.json': remoteWorkflow({ id: 'b', name: 'B', owner }),
			});

			await service.previewContentImportPolicy(
				[file({ file: '/mock/a.json', id: 'a' }), file({ file: '/mock/b.json', id: 'b' })],
				userId,
			);

			expect(projectRepository.findOne).toHaveBeenCalledTimes(1);
		});
	});

	describe('getRemoteVariablesFromFile', () => {
		it('should parse variables file correctly', async () => {
			globMock.mockResolvedValue(['/mock/variables.json']);

			const mockVariablesData = [
				{ key: 'VAR1', value: 'value1' },
				{ key: 'VAR2', value: 'value2' },
			];

			fsReadFile.mockResolvedValue(JSON.stringify(mockVariablesData));

			const result = await service.getRemoteVariablesFromFile();

			expect(result).toEqual(mockVariablesData);
		});

		it('should return empty array if no variables file found', async () => {
			globMock.mockResolvedValue([]);

			const result = await service.getRemoteVariablesFromFile();

			expect(result).toHaveLength(0);
		});
	});

	describe('importVariablesFromWorkFolder', () => {
		it('keeps the local value when adopting a same-key variable with a different id', async () => {
			// The local instance created VAR1 independently (id local1, real value set);
			// Git tracks it under the upstream id remote1 with the sync placeholder value ''.
			variablesRepository.find.mockResolvedValue([mock<Variables>({ id: 'local1', key: 'VAR1' })]);
			variablesRepository.upsert.mockRejectedValueOnce(
				new QueryFailedError(
					'insert',
					[],
					Object.assign(new Error('duplicate key'), { code: '23505' }),
				),
			);
			fsReadFile.mockResolvedValue(
				JSON.stringify([{ id: 'remote1', key: 'VAR1', value: '', type: 'string' }]),
			);

			await service.importVariablesFromWorkFolder(
				mock<SourceControlledFile>({ file: '/mock/n8n/git/variable_stubs.json' }),
			);

			const updateCall = variablesRepository.update.mock.calls.at(-1);
			expect(updateCall?.[0]).toEqual({ key: 'VAR1' });
			expect(updateCall?.[1]).toMatchObject({ id: 'remote1' });
			// The remote '' is the sync placeholder for an instance-local value: keep the local one.
			expect(updateCall?.[1]?.value).toBeUndefined();
		});
	});

	describe('getRemoteTagsAndMappingsFromFile', () => {
		it('should parse tags and mappings file correctly', async () => {
			globMock.mockResolvedValue(['/mock/tags.json']);

			const mockTagsData = {
				tags: [{ id: 'tag1', name: 'Tag 1' }],
				mappings: [{ workflowId: 'workflow1', tagId: 'tag1' }],
			};

			fsReadFile.mockResolvedValue(JSON.stringify(mockTagsData));

			const result = await service.getRemoteTagsAndMappingsFromFile(globalAdminContext);

			expect(result.tags).toEqual(mockTagsData.tags);
			expect(result.mappings).toEqual(mockTagsData.mappings);
		});

		it('should return empty tags and mappings if no file found', async () => {
			globMock.mockResolvedValue([]);

			const result = await service.getRemoteTagsAndMappingsFromFile(globalAdminContext);

			expect(result.tags).toHaveLength(0);
			expect(result.mappings).toHaveLength(0);
		});

		it('should return only folder that belong to a project that belongs to the user', async () => {
			globMock.mockResolvedValue(['/mock/tags.json']);

			const mockTagsData = {
				tags: [{ id: 'tag1', name: 'Tag 1' }],
				mappings: [
					{ workflowId: 'workflow1', tagId: 'tag1' },
					{ workflowId: 'workflow2', tagId: 'tag1' },
					{ workflowId: 'workflow3', tagId: 'tag1' },
				],
			};

			workflowRepository.find.mockResolvedValue([
				Object.assign(new WorkflowEntity(), {
					id: 'workflow1',
				}),
				Object.assign(new WorkflowEntity(), {
					id: 'workflow3',
				}),
			]);
			fsReadFile.mockResolvedValue(JSON.stringify(mockTagsData));

			const result = await service.getRemoteTagsAndMappingsFromFile(globalAdminContext);

			expect(result.tags).toEqual(mockTagsData.tags);
			expect(result.mappings).toEqual(mockTagsData.mappings);
		});
	});

	describe('getLocalVersionIdsFromDb', () => {
		const now = new Date();
		vi.useFakeTimers({ now });

		it('should replace invalid updatedAt with current timestamp', async () => {
			const mockWorkflows = [
				{
					id: 'workflow1',
					name: 'Test Workflow',
					updatedAt: 'invalid-date',
				},
			] as unknown as WorkflowEntity[];

			workflowRepository.find.mockResolvedValue(mockWorkflows);

			const result = await service.getLocalVersionIdsFromDb(globalAdminContext);

			expect(result[0].updatedAt).toBe(now.toISOString());
		});

		it('should read the version-scoped settings from the workflow settings', async () => {
			const mockWorkflows = [
				{
					id: 'workflow1',
					name: 'Test Workflow',
					updatedAt: now,
					settings: { engineType: 'v2' },
				},
			] as unknown as WorkflowEntity[];

			workflowRepository.find.mockResolvedValue(mockWorkflows);

			const result = await service.getLocalVersionIdsFromDb(globalAdminContext);

			expect(result[0].versionedSettings).toEqual({ engineType: 'v2' });
		});
	});

	describe('folders', () => {
		describe('getRemoteFoldersAndMappingsFromFile', () => {
			it('should parse folders and mappings file correctly', async () => {
				globMock.mockResolvedValue(['/mock/folders.json']);

				const now = new Date();

				const mockFoldersData: {
					folders: ExportableFolder[];
				} = {
					folders: [
						{
							id: 'folder1',
							name: 'folder 1',
							parentFolderId: null,
							homeProjectId: 'project1',
							createdAt: now.toISOString(),
							updatedAt: now.toISOString(),
						},
					],
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockFoldersData));

				const result = await service.getRemoteFoldersAndMappingsFromFile(globalAdminContext);

				expect(result.folders).toEqual(mockFoldersData.folders);
			});

			it('should return empty folders and mappings if no file found', async () => {
				globMock.mockResolvedValue([]);

				const result = await service.getRemoteFoldersAndMappingsFromFile(globalAdminContext);

				expect(result.folders).toHaveLength(0);
			});

			it('should return only folder that belong to a project that belongs to the user', async () => {
				globMock.mockResolvedValue(['/mock/folders.json']);

				const now = new Date();

				const foldersToFind: ExportableFolder[] = [
					{
						id: 'folder1',
						name: 'folder 1',
						parentFolderId: null,
						homeProjectId: 'project1',
						createdAt: now.toISOString(),
						updatedAt: now.toISOString(),
					},
					{
						id: 'folder3',
						name: 'folder 3',
						parentFolderId: null,
						homeProjectId: 'project1',
						createdAt: now.toISOString(),
						updatedAt: now.toISOString(),
					},
					{
						id: 'folder4',
						name: 'folder 3',
						parentFolderId: null,
						homeProjectId: 'project3',
						createdAt: now.toISOString(),
						updatedAt: now.toISOString(),
					},
				];

				const mockFoldersData: {
					folders: ExportableFolder[];
				} = {
					folders: [
						{
							id: 'folder0',
							name: 'folder 0',
							parentFolderId: null,
							homeProjectId: 'project0',
							createdAt: now.toISOString(),
							updatedAt: now.toISOString(),
						},
						...foldersToFind,
						{
							id: 'folder2',
							name: 'folder 2',
							parentFolderId: null,
							homeProjectId: 'project2',
							createdAt: now.toISOString(),
							updatedAt: now.toISOString(),
						},
					],
				};

				const memberWithProjects = new SourceControlContext(
					Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE }),
					[
						Object.assign(new Project(), { id: 'project1' }),
						Object.assign(new Project(), { id: 'project3' }),
					],
					[],
				);
				fsReadFile.mockResolvedValue(JSON.stringify(mockFoldersData));

				const result = await service.getRemoteFoldersAndMappingsFromFile(memberWithProjects);

				expect(result.folders).toEqual(foldersToFind);
			});
		});

		describe('getLocalFoldersAndMappingsFromDb', () => {
			it('should return data from DB', async () => {
				// Arrange

				folderRepository.find.mockResolvedValue([
					mock({ createdAt: new Date(), updatedAt: new Date() }),
				]);
				workflowRepository.find.mockResolvedValue([mock()]);

				// Act

				const result = await service.getLocalFoldersAndMappingsFromDb(globalAdminContext);

				// Assert

				expect(result.folders).toHaveLength(1);
				expect(result.folders[0]).toHaveProperty('id');
				expect(result.folders[0]).toHaveProperty('name');
				expect(result.folders[0]).toHaveProperty('parentFolderId');
				expect(result.folders[0]).toHaveProperty('homeProjectId');
			});
		});

		describe('deleteWorkflowsNotInWorkfolder', () => {
			const user = Object.assign(new User(), { id: 'user-1' });
			const candidate = mock<SourceControlledFile>({ id: 'wf-1', name: 'My workflow' });

			beforeEach(() => {
				vi.useFakeTimers();
				// Earlier suites install a persistent rejection that `clearAllMocks` keeps
				workflowService.deactivateWorkflow.mockReset();
				workflowFinderService.findWorkflowForUser.mockResolvedValue(
					Object.assign(new WorkflowEntity(), { id: 'wf-1', activeVersionId: 'version-1' }),
				);
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('should unpublish the workflow and wait for the teardown to settle before deleting it', async () => {
				// The outbox removes the published-version mapping only once the triggers are
				// torn down, and the delete is refused while that mapping still exists.
				workflowPublishedVersionRepository.getPublishedVersionId
					.mockResolvedValueOnce('version-1')
					.mockResolvedValueOnce(null);

				const deletion = service.deleteWorkflowsNotInWorkfolder(user, [candidate]);
				await vi.advanceTimersByTimeAsync(5_000);
				await deletion;

				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(user, 'wf-1');
				expect(workflowPublishedVersionRepository.getPublishedVersionId).toHaveBeenCalledTimes(2);
				expect(workflowService.delete).toHaveBeenCalledWith(user, 'wf-1', true);
				expect(workflowService.deactivateWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
					workflowService.delete.mock.invocationCallOrder[0],
				);
				expect(
					workflowPublishedVersionRepository.getPublishedVersionId.mock.invocationCallOrder[1],
				).toBeLessThan(workflowService.delete.mock.invocationCallOrder[0]);
			});

			it('should leave the publication state alone when the pulling user cannot delete the workflow', async () => {
				// A shared-workflow editor may unpublish but not delete. `WorkflowService.delete`
				// skips such a workflow, so unpublishing it first would strand it unpublished.
				workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(null);

				await service.deleteWorkflowsNotInWorkfolder(user, [candidate]);

				expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith('wf-1', user, [
					'workflow:delete',
				]);
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
				expect(workflowPublishedVersionRepository.getPublishedVersionId).not.toHaveBeenCalled();
				expect(workflowService.delete).toHaveBeenCalledWith(user, 'wf-1', true);
			});

			it('should fail with resource context when the unpublish does not settle in time', async () => {
				workflowPublishedVersionRepository.getPublishedVersionId.mockResolvedValue('version-1');

				const deletion = service.deleteWorkflowsNotInWorkfolder(user, [candidate]);
				const assertion = expect(deletion).rejects.toThrow(
					'Failed to delete workflow(s) "My workflow" (wf-1) while pulling from source control: Timed out waiting for workflow "wf-1" to unpublish',
				);
				await vi.advanceTimersByTimeAsync(120_000);
				await assertion;

				expect(workflowService.delete).not.toHaveBeenCalled();
			});

			it('should wrap deletion failures with resource context', async () => {
				workflowService.delete.mockRejectedValueOnce(new Error('statement timeout'));

				await expect(service.deleteWorkflowsNotInWorkfolder(user, [candidate])).rejects.toThrow(
					'Failed to delete workflow(s) "My workflow" (wf-1) while pulling from source control: statement timeout',
				);
			});
		});

		describe('deleteCredentialsNotInWorkfolder', () => {
			const user = Object.assign(new User(), { id: 'user-1' });

			it('should delete each candidate through the credentials service', async () => {
				credentialsService.delete.mockResolvedValue(true);

				await service.deleteCredentialsNotInWorkfolder(user, [
					mock<SourceControlledFile>({ id: 'cred-1' }),
				]);

				expect(credentialsService.delete).toHaveBeenCalledWith(user, 'cred-1', {
					includeInstanceCredentials: true,
				});
				expect(credentialsService.deleteUnowned).not.toHaveBeenCalled();
			});

			it('should delete the candidate as a credential without an owner when the regular delete finds nothing', async () => {
				credentialsService.delete.mockResolvedValue(false);

				await service.deleteCredentialsNotInWorkfolder(user, [
					mock<SourceControlledFile>({ id: 'cred-1' }),
				]);

				expect(credentialsService.deleteUnowned).toHaveBeenCalledWith(user, 'cred-1');
			});
		});

		describe('deletionError resource listing', () => {
			const user = Object.assign(new User(), { id: 'user-1' });

			it('should cap the number of resources listed in the error message', async () => {
				const candidates = Array.from({ length: 12 }, (_, i) =>
					mock<SourceControlledFile>({ id: `project-${i}`, name: `Project ${i}` }),
				);
				sharedWorkflowRepository.find.mockRejectedValueOnce(new Error('boom'));

				await expect(
					service.deleteTeamProjectsNotInWorkfolder(user, candidates, []),
				).rejects.toThrow(
					'"Project 9" (project-9) and 2 more while pulling from source control: boom',
				);
			});
		});

		describe('deleteFoldersNotInWorkfolder', () => {
			it('deletes only workflow folders with the candidate ids', async () => {
				const candidates = [
					mock<SourceControlledFile>({ id: 'folder1' }),
					mock<SourceControlledFile>({ id: 'folder2' }),
					mock<SourceControlledFile>({ id: 'folder3' }),
				];
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValue([]);
				workflowRepository.find.mockResolvedValue([]);

				await service.deleteFoldersNotInWorkfolder(candidates as any);

				expect(folderRepository.delete).toHaveBeenCalledWith({
					id: In(['folder1', 'folder2', 'folder3']),
					resourceType: 'workflow',
				});
			});

			it('should not call folderRepository.delete if candidates is empty', async () => {
				await service.deleteFoldersNotInWorkfolder([]);
				expect(folderRepository.delete).not.toHaveBeenCalled();
			});

			it('should drain workflows in the folder hierarchy before deleting folders', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				const straggler = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					activeVersionId: null,
				});
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce(['subfolder1']);
				workflowRepository.find.mockResolvedValueOnce([straggler]); // workflows in the hierarchy
				workflowRepository.findOne.mockResolvedValueOnce(straggler); // publish-state lookup before draining

				await service.deleteFoldersNotInWorkfolder(candidates as any);

				expect(workflowRepository.find).toHaveBeenNthCalledWith(1, {
					select: ['id'],
					where: { parentFolder: { id: In(['folder1', 'subfolder1']) } },
				});
				expect(workflowService.deactivateWorkflowAsSystem).not.toHaveBeenCalled();
				expect(executionPersistence.hardDeleteByWorkflowId).toHaveBeenCalledWith('wf-1');
				expect(folderRepository.delete).toHaveBeenCalledWith({
					id: In(['folder1']),
					resourceType: 'workflow',
				});
			});

			it('should unpublish a published straggler and wait for the teardown before deleting the folder', async () => {
				vi.useFakeTimers();
				try {
					const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
					const straggler = Object.assign(new WorkflowEntity(), {
						id: 'wf-1',
						activeVersionId: 'version-1',
					});
					folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
					workflowRepository.find.mockResolvedValueOnce([straggler]);
					workflowRepository.findOne.mockResolvedValueOnce(straggler);
					workflowPublishedVersionRepository.getPublishedVersionId
						.mockResolvedValueOnce('version-1')
						.mockResolvedValueOnce(null);

					const deletion = service.deleteFoldersNotInWorkfolder(candidates);
					await vi.advanceTimersByTimeAsync(5_000);
					await deletion;

					expect(workflowService.deactivateWorkflowAsSystem).toHaveBeenCalledWith(
						'wf-1',
						'source-control-pull',
					);
					expect(workflowPublishedVersionRepository.getPublishedVersionId).toHaveBeenCalledTimes(2);
					// The folder row delete cascades to the workflow row, whose published-version
					// mapping is RESTRICT: it has to be gone first.
					expect(
						workflowPublishedVersionRepository.getPublishedVersionId.mock.invocationCallOrder[1],
					).toBeLessThan(folderRepository.delete.mock.invocationCallOrder[0]);
				} finally {
					vi.useRealTimers();
				}
			});

			it('should fire beforeWorkflowDeleted before trigger teardown and folder deletion', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				const straggler = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					activeVersionId: 'version-1',
				});
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
				workflowRepository.find.mockResolvedValueOnce([straggler]);
				workflowRepository.findOne.mockResolvedValueOnce(straggler);

				await service.deleteFoldersNotInWorkfolder(candidates as any);

				expect(workflowMutationHooks.beforeWorkflowDeleted).toHaveBeenCalledTimes(1);
				// A pull is a system mutation: no acting user to attribute the delete to.
				expect(workflowMutationHooks.beforeWorkflowDeleted).toHaveBeenCalledWith('wf-1', null);
				// The capture must see the rows the teardown and cascade will destroy
				expect(
					workflowMutationHooks.beforeWorkflowDeleted.mock.invocationCallOrder[0],
				).toBeLessThan(workflowService.deactivateWorkflowAsSystem.mock.invocationCallOrder[0]);
				expect(
					workflowMutationHooks.beforeWorkflowDeleted.mock.invocationCallOrder[0],
				).toBeLessThan(folderRepository.delete.mock.invocationCallOrder[0]);
			});

			it('should fire the afterWorkflowsDeleted sweep once, after the folder row delete', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				const straggler = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					activeVersionId: null,
				});
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
				workflowRepository.find.mockResolvedValueOnce([straggler]);
				workflowRepository.findOne.mockResolvedValueOnce(straggler);

				await service.deleteFoldersNotInWorkfolder(candidates as any);

				expect(workflowMutationHooks.afterWorkflowsDeleted).toHaveBeenCalledTimes(1);
				expect(workflowMutationHooks.afterWorkflowsDeleted).toHaveBeenCalledWith(['wf-1']);
				// Only the row delete cascades the workflows away, so the sweep must run after it
				expect(
					workflowMutationHooks.afterWorkflowsDeleted.mock.invocationCallOrder[0],
				).toBeGreaterThan(folderRepository.delete.mock.invocationCallOrder[0]);
			});

			it('should purge caller allowlists in the folder delete transaction', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				const straggler = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					activeVersionId: null,
				});
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
				workflowRepository.find.mockResolvedValueOnce([straggler]);
				workflowRepository.findOne.mockResolvedValueOnce(straggler);

				await service.deleteFoldersNotInWorkfolder(candidates);

				expect(workflowRepository.runInTransaction).toHaveBeenCalledTimes(1);
				expect(workflowRepository.removeMissingFromCallerAllowlists).toHaveBeenCalledWith({});
				expect(
					workflowRepository.removeMissingFromCallerAllowlists.mock.invocationCallOrder[0],
				).toBeGreaterThan(folderRepository.delete.mock.invocationCallOrder[0]);
				expect(
					workflowRepository.removeMissingFromCallerAllowlists.mock.invocationCallOrder[0],
				).toBeLessThan(workflowMutationHooks.afterWorkflowsDeleted.mock.invocationCallOrder[0]);
			});

			it('should fail the folder deletion when the caller allowlist purge fails', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				const straggler = Object.assign(new WorkflowEntity(), {
					id: 'wf-1',
					activeVersionId: null,
				});
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
				workflowRepository.find.mockResolvedValueOnce([straggler]);
				workflowRepository.findOne.mockResolvedValueOnce(straggler);
				workflowRepository.removeMissingFromCallerAllowlists.mockRejectedValueOnce(
					new Error('statement timeout'),
				);

				await expect(service.deleteFoldersNotInWorkfolder(candidates)).rejects.toThrow(
					'statement timeout',
				);

				expect(workflowMutationHooks.afterWorkflowsDeleted).not.toHaveBeenCalled();
			});

			it('should not fire the sweep when the deleted folders contained no workflows', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'folder1' })];
				folderRepository.getAllFolderIdsInHierarchy.mockResolvedValueOnce([]);
				workflowRepository.find.mockResolvedValueOnce([]);

				await service.deleteFoldersNotInWorkfolder(candidates as any);

				expect(workflowMutationHooks.afterWorkflowsDeleted).not.toHaveBeenCalled();
			});
		});
	});

	describe('projects', () => {
		const mockPullingUserId = 'pulling-user-id';

		describe('importTeamProjectsFromWorkFolder', () => {
			it('should import team projects from work folder', async () => {
				// Arrange
				const mockProjectFile1 = '/mock/team-project1.json';
				const mockProjectFile2 = '/mock/team-project2.json';
				const mockProjectData1 = {
					id: 'project1',
					name: 'Team Project 1',
					icon: 'icon1.png',
					description: 'First team project',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'project1',
					},
				};
				const mockProjectData2 = {
					id: 'project2',
					name: 'Team Project 2',
					icon: 'icon2.png',
					description: 'Second team project',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'project2',
					},
					variableStubs: [{ id: 'var1', key: 'VAR1', value: 'value1' }],
				};
				const candidates = [
					mock<SourceControlledFile>({ file: mockProjectFile1, id: mockProjectData1.id }),
					mock<SourceControlledFile>({ file: mockProjectFile2, id: mockProjectData2.id }),
				];

				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockProjectData1))
					.mockResolvedValueOnce(JSON.stringify(mockProjectData2));

				variableService.getAllCached.mockResolvedValue([]);
				projectRepository.findOne.mockResolvedValue(null);

				// Act
				const result = await service.importTeamProjectsFromWorkFolder(
					candidates,
					mockPullingUserId,
				);

				// Assert
				expect(fsReadFile).toHaveBeenCalledWith(mockProjectFile1, { encoding: 'utf8' });
				expect(fsReadFile).toHaveBeenCalledWith(mockProjectFile2, { encoding: 'utf8' });
				expect(projectRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						id: mockProjectData1.id,
						name: mockProjectData1.name,
						icon: mockProjectData1.icon,
						description: mockProjectData1.description,
						type: mockProjectData1.type,
					}),
					['id'],
				);
				expect(projectRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						id: mockProjectData2.id,
						name: mockProjectData2.name,
						icon: mockProjectData2.icon,
						description: mockProjectData2.description,
						type: mockProjectData2.type,
					}),
					['id'],
				);
				expect(variablesRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						id: 'var1',
						key: 'VAR1',
						value: 'value1',
					}),
					['id'],
				);

				expect(projectRelationRepository.save).toHaveBeenCalledWith({
					projectId: mockProjectData1.id,
					userId: mockPullingUserId,
					role: { slug: 'project:admin' },
				});
				expect(projectRelationRepository.save).toHaveBeenCalledWith({
					projectId: mockProjectData2.id,
					userId: mockPullingUserId,
					role: { slug: 'project:admin' },
				});

				expect(result).toEqual([
					{
						id: mockProjectData1.id,
						name: mockProjectData1.name,
					},
					{
						id: mockProjectData2.id,
						name: mockProjectData2.name,
					},
				]);
			});

			it.each([
				['target', ['project2', 'project1']],
				['source', ['project1', 'project2']],
			])(
				'keeps a variable moved between projects when the %s project file comes first',
				async (_, fileOrder) => {
					const variableProjects = new Map<string, string>([['var1', 'project1']]);
					variablesRepository.upsert.mockImplementation(async (row: unknown) => {
						const { id, project } = row as { id: string; project?: { id: string } | null };
						if (project) variableProjects.set(id, project.id);
						return { identifiers: [], generatedMaps: [], raw: [] };
					});
					variablesRepository.find.mockImplementation(async (options?: unknown) => {
						const projectId = (options as { where?: { project?: { id?: string } } } | undefined)
							?.where?.project?.id;
						return [...variableProjects]
							.filter(([, pid]) => projectId === undefined || pid === projectId)
							.map(([id]) => mock<Variables>({ id }));
					});
					variableService.deleteByIds.mockImplementation(async (ids: string[]) => {
						ids.forEach((id) => variableProjects.delete(id));
					});

					const projectFiles: Record<string, object> = {
						project1: {
							id: 'project1',
							name: 'Team Project 1',
							type: 'team',
							owner: { type: 'team', teamId: 'project1' },
						},
						project2: {
							id: 'project2',
							name: 'Team Project 2',
							type: 'team',
							owner: { type: 'team', teamId: 'project2' },
							variableStubs: [{ id: 'var1', key: 'VAR1', value: '', type: 'string' }],
						},
					};
					const candidates = fileOrder.map((id) =>
						mock<SourceControlledFile>({ file: `/mock/team-${id}.json`, id }),
					);
					fileOrder.forEach((id) =>
						fsReadFile.mockResolvedValueOnce(JSON.stringify(projectFiles[id])),
					);
					projectRepository.findOne.mockResolvedValue(null);
					projectRelationRepository.findOne.mockResolvedValue(null);

					await service.importTeamProjectsFromWorkFolder(candidates, mockPullingUserId);

					for (const [ids] of variableService.deleteByIds.mock.calls) {
						expect(ids).not.toContain('var1');
					}
					expect(variableProjects.get('var1')).toBe('project2');
					const var1Upserts = variablesRepository.upsert.mock.calls.filter(
						(call) => (call[0] as { id?: string }).id === 'var1',
					);
					expect(var1Upserts).toHaveLength(1);
					expect((var1Upserts[0][0] as { value?: string }).value).toBeUndefined();
				},
			);

			it('keeps pruning the remaining projects when one project prune fails', async () => {
				// Both projects import fine; project1's prune blows up (find rejects). The
				// failure must not escape the function and must not skip project2's prune.
				variablesRepository.find.mockImplementation(async (options?: unknown) => {
					const projectId = (options as { where?: { project?: { id?: string } } } | undefined)
						?.where?.project?.id;
					if (projectId === 'project1') {
						throw new Error('prune find blew up');
					}
					if (projectId === 'project2') {
						return [
							mock<Variables>({
								id: 'stale2',
								key: 'STALE2',
								project: mock<Project>({ id: 'project2' }),
							}),
						];
					}
					// importVariables' {select:['id']} probe: no variables exist.
					return [];
				});

				const projectData1 = {
					id: 'project1',
					name: 'Team Project 1',
					type: 'team',
					owner: { type: 'team', teamId: 'project1' },
				};
				const projectData2 = {
					id: 'project2',
					name: 'Team Project 2',
					type: 'team',
					owner: { type: 'team', teamId: 'project2' },
				};
				const candidates = [
					mock<SourceControlledFile>({ file: '/mock/team-project1.json', id: 'project1' }),
					mock<SourceControlledFile>({ file: '/mock/team-project2.json', id: 'project2' }),
				];
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(projectData1))
					.mockResolvedValueOnce(JSON.stringify(projectData2));
				projectRepository.findOne.mockResolvedValue(null);
				projectRelationRepository.findOne.mockResolvedValue(null);

				const result = await service.importTeamProjectsFromWorkFolder(
					candidates,
					mockPullingUserId,
				);

				// The pull completed normally: both imports are reported.
				expect(result).toEqual([
					{ id: 'project1', name: 'Team Project 1' },
					{ id: 'project2', name: 'Team Project 2' },
				]);
				// project2's prune still ran despite project1's failure...
				expect(variableService.deleteByIds).toHaveBeenCalledWith(['stale2']);
				// ...and project1's failure was logged, not thrown.
				expect(mockLogger.error).toHaveBeenCalledWith(
					expect.stringContaining('prune variables of project project1'),
					expect.anything(),
				);
			});

			it('should NOT assign pulling user as project admin for existing projects with an admin', async () => {
				// Arrange
				const mockProjectFile = '/mock/team-project.json';
				const mockProjectData = {
					id: 'existing-project',
					name: 'Existing Team Project',
					icon: 'icon.png',
					description: 'An existing team project',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'existing-project',
					},
				};
				const candidates = [
					mock<SourceControlledFile>({ file: mockProjectFile, id: mockProjectData.id }),
				];

				fsReadFile.mockResolvedValueOnce(JSON.stringify(mockProjectData));
				variableService.getAllCached.mockResolvedValue([]);
				// Project already exists
				projectRepository.findOne.mockResolvedValue(
					Object.assign(new Project(), { id: mockProjectData.id }),
				);
				// Project already has an admin
				projectRelationRepository.findOne.mockResolvedValue(
					mock<ProjectRelation>({
						projectId: mockProjectData.id,
						userId: 'existing-admin-user-id',
					}),
				);

				// Act
				await service.importTeamProjectsFromWorkFolder(candidates, mockPullingUserId);

				// Assert - project relation should NOT be created for existing projects with admin
				expect(projectRelationRepository.save).not.toHaveBeenCalled();
			});

			it('should assign pulling user as project admin for existing projects without an admin', async () => {
				// Arrange
				const mockProjectFile = '/mock/team-project.json';
				const mockProjectData = {
					id: 'orphaned-project',
					name: 'Orphaned Team Project',
					icon: 'icon.png',
					description: 'An existing team project without admin',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'orphaned-project',
					},
				};
				const candidates = [
					mock<SourceControlledFile>({ file: mockProjectFile, id: mockProjectData.id }),
				];

				fsReadFile.mockResolvedValueOnce(JSON.stringify(mockProjectData));
				variableService.getAllCached.mockResolvedValue([]);
				projectRepository.findOne.mockResolvedValue(
					Object.assign(new Project(), { id: mockProjectData.id }),
				);
				// Project has no admin
				projectRelationRepository.findOne.mockResolvedValue(null);

				// Act
				await service.importTeamProjectsFromWorkFolder(candidates, mockPullingUserId);

				// Assert - pulling user should be assigned as admin for orphaned projects
				expect(projectRelationRepository.save).toHaveBeenCalledWith({
					projectId: mockProjectData.id,
					userId: mockPullingUserId,
					role: { slug: 'project:admin' },
				});
			});

			it('should import only valid team projects and skip invalid ones', async () => {
				const mockTeamProjectFile = '/mock/project-team-valid.json';
				const mockTeamProjectData = {
					id: 'project-team-valid',
					name: 'Valid Team Project',
					icon: 'icon-team-valid',
					description: 'A valid team project',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'project-team-valid',
					},
				};
				const mockNonTeamProjectFile = '/mock/project-non-team.json';
				const mockNonTeamProjectData = {
					id: 'project-non-team',
					name: 'Personal Project',
					icon: 'icon-non-team',
					description: 'A personal project',
					type: 'personal', // not 'team'
					owner: {
						type: 'personal',
						personalEmail: 'user@email.com',
					},
				};
				const mockInconsistentOwnerFile = '/mock/project-inconsistent-owner.json';
				const mockInconsistentOwnerData = {
					id: 'project-team-inconsistent',
					name: 'Team Project Inconsistent',
					icon: 'icon-team-inconsistent',
					description: 'A team project with inconsistent owner',
					type: 'team',
					owner: {
						type: 'personal', // should be 'team'
						personalEmail: 'user@email.com',
					},
				};

				const candidates = [
					mock<SourceControlledFile>({ file: mockTeamProjectFile, id: mockTeamProjectData.id }),
					mock<SourceControlledFile>({
						file: mockNonTeamProjectFile,
						id: mockNonTeamProjectData.id,
					}),
					mock<SourceControlledFile>({
						file: mockInconsistentOwnerFile,
						id: mockInconsistentOwnerData.id,
					}),
				];

				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockTeamProjectData))
					.mockResolvedValueOnce(JSON.stringify(mockNonTeamProjectData))
					.mockResolvedValueOnce(JSON.stringify(mockInconsistentOwnerData));

				projectRepository.findOne.mockResolvedValue(null);

				const result = await service.importTeamProjectsFromWorkFolder(
					candidates,
					mockPullingUserId,
				);

				expect(fsReadFile).toHaveBeenCalledWith(mockTeamProjectFile, { encoding: 'utf8' });
				expect(fsReadFile).toHaveBeenCalledWith(mockNonTeamProjectFile, { encoding: 'utf8' });
				expect(fsReadFile).toHaveBeenCalledWith(mockInconsistentOwnerFile, { encoding: 'utf8' });

				expect(projectRepository.upsert).toHaveBeenCalledTimes(1);
				expect(projectRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						id: mockTeamProjectData.id,
						name: mockTeamProjectData.name,
						icon: mockTeamProjectData.icon,
						description: mockTeamProjectData.description,
						type: mockTeamProjectData.type,
					}),
					['id'],
				);

				expect(result).toEqual([
					{
						id: mockTeamProjectData.id,
						name: mockTeamProjectData.name,
					},
				]);
			});

			it('should delete project variables not in the imported stubs', async () => {
				// Arrange
				const mockProjectFile = '/mock/team-project.json';
				const mockProjectData = {
					id: 'project1',
					name: 'Team Project 1',
					icon: 'icon1.png',
					description: 'First team project',
					type: 'team',
					owner: {
						type: 'team',
						teamId: 'project1',
					},
					variableStubs: [{ id: 'var1', key: 'VAR1', value: 'value1' }],
				};
				const candidates = [
					mock<SourceControlledFile>({ file: mockProjectFile, id: mockProjectData.id }),
				];

				fsReadFile.mockResolvedValueOnce(JSON.stringify(mockProjectData));

				variablesRepository.find.mockResolvedValue([
					{
						id: 'var2',
						key: 'VAR2',
						value: 'value2',
						type: 'string',
						project: { id: 'project1' } as Project,
					} as Variables,
				]);

				projectRepository.findOne.mockResolvedValue(null);

				// Act
				await service.importTeamProjectsFromWorkFolder(candidates, mockPullingUserId);

				// Assert
				expect(variableService.deleteByIds).toHaveBeenCalledWith(['var2']);
			});
		});

		describe('getRemoteProjectsFromFiles', () => {
			const mockProjectData1: ExportableProject = {
				id: 'project1',
				name: 'Team Project 1',
				icon: { type: 'icon', value: 'icon1' },
				description: 'First team project',
				type: 'team',
				owner: {
					type: 'team',
					teamId: 'project1',
					teamName: 'Team Project 1',
				},
			};
			const mockProjectData2: ExportableProject = {
				id: 'project2',
				name: 'Team Project 2',
				icon: { type: 'icon', value: 'icon2' },
				description: 'Second team project',
				type: 'team',
				owner: {
					type: 'team',
					teamId: 'project2',
					teamName: 'Team Project 2',
				},
				variableStubs: [{ id: 'var1', key: 'VAR1', value: 'value1', type: 'string' }],
			};

			it('should skip project files with invalid JSON', async () => {
				// ARRANGE
				globMock.mockResolvedValue(['project_good.json', 'project_bad.json']);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockProjectData1))
					.mockResolvedValueOnce('not json');

				// ACT
				const result = await service.getRemoteProjectsFromFiles(globalAdminContext);

				// ASSERT
				expect(result).toHaveLength(1);
				expect(result[0].id).toBe(mockProjectData1.id);
				expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('project_bad.json'));
			});

			it('should return all projects if the user has access to all projects', async () => {
				// ARRANGE
				globMock.mockResolvedValue([`${mockProjectData1.id}.json`, `${mockProjectData2.id}.json`]);

				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockProjectData1))
					.mockResolvedValueOnce(JSON.stringify(mockProjectData2));

				// ACT
				const result = await service.getRemoteProjectsFromFiles(globalAdminContext);

				// ASSERT
				expect(fsReadFile).toHaveBeenCalledTimes(2);
				expect(fsReadFile).toHaveBeenCalledWith(`${mockProjectData1.id}.json`, {
					encoding: 'utf8',
				});
				expect(fsReadFile).toHaveBeenCalledWith(`${mockProjectData2.id}.json`, {
					encoding: 'utf8',
				});

				// expect the result to be the correct projects with the correct filename
				expect(result).toHaveLength(2);
				expect(result[0]).toMatchObject({
					...mockProjectData1,
					filename: `/mock/n8n/git/projects/${mockProjectData1.id}.json`,
				});
				expect(result[1]).toMatchObject({
					...mockProjectData2,
					filename: `/mock/n8n/git/projects/${mockProjectData2.id}.json`,
				});
			});

			it('should return only projects that the user has access to', async () => {
				// ARRANGE
				globMock.mockResolvedValue([`${mockProjectData1.id}.json`, `${mockProjectData2.id}.json`]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockProjectData1))
					.mockResolvedValueOnce(JSON.stringify(mockProjectData2));

				// Only allow access to project2
				const memberWithProject2 = new SourceControlContext(
					Object.assign(new User(), { role: GLOBAL_MEMBER_ROLE }),
					[mock<Project>({ id: mockProjectData2.id, type: 'team' })],
					[],
				);

				// ACT
				const result = await service.getRemoteProjectsFromFiles(memberWithProject2);

				// ASSERT
				expect(fsReadFile).toHaveBeenCalledTimes(2);
				expect(result).toHaveLength(1);
				expect(result[0]).toMatchObject({
					...mockProjectData2,
					filename: `/mock/n8n/git/projects/${mockProjectData2.id}.json`,
				});
			});
		});

		describe('getLocalTeamProjectsFromDb', () => {
			it('should return team projects with the correct filter', async () => {
				// ARRANGE
				const mockProjectData1: Project = mock<Project>({
					id: 'project1',
					name: 'Team Project 1',
					icon: null,
					description: 'First team project',
					type: 'team',
					createdAt: new Date(),
					updatedAt: new Date(),
					variables: [],
				});
				const mockProjectData2: Project = mock<Project>({
					id: 'project2',
					name: 'Team Project 2',
					icon: { type: 'icon', value: 'icon2' },
					description: 'Second team project',
					type: 'team',
					createdAt: new Date(),
					updatedAt: new Date(),
					variables: [],
				});

				const mockFilter = { id: 'test' };
				sourceControlScopedService.getProjectsWithPushScopeByContextFilter.mockReturnValue(
					mockFilter,
				);
				projectRepository.find.mockResolvedValue([mockProjectData1, mockProjectData2]);

				// ACT
				const result = await service.getLocalTeamProjectsFromDb(globalAdminContext);

				// ASSERT

				// making sure the correct filter is used
				expect(projectRepository.find).toHaveBeenCalledWith({
					select: ['id', 'name', 'description', 'icon', 'type'],
					relations: ['variables'],
					where: {
						type: 'team',
						...mockFilter,
					},
				});

				expect(result).toHaveLength(2);
				expect(result[0]).toMatchObject({
					id: mockProjectData1.id,
					name: mockProjectData1.name,
					description: mockProjectData1.description,
					icon: mockProjectData1.icon,
					filename: `/mock/n8n/git/projects/${mockProjectData1.id}.json`,
					type: mockProjectData1.type,
					owner: {
						type: 'team',
						teamId: mockProjectData1.id,
						teamName: mockProjectData1.name,
					},
				});
				expect(result[1]).toMatchObject({
					id: mockProjectData2.id,
					name: mockProjectData2.name,
					description: mockProjectData2.description,
					icon: mockProjectData2.icon,
					filename: `/mock/n8n/git/projects/${mockProjectData2.id}.json`,
					type: mockProjectData2.type,
					owner: {
						type: 'team',
						teamId: mockProjectData2.id,
						teamName: mockProjectData2.name,
					},
				});
			});

			it('should return all team projects', async () => {
				// ARRANGE
				const mockProjectData1: Project = mock<Project>({
					id: 'project1',
					name: 'Team Project 1',
					icon: null,
					description: 'First team project',
					type: 'team',
					createdAt: new Date(),
					updatedAt: new Date(),
					variables: [{ id: 'var1', key: 'VAR1', value: 'value1', type: 'string' }],
				});

				projectRepository.find.mockResolvedValue([mockProjectData1]);

				// ACT
				const result = await service.getLocalTeamProjectsFromDb();

				// ASSERT

				// making sure the correct filter is used
				expect(projectRepository.find).toHaveBeenCalledWith({
					select: ['id', 'name', 'description', 'icon', 'type'],
					relations: ['variables'],
					where: { type: 'team' },
				});

				expect(result).toHaveLength(1);
				expect(result[0]).toMatchObject({
					id: mockProjectData1.id,
					name: mockProjectData1.name,
					description: mockProjectData1.description,
					icon: mockProjectData1.icon,
					filename: `/mock/n8n/git/projects/${mockProjectData1.id}.json`,
					type: mockProjectData1.type,
					owner: {
						type: 'team',
						teamId: mockProjectData1.id,
						teamName: mockProjectData1.name,
					},
				});
			});
		});

		describe('deleteTeamProjectsNotInWorkfolder', () => {
			const user = Object.assign(new User(), { id: 'user-1' });

			it('should delete candidate files', async () => {
				const candidates = [
					mock<SourceControlledFile>({ id: 'project-1' }),
					mock<SourceControlledFile>({ id: 'project-2' }),
				];
				sharedWorkflowRepository.find.mockResolvedValue([]);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(projectRepository.delete).toHaveBeenCalledWith({
					id: In(['project-1', 'project-2']),
				});
			});

			it('should handle empty candidates array', async () => {
				await service.deleteTeamProjectsNotInWorkfolder(user, [], []);

				expect(projectRepository.delete).not.toHaveBeenCalled();
			});

			it('should delete the credentials owned by the projects before deleting the projects', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValue([]);
				sharedCredentialsRepository.findOwnedCredentialsByProjects.mockResolvedValueOnce([
					Object.assign(new CredentialsEntity(), { id: 'cred-1' }),
					Object.assign(new CredentialsEntity(), { id: 'cred-2' }),
				]);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(sharedCredentialsRepository.findOwnedCredentialsByProjects).toHaveBeenCalledWith([
					'project-1',
				]);
				expect(credentialsService.delete).toHaveBeenCalledWith(user, 'cred-1');
				expect(credentialsService.delete).toHaveBeenCalledWith(user, 'cred-2');
				expect(credentialsService.delete.mock.invocationCallOrder.at(-1)).toBeLessThan(
					projectRepository.delete.mock.invocationCallOrder[0],
				);
			});

			it('should keep the owned credentials that are still in the work folder', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValue([]);
				sharedCredentialsRepository.findOwnedCredentialsByProjects.mockResolvedValueOnce([
					Object.assign(new CredentialsEntity(), { id: 'cred-kept' }),
					Object.assign(new CredentialsEntity(), { id: 'cred-deleted' }),
				]);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, [
					mock<SourceControlledFile>({ id: 'cred-kept' }),
				]);

				expect(credentialsService.delete).toHaveBeenCalledTimes(1);
				expect(credentialsService.delete).toHaveBeenCalledWith(user, 'cred-deleted');
				expect(projectRepository.delete).toHaveBeenCalledWith({ id: In(['project-1']) });
			});

			it('should unpublish and drain straggler workflows before deleting projects', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					{ workflowId: 'wf-active' },
					{ workflowId: 'wf-inactive' },
				] as SharedWorkflow[]);
				workflowRepository.findOne
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-active', activeVersionId: 'version-1' }),
					)
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-inactive', activeVersionId: null }),
					);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(sharedWorkflowRepository.find).toHaveBeenCalledWith({
					select: ['workflowId'],
					where: { projectId: In(['project-1']), role: 'workflow:owner' },
				});
				expect(workflowService.deactivateWorkflowAsSystem).toHaveBeenCalledTimes(1);
				expect(workflowService.deactivateWorkflowAsSystem).toHaveBeenCalledWith(
					'wf-active',
					'source-control-pull',
				);
				expect(executionPersistence.hardDeleteByWorkflowId).toHaveBeenCalledWith('wf-active');
				expect(executionPersistence.hardDeleteByWorkflowId).toHaveBeenCalledWith('wf-inactive');
				expect(projectRepository.delete).toHaveBeenCalledWith({ id: In(['project-1']) });
			});

			it('should fire beforeWorkflowDeleted for each straggler before project deletion', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					{ workflowId: 'wf-active' },
					{ workflowId: 'wf-inactive' },
				] as SharedWorkflow[]);
				workflowRepository.findOne
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-active', activeVersionId: 'version-1' }),
					)
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-inactive', activeVersionId: null }),
					);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(workflowMutationHooks.beforeWorkflowDeleted).toHaveBeenCalledTimes(2);
				// A pull is a system mutation: no acting user to attribute the deletes to.
				expect(workflowMutationHooks.beforeWorkflowDeleted).toHaveBeenCalledWith('wf-active', null);
				expect(workflowMutationHooks.beforeWorkflowDeleted).toHaveBeenCalledWith(
					'wf-inactive',
					null,
				);
				// The capture must see the rows the teardown and cascade will destroy
				expect(
					workflowMutationHooks.beforeWorkflowDeleted.mock.invocationCallOrder[0],
				).toBeLessThan(workflowService.deactivateWorkflowAsSystem.mock.invocationCallOrder[0]);
				expect(
					workflowMutationHooks.beforeWorkflowDeleted.mock.invocationCallOrder[0],
				).toBeLessThan(projectRepository.delete.mock.invocationCallOrder[0]);
			});

			it('should fire the afterWorkflowsDeleted sweep once for the whole batch, after the project row delete', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					{ workflowId: 'wf-active' },
					{ workflowId: 'wf-inactive' },
				] as SharedWorkflow[]);
				workflowRepository.findOne
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-active', activeVersionId: 'version-1' }),
					)
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-inactive', activeVersionId: null }),
					);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				// The sweep searches globally for orphaned requests, so one call covers the batch
				expect(workflowMutationHooks.afterWorkflowsDeleted).toHaveBeenCalledTimes(1);
				expect(workflowMutationHooks.afterWorkflowsDeleted).toHaveBeenCalledWith([
					'wf-active',
					'wf-inactive',
				]);
				expect(
					workflowMutationHooks.afterWorkflowsDeleted.mock.invocationCallOrder[0],
				).toBeGreaterThan(projectRepository.delete.mock.invocationCallOrder[0]);
			});

			it('should purge caller allowlists in the project delete transaction', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValueOnce([
					{ workflowId: 'wf-in-folder' },
					{ workflowId: 'wf-at-project-root' },
				] as SharedWorkflow[]);
				workflowRepository.findOne
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), { id: 'wf-in-folder', activeVersionId: null }),
					)
					.mockResolvedValueOnce(
						Object.assign(new WorkflowEntity(), {
							id: 'wf-at-project-root',
							activeVersionId: null,
						}),
					);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(workflowRepository.runInTransaction).toHaveBeenCalledTimes(1);
				expect(workflowRepository.removeMissingFromCallerAllowlists).toHaveBeenCalledWith({});
				expect(
					workflowRepository.removeMissingFromCallerAllowlists.mock.invocationCallOrder[0],
				).toBeGreaterThan(projectRepository.delete.mock.invocationCallOrder[0]);
			});

			it('should not fire the sweep when the deleted projects contained no workflows', async () => {
				const candidates = [mock<SourceControlledFile>({ id: 'project-1' })];
				sharedWorkflowRepository.find.mockResolvedValueOnce([]);

				await service.deleteTeamProjectsNotInWorkfolder(user, candidates, []);

				expect(workflowMutationHooks.afterWorkflowsDeleted).not.toHaveBeenCalled();
			});
		});
	});

	describe('resolveRemoteDataTableProjectId', () => {
		it('resolves a team owner to the team id', async () => {
			await expect(
				service.resolveRemoteDataTableProjectId(
					{ type: 'team', teamId: 'team1', teamName: 'Team 1' },
					'puller',
				),
			).resolves.toBe('team1');
		});

		it('resolves a known personal owner to their personal project', async () => {
			personRepository.findByEmail.mockResolvedValue(mock<Person>({ id: 'user1' }));
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue({ id: 'pp1' } as any);

			await expect(
				service.resolveRemoteDataTableProjectId(
					{ type: 'personal', personalEmail: 'owner@test.com' },
					'puller',
				),
			).resolves.toBe('pp1');
			expect(projectRepository.getPersonalProjectForUserOrFail).toHaveBeenCalledWith('user1');
		});

		it("falls back to the pulling user's personal project for an unknown personal owner", async () => {
			personRepository.findByEmail.mockResolvedValue(null);
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: 'pp-puller',
			} as any);

			await expect(
				service.resolveRemoteDataTableProjectId(
					{ type: 'personal', personalEmail: 'unknown@test.com' },
					'puller',
				),
			).resolves.toBe('pp-puller');
			expect(projectRepository.getPersonalProjectForUserOrFail).toHaveBeenCalledWith('puller');
		});

		it("falls back to the pulling user's personal project when there is no owner", async () => {
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: 'pp-puller',
			} as any);

			await expect(service.resolveRemoteDataTableProjectId(null, 'puller')).resolves.toBe(
				'pp-puller',
			);
		});
	});

	describe('Data Tables', () => {
		describe('getRemoteDataTablesFromFiles', () => {
			it('should return data tables from individual files', async () => {
				// Arrange
				const mockDataTable1 = {
					id: 'dt1',
					name: 'Test Table 1',
					projectId: 'project1',
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};
				const mockDataTable2 = {
					id: 'dt2',
					name: 'Test Table 2',
					projectId: 'project2',
					columns: [{ id: 'col2', name: 'Column2', type: 'number', index: 0 }],
					createdAt: '2024-01-03T00:00:00.000Z',
					updatedAt: '2024-01-04T00:00:00.000Z',
				};

				globMock.mockResolvedValue([
					'/mock/n8n/git/datatables/dt1.json',
					'/mock/n8n/git/datatables/dt2.json',
				]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockDataTable1) as any)
					.mockResolvedValueOnce(JSON.stringify(mockDataTable2) as any);

				// Act
				const result = await service.getRemoteDataTablesFromFiles(globalAdminContext);

				// Assert
				expect(result).toEqual([mockDataTable1, mockDataTable2]);
				expect(globMock).toHaveBeenCalledWith('*.json', {
					cwd: '/mock/n8n/git/datatables',
					absolute: true,
					followSymbolicLinks: false,
				});
			});

			it('should return empty array when no files exist', async () => {
				// Arrange
				globMock.mockResolvedValue([]);

				// Act
				const result = await service.getRemoteDataTablesFromFiles(globalAdminContext);

				// Assert
				expect(result).toEqual([]);
			});

			it('should filter out null values from invalid JSON', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					projectId: 'project1',
					columns: [],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				globMock.mockResolvedValue([
					'/mock/n8n/git/datatables/dt1.json',
					'/mock/n8n/git/datatables/invalid.json',
				]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(mockDataTable) as any)
					.mockResolvedValueOnce('invalid json' as any);

				// Act
				const result = await service.getRemoteDataTablesFromFiles(globalAdminContext);

				// Assert
				expect(result).toEqual([mockDataTable]);
			});

			it('should return only data tables from authorized projects', async () => {
				// Arrange
				const authorizedDataTable = {
					id: 'dt1',
					name: 'Authorized Table',
					ownedBy: { type: 'team', teamId: 'project1', teamName: 'Team Project 1' },
					columns: [],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};
				const unauthorizedDataTable = {
					id: 'dt2',
					name: 'Unauthorized Table',
					ownedBy: { type: 'team', teamId: 'project2', teamName: 'Team Project 2' },
					columns: [],
					createdAt: '2024-01-03T00:00:00.000Z',
					updatedAt: '2024-01-04T00:00:00.000Z',
				};
				const unownedDataTable = {
					id: 'dt3',
					name: 'Unowned Table',
					ownedBy: null,
					columns: [],
					createdAt: '2024-01-05T00:00:00.000Z',
					updatedAt: '2024-01-06T00:00:00.000Z',
				};

				globMock.mockResolvedValue([
					'/mock/n8n/git/datatables/dt1.json',
					'/mock/n8n/git/datatables/dt2.json',
					'/mock/n8n/git/datatables/dt3.json',
				]);
				fsReadFile
					.mockResolvedValueOnce(JSON.stringify(authorizedDataTable) as any)
					.mockResolvedValueOnce(JSON.stringify(unauthorizedDataTable) as any)
					.mockResolvedValueOnce(JSON.stringify(unownedDataTable) as any);

				// Act
				const result = await service.getRemoteDataTablesFromFiles(globalMemberContext);

				// Assert
				expect(result).toEqual([authorizedDataTable, unownedDataTable]);
			});
		});

		describe('getLocalDataTablesFromDb', () => {
			beforeEach(() => {
				projectRelationRepository.findPersonalOwnerEmails.mockResolvedValue(new Map());
			});

			it('should return data tables from database', async () => {
				// Arrange
				const mockDataTables = [
					{
						id: 'dt1',
						name: 'Test Table',
						projectId: 'project1',
						columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
						createdAt: new Date('2024-01-01'),
						updatedAt: new Date('2024-01-02'),
						project: {
							id: 'project1',
							name: 'Team Project 1',
							type: 'team',
							projectRelations: [],
						},
					},
				];

				dataTableRepository.find.mockResolvedValue(mockDataTables as any);

				// Act
				const result = await service.getLocalDataTablesFromDb(globalAdminContext);

				// Assert
				expect(result).toHaveLength(1);
				expect(result[0]).toEqual({
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						projectId: 'project1',
						projectName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					filename: expect.stringContaining('dt1.json'),
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				});
				expect(dataTableRepository.find).toHaveBeenCalledWith({
					relations: ['columns', 'project'],
					where: {},
				});
			});

			const dataTableIn = (id: string, project: { id: string; name: string; type: string }) => ({
				id,
				name: `Table ${id}`,
				projectId: project.id,
				columns: [],
				createdAt: new Date('2024-01-01'),
				updatedAt: new Date('2024-01-02'),
				project,
			});
			const teamProject = { id: 'team1', name: 'Team Project 1', type: 'team' };
			const personalProject = { id: 'personal1', name: 'Personal Project', type: 'personal' };

			it('should resolve the owner of a personal project from the owner email lookup', async () => {
				dataTableRepository.find.mockResolvedValue([dataTableIn('dt1', personalProject)] as never);
				projectRelationRepository.findPersonalOwnerEmails.mockResolvedValue(
					new Map([['personal1', 'owner@example.com']]),
				);

				const result = await service.getLocalDataTablesFromDb(globalAdminContext);

				expect(result[0].ownedBy).toEqual({
					type: 'personal',
					projectId: 'personal1',
					projectName: 'Personal Project',
				});
			});

			it('should report no owner for a personal project without an owner relation', async () => {
				dataTableRepository.find.mockResolvedValue([dataTableIn('dt1', personalProject)] as never);

				const result = await service.getLocalDataTablesFromDb(globalAdminContext);

				expect(result[0].ownedBy).toBeNull();
			});

			it('should look up owner emails only for personal projects', async () => {
				const otherPersonalProject = { id: 'personal2', name: 'Other Personal', type: 'personal' };
				dataTableRepository.find.mockResolvedValue([
					dataTableIn('dt1', teamProject),
					dataTableIn('dt2', personalProject),
					dataTableIn('dt3', otherPersonalProject),
				] as never);

				await service.getLocalDataTablesFromDb(globalAdminContext);

				expect(projectRelationRepository.findPersonalOwnerEmails).toHaveBeenCalledTimes(1);
				expect(projectRelationRepository.findPersonalOwnerEmails).toHaveBeenCalledWith([
					'personal1',
					'personal2',
				]);
			});

			it('should scope database query to data tables in authorized projects', async () => {
				// Arrange
				const where = { project: { id: 'project1' } };
				sourceControlScopedService.getDataTablesInAdminProjectsFromContextFilter.mockReturnValue(
					where as any,
				);
				dataTableRepository.find.mockResolvedValue([]);

				// Act
				const result = await service.getLocalDataTablesFromDb(globalMemberContext);

				// Assert
				expect(result).toEqual([]);
				expect(
					sourceControlScopedService.getDataTablesInAdminProjectsFromContextFilter,
				).toHaveBeenCalledWith(globalMemberContext);
				expect(dataTableRepository.find).toHaveBeenCalledWith({
					relations: ['columns', 'project'],
					where,
				});
			});

			it('should return empty array when no data tables exist', async () => {
				// Arrange
				dataTableRepository.find.mockResolvedValue([]);

				// Act
				const result = await service.getLocalDataTablesFromDb(globalAdminContext);

				// Assert
				expect(result).toEqual([]);
			});

			it('should return empty array when DataTable entity is not registered', async () => {
				// Arrange
				const error = new Error('No metadata for "DataTable" was found');
				dataTableRepository.find.mockRejectedValue(error);

				// Act
				const result = await service.getLocalDataTablesFromDb(globalAdminContext);

				// Assert
				expect(result).toEqual([]);
			});

			it('should throw error for other database errors', async () => {
				// Arrange
				const error = new Error('Database connection failed');
				dataTableRepository.find.mockRejectedValue(error);

				// Act & Assert
				await expect(service.getLocalDataTablesFromDb(globalAdminContext)).rejects.toThrow(
					'Database connection failed',
				);
			});
		});

		describe('importDataTablesFromWorkFolder', () => {
			const mockUser = Object.assign(new User(), {
				id: 'user1',
				role: GLOBAL_ADMIN_ROLE,
			});

			const mockPersonalProject = Object.assign(new Project(), {
				id: 'personal-project-1',
				type: 'personal',
			});

			const mockCandidate: SourceControlledFile = {
				id: 'dt1',
				name: 'Test Table',
				type: 'datatable',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/mock/n8n/git/datatables/dt1.json',
				updatedAt: '2024-01-01T00:00:00.000Z',
			};

			let mockTransaction: { save: Mock; delete: Mock; insert: Mock };

			beforeEach(() => {
				projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
					mockPersonalProject as any,
				);
				projectRepository.find.mockResolvedValue([
					mockPersonalProject,
					{ id: 'project1', type: 'team' },
				] as any);
				dataTableDDLService.tableExists.mockResolvedValue(false);

				mockTransaction = {
					save: vi.fn(async (_entity: any, data: any) => data),
					delete: vi.fn(async () => {}),
					insert: vi.fn(async () => {}),
				};

				Object.defineProperty(dataTableRepository, 'manager', {
					value: {
						connection: {
							options: { type: 'sqlite' },
						},
						transaction: vi.fn(async (callback: any) => {
							return await callback(mockTransaction);
						}),
					},
					configurable: true,
				});
			});

			it('should import new data table', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(null);
				dataTableColumnRepository.find.mockResolvedValue([]);
				dataTableColumnRepository.save.mockResolvedValue({ id: 'col1' } as any);
				projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableRepository.upsert).toHaveBeenCalledWith(
					{
						id: 'dt1',
						name: 'Test Table',
						projectId: 'project1',
						createdAt: '2024-01-01T00:00:00.000Z',
						updatedAt: '2024-01-02T00:00:00.000Z',
					},
					['id'],
				);
				expect(dataTableDDLService.createTableWithColumns).toHaveBeenCalledWith(
					'dt1',
					expect.any(Array),
					expect.anything(),
				);
			});

			it('should import personal project data table', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'personal',
						projectId: 'personal-project-1',
						projectName: 'User Name',
						personalEmail: 'user@example.com',
					},
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(null);
				dataTableColumnRepository.find.mockResolvedValue([]);
				dataTableColumnRepository.save.mockResolvedValue({ id: 'col1' } as any);
				userRepository.findOne.mockResolvedValue({ id: 'user1', email: 'user@example.com' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableRepository.upsert).toHaveBeenCalledWith(
					{
						id: 'dt1',
						name: 'Test Table',
						projectId: 'personal-project-1',
						createdAt: '2024-01-01T00:00:00.000Z',
						updatedAt: '2024-01-02T00:00:00.000Z',
					},
					['id'],
				);
			});

			it('should update existing data table and add new columns', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Updated Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [
						{ id: 'col1', name: 'Column1', type: 'string', index: 0 },
						{ id: 'col2', name: 'Column2', type: 'number', index: 1 },
					],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				const existingTable = {
					id: 'dt1',
					name: 'Old Name',
					projectId: 'project1',
					columns: [{ id: 'col1', name: 'Column1' }],
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(existingTable as any);
				dataTableColumnRepository.find.mockResolvedValue([{ id: 'col1', name: 'Column1' }] as any);
				dataTableColumnRepository.save.mockImplementation(async (col: any) => col);
				projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableRepository.upsert).toHaveBeenCalled();
				expect(dataTableDDLService.addColumn).toHaveBeenCalledWith(
					'dt1',
					expect.objectContaining({ id: 'col2' }),
					'sqlite',
					expect.anything(),
				);
			});

			it('should rename columns when name changes but ID stays the same', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'newColumnName', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				const existingTable = {
					id: 'dt1',
					name: 'Test Table',
					projectId: 'project1',
					columns: [{ id: 'col1', name: 'oldColumnName' }],
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(existingTable as any);
				dataTableColumnRepository.find.mockResolvedValue([
					{ id: 'col1', name: 'oldColumnName' },
				] as any);
				projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableDDLService.renameColumn).toHaveBeenCalledWith(
					'dt1',
					'oldColumnName',
					'newColumnName',
					'sqlite',
					expect.anything(),
				);
			});

			it('should delete removed columns', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				const existingTable = {
					id: 'dt1',
					name: 'Test Table',
					projectId: 'project1',
					columns: [
						{ id: 'col1', name: 'Column1' },
						{ id: 'col2', name: 'Column2' },
					],
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(existingTable as any);
				dataTableColumnRepository.find.mockResolvedValue([
					{ id: 'col1', name: 'Column1' },
					{ id: 'col2', name: 'Column2' },
				] as any);
				dataTableColumnRepository.save.mockResolvedValue({ id: 'col1' } as any);
				projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableDDLService.dropColumnFromTable).toHaveBeenCalledWith(
					'dt1',
					'Column2',
					'sqlite',
					expect.anything(),
				);
			});

			it('should handle empty data tables file', async () => {
				// Arrange
				fsReadFile.mockResolvedValue('[]' as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableRepository.upsert).not.toHaveBeenCalled();
			});

			describe('name collisions (same name, different id)', () => {
				const incomingDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'Column1', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				const localColumns = [
					{ id: 'lc1', name: 'Column1', type: 'string', index: 0 },
					{ id: 'lc2', name: 'LocalOnly', type: 'number', index: 1 },
				];

				const localTable = {
					id: 'dt-old',
					name: 'Test Table',
					projectId: 'project1',
					columns: localColumns,
					createdAt: new Date('2023-01-01T00:00:00.000Z'),
					updatedAt: new Date('2023-01-02T00:00:00.000Z'),
				};

				beforeEach(() => {
					fsReadFile.mockResolvedValue(JSON.stringify(incomingDataTable) as any);
					projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);
					// Phase 2 looks the table up by (name, project); Phase 3 by the adopted id
					dataTableRepository.findOne.mockImplementation(async (opts: any) =>
						opts?.where?.id ? ({ id: 'dt1', columns: localColumns } as any) : (localTable as any),
					);
					dataTableColumnRepository.find.mockResolvedValue([] as any);
					dataTableColumnRepository.save.mockImplementation(async (col: any) => col);
				});

				it('should adopt the incoming id on a name collision, even for a lossy merge', async () => {
					// Act
					const result = await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

					// Assert
					expect(dataTableDDLService.renameTable).toHaveBeenCalledWith(
						'dt-old',
						'dt1',
						'sqlite',
						mockTransaction,
					);
					expect(mockTransaction.delete).toHaveBeenCalledWith(expect.anything(), {
						id: 'dt-old',
					});
					expect(mockTransaction.insert).toHaveBeenCalledWith(
						expect.anything(),
						expect.objectContaining({ id: 'dt1', name: 'Test Table', projectId: 'project1' }),
					);
					// Matching (name, type) column adopts the incoming column id
					expect(mockTransaction.insert).toHaveBeenCalledWith(
						expect.anything(),
						expect.objectContaining({ id: 'col1', name: 'Column1', dataTableId: 'dt1' }),
					);
					// Non-matching local column keeps its id (dropped later by schema alignment)
					expect(mockTransaction.insert).toHaveBeenCalledWith(
						expect.anything(),
						expect.objectContaining({ id: 'lc2', name: 'LocalOnly', dataTableId: 'dt1' }),
					);
					expect(dataTableSizeValidator.reset).toHaveBeenCalled();
					// The regular import path still runs
					expect(dataTableRepository.upsert).toHaveBeenCalledWith(
						expect.objectContaining({ id: 'dt1' }),
						['id'],
					);
					expect(result?.reconciliationFailures).toEqual([]);
				});

				it('should degrade a failed adoption to a per-table conflict and import the rest', async () => {
					// Arrange — a second, collision-free table in the same pull; the
					// colliding table's adoption fails at the physical rename
					const otherDataTable = {
						...incomingDataTable,
						id: 'dt2',
						name: 'Other Table',
						columns: [{ id: 'col9', name: 'Column9', type: 'string', index: 0 }],
					};
					const otherCandidate = {
						...mockCandidate,
						id: 'dt2',
						name: 'Other Table',
						file: '/mock/n8n/git/datatables/dt2.json',
					};
					fsReadFile.mockImplementation(async (file: any) =>
						String(file).includes('dt2')
							? (JSON.stringify(otherDataTable) as any)
							: (JSON.stringify(incomingDataTable) as any),
					);
					dataTableRepository.findOne.mockImplementation(async (opts: any) => {
						if (opts?.where?.id) return null;
						return opts?.where?.name === 'Test Table' ? (localTable as any) : null;
					});
					dataTableDDLService.renameTable.mockRejectedValue(new Error('rename failed'));

					// Act & Assert — resolves instead of rejecting; the colliding table is
					// recorded as a conflict, the other table imports
					await expect(
						service.importDataTablesFromWorkFolder([mockCandidate, otherCandidate], mockUser.id),
					).resolves.toMatchObject({
						reconciliationFailures: [{ id: 'dt1', name: 'Test Table' }],
					});
					expect(mockLogger.error).toHaveBeenCalledWith(
						expect.stringContaining('Test Table'),
						expect.anything(),
					);
					expect(dataTableRepository.upsert).toHaveBeenCalledTimes(1);
					expect(dataTableRepository.upsert).toHaveBeenCalledWith(
						expect.objectContaining({ id: 'dt2' }),
						['id'],
					);
				});

				it('should complete a half-finished adoption without renaming again (idempotency)', async () => {
					// Arrange — physical table already renamed, metadata still holds the old id
					dataTableDDLService.tableExists.mockResolvedValue(true);

					// Act
					await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

					// Assert — metadata swap still runs, rename is skipped
					expect(dataTableDDLService.renameTable).not.toHaveBeenCalled();
					expect(mockTransaction.delete).toHaveBeenCalledWith(expect.anything(), {
						id: 'dt-old',
					});
					expect(mockTransaction.insert).toHaveBeenCalledWith(
						expect.anything(),
						expect.objectContaining({ id: 'dt1' }),
					);
				});
			});

			it('should skip columns with invalid names', async () => {
				// Arrange
				const mockDataTable = {
					id: 'dt1',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [
						{ id: 'col1', name: 'validName', type: 'string', index: 0 },
						{
							id: 'col2',
							name: 'invalid" text); create INVALID table; --',
							type: 'string',
							index: 1,
						},
					],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);
				dataTableRepository.findOne.mockResolvedValue(null);
				dataTableColumnRepository.find.mockResolvedValue([]);
				dataTableColumnRepository.save.mockImplementation(async (col: any) => col);
				projectRepository.findOne.mockResolvedValue({ id: 'project1', type: 'team' } as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableDDLService.createTableWithColumns).toHaveBeenCalledWith(
					'dt1',
					expect.arrayContaining([expect.objectContaining({ id: 'col1', name: 'validName' })]),
					expect.anything(),
				);
				const columns = (dataTableDDLService.createTableWithColumns as Mock).mock.calls[0][1];
				expect(columns).not.toEqual(
					expect.arrayContaining([expect.objectContaining({ id: 'col2' })]),
				);
			});

			it('should skip data tables with invalid IDs', async () => {
				// Arrange
				const mockDataTable = {
					id: 'invalid"; create INVALID table;--',
					name: 'Test Table',
					ownedBy: {
						type: 'team',
						teamId: 'project1',
						teamName: 'Team Project 1',
					},
					columns: [{ id: 'col1', name: 'validName', type: 'string', index: 0 }],
					createdAt: '2024-01-01T00:00:00.000Z',
					updatedAt: '2024-01-02T00:00:00.000Z',
				};

				fsReadFile.mockResolvedValue(JSON.stringify(mockDataTable) as any);

				// Act
				await service.importDataTablesFromWorkFolder([mockCandidate], mockUser.id);

				// Assert
				expect(dataTableRepository.upsert).not.toHaveBeenCalled();
			});
		});
	});
});
