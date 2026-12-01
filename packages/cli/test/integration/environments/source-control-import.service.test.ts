import type { SourceControlledFile } from '@n8n/api-types';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	createWorkflowWithHistory,
	randomCredentialPayload,
	setActiveVersion,
	testDb,
	testModules,
	mockInstance,
} from '@n8n/backend-test-utils';
import {
	type CredentialsEntity,
	CredentialsRepository,
	type Folder,
	generateNanoId,
	type Project,
	type TagEntity,
	TagRepository,
	type Person,
	type User,
	VariablesRepository,
	type WorkflowEntity,
	WorkflowRepository,
	WorkflowTagMappingRepository,
	WorkflowHistoryRepository,
	WorkflowDependencyRepository,
} from '@n8n/db';
import {
	FolderRepository,
	PersonRepository,
	ProjectRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	UserRepository,
	WorkflowPublishedVersionRepository,
} from '@n8n/db';
import type { NodesConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import * as fastGlob from 'fast-glob';
import { Cipher } from 'n8n-core';
import type { InstanceSettings } from 'n8n-core';
import * as utils from 'n8n-workflow';
import { NodeConnectionTypes, type INode, type INodeType } from 'n8n-workflow';
import { nanoid } from 'nanoid';
import { readFile } from 'node:fs/promises';
import type { Mock, Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { CredentialsService } from '@/credentials/credentials.service';
import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import type { IWorkflowToImport } from '@/interfaces';
import { SourceControlContextFactory } from '@/modules/source-control.ee/source-control-context.factory';
import { SourceControlImportService } from '@/modules/source-control.ee/source-control-import.service.ee';
import { SourceControlScopedService } from '@/modules/source-control.ee/source-control-scoped.service';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import type { ExportableCredential } from '@/modules/source-control.ee/types/exportable-credential';
import { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';
import type { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { createAgent } from '@test-integration/db/agents';
import { createFolder } from '@test-integration/db/folders';
import { assignTagToWorkflow, createTag } from '@test-integration/db/tags';
import { createVariable } from '@test-integration/db/variables';
import { retryUntil } from '@test-integration/retry-until';
import { initNodeTypes } from '@test-integration/utils';
import { loadNodesFromDist } from '@test-integration/utils/node-types-data';

import {
	createCredentials,
	saveCredential,
	shareCredentialWithProjects,
} from '../shared/db/credentials';
import { createAdmin, createMember, createOwner, getGlobalOwner } from '../shared/db/users';

vi.mock('fast-glob');

// `readFile` must be mocked at the module level: the service imports it as a named binding
// (`import { readFile } from 'node:fs/promises'`), which `vi.spyOn` on a default/namespace import
// can't intercept under Vitest. Keep the other fs/promises exports real.
vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	const readFile = vi.fn(actual.readFile);
	return { ...actual, readFile, default: { ...actual, readFile } };
});

describe('SourceControlImportService', () => {
	let credentialsRepository: CredentialsRepository;
	let projectRepository: ProjectRepository;
	let sharedCredentialsRepository: SharedCredentialsRepository;
	let sharedWorkflowRepository: SharedWorkflowRepository;
	let userRepository: UserRepository;
	let folderRepository: FolderRepository;
	let variablesRepository: VariablesRepository;
	let service: SourceControlImportService;
	let workflowRepository: WorkflowRepository;
	let tagRepository: TagRepository;
	let workflowTagMappingRepository: WorkflowTagMappingRepository;
	let workflowHistoryRepository: WorkflowHistoryRepository;
	let workflowHistoryService: WorkflowHistoryService;
	let sourceControlContextFactory: SourceControlContextFactory;
	let sourceControlScopedService: SourceControlScopedService;
	let mockPolicyEnforcementService: Mocked<PolicyEnforcementService>;

	const cipher = mockInstance(Cipher);
	// Keep the publication outbox from draining in the background after a test publishes.
	mockInstance(WorkflowPublicationNotifier);
	const mockFileData = new Map<string, string>();

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();

		credentialsRepository = Container.get(CredentialsRepository);
		projectRepository = Container.get(ProjectRepository);
		sharedCredentialsRepository = Container.get(SharedCredentialsRepository);
		sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
		userRepository = Container.get(UserRepository);
		folderRepository = Container.get(FolderRepository);
		variablesRepository = Container.get(VariablesRepository);
		workflowRepository = Container.get(WorkflowRepository);
		tagRepository = Container.get(TagRepository);
		workflowTagMappingRepository = Container.get(WorkflowTagMappingRepository);
		workflowHistoryRepository = Container.get(WorkflowHistoryRepository);
		workflowHistoryService = Container.get(WorkflowHistoryService);
		sourceControlContextFactory = Container.get(SourceControlContextFactory);
		sourceControlScopedService = Container.get(SourceControlScopedService);
		mockPolicyEnforcementService = mock<PolicyEnforcementService>();
		mockPolicyEnforcementService.hasChecksFor.mockReturnValue(true);
		// The repository verifies the token, so it has to be a real one. With no backend
		// registered the real service clears everything, which is what a default pull does.
		mockPolicyEnforcementService.enforceContentImport.mockImplementation(
			async (context, actor) =>
				await Container.get(PolicyEnforcementService).enforceContentImport(context, actor),
		);
		service = createService(mock());
	});

	const createService = (
		credentialsService: CredentialsService,
		workflowService: WorkflowService = mock(),
	) => {
		const nodeTypes = mock<NodeTypes>();
		nodeTypes.getByNameAndVersion.mockImplementation((type) =>
			Object.assign(mock<INodeType>(), {
				description: {
					deprecated: type === 'n8n-nodes-base.function' ? true : undefined,
					properties: [{ displayName: 'Code', name: 'functionCode', type: 'string', default: '' }],
				},
			}),
		);
		return new SourceControlImportService(
			mock(),
			mock(),
			mock(),
			credentialsRepository,
			projectRepository,
			mock(),
			tagRepository,
			sharedWorkflowRepository,
			sharedCredentialsRepository,
			userRepository,
			Container.get(PersonRepository),
			variablesRepository,
			workflowRepository,
			workflowTagMappingRepository,
			workflowService,
			credentialsService,
			mock(),
			folderRepository,
			mock<InstanceSettings>({ n8nFolder: '/some-path' }),
			sourceControlContextFactory,
			sourceControlScopedService,
			workflowHistoryService,
			mock(),
			mock(),
			mock(),
			mock(), // redactionEnforcementService
			mockPolicyEnforcementService,
			mock(), // dataTableSizeValidator
			Container.get(WorkflowPublishedVersionRepository),
			mock(), // executionPersistence
			mock(), // workflowPublishGuard
			mock(), // workflowMutationHooks
			Container.get(WorkflowFinderService),
			new DeprecatedNodesValidationService(
				mock(),
				mock<NodesConfig>({ blockDeprecated: true }),
				nodeTypes,
			),
			Container.get(WorkflowIndexService),
		);
	};

	afterEach(async () => {
		await testDb.truncate([
			'WorkflowPublishHistory',
			'WorkflowHistory',
			'SharedWorkflow',
			'WorkflowTagMapping',
			'SharedCredentials',
			'WorkflowEntity',
			'CredentialsEntity',
			'TagEntity',
			'Variables',
		]);

		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('getRemoteVersionIdsFromFiles()', () => {
		const mockWorkflow1File = '/mock/workflow1.json';
		const mockWorkflow2File = '/mock/workflow2.json';
		const mockWorkflow3File = '/mock/workflow3.json';
		const mockWorkflow4File = '/mock/workflow4.json';
		const mockWorkflow5File = '/mock/workflow5.json';

		const mockWorkflow1Data: Partial<IWorkflowToImport> = {
			id: 'workflow1',
			versionId: 'v1',
			name: 'Test Workflow',
			owner: {
				type: 'personal',
				personalEmail: 'someuser@example.com',
			},
		};
		const mockWorkflow2Data: Partial<IWorkflowToImport> = {
			id: 'workflow2',
			versionId: 'v1',
			name: 'Test Workflow',
			owner: {
				type: 'team',
				teamId: 'team1',
				teamName: 'Team 1',
			},
		};
		const mockWorkflow3Data: Partial<IWorkflowToImport> = {
			id: 'workflow3',
			versionId: 'v1',
			name: 'Test Workflow',
			owner: {
				type: 'team',
				teamId: 'team2',
				teamName: 'Team 2',
			},
		};
		const mockWorkflow4Data: Partial<IWorkflowToImport> = {
			id: 'workflow4',
			versionId: 'v1',
			name: 'Test Workflow',
			owner: {
				type: 'personal',
				personalEmail: 'someotheruser@example.com',
			},
		};
		const mockWorkflow5Data: Partial<IWorkflowToImport> = {
			id: 'workflow5',
			versionId: 'v1',
			name: 'Test Workflow',
			owner: {
				type: 'team',
				teamId: 'team1',
				teamName: 'Team 1',
			},
		};

		const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
		const fsReadFile = vi.mocked(readFile);

		let globalAdmin: Person;
		let globalOwner: Person;
		let globalMember: Person;
		let teamAdmin: Person;
		let team1: Project;

		beforeEach(async () => {
			[globalAdmin, globalOwner, globalMember, teamAdmin] = await Promise.all([
				createAdmin(),
				createOwner(),
				createMember(),
				createMember(),
			]);

			team1 = await createTeamProject('Team 1', teamAdmin);
		});

		beforeEach(async () => {
			globMock.mockImplementation(async () => [
				mockWorkflow1File,
				mockWorkflow2File,
				mockWorkflow3File,
				mockWorkflow4File,
				mockWorkflow5File,
			]);

			fsReadFile.mockImplementation(async (path) => {
				// Check if this file has mock data in the map (used by some tests)
				const pathStr = typeof path === 'string' ? path : path.toString();
				if (mockFileData.has(pathStr)) {
					return mockFileData.get(pathStr)!;
				}

				// Otherwise use the predefined mock data
				switch (pathStr) {
					case mockWorkflow1File:
						return JSON.stringify({
							...mockWorkflow1Data,
							owner: {
								type: 'personal',
								personalEmail: teamAdmin.email,
							},
						});
					case mockWorkflow2File:
						return JSON.stringify({
							...mockWorkflow2Data,
							owner: {
								type: 'team',
								teamId: team1.id,
								teamName: team1.name,
							},
						});
					case mockWorkflow3File:
						return JSON.stringify(mockWorkflow3Data);
					case mockWorkflow4File:
						return JSON.stringify(mockWorkflow4Data);
					case mockWorkflow5File:
						return JSON.stringify({
							...mockWorkflow5Data,
							owner: {
								type: 'team',
								teamId: team1.id,
								teamName: team1.name,
							},
						});
				}
				throw new Error(`Trying to access invalid file in test: ${pathStr}`);
			});
		});

		it('should show all remote workflows for instance admins', async () => {
			const result = await service.getRemoteVersionIdsFromFiles(
				await sourceControlContextFactory.createContext(globalAdmin),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set(
					[
						mockWorkflow1Data,
						mockWorkflow2Data,
						mockWorkflow3Data,
						mockWorkflow4Data,
						mockWorkflow5Data,
					].map((r) => r.id),
				),
			);
		});

		it('should show all remote workflows for instance owners', async () => {
			const result = await service.getRemoteVersionIdsFromFiles(
				await sourceControlContextFactory.createContext(globalOwner),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set(
					[
						mockWorkflow1Data,
						mockWorkflow2Data,
						mockWorkflow3Data,
						mockWorkflow4Data,
						mockWorkflow5Data,
					].map((r) => r.id),
				),
			);
		});

		it('should return no remote workflows for instance members', async () => {
			const result = await service.getRemoteVersionIdsFromFiles(
				await sourceControlContextFactory.createContext(globalMember),
			);

			expect(result).toBeEmptyArray();
		});

		it('should return only remote workflows that belong to team project', async () => {
			const result = await service.getRemoteVersionIdsFromFiles(
				await sourceControlContextFactory.createContext(teamAdmin),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set([mockWorkflow2Data, mockWorkflow5Data].map((r) => r.id)),
			);
		});
	});

	describe('getLocalVersionIdsFromDb()', () => {
		let instanceOwner: User;
		let projectAdmin: Person;
		let projectMember: Person;
		let teamProjectA: Project;
		let teamProjectB: Project;
		let teamAWorkflows: WorkflowEntity[];
		let teamBWorkflows: WorkflowEntity[];
		let instanceOwnerWorkflows: WorkflowEntity[];
		let projectAdminWorkflows: WorkflowEntity[];
		let projectMemberWorkflows: WorkflowEntity[];

		beforeEach(async () => {
			[instanceOwner, projectAdmin, projectMember, teamProjectA, teamProjectB] = await Promise.all([
				getGlobalOwner(),
				createMember(),
				createMember(),
				createTeamProject(),
				createTeamProject(),
			]);

			await linkUserToProject(projectAdmin, teamProjectA, 'project:admin');
			await linkUserToProject(projectMember, teamProjectA, 'project:editor');
			await linkUserToProject(projectAdmin, teamProjectB, 'project:editor');
			await linkUserToProject(projectMember, teamProjectB, 'project:editor');

			teamAWorkflows = [
				await createWorkflowWithHistory({}, teamProjectA),
				await createWorkflowWithHistory({}, teamProjectA),
				await createWorkflowWithHistory({}, teamProjectA),
			];

			teamBWorkflows = [
				await createWorkflowWithHistory({}, teamProjectB),
				await createWorkflowWithHistory({}, teamProjectB),
				await createWorkflowWithHistory({}, teamProjectB),
			];

			instanceOwnerWorkflows = [
				await createWorkflowWithHistory({}, instanceOwner),
				await createWorkflowWithHistory({}, instanceOwner),
				await createWorkflowWithHistory({}, instanceOwner),
			];

			projectAdminWorkflows = [
				await createWorkflowWithHistory({}, projectAdmin),
				await createWorkflowWithHistory({}, projectAdmin),
				await createWorkflowWithHistory({}, projectAdmin),
			];

			projectMemberWorkflows = [
				await createWorkflowWithHistory({}, projectMember),
				await createWorkflowWithHistory({}, projectMember),
				await createWorkflowWithHistory({}, projectMember),
			];
		});

		describe('if user is an instance owner', () => {
			it('should get all available workflows on the instance', async () => {
				const versions = await service.getLocalVersionIdsFromDb(
					await sourceControlContextFactory.createContext(instanceOwner),
				);

				expect(new Set(versions.map((v) => v.id))).toEqual(
					new Set([
						...teamAWorkflows.map((w) => w.id),
						...teamBWorkflows.map((w) => w.id),
						...instanceOwnerWorkflows.map((w) => w.id),
						...projectAdminWorkflows.map((w) => w.id),
						...projectMemberWorkflows.map((w) => w.id),
					]),
				);
			});
		});

		describe('if user is a project admin of a team project', () => {
			it('should only get all available workflows from the team project', async () => {
				const versions = await service.getLocalVersionIdsFromDb(
					await sourceControlContextFactory.createContext(projectAdmin),
				);

				expect(new Set(versions.map((v) => v.id))).toEqual(
					new Set([...teamAWorkflows.map((w) => w.id)]),
				);
			});
		});

		describe('if user is a project member of a team project', () => {
			it('should not get any workflows', async () => {
				const versions = await service.getLocalVersionIdsFromDb(
					await sourceControlContextFactory.createContext(projectMember),
				);

				expect(versions).toBeEmptyArray();
			});
		});
	});

	describe('getRemoteCredentialsFromFiles()', () => {
		const mockCredential1File = '/mock/credential1.json';
		const mockCredential2File = '/mock/credential2.json';
		const mockCredential3File = '/mock/credential3.json';
		const mockCredential4File = '/mock/credential4.json';
		const mockCredential5File = '/mock/credential5.json';

		const mockCredential1Data: Partial<ExportableCredential> = {
			id: 'credentials1',
			name: 'Test Workflow',
			ownedBy: {
				type: 'personal',
				personalEmail: 'someuser@example.com',
			},
		};
		const mockCredential2Data: Partial<ExportableCredential> = {
			id: 'credentials2',
			name: 'Test Workflow',
			ownedBy: {
				type: 'team',
				teamId: 'team1',
				teamName: 'Team 1',
			},
		};
		const mockCredential3Data: Partial<ExportableCredential> = {
			id: 'credentials3',
			name: 'Test Workflow',
			ownedBy: {
				type: 'team',
				teamId: 'team2',
				teamName: 'Team 2',
			},
		};
		const mockCredential4Data: Partial<ExportableCredential> = {
			id: 'credentials4',
			name: 'Test Workflow',
			ownedBy: {
				type: 'personal',
				personalEmail: 'someotheruser@example.com',
			},
		};
		const mockCredential5Data: Partial<ExportableCredential> = {
			id: 'credentials5',
			name: 'Test Workflow',
			ownedBy: {
				type: 'team',
				teamId: 'team1',
				teamName: 'Team 1',
			},
		};

		const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
		const fsReadFile = vi.mocked(readFile);

		let globalAdmin: Person;
		let globalOwner: Person;
		let globalMember: Person;
		let teamAdmin: Person;
		let team1: Project;

		beforeEach(async () => {
			[globalAdmin, globalOwner, globalMember, teamAdmin] = await Promise.all([
				createAdmin(),
				createOwner(),
				createMember(),
				createMember(),
			]);

			team1 = await createTeamProject('Team 1', teamAdmin);
		});

		beforeEach(async () => {
			globMock.mockImplementation(async () => [
				mockCredential1File,
				mockCredential2File,
				mockCredential3File,
				mockCredential4File,
				mockCredential5File,
			]);

			fsReadFile.mockImplementation(async (path) => {
				switch (path) {
					case mockCredential1File:
						return JSON.stringify({
							...mockCredential1Data,
							ownedBy: {
								type: 'personal',
								personalEmail: teamAdmin.email,
							},
						});
					case mockCredential2File:
						return JSON.stringify({
							...mockCredential2Data,
							ownedBy: {
								type: 'team',
								teamId: team1.id,
								teamName: team1.name,
							},
						});
					case mockCredential3File:
						return JSON.stringify(mockCredential3Data);
					case mockCredential4File:
						return JSON.stringify(mockCredential4Data);
					case mockCredential5File:
						return JSON.stringify({
							...mockCredential5Data,
							ownedBy: {
								type: 'team',
								teamId: team1.id,
								teamName: team1.name,
							},
						});
				}
				throw new Error(`Trying to access invalid file in test: ${path}`);
			});
		});

		it('should show all remote credentials for instance admins', async () => {
			const result = await service.getRemoteCredentialsFromFiles(
				await sourceControlContextFactory.createContext(globalAdmin),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set(
					[
						mockCredential1Data,
						mockCredential2Data,
						mockCredential3Data,
						mockCredential4Data,
						mockCredential5Data,
					].map((r) => r.id),
				),
			);
		});

		it('should show all remote credentials for instance owners', async () => {
			const result = await service.getRemoteCredentialsFromFiles(
				await sourceControlContextFactory.createContext(globalOwner),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set(
					[
						mockCredential1Data,
						mockCredential2Data,
						mockCredential3Data,
						mockCredential4Data,
						mockCredential5Data,
					].map((r) => r.id),
				),
			);
		});

		it('should return no remote credentials for instance members', async () => {
			const result = await service.getRemoteCredentialsFromFiles(
				await sourceControlContextFactory.createContext(globalMember),
			);

			expect(result).toBeEmptyArray();
		});

		it('should return only remote credentials that belong to team project', async () => {
			const result = await service.getRemoteCredentialsFromFiles(
				await sourceControlContextFactory.createContext(teamAdmin),
			);

			expect(new Set(result.map((r) => r.id))).toEqual(
				new Set([mockCredential2Data, mockCredential5Data].map((r) => r.id)),
			);
		});
	});

	describe('getLocalCredentialsFromDb', () => {
		let instanceOwner: User;
		let projectAdmin: Person;
		let projectMember: Person;
		let teamProjectA: Project;
		let teamProjectB: Project;
		let teamACredentials: CredentialsEntity[];
		let teamBCredentials: CredentialsEntity[];

		beforeEach(async () => {
			[instanceOwner, projectAdmin, projectMember, teamProjectA, teamProjectB] = await Promise.all([
				getGlobalOwner(),
				createMember(),
				createMember(),
				createTeamProject(),
				createTeamProject(),
			]);

			await linkUserToProject(projectAdmin, teamProjectA, 'project:admin');
			await linkUserToProject(projectMember, teamProjectA, 'project:editor');
			await linkUserToProject(projectAdmin, teamProjectB, 'project:editor');
			await linkUserToProject(projectMember, teamProjectB, 'project:editor');

			teamACredentials = [
				await createCredentials(
					{
						name: 'credential1',
						data: '',
						type: 'test',
					},
					teamProjectA,
				),
				await createCredentials(
					{
						name: 'credential2',
						data: '',
						type: 'test',
					},
					teamProjectA,
				),
				await createCredentials(
					{
						name: 'credential3',
						data: '',
						type: 'test',
					},
					teamProjectA,
				),
			];

			teamBCredentials = [
				await createCredentials(
					{
						name: 'credential4',
						data: '',
						type: 'test',
					},
					teamProjectB,
				),
				await createCredentials(
					{
						name: 'credential5',
						data: '',
						type: 'test',
					},
					teamProjectB,
				),
				await createCredentials(
					{
						name: 'credential6',
						data: '',
						type: 'test',
					},
					teamProjectB,
				),
			];
		});

		it('should get all available credentials on the instance, for an instance owner', async () => {
			const versions = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			expect(new Set(versions.map((v) => v.id))).toEqual(
				new Set([...teamACredentials.map((w) => w.id), ...teamBCredentials.map((w) => w.id)]),
			);
		});

		it('should leave out credentials whose authorization is still pending', async () => {
			const pending = await createCredentials(
				{ name: 'pending', data: '', type: 'test' },
				teamProjectA,
			);
			await credentialsRepository.update(pending.id, {
				pendingAuthorizationExpiresAt: new Date(Date.now() + 60_000),
			});

			const versions = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			expect(versions.map((v) => v.id)).not.toContain(pending.id);
			expect(versions).toHaveLength(teamACredentials.length + teamBCredentials.length);
		});

		it('should only get all available credentials from the team project, for a project admin', async () => {
			const versions = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(projectAdmin),
			);

			expect(new Set(versions.map((v) => v.id))).toEqual(
				new Set([...teamACredentials.map((w) => w.id)]),
			);
		});

		it('should not get any workflows, for a project member', async () => {
			const versions = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(projectMember),
			);

			expect(versions).toBeEmptyArray();
		});

		it('should include isGlobal flag in returned credentials', async () => {
			// Create a global credential
			const globalCredential = await createCredentials(
				{
					name: 'global-credential',
					data: '',
					type: 'test',
					isGlobal: true,
				},
				teamProjectA,
			);

			// Create a non-global credential
			const nonGlobalCredential = await createCredentials(
				{
					name: 'non-global-credential',
					data: '',
					type: 'test',
					isGlobal: false,
				},
				teamProjectA,
			);

			const credentials = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			const globalCred = credentials.find((c) => c.id === globalCredential.id);
			const nonGlobalCred = credentials.find((c) => c.id === nonGlobalCredential.id);

			expect(globalCred).toBeDefined();
			expect(globalCred?.isGlobal).toBe(true);

			expect(nonGlobalCred).toBeDefined();
			expect(nonGlobalCred?.isGlobal).toBe(false);
		});

		it('should default isGlobal to false when not specified', async () => {
			// Create a credential without specifying isGlobal (should default to false)
			const credential = await createCredentials(
				{
					name: 'credential-without-flag',
					data: '',
					type: 'test',
				},
				teamProjectA,
			);

			const credentials = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			const cred = credentials.find((c) => c.id === credential.id);

			expect(cred).toBeDefined();
			expect(cred?.isGlobal).toBe(false);
		});

		it('should include resolvable fields in returned credentials', async () => {
			const resolvableCredential = await createCredentials(
				{
					name: 'resolvable-credential',
					data: '',
					type: 'test',
					isResolvable: true,
					resolvableAllowFallback: true,
				},
				teamProjectA,
			);

			const staticCredential = await createCredentials(
				{
					name: 'static-credential',
					data: '',
					type: 'test',
				},
				teamProjectA,
			);

			const credentials = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			const resolvableCred = credentials.find((c) => c.id === resolvableCredential.id);
			const staticCred = credentials.find((c) => c.id === staticCredential.id);

			expect(resolvableCred?.isResolvable).toBe(true);
			expect(resolvableCred?.resolvableAllowFallback).toBe(true);

			expect(staticCred?.isResolvable).toBe(false);
			expect(staticCred?.resolvableAllowFallback).toBe(false);
		});

		it('should include required properties in returned credentials', async () => {
			const credentials = await service.getLocalCredentialsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			expect(credentials.length).toBeGreaterThan(0);

			credentials.forEach((credential) => {
				expect(credential).toHaveProperty('id');
				expect(credential).toHaveProperty('name');
				expect(credential).toHaveProperty('type');
				expect(credential).toHaveProperty('data');
				expect(credential).toHaveProperty('filename');
				expect(credential).toHaveProperty('isGlobal');
				expect(typeof credential.isGlobal).toBe('boolean');
			});
		});
	});

	describe('getLocalFoldersAndMappingsFromDb()', () => {
		let instanceOwner: User;
		let projectAdmin: Person;
		let projectMember: Person;
		let teamProjectA: Project;
		let teamProjectB: Project;
		let foldersProjectA: Folder[];
		let foldersProjectB: Folder[];

		beforeEach(async () => {
			[instanceOwner, projectAdmin, projectMember, teamProjectA, teamProjectB] = await Promise.all([
				getGlobalOwner(),
				createMember(),
				createMember(),
				createTeamProject(),
				createTeamProject(),
			]);

			await linkUserToProject(projectAdmin, teamProjectA, 'project:admin');
			await linkUserToProject(projectMember, teamProjectA, 'project:editor');
			await linkUserToProject(projectAdmin, teamProjectB, 'project:editor');
			await linkUserToProject(projectMember, teamProjectB, 'project:editor');

			foldersProjectA = [
				await createFolder(teamProjectA, {
					name: 'folder1',
				}),
				await createFolder(teamProjectA, {
					name: 'folder2',
				}),
				await createFolder(teamProjectA, {
					name: 'folder3',
				}),
			];

			foldersProjectA.push(
				await createFolder(teamProjectA, {
					name: 'folder1.1',
					parentFolder: foldersProjectA[0],
				}),
			);

			foldersProjectB = [
				await createFolder(teamProjectB, {
					name: 'folder1',
				}),
				await createFolder(teamProjectB, {
					name: 'folder2',
				}),
				await createFolder(teamProjectB, {
					name: 'folder3',
				}),
			];

			await createFolder(teamProjectA, { resourceType: 'agent' });
			await createFolder(teamProjectB, { resourceType: 'agent' });
		});

		it('gets only workflow folders on the instance for an instance owner', async () => {
			const folders = await service.getLocalFoldersAndMappingsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			expect(new Set(folders.folders.map((v) => v.id))).toEqual(
				new Set([...foldersProjectA.map((w) => w.id), ...foldersProjectB.map((w) => w.id)]),
			);
		});

		it('gets only workflow folders from an authorized team project for a project admin', async () => {
			const versions = await service.getLocalFoldersAndMappingsFromDb(
				await sourceControlContextFactory.createContext(projectAdmin),
			);

			expect(new Set(versions.folders.map((v) => v.id))).toEqual(
				new Set([...foldersProjectA.map((w) => w.id)]),
			);
		});

		it('should not get any folders, for a project member', async () => {
			const versions = await service.getLocalFoldersAndMappingsFromDb(
				await sourceControlContextFactory.createContext(projectMember),
			);

			expect(versions.folders).toBeEmptyArray();
		});
	});

	describe('getRemoteTagsAndMappingsFromFile()', () => {
		const mockTagsFile = '/mock/tags.json';

		const mockTagData: {
			tags: Array<{ id: string; name: string }>;
			mappings: Array<{ workflowId: string; tagId: string }>;
		} = {
			tags: [
				{
					id: 'tag1',
					name: 'Tag 1',
				},
				{
					id: 'tag2',
					name: 'Tag 2',
				},
				{
					id: 'tag3',
					name: 'Tag 3',
				},
			],
			mappings: [
				{
					tagId: 'tag1',
					workflowId: 'wf1',
				},
				{
					tagId: 'tag2',
					workflowId: 'wf2',
				},
				{
					tagId: 'tag3',
					workflowId: 'wf3',
				},
				{
					tagId: 'tag1',
					workflowId: 'wf4',
				},
				{
					tagId: 'tag2',
					workflowId: 'wf5',
				},
			],
		};

		const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
		const fsReadFile = vi.mocked(readFile);

		let globalAdmin: Person;
		let globalOwner: Person;
		let globalMember: Person;
		let teamAdmin: Person;
		let team1: Project;
		let team2: Project;
		let workflowTeam1: WorkflowEntity[];

		beforeEach(async () => {
			[globalAdmin, globalOwner, globalMember, teamAdmin] = await Promise.all([
				createAdmin(),
				createOwner(),
				createMember(),
				createMember(),
			]);

			globMock.mockResolvedValue([mockTagsFile]);

			fsReadFile.mockResolvedValue(JSON.stringify(mockTagData));

			[team1, team2] = [
				await createTeamProject('Team 1', teamAdmin),
				await createTeamProject('Team 2'),
			];

			workflowTeam1 = [
				await createWorkflowWithHistory(
					{
						id: 'wf1',
						name: 'Workflow 1',
					},
					team1,
				),
				await createWorkflowWithHistory(
					{
						id: 'wf2',
						name: 'Workflow 2',
					},
					team1,
				),
				await createWorkflowWithHistory(
					{
						id: 'wf3',
						name: 'Workflow 3',
					},
					team1,
				),
			];

			[
				await createWorkflowWithHistory(
					{
						id: 'wf4',
						name: 'Workflow 4',
					},
					team2,
				),
				await createWorkflowWithHistory(
					{
						id: 'wf5',
						name: 'Workflow 5',
					},
					team2,
				),
				await createWorkflowWithHistory(
					{
						id: 'wf6',
						name: 'Workflow 6',
					},
					team2,
				),
			];
		});

		it('should show all remote tags and all remote mappings for instance admins', async () => {
			const result = await service.getRemoteTagsAndMappingsFromFile(
				await sourceControlContextFactory.createContext(globalAdmin),
			);

			expect(new Set(result.tags.map((r) => r.id))).toEqual(
				new Set(mockTagData.tags.map((t) => t.id)),
			);
			expect(new Set(result.mappings)).toEqual(new Set(mockTagData.mappings));
		});

		it('should show all remote tags and all remote mappings for instance owners', async () => {
			const result = await service.getRemoteTagsAndMappingsFromFile(
				await sourceControlContextFactory.createContext(globalOwner),
			);

			expect(new Set(result.tags.map((r) => r.id))).toEqual(
				new Set(mockTagData.tags.map((t) => t.id)),
			);
			expect(new Set(result.mappings)).toEqual(new Set(mockTagData.mappings));
		});

		it('should return all remote tags and no remote mappings for instance members', async () => {
			const result = await service.getRemoteTagsAndMappingsFromFile(
				await sourceControlContextFactory.createContext(globalMember),
			);

			expect(new Set(result.tags.map((r) => r.id))).toEqual(
				new Set(mockTagData.tags.map((t) => t.id)),
			);
			expect(result.mappings).toBeEmptyArray();
		});

		it('should return all remote tags and only remote mappings for in scope team for team admin', async () => {
			const result = await service.getRemoteTagsAndMappingsFromFile(
				await sourceControlContextFactory.createContext(teamAdmin),
			);

			expect(new Set(result.tags.map((r) => r.id))).toEqual(
				new Set(mockTagData.tags.map((t) => t.id)),
			);
			expect(new Set(result.mappings)).toEqual(
				new Set(
					mockTagData.mappings.filter((mapping) =>
						workflowTeam1.some((wf) => wf.id === mapping.workflowId),
					),
				),
			);
		});
	});

	describe('getLocalTagsAndMappingsFromDb()', () => {
		let instanceOwner: User;
		let projectAdmin: Person;
		let projectMember: Person;
		let teamProjectA: Project;
		let teamProjectB: Project;
		let tags: TagEntity[];
		let workflowsProjectA: WorkflowEntity[];
		let workflowsProjectB: WorkflowEntity[];
		let mappings: Array<[TagEntity, WorkflowEntity]>;

		beforeEach(async () => {
			[instanceOwner, projectAdmin, projectMember, teamProjectA, teamProjectB] = await Promise.all([
				getGlobalOwner(),
				createMember(),
				createMember(),
				createTeamProject(),
				createTeamProject(),
			]);

			await linkUserToProject(projectAdmin, teamProjectA, 'project:admin');
			await linkUserToProject(projectMember, teamProjectA, 'project:editor');
			await linkUserToProject(projectAdmin, teamProjectB, 'project:editor');
			await linkUserToProject(projectMember, teamProjectB, 'project:editor');

			tags = [
				await createTag({
					name: 'tag1',
				}),
				await createTag({
					name: 'tag2',
				}),
				await createTag({
					name: 'tag3',
				}),
			];

			workflowsProjectA = [
				await createWorkflowWithHistory(
					{
						id: 'workflow1',
						name: 'Workflow 1',
					},
					teamProjectA,
				),
				await createWorkflowWithHistory(
					{
						id: 'workflow2',
						name: 'Workflow 2',
					},
					teamProjectA,
				),
				await createWorkflowWithHistory(
					{
						id: 'workflow3',
						name: 'Workflow 3',
					},
					teamProjectA,
				),
			];

			workflowsProjectB = [
				await createWorkflowWithHistory(
					{
						id: 'workflow4',
						name: 'Workflow 4',
					},
					teamProjectB,
				),
				await createWorkflowWithHistory(
					{
						id: 'workflow5',
						name: 'Workflow 5',
					},
					teamProjectB,
				),
				await createWorkflowWithHistory(
					{
						id: 'workflow6',
						name: 'Workflow 6',
					},
					teamProjectB,
				),
			];

			mappings = [
				[tags[0], workflowsProjectA[0]],
				[tags[1], workflowsProjectA[0]],
				[tags[0], workflowsProjectA[1]],
				[tags[0], workflowsProjectB[0]],
				[tags[1], workflowsProjectB[1]],
				[tags[2], workflowsProjectB[2]],
			];

			await Promise.all(
				mappings.map(async ([tag, workflow]) => await assignTagToWorkflow(tag, workflow)),
			);
		});

		it('should get all available tags and mappings on the instance, for an instance owner', async () => {
			const result = await service.getLocalTagsAndMappingsFromDb(
				await sourceControlContextFactory.createContext(instanceOwner),
			);

			expect(new Set(result.tags.map((v) => v.id))).toEqual(new Set([...tags.map((w) => w.id)]));
			expect(
				new Set(
					result.mappings.map((m) => {
						return [m.tagId, m.workflowId];
					}),
				),
			).toEqual(
				new Set(
					mappings.map(([tag, workflow]) => {
						return [tag.id, workflow.id];
					}),
				),
			);
		});

		it('should only get all available tags and only mappings from the team project, for a project admin', async () => {
			const result = await service.getLocalTagsAndMappingsFromDb(
				await sourceControlContextFactory.createContext(projectAdmin),
			);

			expect(new Set(result.tags.map((v) => v.id))).toEqual(new Set([...tags.map((w) => w.id)]));

			expect(
				new Set(
					result.mappings.map((m) => {
						return [m.tagId, m.workflowId];
					}),
				),
			).toEqual(
				new Set(
					mappings
						.filter((w) => workflowsProjectA.includes(w[1]))
						.map(([tag, workflow]) => {
							return [tag.id, workflow.id];
						}),
				),
			);
		});

		it('should get all available tags but no mappings, for a project member', async () => {
			const result = await service.getLocalTagsAndMappingsFromDb(
				await sourceControlContextFactory.createContext(projectMember),
			);

			expect(new Set(result.tags.map((v) => v.id))).toEqual(new Set([...tags.map((w) => w.id)]));

			expect(result.mappings).toBeEmptyArray();
		});
	});

	describe('importTagsFromWorkFolder()', () => {
		const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
		const fsReadFile = vi.mocked(readFile);
		const mockTagsFile = '/mock/tags.json';

		const standardTags = [
			{ id: 'tag-1', name: 'Tag 1' },
			{ id: 'tag-2', name: 'Tag 2' },
		];

		function setupTagsFileMock(mappings: Array<{ tagId: string; workflowId: string }>): void {
			globMock.mockResolvedValue([mockTagsFile]);
			fsReadFile.mockResolvedValue(JSON.stringify({ tags: standardTags, mappings }));
		}

		function createTagsCandidate(): ReturnType<typeof mock<SourceControlledFile>> {
			return mock<SourceControlledFile>({ id: 'tags', file: mockTagsFile, type: 'tags' });
		}

		async function getMappingsForWorkflow(workflowId: string) {
			return await workflowTagMappingRepository.findBy({ workflowId });
		}

		// LIGO-1113: One missing tag must not stop valid tag links in the same import.
		it('should skip mappings for missing tags and import valid mappings for all workflows', async () => {
			const user = await getGlobalOwner();
			const teamProject = await createTeamProject('Team 1');
			const [workflow1, workflow2] = await Promise.all([
				createWorkflowWithHistory({ id: 'workflow-1', name: 'Workflow 1' }, teamProject),
				createWorkflowWithHistory({ id: 'workflow-2', name: 'Workflow 2' }, teamProject),
			]);

			setupTagsFileMock([
				{ tagId: 'tag-1', workflowId: workflow1.id },
				{ tagId: 'missing-tag', workflowId: workflow1.id },
				{ tagId: 'tag-2', workflowId: workflow2.id },
			]);

			await service.importTagsFromWorkFolder(createTagsCandidate(), user);

			const workflow1Mappings = await getMappingsForWorkflow(workflow1.id);
			expect(workflow1Mappings.map((mapping) => mapping.tagId)).toEqual(['tag-1']);
			const workflow2Mappings = await getMappingsForWorkflow(workflow2.id);
			expect(workflow2Mappings.map((mapping) => mapping.tagId)).toEqual(['tag-2']);
		});

		it('should keep mappings for local tags that are absent from the imported tags list', async () => {
			const user = await getGlobalOwner();
			const teamProject = await createTeamProject('Team 1');
			const workflow = await createWorkflowWithHistory(
				{ id: 'workflow-1', name: 'Workflow 1' },
				teamProject,
			);
			const localTag = await createTag({ id: 'local-tag', name: 'Local tag' }, workflow);

			setupTagsFileMock([{ tagId: localTag.id, workflowId: workflow.id }]);

			await service.importTagsFromWorkFolder(createTagsCandidate(), user);

			const finalMappings = await getMappingsForWorkflow(workflow.id);
			expect(finalMappings.map((mapping) => mapping.tagId)).toEqual([localTag.id]);
		});

		it('should remove tags from workflows when they are removed in source control', async () => {
			const user = await getGlobalOwner();
			const teamProject = await createTeamProject('Team 1');
			const workflow1 = await createWorkflowWithHistory(
				{ id: 'workflow-1', name: 'Workflow 1' },
				teamProject,
			);
			const [tag1, tag2] = await Promise.all([
				createTag({ id: 'tag-1', name: 'Tag 1' }),
				createTag({ id: 'tag-2', name: 'Tag 2' }),
			]);

			await assignTagToWorkflow(tag1, workflow1);
			await assignTagToWorkflow(tag2, workflow1);
			expect(await getMappingsForWorkflow(workflow1.id)).toHaveLength(2);

			setupTagsFileMock([{ tagId: 'tag-1', workflowId: 'workflow-1' }]);
			await service.importTagsFromWorkFolder(createTagsCandidate(), user);

			const finalMappings = await getMappingsForWorkflow(workflow1.id);
			expect(finalMappings).toHaveLength(1);
			expect(finalMappings[0].tagId).toBe('tag-1');

			const tagsInDb = await tagRepository.find();
			expect(tagsInDb).toHaveLength(2);
		});

		it('should only delete mappings for workflows present in the imported data', async () => {
			const user = await getGlobalOwner();
			const teamProject = await createTeamProject('Team 1');
			const [workflow1, workflow2] = await Promise.all([
				createWorkflowWithHistory({ id: 'workflow-1', name: 'Workflow 1' }, teamProject),
				createWorkflowWithHistory({ id: 'workflow-2', name: 'Workflow 2' }, teamProject),
			]);
			const [tag1, tag2] = await Promise.all([
				createTag({ id: 'tag-1', name: 'Tag 1' }),
				createTag({ id: 'tag-2', name: 'Tag 2' }),
			]);

			await assignTagToWorkflow(tag1, workflow1);
			await assignTagToWorkflow(tag2, workflow1);
			await assignTagToWorkflow(tag1, workflow2);

			setupTagsFileMock([{ tagId: 'tag-1', workflowId: 'workflow-1' }]);
			await service.importTagsFromWorkFolder(createTagsCandidate(), user);

			const workflow1Mappings = await getMappingsForWorkflow(workflow1.id);
			expect(workflow1Mappings).toHaveLength(1);
			expect(workflow1Mappings[0].tagId).toBe('tag-1');

			const workflow2Mappings = await getMappingsForWorkflow(workflow2.id);
			expect(workflow2Mappings).toHaveLength(1);
			expect(workflow2Mappings[0].tagId).toBe('tag-1');
		});

		it('should remove all tags from a workflow when it ends up with zero tags', async () => {
			const user = await getGlobalOwner();
			const teamProject = await createTeamProject('Team 1');
			const workflow1 = await createWorkflowWithHistory(
				{ id: 'workflow-1', name: 'Workflow 1' },
				teamProject,
			);
			const [tag1, tag2] = await Promise.all([
				createTag({ id: 'tag-1', name: 'Tag 1' }),
				createTag({ id: 'tag-2', name: 'Tag 2' }),
			]);

			await assignTagToWorkflow(tag1, workflow1);
			await assignTagToWorkflow(tag2, workflow1);
			expect(await getMappingsForWorkflow(workflow1.id)).toHaveLength(2);

			// First, the tags file is read
			fsReadFile.mockResolvedValueOnce(JSON.stringify({ tags: standardTags, mappings: [] }));

			// Then workflow files are read via getRemoteVersionIdsFromFiles
			const mockWorkflowFile = '/mock/workflows/workflow-1.json';
			globMock.mockResolvedValueOnce([mockWorkflowFile]);
			fsReadFile.mockResolvedValueOnce(
				JSON.stringify({
					id: 'workflow-1',
					name: 'Workflow 1',
					nodes: [],
					connections: {},
					versionId: '1',
				}),
			);

			await service.importTagsFromWorkFolder(createTagsCandidate(), user);

			// All mappings should be removed
			const finalMappings = await getMappingsForWorkflow(workflow1.id);
			expect(finalMappings).toHaveLength(0);

			// Tags themselves should still exist
			const tagsInDb = await tagRepository.find();
			expect(tagsInDb).toHaveLength(2);
		});
	});

	describe('importVariables()', () => {
		it('creates a brand-new variable with an empty value, not NULL', async () => {
			// A remote stub never carries the real value (source control never syncs
			// values), and this key has no matching local row, e.g. after a push
			// followed by a local delete.
			const id = generateNanoId();

			await service.importVariables([{ id, key: 'NEW_VAR', type: 'string', value: '' }]);

			const variable = await variablesRepository.findOneByOrFail({ id });
			expect(variable.value).toBe('');
		});

		it('does not overwrite an existing variable value with an empty remote stub', async () => {
			const existing = await createVariable('EXISTING_VAR', 'keep-me');

			await service.importVariables([
				{ id: existing.id, key: existing.key, type: existing.type, value: '' },
			]);

			const variable = await variablesRepository.findOneByOrFail({ id: existing.id });
			expect(variable.value).toBe('keep-me');
		});
	});

	describe('importCredentialsFromWorkFolder()', () => {
		describe('if user email specified by `ownedBy` exists at target instance', () => {
			it('should assign credential ownership to original user', async () => {
				const [importingUser, member] = await Promise.all([getGlobalOwner(), createMember()]);

				vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

				const CREDENTIAL_ID = nanoid();

				const stub: ExportableCredential = {
					id: CREDENTIAL_ID,
					name: 'My Credential',
					type: 'someCredentialType',
					data: {},
					ownedBy: member.email, // user at source instance owns credential
				};

				vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

				cipher.encryptV2.mockResolvedValue('some-encrypted-data');

				await service.importCredentialsFromWorkFolder(
					[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
					importingUser.id,
				);

				const personalProject = await getPersonalProject(member);

				const sharing = await sharedCredentialsRepository.findOneBy({
					credentialsId: CREDENTIAL_ID,
					projectId: personalProject.id,
					role: 'credential:owner',
				});

				expect(sharing).toBeTruthy(); // same user at target instance owns credential
			});
		});

		describe('if user email specified by `ownedBy` is `null`', () => {
			it('should assign credential ownership to importing user', async () => {
				const importingUser = await getGlobalOwner();

				vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

				const CREDENTIAL_ID = nanoid();

				const stub: ExportableCredential = {
					id: CREDENTIAL_ID,
					name: 'My Credential',
					type: 'someCredentialType',
					data: {},
					ownedBy: null,
				};

				vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

				cipher.encryptV2.mockResolvedValue('some-encrypted-data');

				await service.importCredentialsFromWorkFolder(
					[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
					importingUser.id,
				);

				const personalProject = await getPersonalProject(importingUser);

				const sharing = await sharedCredentialsRepository.findOneBy({
					credentialsId: CREDENTIAL_ID,
					projectId: personalProject.id,
					role: 'credential:owner',
				});

				expect(sharing).toBeTruthy(); // original user has no email, so importing user owns credential
			});
		});

		describe('if user email specified by `ownedBy` does not exist at target instance', () => {
			it('should assign credential ownership to importing user', async () => {
				const importingUser = await getGlobalOwner();

				vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

				const CREDENTIAL_ID = nanoid();

				const stub: ExportableCredential = {
					id: CREDENTIAL_ID,
					name: 'My Credential',
					type: 'someCredentialType',
					data: {},
					ownedBy: 'user@test.com', // user at source instance owns credential
				};

				vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

				cipher.encryptV2.mockResolvedValue('some-encrypted-data');

				await service.importCredentialsFromWorkFolder(
					[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
					importingUser.id,
				);

				const personalProject = await getPersonalProject(importingUser);

				const sharing = await sharedCredentialsRepository.findOneBy({
					credentialsId: CREDENTIAL_ID,
					projectId: personalProject.id,
					role: 'credential:owner',
				});

				expect(sharing).toBeTruthy(); // original user missing, so importing user owns credential
			});
		});

		// A service account has no email, so the export writes a null `personalEmail`.
		// The importing user is not the global owner, so the test fails if the import
		// gives the credential to some other person.
		describe('if the personal owner specified by `ownedBy` has no email', () => {
			it.each([
				['a null email', { type: 'personal', personalEmail: null }],
				['no email', { type: 'personal' }],
			])('should assign credential ownership to importing user for %s', async (_, ownedBy) => {
				const importingUser = await createAdmin();

				vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

				const CREDENTIAL_ID = nanoid();

				const stub = {
					id: CREDENTIAL_ID,
					name: 'My Credential',
					type: 'someCredentialType',
					data: {},
					ownedBy,
				} as ExportableCredential;

				vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

				cipher.encryptV2.mockResolvedValue('some-encrypted-data');

				await service.importCredentialsFromWorkFolder(
					[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
					importingUser.id,
				);

				const personalProject = await getPersonalProject(importingUser);

				const sharing = await sharedCredentialsRepository.findOneBy({
					credentialsId: CREDENTIAL_ID,
					role: 'credential:owner',
				});

				expect(sharing?.projectId).toBe(personalProject.id);
			});
		});
	});

	describe('if owner specified by `ownedBy` does not exist at target instance', () => {
		it('should assign the credential ownership to the importing user if it was owned by a personal project in the source instance', async () => {
			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const CREDENTIAL_ID = nanoid();

			const stub: ExportableCredential = {
				id: CREDENTIAL_ID,
				name: 'My Credential',
				type: 'someCredentialType',
				data: {},
				ownedBy: {
					type: 'personal',
					personalEmail: 'test@example.com',
				}, // user at source instance owns credential
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
				importingUser.id,
			);

			const personalProject = await getPersonalProject(importingUser);

			const sharing = await sharedCredentialsRepository.findOneBy({
				credentialsId: CREDENTIAL_ID,
				projectId: personalProject.id,
				role: 'credential:owner',
			});

			expect(sharing).toBeTruthy(); // original user missing, so importing user owns credential
		});

		it('should create a new team project if the credential was owned by a team project in the source instance', async () => {
			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const CREDENTIAL_ID = nanoid();

			const stub: ExportableCredential = {
				id: CREDENTIAL_ID,
				name: 'My Credential',
				type: 'someCredentialType',
				data: {},
				ownedBy: {
					type: 'team',
					teamId: '1234-asdf',
					teamName: 'Marketing',
				}, // user at source instance owns credential
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			{
				const project = await projectRepository.findOne({
					where: [
						{
							id: '1234-asdf',
						},
						{ name: 'Marketing' },
					],
				});

				expect(project?.id).not.toBe('1234-asdf');
				expect(project?.name).not.toBe('Marketing');
			}

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
				importingUser.id,
			);

			const sharing = await sharedCredentialsRepository.findOne({
				where: {
					credentialsId: CREDENTIAL_ID,
					role: 'credential:owner',
				},
				relations: { project: true },
			});

			expect(sharing?.project.id).toBe('1234-asdf');
			expect(sharing?.project.name).toBe('Marketing');
			expect(sharing?.project.type).toBe('team');

			expect(sharing).toBeTruthy(); // original user missing, so importing user owns credential
		});
	});

	describe('if owner specified by `ownedBy` does exist at target instance', () => {
		it('should use the existing team project if credential owning project is found', async () => {
			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const CREDENTIAL_ID = nanoid();

			const project = await createTeamProject('Sales');

			const stub: ExportableCredential = {
				id: CREDENTIAL_ID,
				name: 'My Credential',
				type: 'someCredentialType',
				data: {},
				ownedBy: {
					type: 'team',
					teamId: project.id,
					teamName: 'Sales',
				},
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
				importingUser.id,
			);

			const sharing = await sharedCredentialsRepository.findOneBy({
				credentialsId: CREDENTIAL_ID,
				projectId: project.id,
				role: 'credential:owner',
			});

			expect(sharing).toBeTruthy();
		});

		it('should change the owner to match source control when credential is owned by somebody else on the target instance', async () => {
			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const targetProject = await createTeamProject('Marketing');
			const credential = await saveCredential(randomCredentialPayload(), {
				project: targetProject,
				role: 'credential:owner',
			});

			const sourceProjectId = nanoid();

			const stub: ExportableCredential = {
				id: credential.id,
				name: 'My Credential',
				type: 'someCredentialType',
				data: {},
				ownedBy: {
					type: 'team',
					teamId: sourceProjectId,
					teamName: 'Sales',
				},
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: credential.id })],
				importingUser.id,
			);

			// Verify the source project was created
			const sourceProject = await projectRepository.findOne({
				where: { id: sourceProjectId },
			});
			expect(sourceProject).toBeTruthy();
			expect(sourceProject?.name).toBe('Sales');
			expect(sourceProject?.type).toBe('team');

			// Verify ownership changed to match source control
			await expect(
				sharedCredentialsRepository.findBy({
					credentialsId: credential.id,
				}),
			).resolves.toMatchObject([
				{
					projectId: sourceProjectId,
					role: 'credential:owner',
				},
			]);
			await expect(
				credentialsRepository.findBy({
					id: credential.id,
				}),
			).resolves.toMatchObject([
				{
					name: stub.name,
					type: stub.type,
					data: 'some-encrypted-data',
				},
			]);
		});

		it('should import global credentials with isGlobal flag set to true', async () => {
			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const CREDENTIAL_ID = nanoid();

			const stub: ExportableCredential = {
				id: CREDENTIAL_ID,
				name: 'Global Test Credential',
				type: 'globalCredentialType',
				data: {},
				ownedBy: null,
				isGlobal: true,
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
				importingUser.id,
			);

			const importedCredential = await credentialsRepository.findOneBy({
				id: CREDENTIAL_ID,
			});

			expect(importedCredential).toBeTruthy();
			expect(importedCredential?.isGlobal).toBe(true);
			expect(importedCredential?.name).toBe('Global Test Credential');
			expect(importedCredential?.type).toBe('globalCredentialType');
		});

		it('should import non-global credentials with isGlobal flag set to false', async () => {
			const importingUser = await getGlobalOwner();

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));

			const CREDENTIAL_ID = nanoid();

			const stub: ExportableCredential = {
				id: CREDENTIAL_ID,
				name: 'Standard Credential',
				type: 'standardCredentialType',
				data: {},
				ownedBy: null,
				isGlobal: false,
			};

			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);

			cipher.encryptV2.mockResolvedValue('some-encrypted-data');

			await service.importCredentialsFromWorkFolder(
				[mock<SourceControlledFile>({ id: CREDENTIAL_ID })],
				importingUser.id,
			);

			const importedCredential = await credentialsRepository.findOneBy({
				id: CREDENTIAL_ID,
			});

			expect(importedCredential).toBeTruthy();
			expect(importedCredential?.isGlobal).toBe(false);
			expect(importedCredential?.name).toBe('Standard Credential');
			expect(importedCredential?.type).toBe('standardCredentialType');
		});
	});

	describe('importWorkflowFromWorkFolder()', () => {
		const globMock = fastGlob.default as unknown as Mock<(...args: string[]) => Promise<string[]>>;
		const fsReadFile = vi.mocked(readFile);

		const putWorkflowFile = (workflowId: string, workflow: IWorkflowToImport) => {
			const file = `/mock/${workflowId}.json`;
			globMock.mockResolvedValue([file]);
			mockFileData.set(file, JSON.stringify(workflow));
			return file;
		};

		const makeWorkflowImport = (overrides: Partial<IWorkflowToImport> = {}): IWorkflowToImport => ({
			id: overrides.id ?? nanoid(),
			name: overrides.name ?? 'Test Workflow',
			versionId: overrides.versionId ?? nanoid(),
			nodes:
				overrides.nodes ??
				([
					{
						id: 'node-1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				] as IWorkflowToImport['nodes']),
			connections: overrides.connections ?? {},
			settings: overrides.settings ?? {},
			parentFolderId: overrides.parentFolderId ?? null,
			active: overrides.active ?? false,
			isArchived: overrides.isArchived ?? false,
			activeVersionId: overrides.activeVersionId ?? null,
		});

		beforeEach(() => {
			mockFileData.clear();

			fsReadFile.mockImplementation(async (path) => {
				const pathStr = typeof path === 'string' ? path : path.toString();
				if (!mockFileData.has(pathStr)) {
					throw new Error(`Trying to access invalid file in test: ${pathStr}`);
				}
				return mockFileData.get(pathStr)!;
			});
		});

		describe('deprecated nodes', () => {
			it('rejects pulling a new workflow that contains a deprecated node', async () => {
				const importingUser = await getGlobalOwner();
				const workflow = makeWorkflowImport({
					nodes: [
						{
							id: 'node-1',
							name: 'Function',
							type: 'n8n-nodes-base.function',
							typeVersion: 1,
							position: [250, 300],
							parameters: { functionCode: 'return items;' },
						},
					] as IWorkflowToImport['nodes'],
				});
				const file = putWorkflowFile(workflow.id, workflow);

				await expect(
					service.importWorkflowFromWorkFolder(
						[mock<SourceControlledFile>({ id: workflow.id, file })],
						importingUser.id,
					),
				).rejects.toThrow(DeprecatedNodesError);

				await expect(workflowRepository.findOneBy({ id: workflow.id })).resolves.toBeNull();
			});

			const functionNode = {
				id: 'node-1',
				name: 'Function',
				type: 'n8n-nodes-base.function',
				typeVersion: 1,
				position: [250, 300] as [number, number],
				parameters: { functionCode: 'return items;' },
			};

			it('allows pulling an existing workflow whose deprecated node is unchanged', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				await createWorkflowWithHistory(
					{ id: workflowId, name: 'Old name', nodes: [functionNode], connections: {} },
					importingUser,
				);
				const workflow = makeWorkflowImport({
					id: workflowId,
					name: 'New name',
					nodes: [functionNode] as IWorkflowToImport['nodes'],
				});
				const file = putWorkflowFile(workflowId, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingUser.id,
				);

				const stored = await workflowRepository.findOneBy({ id: workflowId });
				expect(stored?.name).toBe('New name');
			});

			it('rejects pulling an existing workflow whose deprecated node was edited', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				await createWorkflowWithHistory(
					{ id: workflowId, name: 'Test Workflow', nodes: [functionNode], connections: {} },
					importingUser,
				);
				const workflow = makeWorkflowImport({
					id: workflowId,
					nodes: [
						{ ...functionNode, parameters: { functionCode: 'return [];' } },
					] as IWorkflowToImport['nodes'],
				});
				const file = putWorkflowFile(workflowId, workflow);

				await expect(
					service.importWorkflowFromWorkFolder(
						[mock<SourceControlledFile>({ id: workflowId, file })],
						importingUser.id,
					),
				).rejects.toThrow(DeprecatedNodesError);
			});
		});

		describe('workflow history', () => {
			it('should create workflow history for new workflow on import', async () => {
				const importingPerson = (await getGlobalOwner()) as Person;

				const workflow = makeWorkflowImport();
				const file = putWorkflowFile(workflow.id, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingPerson.id,
				);

				// Verify workflow history was created
				const historyRecord = await workflowHistoryRepository.findOne({
					where: { versionId: workflow.versionId, workflowId: workflow.id },
				});

				expect(historyRecord).toBeTruthy();
				expect(historyRecord?.nodes).toEqual(workflow.nodes);
				expect(historyRecord?.connections).toEqual(workflow.connections);
				expect(historyRecord?.authors).toBe(
					`import by ${importingPerson.firstName} ${importingPerson.lastName}`,
				);
			});

			it('should store the engine of a new workflow on import', async () => {
				const importingUser = await getGlobalOwner();

				const workflow = makeWorkflowImport({
					settings: { engineType: 'v2', availableInMCP: true },
				});
				const file = putWorkflowFile(workflow.id, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				const historyRecord = await workflowHistoryRepository.findOneOrFail({
					where: { versionId: workflow.versionId, workflowId: workflow.id },
				});
				expect(historyRecord.settings).toEqual({ engineType: 'v2' });
			});

			it('should update workflow history when versionId exists and only the engine changed', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				const versionId = nanoid();
				const nodes = [
					{
						id: 'node-1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				];

				await createWorkflowWithHistory(
					{ id: workflowId, name: 'Test Workflow', versionId, nodes, connections: {} },
					importingUser,
				);
				const { authors } = await workflowHistoryRepository.findOneByOrFail({
					versionId,
					workflowId,
				});

				const workflow = makeWorkflowImport({
					id: workflowId,
					versionId,
					nodes,
					connections: {},
					settings: { engineType: 'v2', availableInMCP: true },
				});
				const file = putWorkflowFile(workflowId, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingUser.id,
				);

				const historyRecord = await workflowHistoryRepository.findOneOrFail({
					where: { versionId, workflowId },
				});
				expect(historyRecord).toMatchObject({ settings: { engineType: 'v2' }, authors });
			});

			it('should store v1 for a new workflow without an engine on import', async () => {
				const importingUser = await getGlobalOwner();

				const workflow = makeWorkflowImport({ settings: { availableInMCP: true } });
				const file = putWorkflowFile(workflow.id, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				const historyRecord = await workflowHistoryRepository.findOneOrFail({
					where: { versionId: workflow.versionId, workflowId: workflow.id },
				});
				expect(historyRecord.settings).toEqual({ engineType: 'v1' });
			});

			it('should set v1 when versionId exists and the file has no engine', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				const versionId = nanoid();
				const nodes = [
					{
						id: 'node-1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				];

				await createWorkflowWithHistory(
					{ id: workflowId, name: 'Test Workflow', versionId, nodes, connections: {} },
					importingUser,
				);
				await workflowHistoryRepository.update(
					{ versionId, workflowId },
					{ settings: { engineType: 'v2' } },
				);

				const workflow = makeWorkflowImport({
					id: workflowId,
					versionId,
					nodes,
					connections: {},
					settings: { availableInMCP: true },
				});
				const file = putWorkflowFile(workflowId, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingUser.id,
				);

				const historyRecord = await workflowHistoryRepository.findOneOrFail({
					where: { versionId, workflowId },
				});
				expect(historyRecord.settings).toEqual({ engineType: 'v1' });
			});

			it('should update workflow history when versionId exists but nodes changed', async () => {
				const importingPerson = (await getGlobalOwner()) as Person;
				const workflowId = nanoid();
				const versionId = nanoid();

				// Create initial workflow and history
				const initialNodes = [
					{
						id: 'node-1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				];

				await createWorkflowWithHistory(
					{
						id: workflowId,
						name: 'Test Workflow',
						versionId,
						nodes: initialNodes,
						connections: {},
					},
					importingPerson,
				);

				// Import with updated nodes
				const updatedNodes = [
					...initialNodes,
					{
						id: 'node-2',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [450, 300] as [number, number],
						parameters: {},
					},
				];

				const workflow = makeWorkflowImport({ id: workflowId, versionId, nodes: updatedNodes });
				const file = putWorkflowFile(workflowId, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingPerson.id,
				);

				// Verify workflow history was updated
				const historyRecord = await workflowHistoryRepository.findOne({
					where: { versionId, workflowId },
				});

				expect(historyRecord).toBeTruthy();
				expect(historyRecord?.nodes).toEqual(updatedNodes);
				expect(historyRecord?.authors).toBe(
					`import by ${importingPerson.firstName} ${importingPerson.lastName}`,
				);
			});

			it('should not update workflow history when versionId exists and content unchanged', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				const versionId = nanoid();

				const nodes = [
					{
						id: 'node-1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				];

				// Create initial workflow and history
				await createWorkflowWithHistory(
					{
						id: workflowId,
						name: 'Test Workflow',
						versionId,
						nodes,
						connections: {},
					},
					importingUser,
				);

				const historyBefore = await workflowHistoryRepository.findOne({
					where: { versionId, workflowId },
				});

				const workflow = makeWorkflowImport({ id: workflowId, versionId, nodes });
				const file = putWorkflowFile(workflowId, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingUser.id,
				);

				// Verify workflow history was NOT updated (authors should remain unchanged)
				const historyAfter = await workflowHistoryRepository.findOne({
					where: { versionId, workflowId },
				});

				expect(historyAfter).toBeTruthy();
				expect(historyAfter?.authors).toBe(historyBefore?.authors); // Should not have changed
				expect(historyAfter?.updatedAt?.getTime()).toBe(historyBefore?.updatedAt?.getTime());
			});

			it('should skip workflow when missing versionId', async () => {
				const importingUser = await getGlobalOwner();

				const workflow = makeWorkflowImport();
				delete workflow.versionId;
				const file = putWorkflowFile(workflow.id, workflow);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				expect(result).toEqual([]);

				// Verify workflow was not created in database
				const workflowInDb = await workflowRepository.findOne({ where: { id: workflow.id } });
				expect(workflowInDb).toBeNull();
			});

			it('should skip workflow when missing nodes', async () => {
				const importingUser = await getGlobalOwner();

				const workflow = makeWorkflowImport();
				const { nodes, ...workflowWithoutNodes } = workflow;
				const file = putWorkflowFile(workflow.id, workflowWithoutNodes as IWorkflowToImport);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				expect(result).toEqual([]);

				// Verify workflow was not created in database
				const workflowInDb = await workflowRepository.findOne({ where: { id: workflow.id } });
				expect(workflowInDb).toBeNull();
			});

			it('should skip workflow when missing connections', async () => {
				const importingUser = await getGlobalOwner();

				const workflow = makeWorkflowImport();
				const { connections, ...workflowWithoutConnections } = workflow;
				const file = putWorkflowFile(workflow.id, workflowWithoutConnections as IWorkflowToImport);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				expect(result).toEqual([]);

				// Verify workflow was not created in database
				const workflowInDb = await workflowRepository.findOne({ where: { id: workflow.id } });
				expect(workflowInDb).toBeNull();
			});

			describe('when the file has the published versionId and another engine', () => {
				const createPublishedWorkflow = async (user: User, engineType: 'v1' | 'v2') => {
					const { nodes, connections } = makeWorkflowImport();
					const workflow = await createWorkflowWithHistory(
						{ id: nanoid(), name: 'Test Workflow', nodes, connections },
						user,
					);
					await workflowHistoryRepository.update(
						{ workflowId: workflow.id, versionId: workflow.versionId },
						{ settings: { engineType } },
					);
					await setActiveVersion(workflow.id, workflow.versionId);
					return workflow;
				};

				// The shared cleanup truncates the history before the workflows
				afterEach(async () => {
					await workflowRepository
						.createQueryBuilder()
						.update()
						.set({ activeVersionId: null })
						.execute();
				});

				const pull = async (
					workflow: WorkflowEntity,
					settings: IWorkflowToImport['settings'],
					userId: string,
					autoPublish?: 'none' | 'published',
					importService: SourceControlImportService = service,
				) => {
					const file = putWorkflowFile(
						workflow.id,
						makeWorkflowImport({ id: workflow.id, versionId: workflow.versionId, settings }),
					);
					return await importService.importWorkflowFromWorkFolder(
						[mock<SourceControlledFile>({ id: workflow.id, file })],
						userId,
						autoPublish,
					);
				};

				it('should keep the published engine and put the pulled engine on a draft without auto-publish', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');

					await pull(workflow, { engineType: 'v1' }, importingUser.id);

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.activeVersionId).toBe(workflow.versionId);
					expect(stored.versionId).not.toBe(workflow.versionId);

					const published = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: workflow.versionId,
					});
					expect(published.settings).toEqual({ engineType: 'v2' });

					const draft = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: stored.versionId,
					});
					expect(draft.settings).toEqual({ engineType: 'v1' });
				});

				it('should not create another version when the same file is pulled again', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');

					await pull(workflow, { engineType: 'v1' }, importingUser.id);
					await pull(workflow, { engineType: 'v1' }, importingUser.id);

					await expect(
						workflowHistoryRepository.countBy({ workflowId: workflow.id }),
					).resolves.toBe(2);
				});

				it('should update the published version with auto-publish "published"', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');

					await pull(workflow, { engineType: 'v1' }, importingUser.id, 'published');

					const versions = await workflowHistoryRepository.findBy({ workflowId: workflow.id });
					expect(versions).toHaveLength(1);
					expect(versions[0]).toMatchObject({
						versionId: workflow.versionId,
						settings: { engineType: 'v1' },
					});
				});

				it('should keep the published engine and save a draft when deferred unpublish fails with auto-publish "published"', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');
					const failingWorkflowService = mock<WorkflowService>();
					failingWorkflowService.deactivateWorkflow.mockRejectedValue(
						new Error('Deactivation blocked'),
					);
					const failingService = createService(mock(), failingWorkflowService);

					const result = await pull(
						workflow,
						{ engineType: 'v1' },
						importingUser.id,
						'published',
						failingService,
					);

					expect(result).toEqual([
						expect.objectContaining({
							id: workflow.id,
							publishingError: 'Failed to unpublish workflow before publish',
						}),
					]);

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.activeVersionId).toBe(workflow.versionId);
					expect(stored.versionId).not.toBe(workflow.versionId);

					const published = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: workflow.versionId,
					});
					expect(published.settings).toEqual({ engineType: 'v2' });

					const draft = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: stored.versionId,
					});
					expect(draft.settings).toEqual({ engineType: 'v1' });

					// Pulling the same file again when unpublish still fails reuses the existing draft.
					await pull(workflow, { engineType: 'v1' }, importingUser.id, 'published', failingService);
					const storedAfterRetry = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(storedAfterRetry.versionId).toBe(stored.versionId);
					await expect(
						workflowHistoryRepository.countBy({ workflowId: workflow.id }),
					).resolves.toBe(2);
				});

				it('should keep versionId unchanged and surface the error when draft history insert fails after deferred unpublish failure', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');
					const failingWorkflowService = mock<WorkflowService>();
					failingWorkflowService.deactivateWorkflow.mockRejectedValue(
						new Error('Deactivation blocked'),
					);
					const failingService = createService(mock(), failingWorkflowService);

					vi.spyOn(workflowHistoryRepository, 'insert').mockRejectedValueOnce(
						new Error('history insert failed'),
					);

					const result = await pull(
						workflow,
						{ engineType: 'v1' },
						importingUser.id,
						'published',
						failingService,
					);

					expect(result).toEqual([
						expect.objectContaining({
							id: workflow.id,
							publishingError:
								'Failed to unpublish workflow before publish; failed to save draft history: history insert failed',
						}),
					]);

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.activeVersionId).toBe(workflow.versionId);
					expect(stored.versionId).toBe(workflow.versionId);

					await expect(
						workflowHistoryRepository.countBy({ workflowId: workflow.id }),
					).resolves.toBe(1);

					const published = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: workflow.versionId,
					});
					expect(published.settings).toEqual({ engineType: 'v2' });
				});

				it('should keep the published engine intact and save a draft when ownership sync throws with auto-publish "published"', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');

					vi.spyOn(sharedWorkflowRepository, 'syncImportedWorkflowOwner').mockRejectedValueOnce(
						new Error('owner sync failed'),
					);

					await expect(
						pull(workflow, { engineType: 'v1' }, importingUser.id, 'published'),
					).rejects.toThrow('owner sync failed');

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.activeVersionId).toBe(workflow.versionId);
					expect(stored.versionId).not.toBe(workflow.versionId);
					expect(stored.settings).toEqual({ engineType: 'v1' });

					const published = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: workflow.versionId,
					});
					expect(published.settings).toEqual({ engineType: 'v2' });

					const draft = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: stored.versionId,
					});
					expect(draft.settings).toEqual({ engineType: 'v1' });
				});

				it('should restore the published version and save a draft when deferred history update fails after unpublish', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v2');
					const statefulWorkflowService = mock<WorkflowService>();
					statefulWorkflowService.deactivateWorkflow.mockImplementation(async (_user, id) => {
						await workflowRepository.update(id, { active: false, activeVersionId: null });
						return await workflowRepository.findOneByOrFail({ id });
					});
					statefulWorkflowService.activateWorkflowFromSourceControlPull.mockImplementation(
						async (_user, id, versionId) => {
							await workflowHistoryRepository.findOneByOrFail({ workflowId: id, versionId });
							await workflowRepository.update(id, { active: true, activeVersionId: versionId });
							return await workflowRepository.findOneByOrFail({ id });
						},
					);
					const statefulService = createService(mock(), statefulWorkflowService);

					vi.spyOn(workflowHistoryRepository, 'update').mockRejectedValueOnce(
						new Error('history update failed'),
					);

					const result = await pull(
						workflow,
						{ engineType: 'v1' },
						importingUser.id,
						'published',
						statefulService,
					);

					expect(result).toEqual([
						expect.objectContaining({
							id: workflow.id,
							publishingError: 'history update failed',
						}),
					]);
					expect(statefulWorkflowService.deactivateWorkflow).toHaveBeenCalledTimes(1);
					expect(
						statefulWorkflowService.activateWorkflowFromSourceControlPull,
					).toHaveBeenCalledWith(expect.anything(), workflow.id, workflow.versionId);

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.active).toBe(true);
					expect(stored.activeVersionId).toBe(workflow.versionId);
					expect(stored.versionId).not.toBe(workflow.versionId);
					expect(stored.settings).toEqual({ engineType: 'v1' });

					const published = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: workflow.versionId,
					});
					expect(published.settings).toEqual({ engineType: 'v2' });

					const draft = await workflowHistoryRepository.findOneByOrFail({
						workflowId: workflow.id,
						versionId: stored.versionId,
					});
					expect(draft.settings).toEqual({ engineType: 'v1' });
				});

				it('should not create a version when the file has no engine and the published engine is v1', async () => {
					const importingUser = await getGlobalOwner();
					const workflow = await createPublishedWorkflow(importingUser, 'v1');

					await pull(workflow, { availableInMCP: true }, importingUser.id);

					const stored = await workflowRepository.findOneByOrFail({ id: workflow.id });
					expect(stored.versionId).toBe(workflow.versionId);
					await expect(
						workflowHistoryRepository.countBy({ workflowId: workflow.id }),
					).resolves.toBe(1);
				});
			});
		});

		describe('workflow dependency index', () => {
			const nodeWithCredential = (credentialId: string) => ({
				id: 'bq-node',
				name: 'Google BigQuery',
				type: 'n8n-nodes-base.googleBigQuery',
				typeVersion: 2,
				position: [250, 300] as [number, number],
				parameters: {},
				credentials: { googleApi: { id: credentialId, name: `Credential ${credentialId}` } },
			});

			it('should update the draft dependency index when a pull changes the credential', async () => {
				const importingUser = await getGlobalOwner();
				const workflowIndexService = Container.get(WorkflowIndexService);
				const workflowDependencyRepository = Container.get(WorkflowDependencyRepository);
				const oldCredentialId = 'old-credential-x';
				const newCredentialId = 'new-credential-y';

				const draftCredentialKeys = async (workflowId: string) => {
					const deps = await workflowDependencyRepository.find({ where: { workflowId } });
					return deps
						.filter((d) => d.dependencyType === 'credentialId' && d.publishedVersionId === null)
						.map((d) => d.dependencyKey)
						.sort();
				};

				const localWorkflow = await createWorkflowWithHistory(
					{
						name: 'BigQuery workflow',
						nodes: [nodeWithCredential(oldCredentialId)],
						connections: {},
					},
					importingUser,
				);
				await workflowDependencyRepository.removeDependenciesForWorkflow(localWorkflow.id);
				await workflowIndexService.updateIndexForDraft(localWorkflow);
				expect(await draftCredentialKeys(localWorkflow.id)).toEqual([oldCredentialId]);

				const remoteWorkflow = makeWorkflowImport({
					id: localWorkflow.id,
					name: localWorkflow.name,
					nodes: [nodeWithCredential(newCredentialId)] as IWorkflowToImport['nodes'],
				});
				const file = putWorkflowFile(localWorkflow.id, remoteWorkflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: localWorkflow.id, file })],
					importingUser.id,
				);

				const stored = await workflowRepository.findOneByOrFail({ id: localWorkflow.id });
				expect(stored.nodes[0].credentials?.googleApi.id).toBe(newCredentialId);

				await retryUntil(async () => {
					expect(await draftCredentialKeys(localWorkflow.id)).toEqual([newCredentialId]);
				});
			});
		});

		// A service account has no email, so the export writes a null `personalEmail`.
		// The importing user is not the global owner, so the test fails if the import
		// gives the workflow to some other person.
		describe('if the personal owner has no email', () => {
			it.each([
				['a null email', { type: 'personal', personalEmail: null }],
				['no email', { type: 'personal' }],
			])('should give the workflow to the importing user for %s', async (_, owner) => {
				const importingUser = await createAdmin();
				const workflow = {
					...makeWorkflowImport(),
					owner: owner as IWorkflowToImport['owner'],
				};
				const file = putWorkflowFile(workflow.id, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				const personalProject = await getPersonalProject(importingUser);
				const sharing = await sharedWorkflowRepository.findOneBy({
					workflowId: workflow.id,
					role: 'workflow:owner',
				});
				expect(sharing?.projectId).toBe(personalProject.id);
			});
		});

		describe('archived workflows', () => {
			it('should not preserve active state when existing workflow is archived', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				const versionId = nanoid();

				await createWorkflowWithHistory(
					{
						id: workflowId,
						name: 'Archived Workflow',
						versionId,
						active: true,
						isArchived: true,
					},
					importingUser,
				);
				await setActiveVersion(workflowId, versionId);

				const imported = makeWorkflowImport({ id: workflowId, isArchived: false });
				const file = putWorkflowFile(workflowId, imported);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflowId, file })],
					importingUser.id,
				);

				const post = await workflowRepository.findOne({ where: { id: workflowId } });
				expect(post?.active).toBe(false);
				expect(post?.activeVersionId).toBeNull();
			});
		});

		describe('content-import policy', () => {
			beforeEach(() => {
				mockPolicyEnforcementService.enforceContentImport.mockClear();
			});

			it('enforces content-import policy once per imported workflow, with the resolved target project', async () => {
				const importingUser = await getGlobalOwner();
				const importingUserProject = await getPersonalProject(importingUser);

				const workflow = makeWorkflowImport();
				const file = putWorkflowFile(workflow.id, workflow);

				await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				expect(mockPolicyEnforcementService.enforceContentImport).toHaveBeenCalledTimes(1);
				expect(mockPolicyEnforcementService.enforceContentImport).toHaveBeenCalledWith(
					{
						workflow: { id: workflow.id, name: workflow.name, nodes: workflow.nodes },
						projectId: importingUserProject.id,
						transport: 'source-control',
					},
					{ kind: 'user', user: { id: importingUser.id } },
				);
			});

			it('skips a blocked workflow, attaches the reason, and persists nothing', async () => {
				const importingUser = await getGlobalOwner();
				const violation = {
					kind: 'node-type-unavailable',
					checkId: 'test.check',
					message: 'not allowed',
				};
				mockPolicyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new PolicyViolationError([violation]),
				);

				const workflow = makeWorkflowImport();
				const file = putWorkflowFile(workflow.id, workflow);

				const result = await service.importWorkflowFromWorkFolder(
					[mock<SourceControlledFile>({ id: workflow.id, file })],
					importingUser.id,
				);

				expect(result).toEqual([
					{
						id: workflow.id,
						name: file,
						contentImportPolicy: { violations: [violation], checkErrors: [] },
					},
				]);
				await expect(
					workflowRepository.findOne({ where: { id: workflow.id } }),
				).resolves.toBeNull();
			});

			describe('preview', () => {
				const pullStatus = (id: string, file: string) =>
					mock<SourceControlledFile>({ id, file, type: 'workflow', status: 'modified' });

				beforeEach(() => {
					mockPolicyEnforcementService.evaluateContentImport.mockReset();
					mockPolicyEnforcementService.evaluateContentImport.mockResolvedValue({ violations: [] });
				});

				it("evaluates against the remote owner's project, and writes nothing", async () => {
					const importingUser = await getGlobalOwner();
					const team = await createTeamProject('Policy team');
					const workflow: IWorkflowToImport = {
						...makeWorkflowImport(),
						owner: { type: 'team', teamId: team.id, teamName: team.name },
					};
					const status = pullStatus(workflow.id, putWorkflowFile(workflow.id, workflow));
					const violation = { kind: 'node-type-unavailable', checkId: 'c', message: 'no' };
					mockPolicyEnforcementService.evaluateContentImport.mockResolvedValue({
						violations: [violation],
					});

					await service.previewContentImportPolicy([status], importingUser.id);

					expect(mockPolicyEnforcementService.evaluateContentImport).toHaveBeenCalledWith(
						expect.objectContaining({ projectId: team.id }),
					);
					expect(status.contentImportPolicy).toEqual({ violations: [violation], checkErrors: [] });
					expect(mockPolicyEnforcementService.enforceContentImport).not.toHaveBeenCalled();
					await expect(
						workflowRepository.findOne({ where: { id: workflow.id } }),
					).resolves.toBeNull();
				});

				it('does not create the team project a pull would create', async () => {
					const importingUser = await getGlobalOwner();
					const teamId = nanoid();
					const workflow: IWorkflowToImport = {
						...makeWorkflowImport(),
						owner: { type: 'team', teamId, teamName: 'Not yet here' },
					};
					const file = putWorkflowFile(workflow.id, workflow);

					await service.previewContentImportPolicy(
						[pullStatus(workflow.id, file)],
						importingUser.id,
					);

					expect(mockPolicyEnforcementService.evaluateContentImport).toHaveBeenCalledWith(
						expect.objectContaining({ projectId: teamId }),
					);
					await expect(projectRepository.findOneBy({ id: teamId })).resolves.toBeNull();
				});
			});

			// A check that cannot answer is an infrastructure fault, not a property of one workflow.
			it('fails the pull when the policy layer errors', async () => {
				const importingUser = await getGlobalOwner();
				mockPolicyEnforcementService.enforceContentImport.mockRejectedValueOnce(
					new Error('backend unavailable'),
				);

				const workflow = makeWorkflowImport();
				const file = putWorkflowFile(workflow.id, workflow);

				await expect(
					service.importWorkflowFromWorkFolder(
						[mock<SourceControlledFile>({ id: workflow.id, file })],
						importingUser.id,
					),
				).rejects.toThrow('backend unavailable');

				await expect(
					workflowRepository.findOne({ where: { id: workflow.id } }),
				).resolves.toBeNull();
			});
		});

		describe('auto-publish with sub-workflows', () => {
			let pullService: SourceControlImportService;

			const mainConnection = (from: string, to: string) => ({
				[from]: {
					main: [[{ node: to, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			});

			const makeWebhookNode = (webhookId: string): INode => ({
				id: `webhook-${webhookId}`,
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0],
				webhookId,
				parameters: { httpMethod: 'GET', path: webhookId, options: {} },
			});

			const makeSubWorkflowTriggerNode = (id: string): INode => ({
				id,
				name: 'When Executed by Another Workflow',
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion: 1.1,
				position: [0, 0],
				parameters: { inputSource: 'passthrough' },
			});

			const makeExecuteSubWorkflowNode = (
				id: string,
				name: string,
				targetWorkflowId: string,
			): INode => ({
				id,
				name,
				type: 'n8n-nodes-base.executeWorkflow',
				typeVersion: 1.2,
				position: [200, 0],
				parameters: {
					source: 'database',
					workflowId: {
						__rl: true,
						mode: 'id',
						value: targetWorkflowId,
					},
					options: {},
				},
			});

			const makeNoOpNode = (id: string): INode => ({
				id,
				name: 'No Operation, do nothing',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [200, 0],
				parameters: {},
			});

			const buildSubWorkflowChain = () => {
				const workflowCId = nanoid();
				const workflowBId = nanoid();
				const workflowAId = nanoid();

				const workflowC = makeWorkflowImport({
					id: workflowCId,
					name: 'C',
					nodes: [makeSubWorkflowTriggerNode('trigger-c'), makeNoOpNode('noop-c')],
					connections: mainConnection(
						'When Executed by Another Workflow',
						'No Operation, do nothing',
					),
				});
				const workflowB = makeWorkflowImport({
					id: workflowBId,
					name: 'B',
					nodes: [
						makeSubWorkflowTriggerNode('trigger-b'),
						makeExecuteSubWorkflowNode('call-c', 'Call C', workflowCId),
					],
					connections: mainConnection('When Executed by Another Workflow', 'Call C'),
				});
				const workflowA = makeWorkflowImport({
					id: workflowAId,
					name: 'A',
					nodes: [
						makeWebhookNode(nanoid()),
						makeExecuteSubWorkflowNode('call-b', 'Call B', workflowBId),
					],
					connections: mainConnection('Webhook', 'Call B'),
				});

				return { workflowA, workflowB, workflowC };
			};

			beforeAll(async () => {
				await initNodeTypes(
					loadNodesFromDist([
						'n8n-nodes-base.webhook',
						'n8n-nodes-base.executeWorkflow',
						'n8n-nodes-base.executeWorkflowTrigger',
						'n8n-nodes-base.noOp',
					]),
				);
				pullService = createService(mock(), Container.get(WorkflowService));
			});

			// Clear activeVersionId and publication outbox rows before the shared afterEach
			// truncates WorkflowHistory ahead of WorkflowEntity.
			afterEach(async () => {
				await workflowRepository
					.createQueryBuilder()
					.update()
					.set({ activeVersionId: null })
					.execute();
				await testDb.truncate([
					'WorkflowPublicationRetryState',
					'WorkflowPublicationOutbox',
					'WorkflowPublishedVersion',
				]);
			});

			it('should auto-publish a sub-workflow chain when candidates are in dependency order', async () => {
				const importingUser = await getGlobalOwner();
				const { workflowA, workflowB, workflowC } = buildSubWorkflowChain();

				const candidates = [workflowC, workflowB, workflowA].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				const result = await pullService.importWorkflowFromWorkFolder(
					candidates,
					importingUser.id,
					'all',
				);

				expect(result).toHaveLength(3);
				expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

				const [storedA, storedB, storedC] = await Promise.all([
					workflowRepository.findOneByOrFail({ id: workflowA.id }),
					workflowRepository.findOneByOrFail({ id: workflowB.id }),
					workflowRepository.findOneByOrFail({ id: workflowC.id }),
				]);
				expect(storedA).toMatchObject({ active: true, activeVersionId: workflowA.versionId });
				expect(storedB).toMatchObject({ active: true, activeVersionId: workflowB.versionId });
				expect(storedC).toMatchObject({ active: true, activeVersionId: workflowC.versionId });
			});

			// LIGO-1362: Pulling a workflow chain A -> B -> C with autoPublish="all" must resolve
			// sub-workflow dependencies before publishing, regardless of candidate order.
			it.each([
				[
					'parent-first order (A, B, C)',
					(chain: ReturnType<typeof buildSubWorkflowChain>) => [
						chain.workflowA,
						chain.workflowB,
						chain.workflowC,
					],
				],
				[
					'interleaved order (B, A, C)',
					(chain: ReturnType<typeof buildSubWorkflowChain>) => [
						chain.workflowB,
						chain.workflowA,
						chain.workflowC,
					],
				],
			])(
				'should auto-publish a sub-workflow chain regardless of candidate order: %s',
				async (_orderLabel, orderWorkflows) => {
					const importingUser = await getGlobalOwner();
					const chain = buildSubWorkflowChain();
					const { workflowA, workflowB, workflowC } = chain;

					const candidates = orderWorkflows(chain).map((workflow) =>
						mock<SourceControlledFile>({
							id: workflow.id,
							file: putWorkflowFile(workflow.id, workflow),
						}),
					);

					const result = await pullService.importWorkflowFromWorkFolder(
						candidates,
						importingUser.id,
						'all',
					);

					expect(result).toHaveLength(3);
					expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

					const [storedA, storedB, storedC] = await Promise.all([
						workflowRepository.findOneByOrFail({ id: workflowA.id }),
						workflowRepository.findOneByOrFail({ id: workflowB.id }),
						workflowRepository.findOneByOrFail({ id: workflowC.id }),
					]);
					expect(storedA).toMatchObject({ active: true, activeVersionId: workflowA.versionId });
					expect(storedB).toMatchObject({ active: true, activeVersionId: workflowB.versionId });
					expect(storedC).toMatchObject({ active: true, activeVersionId: workflowC.versionId });
				},
			);

			// LIGO-1362: Updating an already-published parent workflow to call a newly pulled
			// sub-workflow must publish both instead of leaving the parent unpublished.
			it('should keep an already-published parent published when pulling a new sub-workflow dependency', async () => {
				const importingUser = await getGlobalOwner();
				const parentId = nanoid();
				const initialVersionId = nanoid();
				const initialWebhook = makeWebhookNode(nanoid());

				await createWorkflowWithHistory(
					{
						id: parentId,
						name: 'Parent',
						versionId: initialVersionId,
						nodes: [initialWebhook],
						connections: {},
					},
					importingUser,
				);
				await setActiveVersion(parentId, initialVersionId);

				const childId = nanoid();
				const remoteChild = makeWorkflowImport({
					id: childId,
					name: 'Child',
					nodes: [makeSubWorkflowTriggerNode('trigger-child'), makeNoOpNode('noop-child')],
					connections: mainConnection(
						'When Executed by Another Workflow',
						'No Operation, do nothing',
					),
				});
				const remoteParent = makeWorkflowImport({
					id: parentId,
					name: 'Parent',
					nodes: [
						makeWebhookNode(nanoid()),
						makeExecuteSubWorkflowNode('call-child', 'Call Child', childId),
					],
					connections: mainConnection('Webhook', 'Call Child'),
				});

				const candidates = [remoteParent, remoteChild].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				const result = await pullService.importWorkflowFromWorkFolder(
					candidates,
					importingUser.id,
					'all',
				);

				expect(result).toHaveLength(2);
				expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

				const [storedParent, storedChild] = await Promise.all([
					workflowRepository.findOneByOrFail({ id: parentId }),
					workflowRepository.findOneByOrFail({ id: childId }),
				]);
				expect(storedParent).toMatchObject({
					active: true,
					activeVersionId: remoteParent.versionId,
				});
				expect(storedChild).toMatchObject({
					active: true,
					activeVersionId: remoteChild.versionId,
				});
			});

			it('should republish pre-existing published chained sub-workflows with autoPublish="published"', async () => {
				const importingUser = await getGlobalOwner();
				const chain = buildSubWorkflowChain();
				const { workflowA, workflowB, workflowC } = chain;

				for (const workflow of [workflowC, workflowB, workflowA]) {
					const initialVersionId = nanoid();
					await createWorkflowWithHistory(
						{
							id: workflow.id,
							name: workflow.name,
							versionId: initialVersionId,
							nodes: workflow.nodes,
							connections: workflow.connections,
						},
						importingUser,
					);
					await setActiveVersion(workflow.id, initialVersionId);
				}

				const candidates = [workflowA, workflowB, workflowC].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				const result = await pullService.importWorkflowFromWorkFolder(
					candidates,
					importingUser.id,
					'published',
				);

				expect(result).toHaveLength(3);
				expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

				const [storedA, storedB, storedC] = await Promise.all([
					workflowRepository.findOneByOrFail({ id: workflowA.id }),
					workflowRepository.findOneByOrFail({ id: workflowB.id }),
					workflowRepository.findOneByOrFail({ id: workflowC.id }),
				]);
				expect(storedA).toMatchObject({ active: true, activeVersionId: workflowA.versionId });
				expect(storedB).toMatchObject({ active: true, activeVersionId: workflowB.versionId });
				expect(storedC).toMatchObject({ active: true, activeVersionId: workflowC.versionId });
			});

			it('should auto-publish a diamond sub-workflow tree pulled in parent-first order', async () => {
				const importingUser = await getGlobalOwner();
				const workflowDId = nanoid();
				const workflowCId = nanoid();
				const workflowBId = nanoid();
				const workflowAId = nanoid();

				const workflowD = makeWorkflowImport({
					id: workflowDId,
					name: 'D',
					nodes: [makeSubWorkflowTriggerNode('trigger-d'), makeNoOpNode('noop-d')],
					connections: mainConnection(
						'When Executed by Another Workflow',
						'No Operation, do nothing',
					),
				});
				const workflowC = makeWorkflowImport({
					id: workflowCId,
					name: 'C',
					nodes: [
						makeSubWorkflowTriggerNode('trigger-c'),
						makeExecuteSubWorkflowNode('call-d-from-c', 'Call D', workflowDId),
					],
					connections: mainConnection('When Executed by Another Workflow', 'Call D'),
				});
				const workflowB = makeWorkflowImport({
					id: workflowBId,
					name: 'B',
					nodes: [
						makeSubWorkflowTriggerNode('trigger-b'),
						makeExecuteSubWorkflowNode('call-d-from-b', 'Call D', workflowDId),
					],
					connections: mainConnection('When Executed by Another Workflow', 'Call D'),
				});
				const workflowA = makeWorkflowImport({
					id: workflowAId,
					name: 'A',
					nodes: [
						makeWebhookNode(nanoid()),
						makeExecuteSubWorkflowNode('call-b', 'Call B', workflowBId),
						makeExecuteSubWorkflowNode('call-c', 'Call C', workflowCId),
					],
					connections: {
						Webhook: {
							main: [
								[
									{ node: 'Call B', type: NodeConnectionTypes.Main, index: 0 },
									{ node: 'Call C', type: NodeConnectionTypes.Main, index: 0 },
								],
							],
						},
					},
				});

				const candidates = [workflowA, workflowB, workflowC, workflowD].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				const result = await pullService.importWorkflowFromWorkFolder(
					candidates,
					importingUser.id,
					'all',
				);

				expect(result).toHaveLength(4);
				expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

				const stored = await Promise.all(
					[workflowA, workflowB, workflowC, workflowD].map(async (workflow) => ({
						expectedVersionId: workflow.versionId,
						entity: await workflowRepository.findOneByOrFail({ id: workflow.id }),
					})),
				);
				for (const { expectedVersionId, entity } of stored) {
					expect(entity).toMatchObject({ active: true, activeVersionId: expectedVersionId });
				}
			});

			it('should publish acyclic workflows and report errors for circular sub-workflow references', async () => {
				const importingUser = await getGlobalOwner();
				const childId = nanoid();
				const parentId = nanoid();
				const cycleAId = nanoid();
				const cycleBId = nanoid();

				const child = makeWorkflowImport({
					id: childId,
					name: 'Child',
					nodes: [makeSubWorkflowTriggerNode('trigger-child'), makeNoOpNode('noop-child')],
					connections: mainConnection(
						'When Executed by Another Workflow',
						'No Operation, do nothing',
					),
				});
				const parent = makeWorkflowImport({
					id: parentId,
					name: 'Parent',
					nodes: [
						makeWebhookNode(nanoid()),
						makeExecuteSubWorkflowNode('call-child', 'Call Child', childId),
					],
					connections: mainConnection('Webhook', 'Call Child'),
				});
				const cycleA = makeWorkflowImport({
					id: cycleAId,
					name: 'Cycle A',
					nodes: [
						makeSubWorkflowTriggerNode('trigger-cycle-a'),
						makeExecuteSubWorkflowNode('call-cycle-b', 'Call Cycle B', cycleBId),
					],
					connections: mainConnection('When Executed by Another Workflow', 'Call Cycle B'),
				});
				const cycleB = makeWorkflowImport({
					id: cycleBId,
					name: 'Cycle B',
					nodes: [
						makeSubWorkflowTriggerNode('trigger-cycle-b'),
						makeExecuteSubWorkflowNode('call-cycle-a', 'Call Cycle A', cycleAId),
					],
					connections: mainConnection('When Executed by Another Workflow', 'Call Cycle A'),
				});

				const candidates = [parent, cycleA, cycleB, child].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				const result = await pullService.importWorkflowFromWorkFolder(
					candidates,
					importingUser.id,
					'all',
				);

				expect(result.map((entry) => entry.id)).toEqual([parentId, cycleAId, cycleBId, childId]);
				expect(result.find((entry) => entry.id === parentId)?.publishingError).toBeUndefined();
				expect(result.find((entry) => entry.id === childId)?.publishingError).toBeUndefined();
				expect(result.find((entry) => entry.id === cycleAId)?.publishingError).toContain(
					'not published',
				);
				expect(result.find((entry) => entry.id === cycleBId)?.publishingError).toContain(
					'not published',
				);

				const [storedParent, storedChild, storedCycleA, storedCycleB] = await Promise.all([
					workflowRepository.findOneByOrFail({ id: parentId }),
					workflowRepository.findOneByOrFail({ id: childId }),
					workflowRepository.findOneByOrFail({ id: cycleAId }),
					workflowRepository.findOneByOrFail({ id: cycleBId }),
				]);
				expect(storedParent).toMatchObject({ active: true, activeVersionId: parent.versionId });
				expect(storedChild).toMatchObject({ active: true, activeVersionId: child.versionId });
				expect(storedCycleA).toMatchObject({ active: false, activeVersionId: null });
				expect(storedCycleB).toMatchObject({ active: false, activeVersionId: null });
			});

			it('should republish earlier workflows when a later candidate fails during pull', async () => {
				const importingUser = await getGlobalOwner();
				const workflowId = nanoid();
				const initialVersionId = nanoid();

				await createWorkflowWithHistory(
					{
						id: workflowId,
						name: 'Published Workflow',
						versionId: initialVersionId,
						nodes: [makeWebhookNode(nanoid())],
						connections: {},
					},
					importingUser,
				);
				await setActiveVersion(workflowId, initialVersionId);

				const remoteWorkflow = makeWorkflowImport({
					id: workflowId,
					name: 'Published Workflow',
					nodes: [makeWebhookNode(nanoid())],
					connections: {},
				});
				const brokenWorkflowId = nanoid();
				const brokenFile = `/mock/${brokenWorkflowId}.json`;
				mockFileData.set(brokenFile, '{ invalid json');

				const candidates = [
					mock<SourceControlledFile>({
						id: remoteWorkflow.id,
						file: putWorkflowFile(remoteWorkflow.id, remoteWorkflow),
					}),
					mock<SourceControlledFile>({
						id: brokenWorkflowId,
						file: brokenFile,
					}),
				];

				await expect(
					pullService.importWorkflowFromWorkFolder(candidates, importingUser.id, 'all'),
				).rejects.toThrow(`Failed to parse workflow file ${brokenFile}`);

				const storedWorkflow = await workflowRepository.findOneByOrFail({ id: workflowId });
				expect(storedWorkflow).toMatchObject({
					active: true,
					activeVersionId: remoteWorkflow.versionId,
				});
			});

			it.each(['published', 'all'] as const)(
				'should republish already-published cyclic sub-workflows with autoPublish="%s"',
				async (autoPublishMode) => {
					const importingUser = await getGlobalOwner();
					const cycleAId = nanoid();
					const cycleBId = nanoid();
					const initialVersionA = nanoid();
					const initialVersionB = nanoid();

					await createWorkflowWithHistory(
						{
							id: cycleAId,
							name: 'Cycle A',
							active: true,
							versionId: initialVersionA,
							nodes: [
								makeSubWorkflowTriggerNode('trigger-cycle-a-v1'),
								makeExecuteSubWorkflowNode('call-cycle-b-v1', 'Call Cycle B', cycleBId),
							],
							connections: mainConnection('When Executed by Another Workflow', 'Call Cycle B'),
						},
						importingUser,
					);
					await createWorkflowWithHistory(
						{
							id: cycleBId,
							name: 'Cycle B',
							active: true,
							versionId: initialVersionB,
							nodes: [
								makeSubWorkflowTriggerNode('trigger-cycle-b-v1'),
								makeExecuteSubWorkflowNode('call-cycle-a-v1', 'Call Cycle A', cycleAId),
							],
							connections: mainConnection('When Executed by Another Workflow', 'Call Cycle A'),
						},
						importingUser,
					);
					await setActiveVersion(cycleAId, initialVersionA);
					await setActiveVersion(cycleBId, initialVersionB);

					const remoteCycleA = makeWorkflowImport({
						id: cycleAId,
						name: 'Cycle A',
						nodes: [
							makeSubWorkflowTriggerNode('trigger-cycle-a-v2'),
							makeExecuteSubWorkflowNode('call-cycle-b-v2', 'Call Cycle B', cycleBId),
						],
						connections: mainConnection('When Executed by Another Workflow', 'Call Cycle B'),
					});
					const remoteCycleB = makeWorkflowImport({
						id: cycleBId,
						name: 'Cycle B',
						nodes: [
							makeSubWorkflowTriggerNode('trigger-cycle-b-v2'),
							makeExecuteSubWorkflowNode('call-cycle-a-v2', 'Call Cycle A', cycleAId),
						],
						connections: mainConnection('When Executed by Another Workflow', 'Call Cycle A'),
					});

					const candidates = [remoteCycleA, remoteCycleB].map((workflow) =>
						mock<SourceControlledFile>({
							id: workflow.id,
							file: putWorkflowFile(workflow.id, workflow),
						}),
					);

					const result = await pullService.importWorkflowFromWorkFolder(
						candidates,
						importingUser.id,
						autoPublishMode,
					);

					expect(result).toHaveLength(2);
					expect(result.filter((entry) => entry.publishingError !== undefined)).toEqual([]);

					const [storedA, storedB] = await Promise.all([
						workflowRepository.findOneByOrFail({ id: cycleAId }),
						workflowRepository.findOneByOrFail({ id: cycleBId }),
					]);
					expect(storedA).toMatchObject({ active: true, activeVersionId: remoteCycleA.versionId });
					expect(storedB).toMatchObject({ active: true, activeVersionId: remoteCycleB.versionId });
				},
			);

			it('should keep a failing sub-workflow active so an earlier caller republishes during recovery', async () => {
				const importingUser = await getGlobalOwner();
				const parentId = nanoid();
				const childId = nanoid();
				const initialParentVersionId = nanoid();
				const initialChildVersionId = nanoid();

				await createWorkflowWithHistory(
					{
						id: childId,
						name: 'Child',
						active: true,
						versionId: initialChildVersionId,
						nodes: [makeSubWorkflowTriggerNode('trigger-child-v1'), makeNoOpNode('noop-child-v1')],
						connections: mainConnection(
							'When Executed by Another Workflow',
							'No Operation, do nothing',
						),
					},
					importingUser,
				);
				await createWorkflowWithHistory(
					{
						id: parentId,
						name: 'Parent',
						active: true,
						versionId: initialParentVersionId,
						nodes: [
							makeWebhookNode(nanoid()),
							makeExecuteSubWorkflowNode('call-child-v1', 'Call Child', childId),
						],
						connections: mainConnection('Webhook', 'Call Child'),
					},
					importingUser,
				);
				await setActiveVersion(childId, initialChildVersionId);
				await setActiveVersion(parentId, initialParentVersionId);

				const remoteParent = makeWorkflowImport({
					id: parentId,
					name: 'Parent',
					nodes: [
						makeWebhookNode(nanoid()),
						makeExecuteSubWorkflowNode('call-child-v2', 'Call Child', childId),
					],
					connections: mainConnection('Webhook', 'Call Child'),
				});
				const remoteChild = makeWorkflowImport({
					id: childId,
					name: 'Child',
					nodes: [makeSubWorkflowTriggerNode('trigger-child-v2'), makeNoOpNode('noop-child-v2')],
					connections: mainConnection(
						'When Executed by Another Workflow',
						'No Operation, do nothing',
					),
				});

				const originalUpsert = workflowRepository.upsertImportedContent.bind(workflowRepository);
				const upsertSpy = vi
					.spyOn(workflowRepository, 'upsertImportedContent')
					.mockImplementation(async (content, ctx) => {
						if (content.id === childId) {
							throw new Error('child upsert failed');
						}
						return await originalUpsert(content, ctx);
					});

				const candidates = [remoteParent, remoteChild].map((workflow) =>
					mock<SourceControlledFile>({
						id: workflow.id,
						file: putWorkflowFile(workflow.id, workflow),
					}),
				);

				try {
					await expect(
						pullService.importWorkflowFromWorkFolder(candidates, importingUser.id, 'published'),
					).rejects.toThrow('child upsert failed');
				} finally {
					upsertSpy.mockRestore();
				}

				const [storedParent, storedChild] = await Promise.all([
					workflowRepository.findOneByOrFail({ id: parentId }),
					workflowRepository.findOneByOrFail({ id: childId }),
				]);
				expect(storedChild).toMatchObject({
					active: true,
					activeVersionId: initialChildVersionId,
				});
				expect(storedParent).toMatchObject({
					active: true,
					activeVersionId: remoteParent.versionId,
				});
			});
		});
	});

	describe('folder deletion on pull', () => {
		it.each([false, true])(
			'keeps Agent folders when they contain an Agent: %s',
			async (hasAgent) => {
				const project = await createTeamProject();
				const workflowFolder = await createFolder(project);
				const agentFolder = await createFolder(project, { resourceType: 'agent' });
				const agents = Container.get(AgentRepository);
				const agent = hasAgent
					? await createAgent({
							id: nanoid(),
							name: 'Support',
							projectId: project.id,
							parentFolderId: agentFolder.id,
						})
					: null;

				try {
					await service.deleteFoldersNotInWorkfolder([
						mock<SourceControlledFile>({ id: workflowFolder.id }),
						mock<SourceControlledFile>({ id: agentFolder.id }),
					]);

					expect(await folderRepository.existsBy({ id: workflowFolder.id })).toBe(false);
					expect(await folderRepository.existsBy({ id: agentFolder.id })).toBe(true);

					if (agent) {
						expect(await agents.findOneByOrFail({ id: agent.id })).toMatchObject({
							parentFolderId: agentFolder.id,
						});
					}
				} finally {
					if (agent) {
						await agents.delete(agent.id);
					}

					await folderRepository.delete([workflowFolder.id, agentFolder.id]);
				}
			},
		);
	});

	describe('credential deletion on pull', () => {
		let pullService: SourceControlImportService;

		beforeAll(() => {
			pullService = createService(Container.get(CredentialsService));
		});

		const credentialAttributes = () => ({ name: `credential-${nanoid()}`, data: '', type: 'test' });

		it('deletes the credentials owned by a deleted team project', async () => {
			const owner = await getGlobalOwner();
			const project = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), project);

			await pullService.deleteTeamProjectsNotInWorkfolder(
				owner,
				[mock<SourceControlledFile>({ id: project.id })],
				[],
			);

			await expect(projectRepository.findOneBy({ id: project.id })).resolves.toBeNull();
			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.toBeNull();
		});

		it('keeps a credential of a deleted team project when its import into a new project was skipped', async () => {
			const owner = await getGlobalOwner();
			const oldProject = await createTeamProject();
			const newProject = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), oldProject);
			const credentialFile = mock<SourceControlledFile>({ id: credential.id });

			vi.mocked(readFile).mockResolvedValue(Buffer.from('some-content'));
			const stub: ExportableCredential = {
				id: credential.id,
				name: credential.name,
				type: credential.type,
				data: {},
				ownedBy: { type: 'team', teamId: newProject.id, teamName: newProject.name },
			};
			vi.spyOn(utils, 'jsonParse').mockReturnValue(stub);
			mockPolicyEnforcementService.enforceContentImport.mockRejectedValueOnce(
				new PolicyViolationError([
					{ kind: 'credential-type-unavailable', checkId: 'test.check', message: 'not allowed' },
				]),
			);

			await pullService.importCredentialsFromWorkFolder([credentialFile], owner.id);
			await pullService.deleteTeamProjectsNotInWorkfolder(
				owner,
				[mock<SourceControlledFile>({ id: oldProject.id })],
				[credentialFile],
			);

			await expect(projectRepository.findOneBy({ id: oldProject.id })).resolves.toBeNull();
			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.not.toBeNull();
		});

		it('deletes a credential that has no owner', async () => {
			const owner = await getGlobalOwner();
			const credential = await createCredentials(credentialAttributes());

			await pullService.deleteCredentialsNotInWorkfolder(owner, [
				mock<SourceControlledFile>({ id: credential.id }),
			]);

			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.toBeNull();
		});

		it('deletes a credential owned by a project that the puller is not a member of', async () => {
			const owner = await getGlobalOwner();
			const project = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), project);

			await pullService.deleteCredentialsNotInWorkfolder(owner, [
				mock<SourceControlledFile>({ id: credential.id }),
			]);

			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.toBeNull();
		});

		it('keeps a credential that still has an owner when deleting credentials without an owner', async () => {
			const owner = await getGlobalOwner();
			const project = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), project);

			await Container.get(CredentialsService).deleteUnowned(owner, credential.id);

			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.not.toBeNull();
		});

		it('keeps a credential that is only shared, not owned, when deleting credentials without an owner', async () => {
			const owner = await getGlobalOwner();
			const ownerProject = await createTeamProject();
			const otherProject = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), ownerProject);
			await shareCredentialWithProjects(credential, [otherProject]);
			await projectRepository.delete({ id: ownerProject.id });

			await Container.get(CredentialsService).deleteUnowned(owner, credential.id);

			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.not.toBeNull();
		});

		it('deletes a credential whose owner project is gone but that is still shared into another project', async () => {
			const owner = await getGlobalOwner();
			const ownerProject = await createTeamProject();
			const otherProject = await createTeamProject();
			const credential = await createCredentials(credentialAttributes(), ownerProject);
			await shareCredentialWithProjects(credential, [otherProject]);
			await projectRepository.delete({ id: ownerProject.id });

			// The remaining non-owner share is enough for the regular, access-checked delete.
			await pullService.deleteCredentialsNotInWorkfolder(owner, [
				mock<SourceControlledFile>({ id: credential.id }),
			]);

			await expect(credentialsRepository.findOneBy({ id: credential.id })).resolves.toBeNull();
		});
	});
});
