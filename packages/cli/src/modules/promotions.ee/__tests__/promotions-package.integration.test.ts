import {
	AgentJsonConfigSchema,
	applyPackageResultSchema,
	type ApplyPackageResultDto,
	type ContinueApplyPackageDto,
	type PromotePackageResultDto,
	type PromotionApplyCheck,
	type PromotionDirection,
	type PromotionProviderType,
} from '@n8n/api-types';
import { LicenseState, exists } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	mockLogger,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Person, Project, User, WorkflowEntity } from '@n8n/db';
import {
	CredentialsRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	VariablesRepository,
	TagRepository,
	WorkflowHistoryRepository,
	WorkflowTagMappingRepository,
	FolderRepository,
	ProjectRepository,
	ProjectRelationRepository,
	SettingsRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersionRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { GLOBAL_OWNER_SCOPES, type Scope } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Cipher, InstanceSettings } from 'n8n-core';
import { jsonParse, type INode } from 'n8n-workflow';
import assert from 'node:assert';
import {
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	utimes,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SimpleGit } from 'simple-git';
import { onTestFinished } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { CredentialTypes } from '@/credential-types';
import { CredentialsService } from '@/credentials/credentials.service';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { BadRequestError, LockedError } from '@n8n/errors';
import { mockDataTableSizeValidator } from '@n8n/backend-module-data-table/testing';
import {
	DataTableRepository,
	DataTableColumnRepository,
	DataTableService,
} from '@n8n/backend-module-data-table';
import { PACKAGE_ENTITY_LAYOUT } from '@/modules/n8n-packages/io/manifest-entry';
import { createAgent } from '@test-integration/db/agents';
import {
	encryptCredentialData,
	saveCredential,
	shareCredentialWithProjects,
} from '@test-integration/db/credentials';
import { createTag } from '@test-integration/db/tags';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import {
	buildWorkflowReferencingVariables,
	executeWorkflowNode,
} from '@/modules/n8n-packages/__tests__/utils/test-builders';
import { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import {
	ExportDependencyPolicy,
	ExportVersionPolicy,
} from '@/modules/n8n-packages/n8n-packages.types';
import { PackageDirectoryInventoryReader } from '@/modules/n8n-packages';
import type { Publisher } from '@n8n/backend-services';
import { FolderService } from '@/services/folder.service';
import { ProjectService } from '@/services/project.service.ee';
import { TagService } from '@/services/tag.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { createFolder } from '@test-integration/db/folders';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import {
	createMember,
	createMemberWithApiKey,
	createOwnerWithApiKey,
	createUser,
} from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';
import { initNodeTypes, initCredentialsTypes, setupTestServer } from '@test-integration/utils';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';
import type { GitHostClients } from '../git-hosts/git-host-clients';
import { ApplyPreviewService } from '../apply-preview.service';
import { PromotePreviewService } from '../promote-preview.service';
import { PromotionCredentialSelectionService } from '../promotion-credential-selection.service';
import { LocalPackageEntities } from '../local-package-entities.service';
import { PromotionChangeService } from '../promotion-change.service';
import { PromotionEnvironmentResolver } from '../promotion-environment.resolver';
import { PromotionEnvironmentsService } from '../promotion-environments.service';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionProvidersService } from '../promotion-providers.service';
import { PromotionReviewsService } from '../promotion-reviews.service';
import { PromotionCheckoutCleanupService } from '../promotion-checkout-cleanup.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionsGitService } from '../promotions-git.service';
import { PromotionEnvironmentLockService } from '../promotion-environment-lock.service';
import { DerivedPackageReader } from '../derived-package';
import { PromotionsService } from '../promotions.service';
import { STALE_GIT_LOCK_AGE_MS } from '../constants';
import { WorkingCopyUpdater } from '../working-copy-updater';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';

import {
	copyGitRemote,
	createFixtureGit,
	createGitRemoteSeed,
	type TestRemote,
} from './utils/git-remote-fixture';
import {
	createProjectEnvironment,
	expectPushed,
	giveGenericGitReviews,
	writeInstancePromotionPackage,
} from './utils/promotion-fixtures';

beforeAll(async () => await testModules.loadModules(['agents']));
const testServer = setupTestServer({
	reuseServer: true,
	endpointGroups: ['publicApi'],
	modules: ['n8n-packages', 'promotions', 'data-table'],
	enabledFeatures: ['feat:promotions'],
});
const licenseMocker = testServer.license;

mockInstance(ActiveWorkflowManager);

let providerRepository: PromotionProviderRepository;
let environmentRepository: PromotionEnvironmentRepository;
const environmentRows = () => Container.get(DataSource).getRepository(PromotionEnvironment);
let linkRepository: PromotionEnvironmentProjectRepository;
let projectRepository: ProjectRepository;
let projectService: ProjectService;
let packagesService: N8nPackagesService;
let owner: Person;
let testRoot: string;
let remoteSeedRoot: string;
let remoteSeed: Promise<TestRemote> | undefined;
let service: PromotionsService;
let workingDirectory: PromotionWorkingDirectoryService;

beforeAll(async () => {
	await initNodeTypes();
	await initCredentialsTypes();
	mockInstance(CredentialTypes).recognizes.mockReturnValue(true);

	providerRepository = Container.get(PromotionProviderRepository);
	environmentRepository = Container.get(PromotionEnvironmentRepository);
	linkRepository = Container.get(PromotionEnvironmentProjectRepository);
	projectRepository = Container.get(ProjectRepository);
	projectService = Container.get(ProjectService);
	packagesService = Container.get(N8nPackagesService);

	licenseMocker.mockLicenseState(Container.get(LicenseState));
	licenseMocker.setDefaults({
		features: ['feat:projectRole:admin', 'feat:folders', 'feat:promotions'],
		quotas: { 'quota:maxTeamProjects': 100 },
	});
});

beforeAll(async () => {
	remoteSeedRoot = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-seed-'));
});

afterAll(async () => {
	if (remoteSeedRoot) await rm(remoteSeedRoot, { recursive: true, force: true });
});

beforeEach(async () => {
	await Container.get(AgentRepository).delete({});
	// Delete children before parents to satisfy the foreign keys.
	await Container.get(PromotionRunRepository).delete({});
	await linkRepository.delete({});
	await environmentRows().delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await Container.get(SettingsRepository).delete({ key: 'promotions.projectEnvironments' });
	await testDb.truncate([
		'WorkflowTagMapping',
		'TagEntity',
		'CredentialsEntity',
		'SharedCredentials',
		'DataTable',
		'DataTableColumn',
		'Folder',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
		'Variables',
	]);
	await Container.get(VariablesService).updateCache();
	mockDataTableSizeValidator();
	licenseMocker.reset();
	owner = await createOwnerWithApiKey();
	testRoot = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-roundtrip-'));

	// The stored payload is written in plaintext, so the identity cipher can read it back.
	const cipher = mock<Cipher>();
	cipher.decryptV2.mockImplementation(async (value) => value);
	cipher.encryptV2.mockImplementation(async (value) => String(value));
	const logger = mockLogger();
	const gitService = new PromotionsGitService(logger);
	const instanceSettings = mock<InstanceSettings>({
		n8nFolder: path.join(testRoot, 'instance'),
		instanceId: 'inst-test',
		isMultiMain: false,
	});
	workingDirectory = new PromotionWorkingDirectoryService(instanceSettings);
	const checkoutCleanup = new PromotionCheckoutCleanupService(
		workingDirectory,
		environmentRepository,
		Container.get(PromotionEnvironmentLockService),
		logger,
		mock<Publisher>(),
		instanceSettings,
	);
	service = new PromotionsService(
		new PromotionEnvironmentResolver(
			environmentRepository,
			linkRepository,
			projectRepository,
			Container.get(PromotionSettingsService),
		),
		new PromotionProvidersService(
			providerRepository,
			environmentRepository,
			gitService,
			cipher,
			mock<GitHostClients>(),
			mock<EventService>(),
			checkoutCleanup,
		),
		workingDirectory,
		checkoutCleanup,
		Container.get(PromotionEnvironmentLockService),
		new WorkingCopyUpdater(logger, Container.get(PackageImportConfig)),
		gitService,
		projectRepository,
		Container.get(SharedWorkflowRepository),
		projectService,
		Container.get(FolderService),
		Container.get(PromotionCredentialSelectionService),
		packagesService,
		Container.get(ApplyPreviewService),
		Container.get(PromotePreviewService),
		Container.get(DerivedPackageReader),
		Container.get(PackageImportConfig),
		Container.get(PromotionRunRepository),
		Container.get(PromotionReviewsService),
		mock<EventService>(),
		logger,
	);
	Container.set(PromotionsService, service);
});

afterEach(async () => {
	// A finished git process can still hold a file for a moment, so retry.
	await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function createRemote(subfolder = ''): Promise<TestRemote> {
	remoteSeed ??= createGitRemoteSeed(remoteSeedRoot);
	await remoteSeed;
	return await copyGitRemote(remoteSeedRoot, path.join(testRoot, subfolder));
}

/**
 * Writes the fixture through the repositories, so the local bare path is not
 * checked by the production remote URL validator.
 */
/** Branches the remote already has, so a clone finds them. */
async function createRemoteBranches(remote: TestRemote, branchNames: string[]) {
	for (const branchName of branchNames) {
		await remote.git.raw(['branch', branchName, 'main']);
	}
	await remote.git.raw(['push', 'origin', '--all']);
}

async function createInstanceEnvironments(
	remoteUrl: string,
	branches: { apply: string; promote: string } = { apply: 'main', promote: 'main' },
	createBranchOnPromotion = false,
	providerType: PromotionProviderType = 'git',
) {
	const provider = await providerRepository.insertProvider(
		{
			name: 'Bot user',
			type: providerType,
			authType: 'token',
			config: {
				schemaVersion: 1,
				...(providerType === 'gitlab' && { baseUrl: 'https://gitlab.example.com' }),
			},
			auth: JSON.stringify({
				schemaVersion: 1,
				username: providerType === 'gitlab' ? 'n8n' : 'git-user',
				password: 'git-password',
			}),
		},
		{},
	);
	const fields = {
		name: 'Production',
		scope: 'instance' as const,
		providerId: provider.id,
		remote: { schemaVersion: 1 as const, remoteUrl },
	};
	const apply = await environmentRepository.insertEnvironment(
		{
			...fields,
			direction: 'apply',
			settings: { schemaVersion: 1, branchName: branches.apply },
		},
		{},
	);
	const promote = await environmentRepository.insertEnvironment(
		{
			...fields,
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: branches.promote, createBranchOnPromotion },
		},
		{},
	);
	return { apply, promote };
}

async function snapshotApplyState() {
	return await Promise.all([
		Container.get(DataTableRepository).find({ order: { id: 'ASC' } }),
		Container.get(DataTableColumnRepository).find({ order: { id: 'ASC' } }),
		Container.get(ProjectRepository).find({ order: { id: 'ASC' } }),
		Container.get(ProjectRelationRepository)
			.find({
				relations: { role: true },
				order: { projectId: 'ASC', userId: 'ASC' },
			})
			.then((relations) => {
				for (const relation of relations) {
					relation.role.scopes.sort((a, b) => a.slug.localeCompare(b.slug));
				}
				return relations;
			}),
		Container.get(WorkflowRepository).find({ order: { id: 'ASC' } }),
		Container.get(SharedWorkflowRepository).find({
			order: { workflowId: 'ASC', projectId: 'ASC' },
		}),
		Container.get(WorkflowHistoryRepository).find({ order: { versionId: 'ASC' } }),
		Container.get(WorkflowPublishHistoryRepository).find({ order: { id: 'ASC' } }),
		Container.get(WorkflowPublishedVersionRepository).find({ order: { workflowId: 'ASC' } }),
		Container.get(WorkflowPublicationOutboxRepository).find({ order: { id: 'ASC' } }),
		Container.get(WorkflowPublicationTriggerStatusRepository).find({
			order: { workflowId: 'ASC', nodeId: 'ASC' },
		}),
		Container.get(FolderRepository).find({ order: { id: 'ASC' } }),
		Container.get(TagRepository).find({ order: { id: 'ASC' } }),
		Container.get(WorkflowTagMappingRepository).find({
			order: { workflowId: 'ASC', tagId: 'ASC' },
		}),
		Container.get(CredentialsRepository).find({ order: { id: 'ASC' } }),
		Container.get(SharedCredentialsRepository).find({
			order: { credentialsId: 'ASC', projectId: 'ASC' },
		}),
		Container.get(VariablesRepository).find({ order: { id: 'ASC' } }),
	]);
}

/** Seeds branch contents through the exporter. Roundtrip tests use Promote directly. */
async function exportPackageToRemote(remote: TestRemote) {
	await writeInstancePromotionPackage(owner, path.join(remote.workingDir, 'n8n'));
	await commitAndPushRemote(remote, 'Export Apply fixture');
	return { git: { branchName: 'main', commitSha: (await remote.git.revparse(['HEAD'])).trim() } };
}

async function prepareBindingApply(unselectedVariableName?: string) {
	const remote = await createRemote();
	const environments = await createInstanceEnvironments(remote.bareDir);
	await service.clone(environments.apply.id, owner);
	const project = await projectService.createTeamProject(
		owner,
		{
			name: 'Orders',
			icon: { type: 'icon', value: 'briefcase' },
		},
		{ description: 'Order workflows', customTelemetryTags: [{ key: ' team ', value: 'Sales' }] },
	);
	const credential = await saveCredential(
		{ name: 'Header credential', type: 'httpHeaderAuth', data: {} },
		{ project, role: 'credential:owner' },
	);
	const variable = await createVariable('API_URL', 'source value');
	const workflow = await createWorkflow(
		{
			name: 'Process order',
			nodes: [
				{
					id: 'n1',
					name: 'HTTP',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [0, 0],
					parameters: { url: '={{ $vars.API_URL }}' },
					credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
				},
			],
			connections: {},
		},
		project,
	);
	const unselectedVariable = unselectedVariableName
		? await createVariable(unselectedVariableName, 'unselected source value')
		: undefined;
	const unselectedWorkflow = unselectedVariable
		? await buildWorkflowReferencingVariables({
				name: 'Unselected workflow',
				project,
				variableNames: [unselectedVariable.key],
			})
		: undefined;
	const promoted = await exportPackageToRemote(remote);
	if (unselectedVariable) await Container.get(VariablesRepository).delete(unselectedVariable.id);
	await Container.get(CredentialsRepository).delete(credential.id);
	await Container.get(VariablesRepository).delete(variable.id);
	await Container.get(VariablesService).updateCache();
	await Container.get(WorkflowRepository).update(workflow.id, { name: 'Target workflow' });
	const removedProject = await createTeamProject('Target only', owner);
	await createWorkflow(
		{ name: 'Target only workflow', nodes: [], connections: {} },
		removedProject,
	);
	await createFolder(removedProject, { name: 'Target only folder' });
	return {
		remote,
		environments,
		commitSha: promoted.git.commitSha,
		project,
		credential,
		variable,
		workflow,
		removedProject,
		unselectedWorkflow,
		unselectedVariable,
	};
}

async function inspectBranch(
	bareDir: string,
	branch = 'main',
): Promise<{ git: SimpleGit; dir: string }> {
	const inspectionDir = path.join(testRoot, `inspection-${Date.now()}`);
	await createFixtureGit().clone(bareDir, inspectionDir, ['--branch', branch, '--single-branch']);
	return { git: createFixtureGit(inspectionDir), dir: inspectionDir };
}

async function readBranchEntities(
	inspectionDir: string,
	fileName: (typeof PACKAGE_ENTITY_LAYOUT)[
		| 'workflows'
		| 'folders'
		| 'projects'
		| 'credentials'
		| 'agents']['fileName'],
): Promise<Array<{ id: string; name: string; target: string }>> {
	const exportRoot = path.join(inspectionDir, 'n8n');
	const found: Array<{ id: string; name: string; target: string }> = [];
	const walk = async (dir: string): Promise<void> => {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(fullPath);
				continue;
			}
			if (entry.name !== fileName) continue;
			const parsed = jsonParse<{ id: string; name: string }>(await readFile(fullPath, 'utf-8'));
			found.push({
				id: parsed.id,
				name: parsed.name,
				target: path.relative(exportRoot, path.dirname(fullPath)).split(path.sep).join('/'),
			});
		}
	};
	await walk(exportRoot);
	return found;
}

/** Reads the `isArchived` flag of a workflow file on the branch, by id. */
async function readBranchWorkflowArchived(
	inspectionDir: string,
	workflowId: string,
): Promise<boolean | undefined> {
	const exportRoot = path.join(inspectionDir, 'n8n');
	let archived: boolean | undefined;
	const walk = async (dir: string): Promise<void> => {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(fullPath);
				continue;
			}
			if (entry.name !== 'workflow.json') continue;
			const parsed = jsonParse<{ id: string; isArchived: boolean }>(
				await readFile(fullPath, 'utf-8'),
			);
			if (parsed.id === workflowId) archived = parsed.isArchived;
		}
	};
	await walk(exportRoot);
	return archived;
}

async function setupProjectWithWorkflows(projectName: string, workflowNames: string[]) {
	const project = await createTeamProject(projectName, owner);
	const workflows = [];
	for (const name of workflowNames) {
		workflows.push(await createWorkflow({ name, nodes: [], connections: {} }, project));
	}
	return { project, workflows };
}

/** The Apply preview, read through the test's `service` and its working directory. */
async function loadApplyPreview(projectId: string, user: User = owner) {
	const preview = await changeService().getPreview(user, projectId, 'apply');
	assert(preview.check && preview.commitSha && preview.revision);
	return {
		...preview,
		check: preview.check,
		commitSha: preview.commitSha,
		revision: preview.revision,
	};
}

function changeService() {
	return new PromotionChangeService(
		service,
		packagesService,
		Container.get(ApplyPreviewService),
		Container.get(PromotePreviewService),
		Container.get(LocalPackageEntities),
		Container.get(PromotionEnvironmentResolver),
		Container.get(ProjectRepository),
		Container.get(PromotionCredentialSelectionService),
	);
}

async function listApplyChanges(projectId: string) {
	const { resources } = await changeService().getPreview(owner, projectId, 'apply');
	return resources.filter(({ change }) => change !== 'unchanged');
}

function dataTableNode(table: { id: string; name: string }): INode {
	return {
		id: `node-${table.id}`,
		name: table.name,
		type: 'n8n-nodes-base.dataTable',
		typeVersion: 1,
		position: [0, 0],
		parameters: { dataTableId: { __rl: true, mode: 'id', value: table.id } },
	};
}

/** Exports an Apply source whose workflow uses the Orders and Customers tables. */
async function prepareDataTableApply() {
	const remote = await createRemote();
	const environments = await createInstanceEnvironments(remote.bareDir);
	await service.clone(environments.apply.id, owner);
	const project = await createTeamProject('Sales', owner);
	const dataTableService = Container.get(DataTableService);
	const orders = await dataTableService.createDataTable(project.id, {
		name: 'Orders',
		columns: [
			{ name: 'email', type: 'string' },
			{ name: 'note', type: 'string' },
		],
	});
	const customers = await dataTableService.createDataTable(project.id, {
		name: 'Customers',
		columns: [{ name: 'email', type: 'string' }],
	});
	const workflow = await createWorkflow(
		{ name: 'Process order', nodes: [orders, customers].map(dataTableNode), connections: {} },
		project,
	);
	const plainWorkflow = await createWorkflow(
		{ name: 'Send report', nodes: [], connections: {} },
		project,
	);
	const promoted = await exportPackageToRemote(remote);
	return {
		environments,
		commitSha: promoted.git.commitSha,
		project,
		workflow,
		plainWorkflow,
		orders,
		customers,
		dataTableService,
	};
}

function headerAuthNode(credential: { id: string; name: string }): INode {
	return {
		id: `node-${credential.id}`,
		name: credential.name,
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [0, 0],
		parameters: { url: 'https://example.com' },
		credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
	};
}

/**
 * Exports an Apply source whose `Charge` workflow uses the `Billing header` credential and whose
 * `Report` workflow uses the `Report header` credential.
 */
async function prepareCredentialApply() {
	const remote = await createRemote();
	const environments = await createInstanceEnvironments(remote.bareDir);
	await service.clone(environments.apply.id, owner);
	const project = await createTeamProject('Billing', owner);
	const credential = await saveCredential(
		{ name: 'Billing header', type: 'httpHeaderAuth', data: { name: 'X-Token', value: 'secret' } },
		{ project, role: 'credential:owner' },
	);
	const reportCredential = await saveCredential(
		{ name: 'Report header', type: 'httpHeaderAuth', data: { name: 'X-Token', value: 'secret' } },
		{ project, role: 'credential:owner' },
	);
	const workflow = await createWorkflow(
		{ name: 'Charge', nodes: [headerAuthNode(credential)], connections: {} },
		project,
	);
	const reportWorkflow = await createWorkflow(
		{ name: 'Report', nodes: [headerAuthNode(reportCredential)], connections: {} },
		project,
	);
	await exportPackageToRemote(remote);
	return { remote, environments, project, credential, reportCredential, workflow, reportWorkflow };
}

/** Changes credential files on the branch, as a later promotion from the source would. */
async function changeBranchCredentials(
	remote: TestRemote,
	changes: Record<string, { name: string; data: Record<string, string> }>,
) {
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(fullPath);
				continue;
			}
			if (entry.name !== PACKAGE_ENTITY_LAYOUT.credentials.fileName) continue;
			const file = jsonParse<{ id: string }>(await readFile(fullPath, 'utf-8'));
			const change = changes[file.id];
			if (change) await writeFile(fullPath, JSON.stringify({ ...file, ...change }, null, 2));
		}
	};
	await walk(path.join(remote.workingDir, 'n8n'));
	// The reader ignores any manifest.json on the branch and derives each credential name from its
	// file. A change to the credential files is enough.
	await commitAndPushRemote(remote, 'Change credentials');
}

async function storedCredential(id: string) {
	const credential = await Container.get(CredentialsRepository).findOneByOrFail({ id });
	return {
		name: credential.name,
		updatedAt: credential.updatedAt,
		data: await Container.get(CredentialsService).decrypt(credential, true),
	};
}

async function writeRemoteFile(remote: TestRemote, relativePath: string, content: string) {
	const filePath = path.join(remote.workingDir, relativePath);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, content);
}

async function commitAndPushRemote(remote: TestRemote, message: string) {
	await remote.git.add(['--all']);
	await remote.git.commit(message);
	await remote.git.push('origin', 'main');
}

/** Rewrites every `workflow.json` under `dir` without credential names, as an older Promote wrote it. */
async function removeCredentialNamesFromWorkflowFiles(dir: string) {
	const files = (await readdir(dir, { recursive: true })).filter(
		(file) => path.basename(file) === 'workflow.json',
	);
	for (const file of files) {
		const filePath = path.join(dir, file);
		const workflow = jsonParse<{ nodes: INode[] }>(await readFile(filePath, 'utf-8'));
		for (const node of workflow.nodes) {
			for (const details of Object.values(node.credentials ?? {})) {
				const mutable: { name?: string } = details;
				delete mutable.name;
			}
		}
		await writeFile(filePath, JSON.stringify(workflow, null, '\t'));
	}
}

/** Removes the folder of one credential from a package, as a Promote that does not write it. */
async function removeCredentialFile(dir: string, credentialId: string) {
	const [file] = (await readdir(dir, { recursive: true })).filter(
		(entry) =>
			path.basename(entry) === 'credential.json' && path.dirname(entry).endsWith(credentialId),
	);
	assert(file, `No credential file for ${credentialId}`);
	await rm(path.join(dir, path.dirname(file)), { recursive: true });
}

async function remoteBlobSha(remote: TestRemote, filePath: string): Promise<string> {
	return (await createFixtureGit(remote.bareDir).raw(['rev-parse', `main:${filePath}`])).trim();
}

async function snapshotWorkingTree(dir: string): Promise<Map<string, string>> {
	const snapshot = new Map<string, string>();
	const walk = async (current: string) => {
		for (const entry of await readdir(current, { withFileTypes: true })) {
			if (entry.name === '.git') continue;
			const entryPath = path.join(current, entry.name);
			if (entry.isDirectory()) await walk(entryPath);
			else snapshot.set(path.relative(dir, entryPath), await readFile(entryPath, 'utf-8'));
		}
	};
	await walk(dir);
	return snapshot;
}

describe('Promote and Apply', () => {
	it('ignores role scope order in database snapshots', async () => {
		await createTeamProject('Orders', owner);
		const before = await snapshotApplyState();
		const repository = Container.get(ProjectRelationRepository);
		const findRelations = repository.find.bind(repository);
		const findSpy = vi.spyOn(repository, 'find').mockImplementationOnce(async (options) => {
			const relations = await findRelations(options);
			const relation = relations.find(({ role }) => role.scopes.length > 1);
			assert(relation);
			const originalSlugs = relation.role.scopes.map(({ slug }) => slug);
			relation.role.scopes.reverse();
			expect(relation.role.scopes.map(({ slug }) => slug)).not.toEqual(originalSlugs);
			return relations;
		});

		try {
			expect(await snapshotApplyState()).toEqual(before);
		} finally {
			findSpy.mockRestore();
		}
	});

	it('rejects a missing branch when the remote contains only tags', async () => {
		const remote = await createRemote();
		await remote.git.raw(['push', 'origin', 'HEAD:refs/tags/v1']);
		await createFixtureGit(remote.bareDir).raw(['update-ref', '-d', 'refs/heads/main']);
		const environments = await createInstanceEnvironments(remote.bareDir);
		await expect(service.clone(environments.promote.id, owner)).rejects.toThrow(
			'Remote branch does not exist: main',
		);
	});

	it('promotes workflows that use variables with an API key that holds only promotions:promote', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const remoteGit = createFixtureGit(remote.bareDir);
		const originalHead = (await remoteGit.revparse(['main'])).trim();
		const project = await createTeamProject('Orders', owner);
		await createVariable('API_URL', 'https://api.example.com');
		await buildWorkflowReferencingVariables({
			name: 'Process order',
			project,
			variableNames: ['API_URL'],
		});
		const promoteOnly = await createOwnerWithApiKey({ scopes: ['promotions:promote'] });

		const response = await testServer
			.publicApiAgentFor(promoteOnly)
			.post(`/promotions/environments/${environments.promote.id}/promote`)
			.send({ commitMessage: 'Export orders' });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toMatchObject({ counts: { variables: 1 } });
		expect((await remoteGit.revparse(['main'])).trim()).not.toBe(originalHead);
		// The value travels with the package, although the key has no variable:list scope.
		const filesWithValue = await remoteGit.raw([
			'grep',
			'-l',
			'https://api.example.com',
			'main',
			'--',
			'n8n/variables',
		]);
		expect(filesWithValue).toContain('variable.json');
	});

	it('replaces the checkout through the trash when Connect runs again', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const paths = workingDirectory.paths(environments.promote.id);
		await writeFile(path.join(paths.repositoryFolder, 'previous-checkout'), 'old');

		await service.clone(environments.promote.id, owner);

		await expect(stat(path.join(paths.repositoryFolder, 'previous-checkout'))).rejects.toThrow();
		await expect(stat(path.join(paths.repositoryFolder, '.git'))).resolves.toBeDefined();
		await expect(workingDirectory.readDescriptor(environments.promote.id)).resolves.toMatchObject({
			environmentId: environments.promote.id,
			checkoutBranchName: 'main',
		});
		await expect(readdir(paths.trashFolder)).resolves.toEqual([]);
	});

	it('rejects a second Promote on the same environment with 423 while the first runs', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await createTeamProject('Orders', owner);

		// Pause the first Promote inside the lock, so the second one overlaps it.
		const started = createDeferredPromise();
		const paused = createDeferredPromise();
		const exportPackage = packagesService.exportPackageToDirectory.bind(packagesService);
		const exportSpy = vi
			.spyOn(packagesService, 'exportPackageToDirectory')
			.mockImplementationOnce(async (...args) => {
				started.resolve();
				await paused.promise;
				return await exportPackage(...args);
			});

		try {
			const first = service.promote(environments.promote.id, owner, {
				commitMessage: 'First promote',
			});
			await started.promise;

			const second = service.promote(environments.promote.id, owner, {
				commitMessage: 'Second promote',
			});
			await expect(second).rejects.toThrow(LockedError);
			await expect(second).rejects.toMatchObject({ httpStatusCode: 423 });

			paused.resolve();
			const result = await first;
			expectPushed(result);

			const remoteGit = createFixtureGit(remote.bareDir);
			expect((await remoteGit.revparse(['main'])).trim()).toBe(result.git.commitSha);
			expect((await remoteGit.raw(['log', '-1', '--format=%s', 'main'])).trim()).toBe(
				'First promote',
			);
			expect(exportSpy).toHaveBeenCalledOnce();
		} finally {
			paused.resolve();
			exportSpy.mockRestore();
		}
	});

	it('exports all team projects and pushes to the base branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const project = await createTeamProject('Orders', owner);
		await createAgent({
			id: 'local-agent',
			name: 'Local Agent',
			projectId: project.id,
			schema: storedAgentConfig(
				AgentJsonConfigSchema.parse({
					name: 'Local Agent',
					model: '',
					instructions: '',
					subAgents: { agents: [{ agentId: 'external-agent' }] },
				}),
			),
		});
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			project,
		);

		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Export orders',
		});
		expectPushed(result);

		const inspectionDir = path.join(testRoot, 'promote-inspection');
		await createFixtureGit().clone(remote.bareDir, inspectionDir, [
			'--branch',
			'main',
			'--single-branch',
		]);
		const inspectionGit = createFixtureGit(inspectionDir);
		const remoteHead = (await inspectionGit.revparse(['HEAD'])).trim();
		const pushedCommit = (await inspectionGit.log({ maxCount: 1 })).latest;
		// The promote writes no committed manifest; the package is derived from the entity files.
		await expect(readFile(path.join(inspectionDir, 'n8n', 'manifest.json'))).rejects.toThrow();
		const projectEntry = (
			await readBranchEntities(inspectionDir, PACKAGE_ENTITY_LAYOUT.projects.fileName)
		).find(({ id }) => id === project.id);
		const workflowEntry = (
			await readBranchEntities(inspectionDir, PACKAGE_ENTITY_LAYOUT.workflows.fileName)
		).find(({ id }) => id === workflow.id);

		assert(projectEntry);
		assert(workflowEntry);
		assert(pushedCommit);
		assert(owner.firstName);
		assert(owner.lastName);
		expect(pushedCommit).toMatchObject({
			hash: remoteHead,
			message: 'Export orders',
			author_name: `${owner.firstName} ${owner.lastName}`,
			author_email: owner.email,
		});
		await expect(readFile(path.join(inspectionDir, 'README.md'), 'utf-8')).resolves.toContain(
			'n8n promotions test',
		);
		await expect(
			readFile(path.join(inspectionDir, 'n8n', projectEntry.target, 'project.json')),
		).resolves.toBeDefined();
		await expect(
			readFile(path.join(inspectionDir, 'n8n', workflowEntry.target, 'workflow.json')),
		).resolves.toBeDefined();
		expect(result.git).toEqual({ commitSha: remoteHead, branchName: 'main' });
		expect(result.counts.workflows).toBe(1);
		await expect(
			readBranchEntities(inspectionDir, PACKAGE_ENTITY_LAYOUT.agents.fileName),
		).resolves.toEqual([]);
	});

	// GitLab remotes must use the provider host, so a local remote only works with plain Git.
	// Only a provider with reviews pushes to a new branch.
	it.each(['git'] as const)(
		'creates a timestamped branch for each promotion with %s that has reviews',
		async (providerType) => {
			onTestFinished(giveGenericGitReviews());
			const remote = await createRemote();
			const environments = await createInstanceEnvironments(
				remote.bareDir,
				{ apply: 'main', promote: 'main' },
				true,
				providerType,
			);
			await service.clone(environments.promote.id, owner);

			const project = await createTeamProject('Orders', owner);
			const workflow = await createWorkflow(
				{ name: 'Process order', nodes: [], connections: {} },
				project,
			);
			const baseCommit = (await remote.git.revparse(['main'])).trim();

			const first = await service.promote(environments.promote.id, owner, {
				commitMessage: 'Promote orders',
				force: true,
			});
			expectPushed(first);
			const remoteGit = createFixtureGit(remote.bareDir);

			expect(first.git.branchName).toMatch(
				/^n8n-promotion\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
			);
			expect(
				(
					await remoteGit.raw([
						'rev-parse',
						first.git.branchName,
						`${first.git.branchName}^`,
						'main',
					])
				)
					.trim()
					.split(/\r?\n/),
			).toEqual([first.git.commitSha, baseCommit, baseCommit]);

			// Advance the base as a fast-forward merge on the host.
			await remoteGit.raw(['update-ref', 'refs/heads/main', first.git.commitSha]);
			const mergedBaseCommit = first.git.commitSha;
			await Container.get(WorkflowRepository).update(workflow.id, { name: 'Process order v2' });

			const second = await service.promote(environments.promote.id, owner, {
				commitMessage: 'Promote orders again',
			});
			expectPushed(second);

			expect(second.git.branchName).not.toBe(first.git.branchName);
			expect(
				(
					await remoteGit.raw([
						'rev-parse',
						second.git.branchName,
						`${second.git.branchName}^`,
						'main',
					])
				)
					.trim()
					.split(/\r?\n/),
			).toEqual([second.git.commitSha, mergedBaseCommit, mergedBaseCommit]);
		},
	);

	it('pushes a direct promotion after the base branch moved on the remote', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		const promote = async (commitMessage: string) =>
			await service.promote(environments.promote.id, owner, {
				commitMessage,
			});
		await exportPackageToRemote(remote);
		await service.clone(environments.promote.id, owner);

		// A merged review moves the base branch outside n8n.
		await writeFile(path.join(remote.workingDir, 'REVIEWED.md'), 'merged\n');
		await remote.git.add(['REVIEWED.md']);
		await remote.git.commit('Merge a promotion review');
		await remote.git.push('origin', 'main');
		const movedCommit = (await remote.git.revparse(['HEAD'])).trim();
		// An unchanged instance exports the same package, so add a workflow for a new commit.
		await createWorkflow({ name: 'Ship order', nodes: [], connections: {} }, project);

		const result = await promote('Second promotion');
		expectPushed(result);

		expect(result.git.commitSha).not.toBe(movedCommit);
		expect(
			(await createFixtureGit(remote.bareDir).raw(['rev-parse', 'main', 'main^']))
				.trim()
				.split(/\r?\n/),
		).toEqual([result.git.commitSha, movedCommit]);
	});

	it('clones again after a branched promotion cannot restore its checkout', async () => {
		// Only a provider with reviews pushes to a new branch.
		onTestFinished(giveGenericGitReviews());
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(
			remote.bareDir,
			{ apply: 'main', promote: 'main' },
			true,
		);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		// The promote commits only entity files, so it needs an entity to commit.
		await setupProjectWithWorkflows('Orders', ['Process order']);
		const { repositoryFolder, descriptorFile } = workingDirectory.paths(environmentId);
		const checkoutGit = createFixtureGit(repositoryFolder);
		const baseCommit = (await checkoutGit.revparse(['HEAD'])).trim();
		const invalidateDescriptor = workingDirectory.invalidateDescriptor.bind(workingDirectory);
		vi.spyOn(workingDirectory, 'invalidateDescriptor').mockImplementation(async (id) => {
			if ((await checkoutGit.revparse(['HEAD'])).trim() !== baseCommit) {
				throw new Error('Descriptor removal failed after commit');
			}
			await invalidateDescriptor(id);
		});
		// Keep the index locked after commit so the real Git reset fails.
		await writeFile(
			path.join(repositoryFolder, '.git', 'hooks', 'post-commit'),
			'#!/bin/sh\ntouch "$(git rev-parse --git-path index.lock)"\n',
			{ mode: 0o755 },
		);
		const request = { commitMessage: 'Promote package' };

		const result = await service.promote(environments.promote.id, owner, request);
		expectPushed(result);

		expect((await checkoutGit.revparse(['HEAD'])).trim()).toBe(result.git.commitSha);
		expect(result.git.commitSha).not.toBe(baseCommit);
		expect((await createFixtureGit(remote.bareDir).revparse([result.git.branchName])).trim()).toBe(
			result.git.commitSha,
		);
		await expect(readFile(descriptorFile)).rejects.toMatchObject({ code: 'ENOENT' });
		// A new service instance must also reject the cache after a restart.
		const reloadedDirectory = new PromotionWorkingDirectoryService(
			mock<InstanceSettings>({ n8nFolder: path.join(testRoot, 'instance') }),
		);
		await expect(reloadedDirectory.readDescriptor(environmentId)).resolves.toBeNull();
		await environmentRows().update(environmentId, {
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
		});
		// No Connect: the next Promote replaces the untrusted checkout by itself.
		await expect(service.promote(environments.promote.id, owner, request)).resolves.toMatchObject({
			git: { branchName: 'main' },
		});
		const remoteGit = createFixtureGit(remote.bareDir);
		expect((await remoteGit.revparse(['main^'])).trim()).toBe(baseCommit);
	});

	it('previews the whole-instance Apply and applies only the reviewed state', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);

		const sourceProject = await createTeamProject('Orders', owner);
		const sourceWorkflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			sourceProject,
		);
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [sourceProject.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: path.join(remote.workingDir, 'n8n') },
		);
		await remote.git.add(['--all']);
		await remote.git.commit('Export orders');
		await remote.git.push('origin', 'main');
		const remoteHead = (await remote.git.revparse(['HEAD'])).trim();

		await projectService.deleteProject(owner, sourceProject.id);
		const targetProject = await projectService.createTeamProject(
			owner,
			{ name: 'Orders (outdated)' },
			{ id: sourceProject.id },
		);
		const targetOnlyFolder = await createFolder(targetProject, { name: 'Legacy' });
		const targetOnlyWorkflow = await createWorkflow(
			{ name: 'Old order flow', nodes: [], connections: {}, parentFolder: targetOnlyFolder },
			targetProject,
		);
		const removedProject = await createTeamProject('Removed from Git', owner);
		const removedWorkflow = await createWorkflow(
			{ name: 'Old report', nodes: [], connections: {} },
			removedProject,
		);
		// No workflow uses it, so only the project deletion removes it.
		const unusedCredential = await saveCredential(
			{ name: 'Old report token', type: 'httpHeaderAuth', data: {} },
			{ project: removedProject, role: 'credential:owner' },
		);

		const reviewed = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		expect(reviewed.commitSha).toBe(remoteHead);
		expect(
			reviewed.resources
				.filter(({ change }) => change === 'deleted')
				.map(({ key }) => key)
				.sort(),
		).toEqual(
			[
				`project:${removedProject.id}`,
				`workflow:${removedWorkflow.id}`,
				`credential:${unusedCredential.id}`,
				`folder:${targetOnlyFolder.id}`,
				`workflow:${targetOnlyWorkflow.id}`,
			].sort(),
		);
		const expectedSource = {
			environmentId: reviewed.source.environmentId,
			commitSha: remoteHead,
			branchName: 'main',
		};

		// A project created after the review would be deleted too, so the reviewed confirmation stops.
		const lateProject = await createTeamProject('Created after review', owner);
		const stale = await service.continueApply(environments.apply.id, owner, {
			expectedSource,
			expectedPreviewRevision: reviewed.revision,
			confirmDestructiveChanges: true,
		});
		expect(stale.status).toBe('preview-changed');
		expect(await projectRepository.findOneBy({ id: removedProject.id })).not.toBeNull();
		await projectService.deleteProject(owner, lateProject.id);

		const fresh = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		const blocked = await service.apply(environments.apply.id, owner, {
			expectedSource,
			expectedPreviewRevision: fresh.revision,
		});
		assert(blocked.status === 'blocked');
		expect(blocked.check.conflicts).toEqual([
			{
				kind: 'project',
				code: 'project-deletion',
				project: { id: removedProject.id, name: 'Removed from Git' },
			},
		]);
		expect(await projectRepository.findOneBy({ id: removedProject.id })).not.toBeNull();

		// The confirmed policy plans differently, but the unconfirmed preview revision still matches.
		const deleteProject = vi.spyOn(projectService, 'deleteProject');
		const result = await service.continueApply(
			environments.apply.id,
			owner,
			{
				expectedSource,
				expectedPreviewRevision: fresh.revision,
				confirmDestructiveChanges: true,
			},
			'editor_ui',
		);
		assert(result.status === 'applied');

		expect(deleteProject).toHaveBeenCalledWith(
			owner,
			removedProject.id,
			{ publicApi: 'editor_ui' },
			{},
		);
		deleteProject.mockRestore();
		expect(await projectRepository.findOneBy({ id: removedProject.id })).toBeNull();
		expect(await projectRepository.findOneBy({ id: targetProject.id })).toMatchObject({
			name: 'Orders',
		});
		expect(
			await Container.get(WorkflowRepository).findOneBy({ id: sourceWorkflow.id }),
		).toMatchObject({ name: 'Process order' });
		expect(
			await Container.get(WorkflowRepository).findOneBy({ id: targetOnlyWorkflow.id }),
		).toBeNull();
		expect(await Container.get(FolderRepository).findOneBy({ id: targetOnlyFolder.id })).toBeNull();
		expect(result.counts.projects.deleted).toBe(1);
		expect(result.counts.workflows.deleted).toBe(1);
		expect(result.counts.folders.removed).toBe(1);
		expect(result.git).toEqual({ commitSha: remoteHead, branchName: 'main' });
	});

	it('keeps every project whose folder is on the branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const listed = await createTeamProject('Orders', owner);
		const unlisted = await createTeamProject('Unlisted', owner);
		const exportDir = path.join(remote.workingDir, 'n8n');
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [listed.id, unlisted.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: exportDir },
		);
		await commitAndPushRemote(remote, 'Export two projects');

		const result = await service.apply(environments.apply.id, owner);

		assert(result.status === 'applied', JSON.stringify(result));
		expect(result.counts.projects.deleted).toBe(0);
		expect(await projectRepository.findOneBy({ id: unlisted.id })).not.toBeNull();
	});

	it('stops Apply on a tag file that is not valid JSON, and names the file', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const sourceProject = await createTeamProject('Orders', owner);
		const exportDir = path.join(remote.workingDir, 'n8n');
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [sourceProject.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: exportDir },
		);
		// Apply reads the package that the derive gives, and the derive reads every tag file.
		await mkdir(path.join(exportDir, 'tags', 'broken-t1'), { recursive: true });
		await writeFile(path.join(exportDir, 'tags', 'broken-t1', 'tag.json'), 'not json');
		await commitAndPushRemote(remote, 'Add a broken tag file');

		await expect(service.apply(environments.apply.id, owner)).rejects.toThrow(
			'Package tag file at tags/broken-t1/tag.json is not valid JSON.',
		);
	});

	it('previews and applies a workflow file that the head adds, and derives the commit once', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const sourceProject = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, sourceProject);
		const exportTo = async (targetDir: string) =>
			await packagesService.exportPackageToDirectory(
				{
					user: owner,
					projectIds: [sourceProject.id],
					includeVariableValues: true,
					includeTags: true,
					dependencyPolicy: ExportDependencyPolicy.Fail,
					versionPolicy: ExportVersionPolicy.Latest,
				},
				{ targetDir },
			);
		const exportDir = path.join(remote.workingDir, 'n8n');
		await exportTo(exportDir);
		await commitAndPushRemote(remote, 'Export orders');
		// A second export holds the new workflow. Only its directory reaches the branch; the package
		// is derived from the entity files, so the added folder is enough.
		const added = await createWorkflow(
			{ name: 'Refund order', nodes: [], connections: {} },
			sourceProject,
		);
		const staging = await mkdtemp(path.join(tmpdir(), 'promotions-head-'));
		onTestFinished(async () => await rm(staging, { recursive: true, force: true }));
		await exportTo(staging);
		const [projectDir] = await readdir(path.join(staging, 'projects'));
		const workflowsDir = path.join('projects', projectDir, 'workflows');
		const addedDir = (await readdir(path.join(staging, workflowsDir))).find((name) =>
			name.endsWith(`-${added.id}`),
		);
		assert(addedDir);
		await cp(
			path.join(staging, workflowsDir, addedDir),
			path.join(exportDir, workflowsDir, addedDir),
			{
				recursive: true,
			},
		);
		await commitAndPushRemote(remote, 'Add a workflow file');
		await Container.get(WorkflowRepository).delete(added.id);
		const inventoryRead = vi.spyOn(Container.get(PackageDirectoryInventoryReader), 'read');
		onTestFinished(() => inventoryRead.mockRestore());

		const preview = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		const result = await service.apply(environments.apply.id, owner);

		expect(preview.resources).toContainEqual(
			expect.objectContaining({ key: `workflow:${added.id}`, change: 'added' }),
		);
		assert(result.status === 'applied', JSON.stringify(result));
		expect(await Container.get(WorkflowRepository).findOneBy({ id: added.id })).toMatchObject({
			name: 'Refund order',
		});
		// The preview and the Apply read one commit, so the cache derives it one time.
		expect(inventoryRead).toHaveBeenCalledTimes(1);
	});

	it('removes the manifest.json of an older branch on the next project Promote', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		// An older n8n committed the manifest.json that the export writes.
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [project.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: path.join(remote.workingDir, 'n8n') },
		);
		await commitAndPushRemote(remote, 'Export from an older n8n');
		await service.clone(environments.promote.id, owner);
		const added = await createWorkflow(
			{ name: 'Refund order', nodes: [], connections: {} },
			project,
		);

		await service.promoteProjectSelection(project.id, owner, { workflowIds: [added.id] });

		const { dir } = await inspectBranch(remote.bareDir);
		await expect(readFile(path.join(dir, 'n8n', 'manifest.json'))).rejects.toThrow();
		expect(await readBranchEntities(dir, 'workflow.json')).toContainEqual(
			expect.objectContaining({ id: added.id }),
		);
	});

	it('refuses a project Promote without changes on an older branch with a manifest.json', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const project = await createTeamProject('Orders', owner);
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			project,
		);
		await service.clone(environments.promote.id, owner);
		await service.promoteProjectSelection(project.id, owner, { workflowIds: [workflow.id] });
		// An older n8n also committed the manifest.json that the export writes.
		await remote.git.pull('origin', 'main');
		await writeFile(path.join(remote.workingDir, 'n8n', 'manifest.json'), '{}');
		await commitAndPushRemote(remote, 'Add a manifest from an older n8n');

		await expect(
			service.promoteProjectSelection(project.id, owner, { workflowIds: [workflow.id] }),
		).rejects.toThrow('Nothing to promote');
	});

	it('previews and applies an older branch whose manifest.json still holds requirement reasons', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const sourceProject = await createTeamProject('Orders', owner);
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			sourceProject,
		);
		const exportDir = path.join(remote.workingDir, 'n8n');
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [sourceProject.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: exportDir },
		);
		// An older branch kept a committed manifest.json with requirement reasons. The reader no
		// longer reads it: the package is derived from the entity files, so this file is ignored.
		const manifestPath = path.join(exportDir, 'manifest.json');
		await writeFile(
			manifestPath,
			JSON.stringify({
				packageFormatVersion: '1',
				requirements: {
					credentials: [
						{
							id: 'gone-credential',
							name: 'Old key',
							type: 'httpHeaderAuth',
							reason: 'confirmed-missing',
							usedBy: [],
						},
					],
				},
			}),
		);
		await commitAndPushRemote(remote, 'Export with reasons');
		await Container.get(WorkflowRepository).update(workflow.id, { name: 'Process order here' });

		const preview = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		const result = await service.apply(environments.apply.id, owner);

		expect(preview.resources).toContainEqual(
			expect.objectContaining({ key: `workflow:${workflow.id}`, change: 'modified' }),
		);
		assert(result.status === 'applied', JSON.stringify(result));
		expect(await Container.get(WorkflowRepository).findOneBy({ id: workflow.id })).toMatchObject({
			name: 'Process order',
		});
	});

	it('applies a package whose workflow sits two folders deep', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);

		const sourceProject = await createTeamProject('Orders', owner);
		const parentFolder = await createFolder(sourceProject, { name: 'Operations' });
		const childFolder = await createFolder(sourceProject, {
			name: 'Orders',
			parentFolder,
		});
		const sourceWorkflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {}, parentFolder: childFolder },
			sourceProject,
		);
		await packagesService.exportPackageToDirectory(
			{
				user: owner,
				projectIds: [sourceProject.id],
				includeVariableValues: true,
				includeTags: true,
				dependencyPolicy: ExportDependencyPolicy.Fail,
				versionPolicy: ExportVersionPolicy.Latest,
			},
			{ targetDir: path.join(remote.workingDir, 'n8n') },
		);
		await remote.git.add(['--all']);
		await remote.git.commit('Export nested orders');
		await remote.git.push('origin', 'main');

		// Apply into a fresh target: the project and its folders do not exist yet.
		await projectService.deleteProject(owner, sourceProject.id);
		await projectService.createTeamProject(
			owner,
			{ name: 'Orders (outdated)' },
			{ id: sourceProject.id },
		);

		const result = await service.apply(environments.apply.id, owner);
		assert(result.status === 'applied');

		const importedParent = await Container.get(FolderRepository).findOneBy({ id: parentFolder.id });
		const importedChild = await Container.get(FolderRepository).findOneBy({ id: childFolder.id });
		expect(importedParent?.parentFolderId).toBeNull();
		expect(importedChild?.parentFolderId).toBe(parentFolder.id);

		const importedWorkflow = await Container.get(WorkflowRepository).findOne({
			where: { id: sourceWorkflow.id },
			relations: { parentFolder: true },
		});
		expect(importedWorkflow?.name).toBe('Process order');
		expect(importedWorkflow?.parentFolder?.id).toBe(childFolder.id);
	});

	it.each([
		{ targetValue: '', shadow: false, missingProject: true },
		{ targetValue: 'configured target value', shadow: true, missingProject: false },
	])(
		'continues after binding setup with missing project: $missingProject',
		async ({ targetValue, shadow, missingProject }) => {
			const { environments, credential, variable, project, workflow, removedProject } =
				await prepareBindingApply();
			if (missingProject) await projectService.deleteProject(owner, project.id);
			const before = await snapshotApplyState();
			const agent = testServer.publicApiAgentFor(owner);
			const applyResponse = await agent
				.post(`/promotions/environments/${environments.apply.id}/apply`)
				.send({})
				.expect(422);
			const blocked = applyResponse.body.meta.result;
			assert(blocked.status === 'blocked');
			expect(blocked.check.missingBindings).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ kind: 'credential', sourceId: credential.id }),
					expect.objectContaining({
						kind: 'variable',
						name: variable.key,
						sourceValue: variable.value,
					}),
				]),
			);
			expect(await snapshotApplyState()).toEqual(before);
			expect(blocked).not.toHaveProperty('counts');
			const request = {
				expectedSource: { environmentId: blocked.environmentId, ...blocked.git },
				confirmDestructiveChanges: true,
			};

			const stillBlocked = (
				await agent
					.post(`/promotions/environments/${environments.apply.id}/apply/continue`)
					.send(request)
					.expect(422)
			).body.meta.result;
			expect(stillBlocked).toEqual(blocked);
			expect(await snapshotApplyState()).toEqual(before);

			if (missingProject) {
				expect(blocked.check.missingProjects).toEqual([
					{
						id: project.id,
						name: project.name,
						icon: project.icon,
						description: project.description,
						customTelemetryTags: project.customTelemetryTags,
					},
				]);
				await agent.post('/projects').send(blocked.check.missingProjects[0]).expect(201);
				// A failed binding request must leave the created project in place.
				await agent.post('/credentials').send({ projectId: project.id }).expect(400);
				expect(await projectRepository.findOneBy({ id: project.id })).toMatchObject(
					blocked.check.missingProjects[0],
				);
			} else {
				await projectRepository.update(project.id, {
					name: 'Outdated',
					description: 'Outdated',
					icon: null,
					customTelemetryTags: [],
				});
			}

			const targetData = { name: 'Authorization', value: 'target-secret' };
			const createBody = {
				id: credential.id,
				name: credential.name,
				type: credential.type,
				projectId: project.id,
				data: targetData,
			};
			await agent
				.post('/credentials')
				.send({ ...createBody, id: 'different-id' })
				.expect(200);
			const wrongId = (
				await agent
					.post(`/promotions/environments/${environments.apply.id}/apply/continue`)
					.send(request)
					.expect(422)
			).body.meta.result;
			expect(wrongId.status).toBe('blocked');
			expect(wrongId.check.missingBindings).toContainEqual(
				expect.objectContaining({ kind: 'credential', sourceId: credential.id }),
			);
			const created = await agent.post('/credentials').send(createBody).expect(200);
			expect(created.body.id).toBe(credential.id);
			expect(created.body).not.toHaveProperty('data');
			const stored = await Container.get(CredentialsRepository).findOneByOrFail({
				id: credential.id,
			});
			const targetVariable = await createVariable(variable.key, targetValue);
			const override = shadow
				? await createProjectVariable(variable.key, 'project override', project)
				: undefined;
			const result = (
				await agent
					.post(`/promotions/environments/${environments.apply.id}/apply/continue`)
					.send(request)
					.expect(200)
			).body;
			assert(result.status === 'applied', JSON.stringify(result));
			expect(result.warnings).toEqual(
				shadow ? [expect.objectContaining({ code: 'variable-shadowed', name: variable.key })] : [],
			);
			expect(await projectRepository.findOneBy({ id: project.id })).toMatchObject({
				id: project.id,
				name: project.name,
				icon: project.icon,
				description: project.description,
				customTelemetryTags: project.customTelemetryTags,
			});
			expect(result.counts.projects.created).toBe(0);

			expect(result.counts.credentials).toEqual({ matched: 1, stubbed: 0, updated: 0 });
			expect(result.counts.variables).toMatchObject({ created: 0, updated: 0, stubbed: 0 });
			expect(
				await Container.get(VariablesRepository).findOneByOrFail({ id: targetVariable.id }),
			).toMatchObject({ value: targetValue });
			if (override)
				expect(
					await Container.get(VariablesRepository).findOneByOrFail({ id: override.id }),
				).toMatchObject({ value: 'project override' });
			expect(
				await Container.get(WorkflowRepository).findOneByOrFail({ id: workflow.id }),
			).toMatchObject({
				name: workflow.name,
				nodes: [
					expect.objectContaining({
						credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
					}),
				],
			});
			expect(
				await Container.get(CredentialsRepository).findOneByOrFail({ id: credential.id }),
			).toEqual(stored);
			expect(await projectRepository.findOneBy({ id: removedProject.id })).toBeNull();
		},
	);

	it('stops Continue when the remote commit changes and permits a new review', async () => {
		const { environments, remote, project } = await prepareBindingApply();
		await projectService.deleteProject(owner, project.id);
		const blocked = await service.apply(environments.apply.id, owner);
		assert(blocked.status === 'blocked');
		await testServer
			.publicApiAgentFor(owner)
			.post('/projects')
			.send(blocked.check.missingProjects[0])
			.expect(201);
		const before = await snapshotApplyState();
		await writeRemoteFile(remote, 'README.md', 'Updated description');
		await commitAndPushRemote(remote, 'Update description');
		const result = await service.continueApply(environments.apply.id, owner, {
			expectedSource: { environmentId: blocked.environmentId, ...blocked.git },
		});
		expect(result).toEqual({
			status: 'source-changed',
			environmentId: blocked.environmentId,
			git: { branchName: 'main', commitSha: (await remote.git.revparse(['HEAD'])).trim() },
		});
		expect(await snapshotApplyState()).toEqual(before);
		const reviewed = await service.apply(environments.apply.id, owner);
		expect(reviewed.status).toBe('blocked');
		expect(reviewed.git).toEqual(result.git);
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('stops the first Apply when the reviewed commit moved and accepts the current one', async () => {
		const { environments, remote } = await prepareBindingApply();
		const reviewed = await service.apply(environments.apply.id, owner);
		assert(reviewed.status === 'blocked');
		const before = await snapshotApplyState();
		await writeRemoteFile(remote, 'README.md', 'Updated description');
		await commitAndPushRemote(remote, 'Update description');
		const source = { environmentId: reviewed.environmentId, ...reviewed.git };

		const moved = await service.apply(environments.apply.id, owner, { expectedSource: source });
		expect(moved).toEqual({
			status: 'source-changed',
			environmentId: reviewed.environmentId,
			git: { branchName: 'main', commitSha: (await remote.git.revparse(['HEAD'])).trim() },
		});
		expect(await snapshotApplyState()).toEqual(before);

		const current = await service.apply(environments.apply.id, owner, {
			expectedSource: { ...source, ...moved.git },
		});
		expect(current.status).toBe('blocked');
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('refuses an Apply when the package directory holds no package', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		await writeRemoteFile(remote, 'n8n/.gitkeep', '');
		await commitAndPushRemote(remote, 'Add package directory');
		const before = await snapshotApplyState();
		await expect(service.apply(environments.apply.id, owner)).rejects.toThrow(
			'The remote branch has no exported package to import. Promote to it first.',
		);
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('promotes and applies on a main that never ran Connect', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const project = await createTeamProject('Orders', owner);
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			project,
		);

		const promoteResult = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Promote from a main without a checkout',
		});
		expectPushed(promoteResult);
		await Container.get(WorkflowRepository).delete({ id: workflow.id });
		const applyResult = await service.apply(environments.apply.id, owner);

		expect((await createFixtureGit(remote.bareDir).revparse(['main'])).trim()).toBe(
			promoteResult.git.commitSha,
		);
		assert(applyResult.status === 'applied');
		expect(applyResult.git.commitSha).toBe(promoteResult.git.commitSha);
		expect(await Container.get(WorkflowRepository).findOneBy({ id: workflow.id })).toMatchObject({
			name: 'Process order',
		});
		for (const environment of [environments.promote, environments.apply]) {
			await expect(workingDirectory.readDescriptor(environment.id)).resolves.not.toBeNull();
		}
	});

	it('promotes after a restart removed the checkout', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await createTeamProject('Orders', owner);
		// A main without a persistent volume starts with an empty n8n folder.
		await rm(workingDirectory.paths(environments.promote.id).rootFolder, {
			recursive: true,
			force: true,
		});

		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Promote after a restart',
		});
		expectPushed(result);

		expect((await createFixtureGit(remote.bareDir).revparse(['main'])).trim()).toBe(
			result.git.commitSha,
		);
	});

	it('promotes an archived workflow and archives it on apply instead of removing it', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);

		const project = await createTeamProject('Orders', owner);
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			project,
		);
		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.update(workflow.id, { isArchived: true });

		const promoteResult = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Archive order flow',
		});
		expectPushed(promoteResult);
		expect(promoteResult.counts.workflows).toBe(1);

		// The target still holds the active copy; the apply must archive it, not delete it.
		await workflowRepository.update(workflow.id, { isArchived: false });

		const firstApply = await service.apply(environments.apply.id, owner);
		assert(firstApply.status === 'applied');

		expect(await workflowRepository.findOneBy({ id: workflow.id })).toMatchObject({
			isArchived: true,
		});
		expect(firstApply.counts.workflows).toMatchObject({ updated: 1, deleted: 0, archived: 0 });

		// Archived on both sides now; a second apply must still succeed.
		const secondApply = await service.apply(environments.apply.id, owner);
		assert(secondApply.status === 'applied');

		expect(secondApply.counts.workflows).toMatchObject({ updated: 1, deleted: 0 });
		expect(await workflowRepository.findOneBy({ id: workflow.id })).toMatchObject({
			isArchived: true,
		});
	});

	it('deletes a previously archived workflow and its now-empty folder on apply once removed from the branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);

		const project = await createTeamProject('Orders', owner);
		const kept = await createWorkflow({ name: 'Kept', nodes: [], connections: {} }, project);
		const legacyFolder = await createFolder(project, { name: 'Legacy' });
		const archived = await createWorkflow(
			{
				name: 'Archived order',
				nodes: [],
				connections: {},
				parentFolder: legacyFolder,
				isArchived: true,
			},
			project,
		);
		const workflowRepository = Container.get(WorkflowRepository);
		const folderRepository = Container.get(FolderRepository);

		// Source archives the workflow and promotes; target applies and archives it.
		await service.promote(environments.promote.id, owner, { commitMessage: 'Archive order flow' });
		await workflowRepository.update(archived.id, { isArchived: false });
		const firstApply = await service.apply(environments.apply.id, owner);
		assert(firstApply.status === 'applied');
		expect((await workflowRepository.findOneBy({ id: archived.id }))?.isArchived).toBe(true);

		// Source deletes the archived workflow and folder and promotes.
		await workflowRepository.delete({ id: archived.id });
		await folderRepository.delete({ id: legacyFolder.id });
		await service.promote(environments.promote.id, owner, {
			commitMessage: 'Delete archived order flow',
		});

		// Target still holds the archived workflow and folder that the first apply wrote.
		const targetFolder = await folderRepository.save(
			folderRepository.create({
				id: legacyFolder.id,
				name: 'Legacy',
				resourceType: 'workflow',
				homeProject: project,
				parentFolder: null,
			}),
		);
		const targetArchived = await createWorkflow(
			{
				id: archived.id,
				name: 'Archived order',
				nodes: [],
				connections: {},
				parentFolder: targetFolder,
				isArchived: true,
			},
			project,
		);

		const preview = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		expect(
			preview.resources
				.filter(({ change }) => change === 'deleted')
				.map(({ key }) => key)
				.sort(),
		).toEqual([`folder:${targetFolder.id}`, `workflow:${targetArchived.id}`].sort());

		const secondApply = await service.apply(environments.apply.id, owner);
		assert(secondApply.status === 'applied');

		expect(secondApply.counts.workflows).toMatchObject({ deleted: 1, archived: 0 });
		expect(secondApply.counts.folders).toMatchObject({ removed: 1 });
		expect(await workflowRepository.findOneBy({ id: targetArchived.id })).toBeNull();
		expect(await folderRepository.findOneBy({ id: targetFolder.id })).toBeNull();
		expect(await workflowRepository.findOneBy({ id: kept.id })).not.toBeNull();

		const converged = await changeService().getInstanceApplyPreview(owner, environments.apply.id);
		expect(converged.resources.filter(({ change }) => change !== 'unchanged')).toEqual([]);
	});

	it('promotes to its base branch and applies from a different branch', async () => {
		const remote = await createRemote();
		await createRemoteBranches(remote, ['staging', 'dev']);
		const environments = await createInstanceEnvironments(remote.bareDir, {
			apply: 'dev',
			promote: 'staging',
		});
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);

		// Seed `dev` with a package from somewhere else, then take that project away
		// so the Apply has to bring it back.
		const project = await createTeamProject('Orders', owner);
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {} },
			project,
		);
		const promoteResult = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Promote to staging',
		});
		expectPushed(promoteResult);
		await remote.git.raw(['fetch', 'origin']);
		await remote.git.raw(['push', 'origin', 'refs/remotes/origin/staging:refs/heads/dev']);
		const devHead = (await remote.git.revparse(['origin/staging'])).trim();
		await Container.get(WorkflowRepository).delete({ id: workflow.id });

		const applyResult = await service.apply(environments.apply.id, owner);

		expect(promoteResult.git.branchName).toBe('staging');
		expect(applyResult.git).toEqual({ commitSha: devHead, branchName: 'dev' });
		expect(await Container.get(WorkflowRepository).findOneBy({ id: workflow.id })).toMatchObject({
			name: 'Process order',
		});

		// `main` never took part, so the packageless branch is untouched.
		const inspectionDir = path.join(testRoot, 'main-inspection');
		await createFixtureGit().clone(remote.bareDir, inspectionDir, [
			'--branch',
			'main',
			'--single-branch',
		]);
		await expect(readFile(path.join(inspectionDir, 'n8n', 'manifest.json'))).rejects.toThrow();
	});
});

describe('Apply a project selection', () => {
	it('imports only the selected workflow and preserves unselected instance content', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', [
			'Selected',
			'Sibling',
		]);
		await exportPackageToRemote(remote);
		const { dir } = await inspectBranch(remote.bareDir);
		expect((await readBranchEntities(dir, 'workflow.json')).map(({ id }) => id).sort()).toEqual(
			workflows.map(({ id }) => id).sort(),
		);

		const repository = Container.get(WorkflowRepository);
		await repository.delete(workflows[0].id);
		await repository.update(workflows[1].id, { name: 'Local sibling' });
		const other = await setupProjectWithWorkflows('Target only', ['Other workflow']);
		const siblingBefore = await repository.findOneByOrFail({ id: workflows[1].id });
		const otherBefore = await repository.findOneByOrFail({ id: other.workflows[0].id });
		const projectsBefore = await projectRepository.find({ order: { id: 'ASC' } });
		const sharesBefore = await Container.get(SharedWorkflowRepository).find({
			order: { workflowId: 'ASC', projectId: 'ASC' },
		});

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id],
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: {
				projects: { created: 0, updated: 0, deleted: 0 },
				workflows: { created: 1, updated: 0, archived: 0, deleted: 0 },
			},
		});
		expect(await repository.findOneByOrFail({ id: workflows[0].id })).toMatchObject({
			name: workflows[0].name,
			isArchived: false,
		});
		expect(await repository.findOneByOrFail({ id: workflows[1].id })).toEqual(siblingBefore);
		expect(await repository.findOneByOrFail({ id: other.workflows[0].id })).toEqual(otherBefore);
		expect(await projectRepository.find({ order: { id: 'ASC' } })).toEqual(projectsBefore);
		expect(await repository.count()).toBe(3);
		const sharesAfter = await Container.get(SharedWorkflowRepository).find({
			order: { workflowId: 'ASC', projectId: 'ASC' },
		});
		expect(sharesAfter.filter(({ workflowId }) => workflowId !== workflows[0].id)).toEqual(
			sharesBefore,
		);
		expect(sharesAfter).toContainEqual(
			expect.objectContaining({
				workflowId: workflows[0].id,
				projectId: project.id,
				role: 'workflow:owner',
			}),
		);
	});

	it('deletes a selected workflow absent from the branch and keeps its sibling', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Sibling']);
		await exportPackageToRemote(remote);
		const removed = await createWorkflow(
			{ name: 'Target only', nodes: [], connections: {} },
			project,
		);
		const repository = Container.get(WorkflowRepository);
		const siblingBefore = await repository.findOneByOrFail({ id: workflows[0].id });

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [removed.id],
		});

		// Promotion applies the selection with `overwriteDeletionPolicy: 'hard-delete'`: an
		// archived-in-place workflow would stay on the target and read as a `deleted` diff row forever,
		// so a branch-absent selection is removed to make the diff converge.
		expect(result).toMatchObject({
			status: 'applied',
			counts: {
				workflows: { created: 0, updated: 0, archived: 0, deleted: 1 },
				projects: { deleted: 0 },
			},
		});
		expect(await repository.findOneBy({ id: removed.id })).toBeNull();
		expect(await repository.findOneByOrFail({ id: workflows[0].id })).toEqual(siblingBefore);
		expect(await repository.count()).toBe(1);
		expect(await projectRepository.findOneBy({ id: project.id })).not.toBeNull();
	});

	it('deletes a selected workflow that is already archived on the target', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project } = await setupProjectWithWorkflows('Orders', ['Sibling']);
		await exportPackageToRemote(remote);
		const archived = await createWorkflow(
			{ name: 'Archived target', nodes: [], connections: {}, isArchived: true },
			project,
		);
		const repository = Container.get(WorkflowRepository);

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [archived.id],
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: { workflows: { archived: 0, deleted: 1 } },
		});
		expect(await repository.findOneBy({ id: archived.id })).toBeNull();
		expect(await repository.count()).toBe(1);
	});

	it('applies a name change to the same workflow in the same folder', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Renamed order']);
		const folder = await createFolder(project, { name: 'Operations' });
		const repository = Container.get(WorkflowRepository);
		await repository.update(workflows[0].id, { parentFolder: folder });
		await exportPackageToRemote(remote);
		await repository.update(workflows[0].id, { name: 'Original order' });

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id],
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: { workflows: { created: 0, updated: 1 } },
		});
		expect(
			await repository.findOneOrFail({
				where: { id: workflows[0].id },
				relations: { parentFolder: true },
			}),
		).toMatchObject({
			id: workflows[0].id,
			name: 'Renamed order',
			parentFolder: { id: folder.id },
		});
		expect(await repository.count()).toBe(1);
	});

	it.each([
		{ source: 'Runs nightly', target: 'Old description', expected: 'Runs nightly' },
		{ source: null, target: 'Old description', expected: null },
	])(
		'applies a description-only change ($source) to the same workflow',
		async ({ source, target, expected }) => {
			const remote = await createRemote();
			const environments = await createInstanceEnvironments(remote.bareDir);
			await service.clone(environments.apply.id, owner);
			const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Order']);
			const repository = Container.get(WorkflowRepository);
			await repository.update(workflows[0].id, { description: source });
			await exportPackageToRemote(remote);
			await repository.update(workflows[0].id, { description: target });

			const result = await service.applyProjectSelection(project.id, owner, {
				workflowIds: [workflows[0].id],
			});

			expect(result).toMatchObject({
				status: 'applied',
				counts: { workflows: { created: 0, updated: 1 } },
			});
			expect((await repository.findOneByOrFail({ id: workflows[0].id })).description).toBe(
				expected,
			);
		},
	);

	it('moves a selected workflow to the folder the branch places it in', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Process order']);
		const repository = Container.get(WorkflowRepository);
		// Promote the workflow from inside `branchFolder` so the branch carries a folder placement.
		const branchFolder = await createFolder(project, { name: 'Branch folder' });
		await repository.update(workflows[0].id, { parentFolder: branchFolder });
		await exportPackageToRemote(remote);
		// Move the same workflow to a different folder on the instance so the branch and instance
		// disagree on its placement. Apply follows the branch within the project.
		const localFolder = await createFolder(project, { name: 'Local folder' });
		await repository.update(workflows[0].id, { parentFolder: localFolder });

		expect(
			await service.applyProjectSelection(project.id, owner, {
				workflowIds: [workflows[0].id],
			}),
		).toMatchObject({ status: 'applied', counts: { workflows: { updated: 1, moved: 1 } } });

		const applied = await repository.findOne({
			where: { id: workflows[0].id },
			relations: { parentFolder: true },
		});
		expect(applied?.parentFolder?.id).toBe(branchFolder.id);
	});

	it('moves only the folders that hold a selected workflow', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Root', 'Inside']);
		const folders = Container.get(FolderRepository);
		const repository = Container.get(WorkflowRepository);
		// The branch holds folder X under Y, with the "Inside" workflow in X.
		const outer = await createFolder(project, { name: 'Y' });
		const inner = await createFolder(project, { name: 'X', parentFolder: outer });
		await repository.update(workflows[1].id, { parentFolder: inner });
		await exportPackageToRemote(remote);
		// On this instance X sits at the project root.
		await folders.update(inner.id, { parentFolder: null });
		const parentOfX = async () =>
			(await folders.findOne({ where: { id: inner.id }, relations: { parentFolder: true } }))
				?.parentFolder?.id ?? null;

		// The root workflow is unrelated to X, so X stays where it is.
		expect(
			await service.applyProjectSelection(project.id, owner, { workflowIds: [workflows[0].id] }),
		).toMatchObject({ status: 'applied', counts: { folders: { moved: 0 } } });
		expect(await parentOfX()).toBeNull();

		// A workflow inside X needs X where the branch holds it.
		expect(
			await service.applyProjectSelection(project.id, owner, { workflowIds: [workflows[1].id] }),
		).toMatchObject({ status: 'applied', counts: { folders: { moved: 1 } } });
		expect(await parentOfX()).toBe(outer.id);
	});

	it('leaves the folders where they were when a workflow write fails', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Inside']);
		const folders = Container.get(FolderRepository);
		// The branch holds folder X under Y, with the workflow in X. Here X sits at the root.
		const outer = await createFolder(project, { name: 'Y' });
		const inner = await createFolder(project, { name: 'X', parentFolder: outer });
		await Container.get(WorkflowRepository).update(workflows[0].id, { parentFolder: inner });
		await exportPackageToRemote(remote);
		await folders.update(inner.id, { parentFolder: null });
		const write = vi
			.spyOn(Container.get(WorkflowService), 'update')
			.mockRejectedValueOnce(new Error('Workflow write failed'));

		try {
			await expect(
				service.applyProjectSelection(project.id, owner, { workflowIds: [workflows[0].id] }),
			).rejects.toThrow('Workflow write failed');
		} finally {
			write.mockRestore();
		}

		const x = await folders.findOne({ where: { id: inner.id }, relations: { parentFolder: true } });
		expect(x?.parentFolder ?? null).toBeNull();
	});

	it('moves a selected workflow to the project root when the branch holds it there', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Process order']);
		await exportPackageToRemote(remote);
		const repository = Container.get(WorkflowRepository);
		const localFolder = await createFolder(project, { name: 'Local folder' });
		await repository.update(workflows[0].id, { parentFolder: localFolder });

		expect(
			await service.applyProjectSelection(project.id, owner, {
				workflowIds: [workflows[0].id],
			}),
		).toMatchObject({ status: 'applied' });

		const applied = await repository.findOne({
			where: { id: workflows[0].id },
			relations: { parentFolder: true },
		});
		expect(applied?.parentFolder ?? null).toBeNull();
	});

	it('moves a workflow back to the branch placement on instance Apply and removes the emptied folder', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Process order']);
		await exportPackageToRemote(remote);
		// The branch holds the workflow at the root and has no `Local` folder.
		const repository = Container.get(WorkflowRepository);
		const localFolder = await createFolder(project, { name: 'Local' });
		await repository.update(workflows[0].id, { parentFolder: localFolder });

		const result = await service.apply(environments.apply.id, owner);

		assert(result.status === 'applied');
		expect(result.counts.workflows.moved).toBe(1);
		expect(result.counts.folders.removed).toBe(1);
		const applied = await repository.findOne({
			where: { id: workflows[0].id },
			relations: { parentFolder: true },
		});
		expect(applied?.isArchived).toBe(false);
		expect(applied?.parentFolder ?? null).toBeNull();
		expect(await Container.get(FolderRepository).findOneBy({ id: localFolder.id })).toBeNull();
	});

	it('continues after the selected bindings are created while unselected bindings stay missing', async () => {
		const { project, workflow, credential, variable, unselectedWorkflow, unselectedVariable } =
			await prepareBindingApply('UNSELECTED_URL');
		assert(unselectedWorkflow);
		assert(unselectedVariable);
		const repository = Container.get(WorkflowRepository);
		const unselectedBefore = await repository.findOneByOrFail({ id: unselectedWorkflow.id });
		const before = await snapshotApplyState();

		const blocked = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflow.id],
		});
		assert(blocked.status === 'blocked');
		expect(blocked.check.missingBindings).toHaveLength(2);
		expect(blocked.check.missingBindings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: 'credential', sourceId: credential.id }),
				expect.objectContaining({ kind: 'variable', name: variable.key }),
			]),
		);
		expect(blocked.check.missingBindings).not.toContainEqual(
			expect.objectContaining({ kind: 'variable', name: unselectedVariable.key }),
		);
		expect(
			blocked.check.missingBindings.flatMap(({ consumers }) =>
				consumers.flatMap(({ workflows }) => workflows.map(({ id }) => id)),
			),
		).toEqual([workflow.id, workflow.id]);
		expect(await snapshotApplyState()).toEqual(before);

		await testServer
			.publicApiAgentFor(owner)
			.post('/credentials')
			.send({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				projectId: project.id,
				data: { name: 'Authorization', value: 'target-secret' },
			})
			.expect(200);
		const targetVariable = await createVariable(variable.key, 'target value');
		const result = await service.continueApplyProjectSelection(project.id, owner, {
			workflowIds: [workflow.id],
			expectedSource: { environmentId: blocked.environmentId, ...blocked.git },
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: {
				projects: { deleted: 0 },
				workflows: { updated: 1, deleted: 0 },
				credentials: { matched: 1 },
			},
		});
		expect(await repository.findOneByOrFail({ id: workflow.id })).toMatchObject({
			name: workflow.name,
			nodes: workflow.nodes,
		});
		expect(await repository.findOneByOrFail({ id: unselectedWorkflow.id })).toEqual(
			unselectedBefore,
		);
		expect(
			await Container.get(VariablesRepository).findOneBy({ key: unselectedVariable.key }),
		).toBeNull();
		expect(
			await Container.get(VariablesRepository).findOneByOrFail({ id: targetVariable.id }),
		).toMatchObject({ value: 'target value' });
	});

	it('applies a selection when only an unselected workflow uses a data table whose change removes column values', async () => {
		const { project, plainWorkflow, orders, dataTableService } = await prepareDataTableApply();
		await dataTableService.addColumn(orders.id, project.id, { name: 'extra', type: 'string' });
		const columnsBefore = await dataTableService.getColumns(orders.id, project.id);

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [plainWorkflow.id],
		});

		expect(result.status).toBe('applied');
		expect(await dataTableService.getColumns(orders.id, project.id)).toEqual(columnsBefore);

		const confirmed = await service.continueApplyProjectSelection(project.id, owner, {
			workflowIds: [plainWorkflow.id],
			expectedSource: { environmentId: result.environmentId, ...result.git },
			confirmDestructiveChanges: true,
		});

		expect(confirmed.status).toBe('applied');
		expect(await dataTableService.getColumns(orders.id, project.id)).toEqual(columnsBefore);
	});

	it('returns source-changed for a stale commit without importing workflows', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const checkout = await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Branch name']);
		const promoted = await exportPackageToRemote(remote);
		await Container.get(WorkflowRepository).update(workflows[0].id, { name: 'Local name' });
		const before = await snapshotApplyState();

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id],
			expectedSource: {
				environmentId: checkout.environmentId,
				branchName: 'main',
				commitSha: '0'.repeat(40),
			},
		});

		expect(result).toEqual({
			status: 'source-changed',
			environmentId: checkout.environmentId,
			git: promoted.git,
		});
		expect(await snapshotApplyState()).toEqual(before);
	});

	it.each([
		{
			drift: 'a different name',
			changeLocalTag: async (tagId: string) =>
				await Container.get(TagRepository).update(tagId, { name: 'released' }),
		},
		{
			drift: 'a different id',
			changeLocalTag: async (tagId: string) =>
				await Container.get(TagService).reconcileTagId(tagId, 'localTagId'),
		},
	])(
		'keeps the tag of a selected workflow when the local tag has $drift',
		async ({ changeLocalTag }) => {
			const remote = await createRemote();
			const environments = await createInstanceEnvironments(remote.bareDir);
			await service.clone(environments.apply.id, owner);
			const { project, workflows } = await setupProjectWithWorkflows('Orders', ['Tagged']);
			const tag = await createTag({ name: 'release' }, workflows[0]);
			await exportPackageToRemote(remote);
			await changeLocalTag(tag.id);

			const result = await service.applyProjectSelection(project.id, owner, {
				workflowIds: [workflows[0].id],
			});

			assert(result.status === 'applied', JSON.stringify(result));
			expect(
				await Container.get(WorkflowTagMappingRepository).findBy({ workflowId: workflows[0].id }),
			).toEqual([expect.objectContaining({ tagId: tag.id })]);
			expect(await Container.get(TagRepository).find({ select: ['id', 'name'] })).toEqual([
				expect.objectContaining({ id: tag.id, name: 'release' }),
			]);
			expect(await listApplyChanges(project.id)).toEqual([]);
		},
	);
});

describe('Apply leaves publish state to the target', () => {
	// The source published all three workflows. The target published `live`, left `draft`
	// unpublished, and has no `added` yet.
	const seedTarget = async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);
		const project = await createTeamProject('Orders', owner);
		const repository = Container.get(WorkflowRepository);
		const live = await createActiveWorkflow({ name: 'Live' }, project);
		const draft = await createActiveWorkflow({ name: 'Draft' }, project);
		const added = await createActiveWorkflow({ name: 'Added' }, project);
		await service.promote(environments.promote.id, owner, {
			commitMessage: 'Export',
		});

		await repository.update(live.id, { name: 'Live (target)' });
		await repository.update(draft.id, { name: 'Draft (target)', activeVersionId: null });
		await Container.get(WorkflowPublicationTriggerStatusRepository).delete({
			workflowId: added.id,
		});
		await Container.get(WorkflowPublishedVersionRepository).delete({ workflowId: added.id });
		await repository.update(added.id, { activeVersionId: null });
		await repository.delete(added.id);
		return { environments, project, live, draft, added };
	};

	const expectTargetStateKept = async (
		{ live, draft, added }: Awaited<ReturnType<typeof seedTarget>>,
		counts: Extract<ApplyPackageResultDto, { status: 'applied' }>['counts'],
	) => {
		expect(counts.workflows).toMatchObject({ created: 1, updated: 2 });
		expect(counts.workflows.publishing).toMatchObject({
			published: 0,
			unpublished: 0,
			blocked: 0,
			failed: 0,
		});
		const repository = Container.get(WorkflowRepository);
		const applied = async (id: string) => await repository.findOneByOrFail({ id });
		expect(await applied(live.id)).toMatchObject({
			name: 'Live',
			activeVersionId: live.activeVersionId,
		});
		expect(await applied(draft.id)).toMatchObject({ name: 'Draft', activeVersionId: null });
		expect(await applied(added.id)).toMatchObject({ name: 'Added', activeVersionId: null });
	};

	it('keeps the target state of each workflow although the source published all of them', async () => {
		const seeded = await seedTarget();

		const result = await service.apply(seeded.environments.apply.id, owner);

		assert(result.status === 'applied', JSON.stringify(result));
		await expectTargetStateKept(seeded, result.counts);
	});

	it('keeps the target state of each selected workflow in a project apply', async () => {
		const seeded = await seedTarget();

		const result = await service.applyProjectSelection(seeded.project.id, owner, {
			workflowIds: [seeded.live.id, seeded.draft.id, seeded.added.id],
		});

		assert(result.status === 'applied', JSON.stringify(result));
		await expectTargetStateKept(seeded, result.counts);
	});
});

describe('Apply moves and renames within a project', () => {
	const connect = async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const exportSource = async () => await exportPackageToRemote(remote);
		return { environments, exportSource };
	};
	const placeOf = async (workflowId: string) =>
		await Container.get(WorkflowRepository).findOneOrFail({
			where: { id: workflowId },
			relations: { parentFolder: true },
		});
	const folderOf = async (folderId: string) =>
		await Container.get(FolderRepository).findOneOrFail({
			where: { id: folderId },
			relations: { parentFolder: true },
		});

	it('moves a published workflow to its branch folder and keeps it published', async () => {
		const { exportSource } = await connect();
		const project = await createTeamProject('Orders', owner);
		const folder = await createFolder(project, { name: 'Live' });
		const published = await createActiveWorkflow({ name: 'Process order' }, project);
		const repository = Container.get(WorkflowRepository);
		await repository.update(published.id, { parentFolder: folder });
		await exportSource();
		await repository.update(published.id, { parentFolder: null });

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [published.id],
		});

		assert(result.status === 'applied');
		expect(result.counts.workflows).toMatchObject({ updated: 1, moved: 1 });
		expect(result.counts.workflows.publishing.failed).toBe(0);
		const applied = await placeOf(published.id);
		expect(applied.parentFolder?.id).toBe(folder.id);
		expect(applied.activeVersionId).not.toBeNull();
	});

	it('moves an archived workflow to its branch folder and keeps it archived', async () => {
		const { environments, exportSource } = await connect();
		const {
			project,
			workflows: [archived],
		} = await setupProjectWithWorkflows('Orders', ['Old order']);
		const folder = await createFolder(project, { name: 'Old' });
		const repository = Container.get(WorkflowRepository);
		await repository.update(archived.id, { parentFolder: folder, isArchived: true });
		await exportSource();
		await repository.update(archived.id, { parentFolder: null });

		const result = await service.apply(environments.apply.id, owner);

		assert(result.status === 'applied');
		expect(result.counts.workflows.moved).toBe(1);
		const applied = await placeOf(archived.id);
		expect(applied.parentFolder?.id).toBe(folder.id);
		expect(applied.isArchived).toBe(true);
	});

	it('moves a workflow that uses a credential and keeps the credential', async () => {
		const { exportSource } = await connect();
		const project = await createTeamProject('Orders', owner);
		const credential = await saveCredential(
			{ name: 'Header credential', type: 'httpHeaderAuth', data: {} },
			{ project, role: 'credential:owner' },
		);
		const folder = await createFolder(project, { name: 'Calls' });
		const workflow = await createWorkflow(
			{
				name: 'Call API',
				nodes: [
					{
						id: 'n1',
						name: 'HTTP',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 1,
						position: [0, 0],
						parameters: { url: 'https://example.com' },
						credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
					},
				],
				connections: {},
				parentFolder: folder,
			},
			project,
		);
		await exportSource();
		await Container.get(WorkflowRepository).update(workflow.id, { parentFolder: null });

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflow.id],
		});

		assert(result.status === 'applied');
		expect(result.counts.credentials).toMatchObject({ matched: 1, stubbed: 0 });
		const applied = await placeOf(workflow.id);
		expect(applied.parentFolder?.id).toBe(folder.id);
		expect(applied.nodes[0].credentials?.httpHeaderAuth?.id).toBe(credential.id);
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it('swaps two folders back and renames one on instance Apply', async () => {
		const { environments, exportSource } = await connect();
		const {
			project,
			workflows: [inside],
		} = await setupProjectWithWorkflows('Orders', ['Inside']);
		// The branch holds A at the root, B under A, and the workflow in B.
		const a = await createFolder(project, { name: 'A' });
		const b = await createFolder(project, { name: 'B', parentFolder: a });
		await Container.get(WorkflowRepository).update(inside.id, { parentFolder: b });
		await exportSource();
		// Here the two folders swapped places, and A has another name.
		const folders = Container.get(FolderRepository);
		await folders.update(b.id, { parentFolder: null });
		await folders.update(a.id, { parentFolder: b, name: 'Local A' });

		const result = await service.apply(environments.apply.id, owner);

		assert(result.status === 'applied');
		expect(result.counts.folders).toMatchObject({ updated: 2, moved: 2, renamed: 1, removed: 0 });
		expect(await folderOf(a.id)).toMatchObject({ name: 'A', parentFolder: null });
		expect((await folderOf(b.id)).parentFolder?.id).toBe(a.id);
		expect((await placeOf(inside.id)).parentFolder?.id).toBe(b.id);
	});

	it('swaps two folders back on project Apply, moving the parent of the selected folder too', async () => {
		const { exportSource } = await connect();
		const {
			project,
			workflows: [inside],
		} = await setupProjectWithWorkflows('Orders', ['Inside']);
		// The branch holds A at the root, B under A, and the workflow in B.
		const a = await createFolder(project, { name: 'A' });
		const b = await createFolder(project, { name: 'B', parentFolder: a });
		await Container.get(WorkflowRepository).update(inside.id, { parentFolder: b });
		await exportSource();
		// Here B is at the root and A is under B. B can only move under A once A leaves B.
		const folders = Container.get(FolderRepository);
		await folders.update(b.id, { parentFolder: null });
		await folders.update(a.id, { parentFolder: b });

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [inside.id],
		});

		assert(result.status === 'applied');
		expect(result.counts.folders).toMatchObject({ updated: 2, moved: 2 });
		expect((await folderOf(a.id)).parentFolder ?? null).toBeNull();
		expect((await folderOf(b.id)).parentFolder?.id).toBe(a.id);
	});

	it('refuses an instance promote that would write a move between team projects', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const {
			project: orders,
			workflows: [moved],
		} = await setupProjectWithWorkflows('Orders', ['Process order']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', []);
		const promote = async () =>
			await service.promote(environments.promote.id, owner, {
				commitMessage: 'Export',
			});
		await promote();
		const head = async () => (await createFixtureGit(remote.bareDir).revparse(['main'])).trim();
		const before = await head();
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: billing.id },
		);

		await expect(promote()).rejects.toMatchObject({
			httpStatusCode: 400,
			message: expect.stringContaining(
				`workflow "${moved.name}" (${moved.id}) is in project "${billing.name}" here and in project "${orders.name}" on the branch`,
			),
		});
		expect(await head()).toBe(before);
	});

	it('applies only the selected folders on project Apply, and the project details with every selection, and blocks the folder writes that a project role does not allow', async () => {
		const { exportSource } = await connect();
		const {
			project,
			workflows: [report, old],
		} = await setupProjectWithWorkflows('Orders', ['Report', 'Old order']);
		const reports = await createFolder(project, { name: 'Reports' });
		const archive = await createFolder(project, { name: 'Archive' });
		const drafts = await createFolder(project, { name: 'Drafts' });
		const repository = Container.get(WorkflowRepository);
		await repository.update(report.id, { parentFolder: reports });
		await repository.update(old.id, { parentFolder: archive });
		await exportSource();
		const folders = Container.get(FolderRepository);
		await folders.update(reports.id, { name: 'Local reports' });
		await folders.update(archive.id, { name: 'Local archive' });
		// Only the branch holds the empty "Drafts" folder. Only this instance holds "Notes".
		await folders.delete(drafts.id);
		const notes = await createFolder(project, { name: 'Notes' });
		await projectRepository.update(project.id, { name: 'Local orders' });
		const projectName = async () =>
			(await projectRepository.findOneByOrFail({ id: project.id })).name;

		// A custom role that can apply and change workflows, but not create or change folders.
		const member = await createMember();
		const scopes: Scope[] = [
			'promotions:apply',
			'project:read',
			'project:list',
			'project:export',
			'folder:read',
			'folder:list',
			'workflow:read',
			'workflow:list',
			'workflow:export',
			'workflow:update',
			'credential:read',
			'credential:list',
		];
		const role = await createCustomRoleWithScopeSlugs(scopes, { roleType: 'project' });
		await linkUserToProject(member, project, role.slug);
		const forbiddenFolder = (id: string, reason: 'create' | 'update', consumers?: unknown[]) =>
			expect.objectContaining({
				kind: 'folder',
				code: 'folder-forbidden',
				id,
				reason,
				...(consumers ? { consumers } : {}),
			});
		// The workflows inside a blocked folder are blocked with it. An empty folder blocks nothing else.
		const inFolder = (...workflowIds: string[]) =>
			workflowIds.length === 0
				? []
				: [
						expect.objectContaining({
							workflows: workflowIds.map((id) => expect.objectContaining({ id })),
						}),
					];

		const preview = await loadApplyPreview(project.id, member);

		expect(preview.check.conflicts).toEqual(
			expect.arrayContaining([
				forbiddenFolder(reports.id, 'update', inFolder(report.id)),
				forbiddenFolder(archive.id, 'update', inFolder(old.id)),
				forbiddenFolder(drafts.id, 'create', inFolder()),
			]),
		);
		const before = await snapshotApplyState();
		expect(
			await service.applyProjectSelection(project.id, member, {
				folderIds: [archive.id, drafts.id],
			}),
		).toMatchObject({
			status: 'blocked',
			check: {
				conflicts: expect.arrayContaining([
					forbiddenFolder(archive.id, 'update'),
					forbiddenFolder(drafts.id, 'create'),
				]),
			},
		});
		// Nothing is written, also not the project details that come first.
		expect(await snapshotApplyState()).toEqual(before);

		// With `folder:update`, a selection that only renames a folder applies.
		const canRename = await createCustomRoleWithScopeSlugs([...scopes, 'folder:update'], {
			roleType: 'project',
		});
		await linkUserToProject(member, project, canRename.slug);

		const result = await service.applyProjectSelection(project.id, member, {
			workflowIds: [report.id],
		});

		assert(result.status === 'applied');
		expect(result.counts.folders).toMatchObject({ created: 0, updated: 1, moved: 0, renamed: 1 });
		expect((await folderOf(reports.id)).name).toBe('Reports');
		expect((await folderOf(archive.id)).name).toBe('Local archive');
		expect(await folders.findOneBy({ id: drafts.id })).toBeNull();
		expect(await projectName()).toBe('Orders');

		const second = await service.applyProjectSelection(project.id, owner, {
			folderIds: [archive.id, drafts.id],
		});

		assert(second.status === 'applied');
		expect(second.counts.folders).toMatchObject({ created: 1, renamed: 1 });
		expect((await folderOf(archive.id)).name).toBe('Archive');
		expect((await folderOf(drafts.id)).name).toBe('Drafts');
		expect((await folderOf(notes.id)).name).toBe('Notes');
	});

	it('says when the branch project of a moved workflow does not exist here yet', async () => {
		const { environments, exportSource } = await connect();
		const {
			project: archive,
			workflows: [moved],
		} = await setupProjectWithWorkflows('Archive', ['Old order']);
		const { project: orders } = await setupProjectWithWorkflows('Orders', []);
		await exportSource();
		// The workflow left Archive, and Archive is gone from this instance.
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: orders.id },
		);
		await projectService.deleteProject(owner, archive.id);

		expect(await service.apply(environments.apply.id, owner)).toMatchObject({
			status: 'blocked',
			check: {
				conflicts: expect.arrayContaining([
					expect.objectContaining({
						kind: 'workflow',
						code: 'moved',
						id: moved.id,
						project: { id: archive.id, name: 'Archive' },
						projectExists: false,
						instanceProject: { id: orders.id, name: 'Orders' },
					}),
				]),
			},
		});
		expect((await loadApplyPreview(orders.id)).check.movedWorkflows).toEqual([
			expect.objectContaining({ id: moved.id, projectExists: false }),
		]);
	});
});

describe('Check of the Apply preview', () => {
	it('reports the same blockers as Apply for all workflows of the project and changes nothing', async () => {
		const { project, workflow, unselectedWorkflow } = await prepareBindingApply('UNSELECTED_URL');
		assert(unselectedWorkflow);
		const before = await snapshotApplyState();

		const preview = await loadApplyPreview(project.id);

		expect(await snapshotApplyState()).toEqual(before);
		expect(preview.check.missingBindings).toHaveLength(3);
		// The blocked result holds the check without the lists of moves.
		const { movedWorkflows, movedFolders, ...applyCheck } = preview.check;
		expect(
			await service.applyProjectSelection(project.id, owner, {
				workflowIds: [workflow.id, unselectedWorkflow.id],
				expectedSource: { ...preview.source, commitSha: preview.commitSha },
				expectedPreviewRevision: preview.revision,
			}),
		).toEqual({
			status: 'blocked',
			environmentId: preview.source.environmentId,
			git: { commitSha: preview.commitSha, branchName: preview.source.branchName },
			check: applyCheck,
		});
	});

	it('blocks a selected credential that this instance lacks, as a binding without consumers', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{ name: 'CRM key', type: 'httpHeaderAuth', data: { name: '={{ $vars.HEADER }}' } },
			{ project, role: 'credential:owner' },
		);
		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});
		await service.clone(environments.apply.id, owner);
		await Container.get(CredentialsRepository).delete(credential.id);

		const result = await service.applyProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
		});

		assert(result.status === 'blocked');
		expect(result.check.missingBindings).toEqual([
			expect.objectContaining({
				kind: 'credential',
				sourceId: credential.id,
				name: 'CRM key',
				credentialType: 'httpHeaderAuth',
				consumers: [],
				ownerProject: { id: project.id, name: 'Platform' },
			}),
		]);
		expect(result.check.conflicts).toEqual([]);
		expect(await Container.get(CredentialsRepository).findOneBy({ id: credential.id })).toBeNull();
	});

	it('reports a workflow that moved to another project, next to the blockers of other workflows', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const {
			project: orders,
			workflows: [moved],
		} = await setupProjectWithWorkflows('Orders', ['Moved workflow']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', []);
		const variable = await createVariable('API_URL', 'source value');
		const dependent = await buildWorkflowReferencingVariables({
			name: 'Uses API_URL',
			project: orders,
			variableNames: [variable.key],
		});
		// The branch holds the workflow in Billing, while this instance still has it in Orders.
		const sharedWorkflows = Container.get(SharedWorkflowRepository);
		await sharedWorkflows.update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: billing.id },
		);
		await exportPackageToRemote(remote);
		await sharedWorkflows.update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: orders.id },
		);
		await Container.get(VariablesRepository).delete(variable.id);
		await Container.get(VariablesService).updateCache();

		const { check } = await loadApplyPreview(orders.id);

		expect(check.movedWorkflows).toEqual([
			{
				id: moved.id,
				name: moved.name,
				project: { id: billing.id, name: billing.name },
				projectExists: true,
				instanceProject: { id: orders.id, name: orders.name },
			},
		]);
		expect(check.missingBindings).toEqual([
			expect.objectContaining({
				kind: 'variable',
				name: 'API_URL',
				consumers: [
					{
						project: { id: orders.id, name: orders.name },
						workflows: [{ id: dependent.id, name: dependent.name }],
					},
				],
			}),
		]);
	});

	it('reports a data table change that removes column values, with the workflow that uses the table', async () => {
		const { project, workflow, orders, dataTableService } = await prepareDataTableApply();
		await dataTableService.addColumn(orders.id, project.id, { name: 'extra', type: 'string' });

		const { check } = await loadApplyPreview(project.id);

		expect(check.conflicts).toEqual([
			expect.objectContaining({
				code: 'destructive-change',
				id: orders.id,
				consumers: [
					{
						project: { id: project.id, name: project.name },
						workflows: [{ id: workflow.id, name: workflow.name }],
					},
				],
			}),
		]);
		expect(check.missingBindings).toEqual([]);
	});

	it('reports a global variable that a project variable overrides as a warning, not a blocker', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const project = await createTeamProject('Orders', owner);
		const variable = await createVariable('API_URL', 'global value');
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Uses API_URL',
			project,
			variableNames: [variable.key],
		});
		await exportPackageToRemote(remote);
		await createProjectVariable(variable.key, 'project value', project);

		const { check } = await loadApplyPreview(project.id);

		expect(check).toMatchObject({
			missingBindings: [],
			accessRequirements: [],
			conflicts: [],
			warnings: [
				{
					code: 'variable-shadowed',
					name: 'API_URL',
					consumers: [
						{
							project: { id: project.id, name: project.name },
							workflows: [{ id: workflow.id, name: workflow.name }],
						},
					],
				},
			],
		});
	});
});

describe('Missing dependencies of an Apply', () => {
	let remote: TestRemote;
	let environments: Awaited<ReturnType<typeof createInstanceEnvironments>>;
	let alpha: Project;
	let beta: Project;

	beforeEach(async () => {
		remote = await createRemote();
		environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		alpha = await createTeamProject('Alpha team', owner);
		beta = await createTeamProject('Beta team', owner);
	});

	/** What a user needs in a project to apply to it and to export it, except for credentials. */
	const APPLY_SCOPES: Scope[] = [
		'project:read',
		'project:list',
		'project:update',
		'project:export',
		'folder:create',
		'folder:read',
		'folder:update',
		'folder:list',
		'workflow:create',
		'workflow:read',
		'workflow:update',
		'workflow:import',
		'workflow:export',
		'workflow:list',
		'workflow:delete',
		'workflow:publish',
		'credential:read',
		'credential:update',
		'credential:list',
	];

	async function linkWithScopes(user: User, project: Project, scopes: Scope[]) {
		const role = await createCustomRoleWithScopeSlugs(scopes, { roleType: 'project' });
		await linkUserToProject(user, project, role.slug);
	}

	/** A user who can apply in Alpha and create credentials there, without access to Beta. */
	async function createAlphaApplier(globalScopes: Scope[] = []) {
		const applier = await createUser({
			role: await createCustomRoleWithScopeSlugs(['promotions:apply', ...globalScopes], {
				roleType: 'global',
			}),
		});
		await linkWithScopes(applier, alpha, [...APPLY_SCOPES, 'credential:create']);
		return applier;
	}

	async function saveHeaderCredential(name: string, ownerProject: Project) {
		return await saveCredential(
			{ name, type: 'httpHeaderAuth', data: { name: 'X-Token', value: 'secret' } },
			{ project: ownerProject, role: 'credential:owner' },
		);
	}

	// The lists order ids by code unit, which a locale comparison does not do.
	const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

	const usedBy = (...workflows: Array<{ id: string; name: string }>) => [
		{
			project: { id: alpha.id, name: alpha.name },
			workflows: workflows.map(({ id, name }) => ({ id, name })).sort(byId),
		},
	];

	const applyOf = (preview: Awaited<ReturnType<typeof loadApplyPreview>>) => ({
		expectedSource: { ...preview.source, commitSha: preview.commitSha },
		expectedPreviewRevision: preview.revision,
	});

	/** No part of what a user reads names the project: not its id, and not its name. */
	const expectNotNamed = (project: Project, ...shown: unknown[]) => {
		for (const value of shown) {
			const text = JSON.stringify(value);
			expect(text).not.toContain(project.id);
			expect(text).not.toContain(project.name);
		}
	};

	/** The whole preview of the project and the whole result of an Apply that stops. */
	async function readPreviewAndBlocked(user: User, workflow: { id: string }) {
		const preview = await loadApplyPreview(alpha.id, user);
		const blocked = await service.applyProjectSelection(alpha.id, user, {
			workflowIds: [workflow.id],
		});
		assert(blocked.status === 'blocked');
		// The preview holds every part that a user reads.
		expect(preview).toMatchObject({
			resources: expect.any(Array),
			dependencies: expect.any(Array),
			check: { missingProjects: expect.any(Array), warnings: expect.any(Array) },
		});
		return [preview, blocked] as const;
	}

	/** Removes a workflow from the branch, as a later Promote without it does. */
	async function removeFromBranch(workflowId: string) {
		const root = path.join(remote.workingDir, 'n8n');
		// The reader ignores any manifest.json. Find the workflow folder by its entity file, then remove it.
		const entry = (
			await readBranchEntities(remote.workingDir, PACKAGE_ENTITY_LAYOUT.workflows.fileName)
		).find(({ id }) => id === workflowId);
		assert(entry);
		await rm(path.join(root, entry.target), { recursive: true });
		await commitAndPushRemote(remote, 'Remove a workflow');
	}

	const workflowEntries = ({
		missingDependencies,
	}: Pick<PromotionApplyCheck, 'missingDependencies'>) =>
		missingDependencies.filter(({ kind }) => kind === 'workflow');

	/**
	 * A workflow of Alpha that calls a helper of Alpha, both on the branch. Its credential has
	 * another type here, which stops every Apply of the caller until `unblock` runs.
	 */
	async function exportCallerOfOwnHelper() {
		const credential = await saveHeaderCredential('Alpha key', alpha);
		const helper = await createWorkflow({ name: 'Helper', nodes: [], connections: {} }, alpha);
		const caller = await createWorkflow(
			{
				name: 'Caller',
				// The node keeps the name of the helper. The list does not use it.
				nodes: [headerAuthNode(credential), executeWorkflowNode(helper.id, helper.name)],
				connections: {},
			},
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(WorkflowRepository).update(caller.id, { nodes: [] });
		const setType = async (type: string) =>
			await Container.get(CredentialsRepository).update(credential.id, { type });
		await setType('httpBasicAuth');

		return {
			helper,
			caller,
			unblock: async () => await setType(credential.type),
			/** The workflow entries of the Apply that stops on the credential. Nothing changes here. */
			blockedOn: async (workflowIds: string[]) => {
				const before = await snapshotApplyState();
				const result = await service.applyProjectSelection(alpha.id, owner, { workflowIds });
				assert(result.status === 'blocked');
				expect(await snapshotApplyState()).toEqual(before);
				return workflowEntries(result.check);
			},
			/** With `confirms`, the selection has missing dependencies, so the Apply needs the confirmation. */
			apply: async (workflowIds: string[], { confirms = false } = {}) => {
				const reviewed = applyOf(await loadApplyPreview(alpha.id));
				const result = confirms
					? (await applyWithConfirmation(owner, workflowIds, reviewed)).applied
					: await service.applyProjectSelection(alpha.id, owner, { workflowIds, ...reviewed });
				assert(result.status === 'applied', JSON.stringify(result));
				return result.counts.workflows;
			},
			entry: {
				kind: 'workflow',
				id: helper.id,
				name: 'Helper',
				group: 'needs-action',
				reason: 'not-on-instance',
				accessible: true,
				blocking: false,
				consumers: usedBy(caller),
			},
		};
	}

	/**
	 * Apply stops. The result is the same with and without a preview, and nothing changes on this
	 * instance.
	 */
	async function expectBlocked(user: User, workflow: { id: string }) {
		const before = await snapshotApplyState();
		const direct = await service.applyProjectSelection(alpha.id, user, {
			workflowIds: [workflow.id],
		});
		const preview = await loadApplyPreview(alpha.id, user);
		const reviewed = await service.applyProjectSelection(alpha.id, user, {
			workflowIds: [workflow.id],
			...applyOf(preview),
		});

		assert(direct.status === 'blocked');
		expect(reviewed).toEqual(direct);
		const { movedWorkflows, movedFolders, ...check } = preview.check;
		expect(direct.check).toEqual(check);
		expect(await snapshotApplyState()).toEqual(before);
		return preview.check;
	}

	/**
	 * Exports two workflows of Alpha that use the same workflow, then empties them here, so that
	 * an Apply writes their references again.
	 */
	async function exportCallers(build: (name: string) => Promise<WorkflowEntity>) {
		const callers = [await build('First caller'), await build('Second caller')] as const;
		await exportPackageToRemote(remote);
		for (const { id } of callers) {
			await Container.get(WorkflowRepository).update(id, { nodes: [], settings: {} });
		}
		return callers;
	}

	/**
	 * The workflows have missing dependencies that do not stop the Apply. An Apply and a Continue
	 * without the confirmation return the list and write nothing. A Continue with the confirmation
	 * applies, and returns the list again.
	 */
	async function applyWithConfirmation(
		user: User,
		workflowIds: string[],
		reviewed: { expectedSource: ReturnType<typeof applyOf>['expectedSource'] },
	) {
		const before = await snapshotApplyState();
		const blocked = await service.applyProjectSelection(alpha.id, user, { workflowIds });
		const unconfirmed = await service.continueApplyProjectSelection(alpha.id, user, {
			workflowIds,
			...reviewed,
		});

		assert(blocked.status === 'blocked', JSON.stringify(blocked));
		expect(unconfirmed).toEqual(blocked);
		expect(blocked.check.missingDependencies).not.toEqual([]);
		expect(blocked.check.missingDependencies.filter(({ blocking }) => blocking)).toEqual([]);
		expect(await snapshotApplyState()).toEqual(before);

		const applied = await service.continueApplyProjectSelection(alpha.id, user, {
			workflowIds,
			...reviewed,
			confirmMissingDependencies: true,
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.missingDependencies).toEqual(blocked.check.missingDependencies);
		return { blocked, applied };
	}

	/**
	 * Apply writes each caller as the branch holds it: the first without a preview, the second with
	 * a reviewed preview. With `confirms`, the callers have missing dependencies that do not stop
	 * the Apply, so the Apply needs the confirmation. Returns the check before the Apply.
	 */
	async function expectApplied(
		user: User,
		[first, second]: readonly WorkflowEntity[],
		{ confirms }: { confirms: boolean },
	) {
		const workflows = Container.get(WorkflowRepository);
		const credentialCount = await Container.get(CredentialsRepository).count();
		const publishState = async () =>
			(await workflows.find({ order: { id: 'ASC' } })).map(({ id, active, activeVersionId }) => ({
				id,
				active,
				activeVersionId,
			}));
		const published = await publishState();

		const before = await loadApplyPreview(alpha.id, user);
		const direct = confirms
			? (await applyWithConfirmation(user, [first.id], applyOf(before))).applied
			: await service.applyProjectSelection(alpha.id, user, { workflowIds: [first.id] });
		const request = {
			workflowIds: [second.id],
			...applyOf(await loadApplyPreview(alpha.id, user)),
		};
		const reviewed = confirms
			? await service.continueApplyProjectSelection(alpha.id, user, {
					...request,
					confirmMissingDependencies: true,
				})
			: await service.applyProjectSelection(alpha.id, user, request);

		assert(direct.status === 'applied' && reviewed.status === 'applied');
		expect(reviewed.missingDependencies.length > 0).toBe(confirms);
		expect(direct.counts.workflows).toMatchObject({ created: 0, updated: 1 });
		expect(reviewed.counts).toEqual(direct.counts);
		for (const authored of [first, second]) {
			const landed = await workflows.findOneByOrFail({ id: authored.id });
			expect(landed.nodes).toEqual(authored.nodes);
			expect(landed.settings?.errorWorkflow).toBe(authored.settings?.errorWorkflow);
		}
		expect(await Container.get(CredentialsRepository).count()).toBe(credentialCount);
		expect(await publishState()).toEqual(published);
		return before.check;
	}

	it('lists a missing credential of the project itself, and stops the Apply as before', async () => {
		const credential = await saveHeaderCredential('Alpha key', alpha);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);

		const check = await expectBlocked(owner, workflow);

		expect(check.missingBindings).toEqual([
			expect.objectContaining({
				kind: 'credential',
				sourceId: credential.id,
				ownerProject: { id: alpha.id, name: alpha.name },
			}),
		]);
		expect(check.missingDependencies).toEqual([
			{
				kind: 'credential',
				id: credential.id,
				name: 'Alpha key',
				credentialType: 'httpHeaderAuth',
				group: 'needs-action',
				reason: 'not-on-instance',
				accessible: true,
				blocking: true,
				consumers: usedBy(workflow),
			},
		]);
		// A user with access to Alpha only reads the same check.
		expect(await expectBlocked(await createAlphaApplier(), workflow)).toEqual(check);
		// The confirmation covers only what does not stop the Apply.
		expect(
			await service.continueApplyProjectSelection(alpha.id, owner, {
				workflowIds: [workflow.id],
				...applyOf(await loadApplyPreview(alpha.id)),
				confirmMissingDependencies: true,
			}),
		).toMatchObject({
			status: 'blocked',
			check: { missingDependencies: check.missingDependencies },
		});
	});

	it('lists a missing credential of another project by the access of the user, and never names that project to a user without access', async () => {
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		const entry = {
			kind: 'credential',
			id: credential.id,
			name: 'CRM key',
			credentialType: 'httpHeaderAuth',
			reason: 'not-on-instance',
			consumers: usedBy(workflow),
		};

		const withAccess = await expectBlocked(owner, workflow);

		// A user who can create the credential must create it.
		expect(withAccess.missingDependencies).toEqual([
			{ ...entry, group: 'needs-action', accessible: true, blocking: true },
		]);
		expect(withAccess.missingBindings).toEqual([
			expect.objectContaining({
				kind: 'credential',
				sourceId: credential.id,
				ownerProject: { id: beta.id, name: beta.name },
			}),
		]);

		const applier = await createAlphaApplier();
		const withoutAccess = await expectBlocked(applier, workflow);

		// The other users can only continue without it.
		expect(withoutAccess.missingDependencies).toEqual([
			{ ...entry, group: 'outside-access', accessible: false, blocking: false },
		]);
		expect(withoutAccess.missingBindings).toEqual([]);
		expect(withoutAccess.conflicts).toEqual([]);
		expectNotNamed(beta, ...(await readPreviewAndBlocked(applier, workflow)));
	});

	it('lists a missing credential without an owner project on the branch, and reports no conflict', async () => {
		const credential = await saveCredential(
			{ name: 'My key', type: 'httpHeaderAuth', data: { name: 'X-Token', value: 'secret' } },
			{ user: owner, role: 'credential:owner' },
		);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);

		const check = await expectBlocked(owner, workflow);

		expect(check).toMatchObject({ missingBindings: [], accessRequirements: [], conflicts: [] });
		// The branch has no credential file, and this instance has no credential. The name comes
		// from the node credential in workflow.json.
		expect(check.missingDependencies).toEqual([
			{
				kind: 'credential',
				id: credential.id,
				name: 'My key',
				credentialType: 'httpHeaderAuth',
				group: 'outside-access',
				reason: 'not-on-branch',
				accessible: false,
				blocking: false,
				consumers: usedBy(workflow),
			},
		]);
	});

	it('lists a missing credential by its id on an older branch without credential names in workflow.json', async () => {
		const credential = await saveCredential(
			{ name: 'My key', type: 'httpHeaderAuth', data: { name: 'X-Token', value: 'secret' } },
			{ user: owner, role: 'credential:owner' },
		);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await writeInstancePromotionPackage(owner, path.join(remote.workingDir, 'n8n'));
		await removeCredentialNamesFromWorkflowFiles(path.join(remote.workingDir, 'n8n'));
		await commitAndPushRemote(remote, 'Export without credential names');
		await Container.get(CredentialsRepository).delete(credential.id);

		const check = await expectBlocked(owner, workflow);

		expect(check).toMatchObject({ missingBindings: [], accessRequirements: [], conflicts: [] });
		// No file, no credential on this instance and no name in workflow.json, so the name is the id.
		expect(check.missingDependencies).toEqual([
			{
				kind: 'credential',
				id: credential.id,
				name: credential.id,
				credentialType: 'httpHeaderAuth',
				group: 'outside-access',
				reason: 'not-on-branch',
				accessible: false,
				blocking: false,
				consumers: usedBy(workflow),
			},
		]);
	});

	it('lists a missing credential of a project that this instance lacks as outside the access of a project Apply', async () => {
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		await projectRepository.delete(beta.id);
		const entry = {
			kind: 'credential',
			id: credential.id,
			name: 'CRM key',
			credentialType: 'httpHeaderAuth',
			reason: 'not-on-instance',
			consumers: usedBy(workflow),
		};

		// A project Apply does not create the owner project, so the scope to create projects does
		// not help. Every user can only continue without the credential.
		const withScope = await createAlphaApplier(['project:create']);
		for (const applier of [withScope, await createAlphaApplier()]) {
			const blocked = await expectBlocked(applier, workflow);

			expect(blocked.missingDependencies).toEqual([
				{ ...entry, group: 'outside-access', accessible: false, blocking: false },
			]);
			expect(blocked).toMatchObject({ missingBindings: [], conflicts: [] });
		}
		// Without a binding, the user who can create projects does not learn the owner project.
		expectNotNamed(beta, ...(await readPreviewAndBlocked(withScope, workflow)));
	});

	it('lists a missing credential outside the access of the user for an Apply of the whole instance', async () => {
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		// The Apply of the whole instance needs every project. The user cannot create a credential
		// in the owner project of the credential.
		const applier = await createAlphaApplier();
		await linkWithScopes(applier, beta, APPLY_SCOPES);
		const before = await snapshotApplyState();

		const preview = await changeService().getInstanceApplyPreview(applier, environments.apply.id);
		const blocked = await service.apply(environments.apply.id, applier);

		assert(preview.check && blocked.status === 'blocked');
		for (const check of [preview.check, blocked.check]) {
			expect(check.missingDependencies).toEqual([
				{
					kind: 'credential',
					id: credential.id,
					name: 'CRM key',
					credentialType: 'httpHeaderAuth',
					group: 'outside-access',
					reason: 'not-on-instance',
					accessible: false,
					blocking: false,
					consumers: usedBy(workflow),
				},
			]);
			// The binding names the owner project and holds the expressions of the credential.
			expect(check.missingBindings).toEqual([]);
		}
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('lists a credential that the project cannot use and a credential of another type, with their reasons', async () => {
		const unshared = await saveHeaderCredential('Beta key', beta);
		const retyped = await saveHeaderCredential('Alpha key', alpha);
		const workflow = await createWorkflow(
			{
				name: 'Sync',
				nodes: [headerAuthNode(unshared), headerAuthNode(retyped)],
				connections: {},
			},
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).update(retyped.id, { type: 'httpBasicAuth' });

		const check = await expectBlocked(owner, workflow);

		expect(check.missingBindings).toEqual([]);
		expect(check.accessRequirements).toEqual([
			expect.objectContaining({ code: 'access-required', sourceId: unshared.id }),
		]);
		expect(check.conflicts).toEqual([
			expect.objectContaining({ code: 'type-mismatch', sourceId: retyped.id }),
		]);
		const listed = {
			kind: 'credential',
			credentialType: 'httpHeaderAuth',
			group: 'needs-action',
			accessible: true,
			blocking: true,
			consumers: usedBy(workflow),
		};
		expect(check.missingDependencies).toEqual(
			[
				{ ...listed, id: unshared.id, name: 'Beta key', reason: 'not-shared' },
				{ ...listed, id: retyped.id, name: 'Alpha key', reason: 'type-mismatch' },
			].sort(byId),
		);
	});

	it('lists a sub-workflow that is not on this instance, and applies after the confirmation', async () => {
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [executeWorkflowNode(helper.id)], connections: {} },
					alpha,
				),
		);
		await Container.get(WorkflowRepository).delete(helper.id);
		const applier = await createAlphaApplier();
		const entry = {
			kind: 'workflow',
			id: helper.id,
			name: 'Helper',
			reason: 'not-on-instance',
			blocking: false,
			consumers: usedBy(...callers),
		};

		const withoutAccess = await loadApplyPreview(alpha.id, applier);
		const check = await expectApplied(owner, callers, { confirms: true });

		// The branch holds the sub-workflow in Beta, so the access to Beta decides the group.
		expect(check.missingDependencies).toEqual([
			{ ...entry, group: 'needs-action', accessible: true },
		]);
		expect(withoutAccess.check.missingDependencies).toEqual([
			{ ...entry, group: 'outside-access', accessible: false },
		]);
		expectNotNamed(beta, withoutAccess);
		expect(check).toMatchObject({ missingBindings: [], accessRequirements: [], conflicts: [] });
	});

	it('lists a sub-workflow that the branch archives for a selection with it, and applies after the confirmation', async () => {
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, isArchived: true },
			alpha,
		);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [executeWorkflowNode(helper.id)], connections: {} },
					alpha,
				),
		);
		// Only an Apply that includes the sub-workflow archives it here.
		await Container.get(WorkflowRepository).update(helper.id, { isArchived: false });
		const applier = await createAlphaApplier();
		const [first, second] = callers;
		const entry = {
			kind: 'workflow',
			id: helper.id,
			name: 'Helper',
			group: 'needs-action',
			reason: 'archived',
			accessible: true,
			blocking: false,
		};

		const preview = await loadApplyPreview(alpha.id, applier);
		// A selection without the sub-workflow leaves it as this instance holds it.
		const withoutHelper = await service.applyProjectSelection(alpha.id, applier, {
			workflowIds: [first.id],
		});
		// A selection with the sub-workflow archives it, so the caller cannot use it.
		const { applied } = await applyWithConfirmation(
			applier,
			[helper.id, second.id],
			applyOf(await loadApplyPreview(alpha.id, applier)),
		);

		expect(preview.check.missingDependencies).toEqual([
			{ ...entry, condition: 'target-selected', consumers: usedBy(...callers) },
		]);
		assert(withoutHelper.status === 'applied', JSON.stringify(withoutHelper));
		expect(withoutHelper.missingDependencies).toEqual([]);
		expect(applied.missingDependencies).toEqual([{ ...entry, consumers: usedBy(second) }]);
		const workflows = Container.get(WorkflowRepository);
		for (const authored of callers) {
			expect((await workflows.findOneByOrFail({ id: authored.id })).nodes).toEqual(authored.nodes);
		}
		expect((await workflows.findOneByOrFail({ id: helper.id })).isArchived).toBe(true);
	});

	it('lists a sub-workflow that the branch adds only for a selection without it, and applies that selection only after the confirmation', async () => {
		const { helper, caller, entry, blockedOn, unblock, apply } = await exportCallerOfOwnHelper();
		const workflows = Container.get(WorkflowRepository);
		await workflows.delete(helper.id);
		const conditional = { ...entry, condition: 'target-not-selected' };

		// The preview covers every selection. The result of an Apply covers its selection.
		expect(workflowEntries((await loadApplyPreview(alpha.id)).check)).toEqual([conditional]);
		expect(await blockedOn([caller.id])).toEqual([entry]);
		expect(await blockedOn([caller.id, helper.id])).toEqual([]);

		await unblock();
		expect((await loadApplyPreview(alpha.id)).check.missingDependencies).toEqual([conditional]);
		const overApi = await testServer
			.publicApiAgentFor(owner)
			.get(`/promotions/projects/${alpha.id}/changes/apply`)
			.expect(200);
		expect(overApi.body.check.missingDependencies).toEqual([conditional]);

		// With the confirmation, the Apply writes a call to a workflow that is not here.
		expect(await apply([caller.id], { confirms: true })).toMatchObject({ created: 0, updated: 1 });
		expect((await workflows.findOneByOrFail({ id: caller.id })).nodes).toEqual(caller.nodes);
		expect(await workflows.existsBy({ id: helper.id })).toBe(false);

		expect(await apply([caller.id, helper.id])).toMatchObject({ created: 1 });
		expect(await workflows.existsBy({ id: helper.id })).toBe(true);
		expect((await loadApplyPreview(alpha.id)).check.missingDependencies).toEqual([]);
	});

	it('lists a sub-workflow that the branch lacks only for a selection that deletes it, and applies each selection as before', async () => {
		const { helper, caller, entry, blockedOn, unblock, apply } = await exportCallerOfOwnHelper();
		const workflows = Container.get(WorkflowRepository);
		await removeFromBranch(helper.id);
		const conditional = { ...entry, condition: 'target-selected' };

		// The user can read the project of the deleted workflow, so the user can act on the entry.
		expect(workflowEntries((await loadApplyPreview(alpha.id)).check)).toEqual([conditional]);
		expect(await blockedOn([caller.id])).toEqual([]);
		expect(await blockedOn([caller.id, helper.id])).toEqual([entry]);

		await unblock();
		expect((await loadApplyPreview(alpha.id)).check.missingDependencies).toEqual([conditional]);

		expect(await apply([caller.id])).toMatchObject({ created: 0, updated: 1 });
		expect((await workflows.findOneByOrFail({ id: caller.id })).nodes).toEqual(caller.nodes);
		expect(await workflows.existsBy({ id: helper.id })).toBe(true);
		expect((await loadApplyPreview(alpha.id)).check.missingDependencies).toEqual([conditional]);

		// The Apply does not check the call, so it deletes a workflow that the caller still calls.
		await apply([helper.id]);
		expect(await workflows.existsBy({ id: helper.id })).toBe(false);
		// Now neither this instance nor the branch holds the workflow, for every selection. The
		// reader ignores any manifest.json on the branch, so the name is the id.
		expect((await loadApplyPreview(alpha.id)).check.missingDependencies).toEqual([
			{
				...entry,
				name: helper.id,
				group: 'outside-access',
				reason: 'not-on-branch',
				accessible: false,
			},
		]);
	});

	it('names a called workflow that neither side holds by its name on this instance for a user who can read it, else by its id', async () => {
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [executeWorkflowNode(helper.id)], connections: {} },
					alpha,
				),
		);
		await removeFromBranch(helper.id);
		await Container.get(WorkflowRepository).update(helper.id, { name: 'Helper renamed' });
		const helperRow = async (user?: User) =>
			(await loadApplyPreview(alpha.id, user)).resources.find(
				({ key }) => key === `workflow:${helper.id}`,
			);

		expect(await helperRow()).toMatchObject({ name: 'Helper renamed', change: 'unchanged' });
		// The branch does not hold the workflow, and the applier cannot read it on this instance.
		// The reader ignores any manifest.json on the branch, so the name is the id.
		expect(await helperRow(await createAlphaApplier())).toMatchObject({ name: helper.id });
	});

	it('lists a sub-workflow that this instance archives, and changes the preview revision with the list', async () => {
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [executeWorkflowNode(helper.id)], connections: {} },
					alpha,
				),
		);
		const applier = await createAlphaApplier();
		const usable = await loadApplyPreview(alpha.id, applier);
		expect(usable.check.missingDependencies).toEqual([]);
		expect((await loadApplyPreview(alpha.id, applier)).revision).toBe(usable.revision);

		// The name on this instance belongs to a workflow that the user cannot read.
		await Container.get(WorkflowRepository).update(helper.id, {
			isArchived: true,
			name: 'Name on this instance',
		});

		const archived = await loadApplyPreview(alpha.id, applier);
		expect(archived.check.missingDependencies).toEqual([
			{
				kind: 'workflow',
				id: helper.id,
				name: 'Helper',
				group: 'outside-access',
				reason: 'archived',
				accessible: false,
				blocking: false,
				consumers: usedBy(...callers),
			},
		]);
		expectNotNamed(beta, archived);
		expect(JSON.stringify(archived)).not.toContain('Name on this instance');
		// Only the list changed, and an Apply that reviewed the old list stops.
		expect(archived.resources).toEqual(usable.resources);
		expect(archived.revision).not.toBe(usable.revision);
		expect(
			await service.applyProjectSelection(alpha.id, applier, {
				workflowIds: [callers[0].id],
				...applyOf(usable),
			}),
		).toMatchObject({ status: 'preview-changed' });

		const check = await expectApplied(owner, callers, { confirms: true });

		expect(check.missingDependencies).toEqual([
			expect.objectContaining({ id: helper.id, group: 'needs-action', accessible: true }),
		]);
	});

	it('lists a sub-workflow whose caller policy refuses the workflow, and applies after the confirmation', async () => {
		// Without a policy of its own, a sub-workflow accepts only the workflows of its project.
		const helper = await createWorkflow({ name: 'Helper', nodes: [], connections: {} }, beta);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [executeWorkflowNode(helper.id)], connections: {} },
					alpha,
				),
		);

		const check = await expectApplied(owner, callers, { confirms: true });

		expect(check.missingDependencies).toEqual([
			{
				kind: 'workflow',
				id: helper.id,
				name: 'Helper',
				group: 'needs-action',
				reason: 'caller-policy',
				accessible: true,
				blocking: false,
				consumers: usedBy(...callers),
			},
		]);
	});

	it('lists an error workflow that is not on this instance, and applies after the confirmation', async () => {
		const handler = await createWorkflow({ name: 'Handler', nodes: [], connections: {} }, beta);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [], connections: {}, settings: { errorWorkflow: handler.id } },
					alpha,
				),
		);
		await Container.get(WorkflowRepository).delete(handler.id);

		const check = await expectApplied(owner, callers, { confirms: true });

		expect(check.missingDependencies).toEqual([
			{
				kind: 'workflow',
				id: handler.id,
				name: 'Handler',
				group: 'needs-action',
				reason: 'not-on-instance',
				accessible: true,
				blocking: false,
				consumers: usedBy(...callers),
			},
		]);
	});

	it('lists an error workflow whose caller policy refuses the workflow, and applies after the confirmation', async () => {
		// Without a policy of its own, an error workflow accepts only the workflows of its project.
		const handler = await createWorkflow({ name: 'Handler', nodes: [], connections: {} }, beta);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{ name, nodes: [], connections: {}, settings: { errorWorkflow: handler.id } },
					alpha,
				),
		);

		const check = await expectApplied(owner, callers, { confirms: true });

		expect(check.missingDependencies).toEqual([
			{
				kind: 'workflow',
				id: handler.id,
				name: 'Handler',
				group: 'needs-action',
				reason: 'caller-policy',
				accessible: true,
				blocking: false,
				consumers: usedBy(...callers),
			},
		]);
	});

	it('lists nothing when this instance holds every dependency in a usable state', async () => {
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		const ownHelper = await createWorkflow({ name: 'Own helper', nodes: [] }, alpha);
		const handler = await createWorkflow(
			{ name: 'Handler', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		const callers = await exportCallers(
			async (name) =>
				await createWorkflow(
					{
						name,
						nodes: [
							headerAuthNode(credential),
							executeWorkflowNode(helper.id),
							executeWorkflowNode(ownHelper.id),
						],
						connections: {},
						settings: { errorWorkflow: handler.id },
					},
					alpha,
				),
		);

		// Without a missing dependency, an Apply needs no confirmation.
		const check = await expectApplied(await createAlphaApplier(), callers, { confirms: false });

		expect(check).toMatchObject({
			missingBindings: [],
			accessRequirements: [],
			conflicts: [],
			missingDependencies: [],
		});
	});

	it('gives the list to an API user, for a project Apply and for an Apply of the whole instance', async () => {
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const helper = await createWorkflow({ name: 'Helper', nodes: [], connections: {} }, beta);
		const workflow = await createWorkflow(
			{
				name: 'Sync',
				nodes: [headerAuthNode(credential), executeWorkflowNode(helper.id)],
				connections: {},
			},
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		const agent = testServer.publicApiAgentFor(owner);
		const before = await snapshotApplyState();
		const missingDependencies = [
			{
				kind: 'credential',
				id: credential.id,
				name: 'CRM key',
				credentialType: 'httpHeaderAuth',
				group: 'needs-action',
				reason: 'not-on-instance',
				accessible: true,
				blocking: true,
				consumers: usedBy(workflow),
			},
			{
				kind: 'workflow',
				id: helper.id,
				name: 'Helper',
				group: 'needs-action',
				reason: 'caller-policy',
				accessible: true,
				blocking: false,
				consumers: usedBy(workflow),
			},
		];

		const projectPreview = await agent
			.get(`/promotions/projects/${alpha.id}/changes/apply`)
			.expect(200);
		const projectApply = await agent
			.post(`/promotions/projects/${alpha.id}/apply`)
			.send({ workflowIds: [workflow.id] })
			.expect(422);
		const instancePreview = await agent
			.get(`/promotions/environments/${environments.apply.id}/changes`)
			.expect(200);
		const instanceApply = await agent
			.post(`/promotions/environments/${environments.apply.id}/apply`)
			.send({})
			.expect(422);

		expect(projectPreview.body.check.missingDependencies).toEqual(missingDependencies);
		expect(instancePreview.body.check.missingDependencies).toEqual(missingDependencies);
		for (const { body } of [projectApply, instanceApply]) {
			expect(body.meta.result.status).toBe('blocked');
			expect(body.meta.result.check.missingDependencies).toEqual(missingDependencies);
		}
		expect(await snapshotApplyState()).toEqual(before);

		// With the credential on this instance, only the entry that needs the confirmation is left.
		await agent
			.post('/credentials')
			.send({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				projectId: alpha.id,
				data: { name: 'X-Token', value: 'target-secret' },
			})
			.expect(200);

		const afterCreate = await agent
			.get(`/promotions/environments/${environments.apply.id}/changes`)
			.expect(200);
		expect(afterCreate.body.check.missingDependencies).toEqual([missingDependencies[1]]);
		expect(afterCreate.body.revision).not.toBe(instancePreview.body.revision);
		const reviewed = {
			expectedSource: { ...afterCreate.body.source, commitSha: afterCreate.body.commitSha },
			expectedPreviewRevision: afterCreate.body.revision,
		};
		const continueInstance = `/promotions/environments/${environments.apply.id}/apply/continue`;
		const continueProject = `/promotions/projects/${alpha.id}/apply/continue`;
		const selection = { workflowIds: [workflow.id], expectedSource: reviewed.expectedSource };

		const unconfirmed = [
			await agent.post(continueInstance).send(reviewed).expect(422),
			await agent.post(continueProject).send(selection).expect(422),
		];
		for (const { body } of unconfirmed) {
			expect(body.meta.result.status).toBe('blocked');
			expect(body.meta.result.check.missingDependencies).toEqual([missingDependencies[1]]);
		}

		const confirmed = [
			await agent
				.post(continueInstance)
				.send({ ...reviewed, confirmMissingDependencies: true })
				.expect(200),
			await agent
				.post(continueProject)
				.send({ ...selection, confirmMissingDependencies: true })
				.expect(200),
		];
		for (const { body } of confirmed) {
			expect(body.status).toBe('applied');
			expect(body.missingDependencies).toEqual([missingDependencies[1]]);
		}
		expect(applyPackageResultSchema.safeParse(confirmed[0].body).success).toBe(true);
	});

	const headerCredentialData = { name: 'X-Token', value: 'secret' };

	/** A credential of the personal project of the owner. The branch holds it without an owner project. */
	async function savePersonalCredential(name: string) {
		return await saveCredential(
			{ name, type: 'httpHeaderAuth', data: headerCredentialData },
			{ user: owner, role: 'credential:owner' },
		);
	}

	const credentialRows = async () => ({
		credentials: await Container.get(CredentialsRepository).find({ order: { id: 'ASC' } }),
		shares: await Container.get(SharedCredentialsRepository).find({
			order: { credentialsId: 'ASC', projectId: 'ASC' },
		}),
	});

	const landed = async ({ id }: { id: string }) =>
		await Container.get(WorkflowRepository).findOneByOrFail({ id });

	it.each([
		{
			title: 'of a project that the user cannot access',
			reason: 'not-on-instance',
			withoutCredentialFile: false,
			seed: async () => {
				const credential = await saveHeaderCredential('CRM key', beta);
				await shareCredentialWithProjects(credential, [alpha]);
				return { credential, user: await createAlphaApplier(), ownerProject: beta };
			},
		},
		{
			title: 'without an owner project on the branch',
			reason: 'not-on-branch',
			withoutCredentialFile: false,
			seed: async () => ({
				credential: await savePersonalCredential('My key'),
				user: owner,
				ownerProject: await getPersonalProject(owner),
			}),
		},
		{
			title: 'of another project that the branch holds no file for',
			reason: 'not-on-branch',
			// For example, a project Promote of Alpha does not write the credential file of Beta.
			withoutCredentialFile: true,
			seed: async () => {
				const credential = await saveHeaderCredential('CRM key', beta);
				await shareCredentialWithProjects(credential, [alpha]);
				return { credential, user: await createAlphaApplier(), ownerProject: beta };
			},
		},
	])(
		'continues without a missing credential $title after the confirmation, and creates no credential',
		async ({ seed, reason, withoutCredentialFile }) => {
			// With sharing licensed, each workflow write checks the credentials of the nodes.
			licenseMocker.enable('feat:sharing');
			const { credential, user, ownerProject } = await seed();
			// Alpha holds a credential with the same name and type. The workflows do not name it.
			await saveHeaderCredential(credential.name, alpha);
			const usesCredential = async (name: string) =>
				await createWorkflow({ name, nodes: [headerAuthNode(credential)], connections: {} }, alpha);
			const updated = await usesCredential('Sync');
			const created = await usesCredential('Sync again');
			if (withoutCredentialFile) {
				const packageDir = path.join(remote.workingDir, 'n8n');
				await writeInstancePromotionPackage(owner, packageDir);
				await removeCredentialFile(packageDir, credential.id);
				await commitAndPushRemote(remote, 'Export without the credential file');
			} else {
				await exportPackageToRemote(remote);
			}
			await Container.get(CredentialsRepository).delete(credential.id);
			await Container.get(WorkflowRepository).update(updated.id, { nodes: [] });
			await Container.get(WorkflowRepository).delete(created.id);
			const rows = await credentialRows();

			const { blocked, applied } = await applyWithConfirmation(
				user,
				[updated.id, created.id],
				applyOf(await loadApplyPreview(alpha.id, user)),
			);

			expect(applied.missingDependencies).toEqual([
				{
					kind: 'credential',
					id: credential.id,
					// The credential file names it. Without a file, the node credential in workflow.json does.
					name: credential.name,
					credentialType: 'httpHeaderAuth',
					group: 'outside-access',
					reason,
					accessible: false,
					blocking: false,
					consumers: usedBy(updated, created),
				},
			]);
			expect(applied.counts.workflows).toMatchObject({ created: 1, updated: 1 });
			expect(applied.counts.credentials).toEqual({ matched: 0, stubbed: 0, updated: 0 });
			// Each node keeps the reference of the branch with its name, and no project gets a credential.
			for (const authored of [updated, created]) {
				expect((await landed(authored)).nodes).toEqual(authored.nodes);
			}
			expect(await credentialRows()).toEqual(rows);
			// No result names the project that owns the credential.
			expectNotNamed(ownerProject, blocked, applied);
			// The next Apply still lists the credential, because it is still missing.
			expect((await loadApplyPreview(alpha.id, user)).check.missingDependencies).toEqual(
				applied.missingDependencies,
			);
		},
	);

	it('keeps a workflow blocked on a missing credential that the user can create, with and without the confirmation, until the credential exists', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		const report = await createWorkflow({ name: 'Report', nodes: [], connections: {} }, alpha);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		await Container.get(WorkflowRepository).update(report.id, { name: 'Report on this instance' });
		const selection = { workflowIds: [workflow.id], ...applyOf(await loadApplyPreview(alpha.id)) };
		const before = await snapshotApplyState();

		const results = [
			await service.applyProjectSelection(alpha.id, owner, selection),
			await service.continueApplyProjectSelection(alpha.id, owner, selection),
			await service.continueApplyProjectSelection(alpha.id, owner, {
				...selection,
				confirmMissingDependencies: true,
			}),
		];

		for (const result of results) {
			assert(result.status === 'blocked', JSON.stringify(result));
			expect(result.check.missingDependencies).toEqual([
				expect.objectContaining({ id: credential.id, group: 'needs-action', blocking: true }),
			]);
		}
		expect(await snapshotApplyState()).toEqual(before);

		// A selection without the workflow that uses the credential applies.
		const other = await service.applyProjectSelection(alpha.id, owner, {
			workflowIds: [report.id],
		});
		assert(other.status === 'applied', JSON.stringify(other));
		expect(other.missingDependencies).toEqual([]);
		expect((await landed(report)).name).toBe('Report');
		expect(await Container.get(CredentialsRepository).count()).toBe(0);

		// The user creates the credential in its project and shares it, as on the source instance.
		await testServer
			.publicApiAgentFor(owner)
			.post('/credentials')
			.send({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				projectId: beta.id,
				data: headerCredentialData,
			})
			.expect(200);
		await shareCredentialWithProjects(credential, [alpha]);

		const applied = await service.applyProjectSelection(alpha.id, owner, {
			workflowIds: [workflow.id],
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.missingDependencies).toEqual([]);
		expect(applied.counts.credentials).toMatchObject({ matched: 1, stubbed: 0 });
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it('stops on a credential that exists on this instance and that the project cannot use, also for a user who cannot read it and also with the confirmation', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		// On this instance, nobody shared the credential of Beta with Alpha.
		await Container.get(SharedCredentialsRepository).delete({
			credentialsId: credential.id,
			projectId: alpha.id,
		});
		await Container.get(WorkflowRepository).update(workflow.id, { nodes: [] });
		const applier = await createAlphaApplier();

		const check = await expectBlocked(applier, workflow);

		expect(check).toMatchObject({ missingBindings: [], accessRequirements: [], conflicts: [] });
		expect(check.missingDependencies).toEqual([
			{
				kind: 'credential',
				id: credential.id,
				name: 'CRM key',
				credentialType: 'httpHeaderAuth',
				group: 'outside-access',
				reason: 'not-shared',
				accessible: false,
				blocking: true,
				consumers: usedBy(workflow),
			},
		]);
		expectNotNamed(beta, check);
		const before = await snapshotApplyState();
		expect(
			await service.continueApplyProjectSelection(alpha.id, applier, {
				workflowIds: [workflow.id],
				...applyOf(await loadApplyPreview(alpha.id, applier)),
				confirmMissingDependencies: true,
			}),
		).toMatchObject({ status: 'blocked' });
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('names a credential that the project cannot use by its name on this instance, when the branch holds no file for it', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		// A Promote of Alpha writes no file for a credential that Beta owns.
		await service.clone(environments.promote.id, owner);
		expectPushed(
			await service.promoteProjectSelection(alpha.id, owner, {
				workflowIds: [workflow.id],
				commitMessage: 'Promote Sync',
				confirmMissingDependencies: true,
			}),
		);
		const { dir } = await inspectBranch(remote.bareDir);
		expect(await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName)).toEqual([]);
		// On this instance, nobody shared the credential of Beta with Alpha.
		await Container.get(SharedCredentialsRepository).delete({
			credentialsId: credential.id,
			projectId: alpha.id,
		});
		await Container.get(WorkflowRepository).update(workflow.id, { nodes: [] });
		const agent = testServer.publicApiAgentFor(owner);
		const before = await snapshotApplyState();
		const accessRequirements = [
			{
				kind: 'credential',
				code: 'access-required',
				sourceId: credential.id,
				name: 'CRM key',
				credentialType: 'httpHeaderAuth',
				consumers: usedBy(workflow),
			},
		];

		// Each route parses its response, so the requests go over the wire.
		const preview = await agent.get(`/promotions/projects/${alpha.id}/changes/apply`);
		const applied = await agent
			.post(`/promotions/projects/${alpha.id}/apply`)
			.send({ workflowIds: [workflow.id] });
		const continued = await agent.post(`/promotions/projects/${alpha.id}/apply/continue`).send({
			workflowIds: [workflow.id],
			expectedSource: { ...preview.body.source, commitSha: preview.body.commitSha },
			confirmMissingDependencies: true,
		});

		expect(preview.status, JSON.stringify(preview.body)).toBe(200);
		expect(preview.body.check.accessRequirements).toEqual(accessRequirements);
		for (const response of [applied, continued]) {
			expect(response.status, JSON.stringify(response.body)).toBe(422);
			expect(response.body.meta.result).toMatchObject({
				status: 'blocked',
				check: { accessRequirements },
			});
		}
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('stops a confirmed Continue when the list changed after the reviewed preview, and shows the new list', async () => {
		const credential = await savePersonalCredential('My key');
		const helper = await createWorkflow(
			{ name: 'Helper', nodes: [], connections: {}, settings: { callerPolicy: 'any' } },
			beta,
		);
		const workflow = await createWorkflow(
			{
				name: 'Sync',
				nodes: [headerAuthNode(credential), executeWorkflowNode(helper.id)],
				connections: {},
			},
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		const reviewed = await loadApplyPreview(alpha.id);
		expect(reviewed.check.missingDependencies.map(({ id }) => id)).toEqual([credential.id]);

		// After the review, a second dependency is no longer usable.
		await Container.get(WorkflowRepository).update(helper.id, { isArchived: true });
		const before = await snapshotApplyState();

		const result = await service.continueApplyProjectSelection(alpha.id, owner, {
			workflowIds: [workflow.id],
			...applyOf(reviewed),
			confirmMissingDependencies: true,
		});

		expect(result).toMatchObject({ status: 'preview-changed' });
		expect(await snapshotApplyState()).toEqual(before);
		const current = await loadApplyPreview(alpha.id);
		expect(current.revision).not.toBe(reviewed.revision);
		expect(current.check.missingDependencies.map(({ id }) => id).sort()).toEqual(
			[credential.id, helper.id].sort(),
		);

		const applied = await service.continueApplyProjectSelection(alpha.id, owner, {
			workflowIds: [workflow.id],
			...applyOf(current),
			confirmMissingDependencies: true,
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.missingDependencies).toEqual(current.check.missingDependencies);
	});

	it('lists a reference that the source does not hold, and needs the confirmation', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await savePersonalCredential('My key');
		const helper = await createWorkflow({ name: 'Helper', nodes: [], connections: {} }, beta);
		const workflow = await createWorkflow(
			{
				name: 'Sync',
				nodes: [headerAuthNode(credential), executeWorkflowNode(helper.id)],
				connections: {},
			},
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		await Container.get(WorkflowRepository).delete(helper.id);
		await Container.get(WorkflowRepository).update(workflow.id, { nodes: [] });
		const rows = await credentialRows();

		const check = await expectBlocked(owner, workflow);
		expect(check.warnings).toEqual([]);
		expect(
			check.missingDependencies.map(({ kind, id, blocking }) => ({ kind, id, blocking })),
		).toEqual(
			expect.arrayContaining([
				{ kind: 'credential', id: credential.id, blocking: false },
				{ kind: 'workflow', id: helper.id, blocking: false },
			]),
		);

		const preview = await loadApplyPreview(alpha.id);
		const applied = await service.continueApplyProjectSelection(alpha.id, owner, {
			workflowIds: [workflow.id],
			...applyOf(preview),
			confirmMissingDependencies: true,
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.warnings).toEqual([]);
		// No credential file on the branch, so the reference keeps the name in workflow.json.
		expect((await landed(workflow)).nodes).toEqual(workflow.nodes);
		expect(await credentialRows()).toEqual(rows);
	});

	it('lists a credential that this instance does not hold in the list that needs the confirmation', async () => {
		const credential = await savePersonalCredential('My key');
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);

		const check = await expectBlocked(owner, workflow);

		expect(check.warnings).toEqual([]);
		expect(check.missingDependencies).toEqual([
			expect.objectContaining({ id: credential.id, group: 'outside-access', blocking: false }),
		]);
	});

	it('keeps the published version of a workflow that the Apply updates with a missing credential', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await savePersonalCredential('My key');
		const workflow = await createActiveWorkflow({ name: 'Live' }, alpha);
		const workflows = Container.get(WorkflowRepository);
		const publishedNodes = workflow.nodes;
		const branchNodes = [...publishedNodes, headerAuthNode(credential)];
		// The branch holds a later version of the workflow, which uses the credential.
		await workflows.update(workflow.id, { nodes: branchNodes });
		await exportPackageToRemote(remote);
		await workflows.update(workflow.id, { nodes: publishedNodes });
		await Container.get(CredentialsRepository).delete(credential.id);
		const publishedVersions = Container.get(WorkflowPublishedVersionRepository);
		const publishedBefore = await publishedVersions.findBy({ workflowId: workflow.id });
		expect(workflow.activeVersionId).toEqual(expect.any(String));

		const { applied } = await applyWithConfirmation(
			owner,
			[workflow.id],
			applyOf(await loadApplyPreview(alpha.id)),
		);

		expect(applied.counts.workflows).toMatchObject({ created: 0, updated: 1 });
		expect(applied.counts.workflows.publishing).toMatchObject({
			published: 0,
			unpublished: 0,
			blocked: 0,
			failed: 0,
		});
		const current = await landed(workflow);
		// No credential file on the branch, so the reference keeps the name in workflow.json.
		expect(current.nodes).toEqual(branchNodes);
		// The Apply saved a new version, and the published one stays live.
		expect(current.versionId).not.toBe(workflow.versionId);
		expect(current).toMatchObject({ active: true, activeVersionId: workflow.activeVersionId });
		expect(await publishedVersions.findBy({ workflowId: workflow.id })).toEqual(publishedBefore);
	});

	it('leaves a credential that another project owns on this instance as it is, with its shares', async () => {
		licenseMocker.enable('feat:sharing');
		const gamma = await createTeamProject('Gamma team', owner);
		const credential = await saveHeaderCredential('CRM key', beta);
		await shareCredentialWithProjects(credential, [alpha, gamma]);
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		await exportPackageToRemote(remote);
		// The branch holds the credential under Beta. On this instance, Gamma owns it.
		const shares = Container.get(SharedCredentialsRepository);
		await shares.update(
			{ credentialsId: credential.id, projectId: beta.id },
			{ role: 'credential:user' },
		);
		await shares.update(
			{ credentialsId: credential.id, projectId: gamma.id },
			{ role: 'credential:owner' },
		);
		await Container.get(CredentialsRepository).update(credential.id, {
			name: 'Name on this instance',
		});
		await Container.get(WorkflowRepository).update(workflow.id, { nodes: [] });
		const rows = await credentialRows();
		expect(rows.shares.map(({ projectId }) => projectId).sort()).toEqual(
			[alpha.id, beta.id, gamma.id].sort(),
		);

		const applied = await service.applyProjectSelection(alpha.id, await createAlphaApplier(), {
			workflowIds: [workflow.id],
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.missingDependencies).toEqual([]);
		expect(applied.counts.credentials).toEqual({ matched: 1, stubbed: 0, updated: 0 });
		expect(await credentialRows()).toEqual(rows);
		expect((await landed(workflow)).nodes[0].credentials).toEqual({
			httpHeaderAuth: { id: credential.id, name: 'Name on this instance' },
		});
	});

	it('needs each confirmation of an Apply of the whole instance, and continues only with both', async () => {
		licenseMocker.enable('feat:sharing');
		const credential = await savePersonalCredential('My key');
		const workflow = await createWorkflow(
			{ name: 'Sync', nodes: [headerAuthNode(credential)], connections: {} },
			alpha,
		);
		const exported = await exportPackageToRemote(remote);
		await Container.get(CredentialsRepository).delete(credential.id);
		await Container.get(WorkflowRepository).update(workflow.id, { nodes: [] });
		// The package does not hold this project, so the Apply deletes it.
		const targetOnly = await createTeamProject('Target only', owner);
		const rows = await credentialRows();
		const environmentId = environments.apply.id;
		const reviewed = {
			expectedSource: { environmentId, branchName: 'main', commitSha: exported.git.commitSha },
		};
		const missing = {
			kind: 'credential',
			id: credential.id,
			// The branch has no credential file, so the name comes from workflow.json.
			name: 'My key',
			credentialType: 'httpHeaderAuth',
			group: 'outside-access',
			reason: 'not-on-branch',
			accessible: false,
			blocking: false,
			consumers: usedBy(workflow),
		};
		const before = await snapshotApplyState();

		const stopped = [
			await service.apply(environmentId, owner),
			await service.continueApply(environmentId, owner, reviewed),
			await service.continueApply(environmentId, owner, {
				...reviewed,
				confirmDestructiveChanges: true,
			}),
			await service.continueApply(environmentId, owner, {
				...reviewed,
				confirmMissingDependencies: true,
			}),
		];

		for (const result of stopped) {
			assert(result.status === 'blocked', JSON.stringify(result));
			expect(result.check.missingDependencies).toEqual([missing]);
			expect(result.check.conflicts).toEqual([
				{
					kind: 'project',
					code: 'project-deletion',
					project: { id: targetOnly.id, name: 'Target only' },
				},
			]);
		}
		expect(await snapshotApplyState()).toEqual(before);

		const applied = await service.continueApply(environmentId, owner, {
			...reviewed,
			confirmDestructiveChanges: true,
			confirmMissingDependencies: true,
		});

		assert(applied.status === 'applied', JSON.stringify(applied));
		expect(applied.missingDependencies).toEqual([missing]);
		expect(applied.counts.projects.deleted).toBe(1);
		expect(applied.counts.credentials).toEqual({ matched: 0, stubbed: 0, updated: 0 });
		expect(await projectRepository.findOneBy({ id: targetOnly.id })).toBeNull();
		expect((await landed(workflow)).nodes).toEqual(workflow.nodes);
		expect(await credentialRows()).toEqual(rows);
	});
});

describe('Create the projects of the Apply package that are missing here', () => {
	it('promotes an empty project, creates it here, and has nothing left to apply', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);
		const project = await createTeamProject('Orders', owner);
		await projectRepository.update(project.id, { description: 'Order handling' });
		const promoteProject = async () => await service.promoteProjectSelection(project.id, owner, {});

		// The branch has no package yet.
		await promoteProject();

		const { dir } = await inspectBranch(remote.bareDir);
		expect(await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.projects.fileName)).toEqual([
			expect.objectContaining({ id: project.id, name: 'Orders' }),
		]);
		expect(await readBranchEntities(dir, 'workflow.json')).toEqual([]);
		await expect(promoteProject()).rejects.toThrow('Nothing to promote');

		// The project exists only on the source instance.
		await projectService.deleteProject(owner, project.id);
		const { data } = await service.listMissingProjects(environments.apply.id);
		expect(data).toEqual([
			expect.objectContaining({ id: project.id, name: 'Orders', description: 'Order handling' }),
		]);
		const [missing] = data;
		await projectService.createTeamProject(
			owner,
			{ name: missing.name, icon: missing.icon },
			{
				id: missing.id,
				description: missing.description ?? null,
				customTelemetryTags: missing.customTelemetryTags,
			},
		);

		const pendingChanges = async () =>
			(await loadApplyPreview(project.id)).resources.filter(({ change }) => change !== 'unchanged');
		expect(await pendingChanges()).toEqual([]);

		// An Apply that selects nothing applies only the project details from the branch.
		await projectRepository.update(project.id, { name: 'Local orders', description: 'Local' });
		const applied = await service.applyProjectSelection(project.id, owner, {});
		expect(applied.status).toBe('applied');
		expect(await projectRepository.findOneByOrFail({ id: project.id })).toMatchObject({
			name: 'Orders',
			description: 'Order handling',
		});
		expect(await pendingChanges()).toEqual([]);
	});

	it('lists a missing project, creates it with the same ID, and then applies its workflow', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const {
			project,
			workflows: [workflow],
		} = await setupProjectWithWorkflows('Orders', ['Order intake']);
		await createTeamProject('Billing', owner);
		await exportPackageToRemote(remote);
		// Orders exists only on the source instance.
		await projectService.deleteProject(owner, project.id);
		const agent = testServer.publicApiAgentFor(owner);
		const missingProjectsUrl = `/promotions/environments/${environments.apply.id}/missing-projects`;

		const listed = await agent.get(missingProjectsUrl);

		expect(listed.status, JSON.stringify(listed.body)).toBe(200);
		expect(listed.body).toEqual({
			environmentId: environments.apply.id,
			git: { branchName: 'main', commitSha: expect.any(String) },
			data: [expect.objectContaining({ id: project.id, name: 'Orders' })],
		});

		const missingProject = listed.body.data[0];
		const created = await agent.post('/projects').send(missingProject);
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		expect((await agent.get(missingProjectsUrl)).body.data).toEqual([]);

		const applied = await agent
			.post(`/promotions/projects/${project.id}/apply`)
			.send({ workflowIds: [workflow.id] });
		expect(applied.status, JSON.stringify(applied.body)).toBe(200);
		expect(applied.body).toMatchObject({
			status: 'applied',
			counts: { workflows: { created: 1 } },
		});
		expect(
			await Container.get(SharedWorkflowRepository).findOneBy({
				workflowId: workflow.id,
				role: 'workflow:owner',
			}),
		).toMatchObject({ projectId: project.id });
	});
});

describe('Instance Apply with projects that have their own Apply environment', () => {
	/**
	 * Exports `Orders` and `Billing` to the branch, then renames `Orders` and both workflows on this
	 * instance. `Process order` uses a global variable. Without `ordersOnBranch`, `Orders` is
	 * created after the export.
	 */
	async function prepareApply({ ordersOnBranch = true } = {}) {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		await createVariable('ORDER_URL', 'https://example.com');
		const createOrders = async () => {
			const orders = await createTeamProject('Orders', owner);
			const order = await buildWorkflowReferencingVariables({
				name: 'Process order',
				project: orders,
				variableNames: ['ORDER_URL'],
			});
			return { orders, order };
		};
		const {
			workflows: [invoice],
		} = await setupProjectWithWorkflows('Billing', ['Send invoice']);
		const early = ordersOnBranch ? await createOrders() : undefined;
		await exportPackageToRemote(remote);
		const { orders, order } = early ?? (await createOrders());
		const workflows = Container.get(WorkflowRepository);
		await workflows.update(order.id, { name: 'Local order' });
		await workflows.update(invoice.id, { name: 'Local invoice' });
		await projectRepository.update(orders.id, { name: 'Local orders' });
		return { remote, environments, orders, order, invoice };
	}

	async function giveOwnEnvironment(
		{ environments }: Pick<Awaited<ReturnType<typeof prepareApply>>, 'environments'>,
		projectIds: string[],
		{ enabled = true, direction = 'apply' as PromotionDirection } = {},
	) {
		vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: enabled });
		const environment = await createProjectEnvironment({
			providerId: environments.apply.providerId,
			remoteUrl: (await createRemote('own')).bareDir,
			direction,
		});
		for (const projectId of projectIds) {
			await linkRepository.linkProject(projectId, environment.id, direction);
		}
		return environment;
	}

	const preview = async (environmentId: string) =>
		await changeService().getInstanceApplyPreview(owner, environmentId);
	const keysWith = (
		{ resources }: Awaited<ReturnType<typeof preview>>,
		matches: (change: string) => boolean,
	) =>
		resources
			.filter(({ change }) => matches(change))
			.map(({ key }) => key)
			.sort();
	const changed = (reviewed: Awaited<ReturnType<typeof preview>>) =>
		keysWith(reviewed, (change) => change !== 'unchanged');
	const confirmApply = async (
		environmentId: string,
		reviewed: Awaited<ReturnType<typeof preview>>,
	) =>
		await service.continueApply(environmentId, owner, {
			expectedSource: {
				environmentId: reviewed.source.environmentId,
				commitSha: reviewed.commitSha,
				branchName: 'main',
			},
			expectedPreviewRevision: reviewed.revision,
			confirmDestructiveChanges: true,
		});
	const deletionOf = (id: string, name: string) => ({
		kind: 'project',
		code: 'project-deletion',
		project: { id, name },
	});
	const workflowName = async (id: string) =>
		(await Container.get(WorkflowRepository).findOneByOrFail({ id })).name;

	it('lists no change for a project with its own Apply environment and changes nothing in it', async () => {
		const fixture = await prepareApply();
		const { environments, orders, order, invoice } = fixture;
		await giveOwnEnvironment(fixture, [orders.id]);

		const reviewed = await preview(environments.apply.id);
		expect(changed(reviewed)).toEqual([`workflow:${invoice.id}`]);
		const result = await service.apply(environments.apply.id, owner, {
			expectedPreviewRevision: reviewed.revision,
		});

		expect(result.status).toBe('applied');
		expect(await workflowName(invoice.id)).toBe('Send invoice');
		expect(await workflowName(order.id)).toBe('Local order');
		expect(await projectRepository.findOneByOrFail({ id: orders.id })).toMatchObject({
			name: 'Local orders',
		});
	});

	it('does not list a sub-workflow in a project with its own Apply environment that the default repository does not hold', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const helperId = 'ownEnvHelper0001';
		const billing = await createTeamProject('Billing', owner);
		await createWorkflow(
			{ name: 'Send invoice', nodes: [executeWorkflowNode(helperId)], connections: {} },
			billing,
		);
		await exportPackageToRemote(remote);
		const orders = await createTeamProject('Orders', owner);
		await createWorkflow(
			{
				id: helperId,
				name: 'Helper',
				nodes: [],
				connections: {},
				settings: { callerPolicy: 'any' },
			},
			orders,
		);
		await giveOwnEnvironment({ environments }, [orders.id]);

		const reviewed = await preview(environments.apply.id);

		expect(reviewed.check.missingDependencies).toEqual([]);
		expect(reviewed.check.conflicts).toEqual([]);
	});

	it('is not blocked when only the copy of a project with its own Apply environment needs a credential that this instance lacks', async () => {
		const fixture = await prepareCredentialApply();
		const { environments, project, credential, reportCredential } = fixture;
		const credentials = Container.get(CredentialsRepository);
		await credentials.delete([credential.id, reportCredential.id]);
		await giveOwnEnvironment(fixture, [project.id]);

		const result = await service.apply(environments.apply.id, owner);

		expect(result.status).toBe('applied');
		expect(
			await Promise.all(
				[credential.id, reportCredential.id].map(async (id) => await credentials.findOneBy({ id })),
			),
		).toEqual([null, null]);
	});

	it('deletes only the projects without their own Apply environment that the default repository does not hold', async () => {
		const fixture = await prepareApply({ ordersOnBranch: false });
		const { environments, orders, invoice } = fixture;
		await giveOwnEnvironment(fixture, [orders.id]);
		const {
			project: localOnly,
			workflows: [localReport],
		} = await setupProjectWithWorkflows('Local only', ['Local report']);

		const reviewed = await preview(environments.apply.id);
		expect(reviewed.check.conflicts).toEqual([deletionOf(localOnly.id, 'Local only')]);
		expect(keysWith(reviewed, (change) => change === 'deleted')).toEqual(
			[`project:${localOnly.id}`, `workflow:${localReport.id}`].sort(),
		);
		const blocked = await service.apply(environments.apply.id, owner, {
			expectedPreviewRevision: reviewed.revision,
		});
		assert(blocked.status === 'blocked', JSON.stringify(blocked));
		expect(blocked.check.conflicts).toEqual([deletionOf(localOnly.id, 'Local only')]);

		const result = await confirmApply(environments.apply.id, reviewed);

		assert(result.status === 'applied', JSON.stringify(result));
		expect(result.counts.projects.deleted).toBe(1);
		expect(await projectRepository.findOneBy({ id: localOnly.id })).toBeNull();
		expect(await projectRepository.findOneBy({ id: orders.id })).not.toBeNull();
		expect(await workflowName(fixture.order.id)).toBe('Local order');
		expect(await workflowName(invoice.id)).toBe('Send invoice');
	});

	it.each([
		{ case: 'project environments are off', enabled: false, direction: 'apply' as const },
		{
			case: 'it has only its own Promote environment',
			enabled: true,
			direction: 'promote' as const,
		},
	])('covers a project with its own environment when $case', async ({ enabled, direction }) => {
		const fixture = await prepareApply();
		const { environments, orders, order } = fixture;
		const { project: returns } = await setupProjectWithWorkflows('Returns', []);
		await giveOwnEnvironment(fixture, [orders.id, returns.id], { enabled, direction });

		const reviewed = await preview(environments.apply.id);

		expect(reviewed.resources).toContainEqual(
			expect.objectContaining({ key: `workflow:${order.id}`, change: 'modified' }),
		);
		expect(reviewed.check.conflicts).toEqual([deletionOf(returns.id, 'Returns')]);
	});

	it('covers the project again after its own Apply environment is removed', async () => {
		const fixture = await prepareApply();
		const { environments, orders, order } = fixture;
		const ownEnvironment = await giveOwnEnvironment(fixture, [orders.id]);
		expect(changed(await preview(environments.apply.id))).not.toContain(`workflow:${order.id}`);

		await Container.get(PromotionEnvironmentsService).removeProject({
			user: owner,
			environmentId: ownEnvironment.id,
			projectId: orders.id,
		});
		const reviewed = await preview(environments.apply.id);
		expect(reviewed.resources).toContainEqual(
			expect.objectContaining({ key: `workflow:${order.id}`, change: 'modified' }),
		);
		const result = await service.apply(environments.apply.id, owner, {
			expectedPreviewRevision: reviewed.revision,
		});

		expect(result.status).toBe('applied');
		expect(await workflowName(order.id)).toBe('Process order');
	});

	it('does not block on a move between two projects with their own Apply environment', async () => {
		const fixture = await prepareApply();
		const { environments, orders, order } = fixture;
		const { project: returns } = await setupProjectWithWorkflows('Returns', []);
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: order.id, role: 'workflow:owner' },
			{ projectId: returns.id },
		);
		await giveOwnEnvironment(fixture, [orders.id, returns.id]);

		const reviewed = await preview(environments.apply.id);
		expect(reviewed.check.movedWorkflows).toEqual([]);
		const result = await service.apply(environments.apply.id, owner, {
			expectedPreviewRevision: reviewed.revision,
		});

		expect(result.status).toBe('applied');
		expect(
			await Container.get(SharedWorkflowRepository).findOneBy({
				workflowId: order.id,
				role: 'workflow:owner',
			}),
		).toMatchObject({ projectId: returns.id });
		expect(await workflowName(order.id)).toBe('Local order');
	});

	it('blocks on a move between a project with its own Apply environment and a covered project', async () => {
		const fixture = await prepareApply();
		const { environments, order } = fixture;
		const { project: returns } = await setupProjectWithWorkflows('Returns', []);
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: order.id, role: 'workflow:owner' },
			{ projectId: returns.id },
		);
		await giveOwnEnvironment(fixture, [returns.id]);

		const reviewed = await preview(environments.apply.id);
		expect(reviewed.check.movedWorkflows).toEqual([expect.objectContaining({ id: order.id })]);
		const result = await service.apply(environments.apply.id, owner, {
			expectedPreviewRevision: reviewed.revision,
		});

		expect(result.status).toBe('blocked');
	});

	it('stops a confirmed Apply when a project got its own Apply environment after the review', async () => {
		const fixture = await prepareApply({ ordersOnBranch: false });
		const { environments, orders } = fixture;
		const ownEnvironment = await giveOwnEnvironment(fixture, []);
		const reviewed = await preview(environments.apply.id);
		expect(reviewed.check.conflicts).toEqual([deletionOf(orders.id, 'Local orders')]);
		await linkRepository.linkProject(orders.id, ownEnvironment.id, 'apply');

		const result = await confirmApply(environments.apply.id, reviewed);

		expect(result.status).toBe('preview-changed');
		expect(await projectRepository.findOneBy({ id: orders.id })).not.toBeNull();
	});

	it('does not delete a project that got its own Apply environment while another project was deleted', async () => {
		const fixture = await prepareApply({ ordersOnBranch: false });
		const { environments, orders } = fixture;
		const ownEnvironment = await giveOwnEnvironment(fixture, []);
		const { project: localOnly } = await setupProjectWithWorkflows('Local only', []);
		const reviewed = await preview(environments.apply.id);
		let linkedId: string | undefined;
		const deleteProject = projectService.deleteProject.bind(projectService);
		const deleteSpy = vi
			.spyOn(projectService, 'deleteProject')
			.mockImplementationOnce(async (...args) => {
				await deleteProject(...args);
				linkedId = args[1] === orders.id ? localOnly.id : orders.id;
				await linkRepository.linkProject(linkedId, ownEnvironment.id, 'apply');
			});

		try {
			const result = await confirmApply(environments.apply.id, reviewed);

			assert(result.status === 'applied', JSON.stringify(result));
			expect(result.counts.projects.deleted).toBe(1);
		} finally {
			deleteSpy.mockRestore();
		}
		assert(linkedId);
		const deletedId = linkedId === orders.id ? localOnly.id : orders.id;
		expect(await projectRepository.findOneBy({ id: linkedId })).not.toBeNull();
		expect(await projectRepository.findOneBy({ id: deletedId })).toBeNull();
	});
});

describe('Apply a project selection over the public API', () => {
	it('applies a selected workflow over the wire and preserves unselected content', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', [
			'Selected',
			'Sibling',
		]);
		await exportPackageToRemote(remote);
		const repository = Container.get(WorkflowRepository);
		await repository.delete(workflows[0].id);
		await repository.update(workflows[1].id, { name: 'Local sibling' });
		const siblingBefore = await repository.findOneByOrFail({ id: workflows[1].id });

		const response = await testServer
			.publicApiAgentFor(owner)
			.post(`/promotions/projects/${project.id}/apply`)
			.send({ workflowIds: [workflows[0].id] });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toMatchObject({
			status: 'applied',
			counts: {
				projects: { created: 0, updated: 0, deleted: 0 },
				workflows: { created: 1, updated: 0, archived: 0, deleted: 0 },
			},
		});
		expect(await repository.findOneByOrFail({ id: workflows[0].id })).toMatchObject({
			name: workflows[0].name,
			isArchived: false,
		});
		expect(await repository.findOneByOrFail({ id: workflows[1].id })).toEqual(siblingBefore);
	});

	it('returns blocked for a credential that the project editor cannot use, then applies through Continue once it is shared', async () => {
		const { project, workflow, credential, variable } = await prepareBindingApply();
		const agent = testServer.publicApiAgentFor(owner);
		// The credential exists, but another project owns it and does not share it.
		const payments = await createTeamProject('Payments', owner);
		await agent
			.post('/credentials')
			.send({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				projectId: payments.id,
				data: { name: 'Authorization', value: 'target-secret' },
			})
			.expect(200);
		// A pipeline key needs only promotions:apply. The importer checks the role of the key owner.
		const editor = await createMemberWithApiKey({ scopes: ['promotions:apply'] });
		await linkUserToProject(editor, project, 'project:editor');
		const applyOnly = testServer.publicApiAgentFor(editor);
		const before = await snapshotApplyState();

		const blockedResponse = await applyOnly
			.post(`/promotions/projects/${project.id}/apply`)
			.send({ workflowIds: [workflow.id] });
		expect(blockedResponse.status, blockedResponse.text).toBe(422);
		const blocked = blockedResponse.body.meta.result;
		expect(blocked.status).toBe('blocked');
		expect(blocked.check.missingBindings).toEqual([
			expect.objectContaining({ kind: 'variable', name: variable.key }),
		]);
		// Another project owns the credential and does not share it.
		expect(blocked.check.missingDependencies).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'credential',
					id: credential.id,
					group: 'outside-access',
					reason: 'not-shared',
					blocking: true,
				}),
			]),
		);
		expect(blocked).not.toHaveProperty('counts');
		expect(await snapshotApplyState()).toEqual(before);

		await shareCredentialWithProjects(
			await Container.get(CredentialsRepository).findOneByOrFail({ id: credential.id }),
			[project],
		);
		await createVariable(variable.key, 'target value');

		const result = (
			await applyOnly
				.post(`/promotions/projects/${project.id}/apply/continue`)
				.send({
					workflowIds: [workflow.id],
					expectedSource: { environmentId: blocked.environmentId, ...blocked.git },
				})
				.expect(200)
		).body;
		expect(result.status, JSON.stringify(result)).toBe('applied');
		expect(result.counts.credentials).toMatchObject({ matched: 1 });
		const applied = await Container.get(WorkflowRepository).findOneByOrFail({ id: workflow.id });
		expect(applied).toMatchObject({ name: workflow.name });
		expect(applied.nodes[0].credentials?.httpHeaderAuth?.id).toBe(credential.id);
	});

	it('rejects an unknown selection with 400', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const { project } = await setupProjectWithWorkflows('Orders', ['Process order']);
		await exportPackageToRemote(remote);
		const agent = testServer.publicApiAgentFor(owner);
		const before = await snapshotApplyState();

		// An id the project's branch and instance do not hold is refused.
		await agent
			.post(`/promotions/projects/${project.id}/apply`)
			.send({ workflowIds: ['not-a-real-id'] })
			.expect(400);
		expect(await snapshotApplyState()).toEqual(before);
	});

	it('reports a move between projects as blocked without importing', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);
		const {
			project: orders,
			workflows: [moved],
		} = await setupProjectWithWorkflows('Orders', ['Process order']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', []);
		// The branch holds the workflow in Billing, while this instance still has it in Orders.
		const sharedWorkflows = Container.get(SharedWorkflowRepository);
		await sharedWorkflows.update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: billing.id },
		);
		await exportPackageToRemote(remote);
		await sharedWorkflows.update(
			{ workflowId: moved.id, role: 'workflow:owner' },
			{ projectId: orders.id },
		);
		const before = await snapshotApplyState();

		const response = await testServer
			.publicApiAgentFor(owner)
			.post(`/promotions/projects/${orders.id}/apply`)
			.send({ workflowIds: [moved.id] });

		expect(response.status, JSON.stringify(response.body)).toBe(422);
		expect(response.body.meta.result).toMatchObject({
			status: 'blocked',
			check: {
				conflicts: [
					{
						kind: 'workflow',
						code: 'moved',
						id: moved.id,
						name: moved.name,
						project: { id: billing.id, name: billing.name },
						projectExists: true,
						instanceProject: { id: orders.id, name: orders.name },
					},
				],
			},
		});
		expect(await snapshotApplyState()).toEqual(before);
	});
});

describe('Apply credential changes', () => {
	const EXPRESSION = '={{ $vars.billingToken }}';

	it('applies a matched credential across the instance with read access', async () => {
		const { remote, environments, credential, reportCredential } = await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { value: EXPRESSION } },
		});
		const reportBefore = await storedCredential(reportCredential.id);

		const role = await createCustomRoleWithScopeSlugs(
			GLOBAL_OWNER_SCOPES.filter((scope) => scope !== 'credential:update'),
			{ roleType: 'global' },
		);
		const applier = await createUser({ role });
		const result = await service.apply(environments.apply.id, applier);

		expect(result).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 1, stubbed: 0, updated: 1 } },
		});
		expect(await storedCredential(credential.id)).toMatchObject({
			name: 'Billing header v2',
			data: { name: 'X-Token', value: EXPRESSION },
		});
		expect(await storedCredential(reportCredential.id)).toEqual(reportBefore);
	});

	it('writes nothing when the same branch is applied again', async () => {
		const { remote, environments, credential } = await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { value: EXPRESSION } },
		});
		await service.apply(environments.apply.id, owner);
		const before = await storedCredential(credential.id);

		const result = await service.apply(environments.apply.id, owner);

		expect(result).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 2, stubbed: 0, updated: 0 } },
		});
		expect(await storedCredential(credential.id)).toEqual(before);
	});

	describe('lists no workflow change after Apply when only the credential name in a node differs', () => {
		const changedWorkflows = async (projectId: string) =>
			(await listApplyChanges(projectId)).filter(({ type }) => type === 'workflow');

		it('after a rename on the source that the workflow file does not hold yet', async () => {
			const { remote, environments, project, credential, workflow } =
				await prepareCredentialApply();
			// The credential file has the new name. The node keeps the name of its last save.
			await changeBranchCredentials(remote, {
				[credential.id]: { name: 'Billing header v2', data: { name: 'X-Token', value: 'secret' } },
			});

			await service.apply(environments.apply.id, owner);
			await service.apply(environments.apply.id, owner);

			const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: workflow.id });
			expect(stored.nodes[0].credentials?.httpHeaderAuth).toEqual({
				id: credential.id,
				name: 'Billing header v2',
			});
			expect(await changedWorkflows(project.id)).toEqual([]);
		});

		it('after a rename on this instance of a credential that has no file on the branch', async () => {
			const { remote, environments, project, credential } = await prepareCredentialApply();
			await removeCredentialFile(path.join(remote.workingDir, 'n8n'), credential.id);
			await commitAndPushRemote(remote, 'Export without the credential file');
			await service.apply(environments.apply.id, owner);
			await Container.get(CredentialsRepository).update(credential.id, { name: 'Local name' });

			await service.apply(environments.apply.id, owner);

			expect(await changedWorkflows(project.id)).toEqual([]);
		});

		it('on an older branch without credential names in workflow.json', async () => {
			const { remote, environments, project } = await prepareCredentialApply();
			await removeCredentialNamesFromWorkflowFiles(path.join(remote.workingDir, 'n8n'));
			await commitAndPushRemote(remote, 'Export without credential names');

			expect(await changedWorkflows(project.id)).toEqual([]);
			await service.apply(environments.apply.id, owner);
			expect(await changedWorkflows(project.id)).toEqual([]);
		});

		it('but lists a workflow whose node uses another credential', async () => {
			const { environments, project, credential, reportCredential, workflow } =
				await prepareCredentialApply();
			await service.apply(environments.apply.id, owner);
			await Container.get(WorkflowRepository).update(workflow.id, {
				nodes: [
					{
						...headerAuthNode(credential),
						credentials: {
							httpHeaderAuth: { id: reportCredential.id, name: reportCredential.name },
						},
					},
				],
			});

			expect(await changedWorkflows(project.id)).toEqual([
				expect.objectContaining({ id: workflow.id, change: 'modified' }),
			]);
		});
	});

	it('writes a credential that a selected workflow uses, and leaves one that only an unselected workflow uses', async () => {
		const { remote, project, credential, reportCredential, workflow } =
			await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { value: EXPRESSION } },
			[reportCredential.id]: { name: 'Report header v2', data: { value: EXPRESSION } },
		});
		const reportBefore = await storedCredential(reportCredential.id);

		const result = await service.applyProjectSelection(project.id, owner, {
			workflowIds: [workflow.id],
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 0, stubbed: 0, updated: 1 } },
		});
		expect(await storedCredential(credential.id)).toMatchObject({
			name: 'Billing header v2',
			data: { name: 'X-Token', value: EXPRESSION },
		});
		expect(await storedCredential(reportCredential.id)).toEqual(reportBefore);
	});

	it('applies a workflow and its required credential for a user with read access', async () => {
		const { remote, project, credential, workflow } = await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { value: EXPRESSION } },
		});
		const member = await createMember();
		// Project editors and admins always hold `credential:update`: only a custom role lacks it.
		// A project Apply needs `promotions:apply`, not `project:update`.
		const role = await createCustomRoleWithScopeSlugs(
			[
				'project:read',
				'project:list',
				'project:export',
				'promotions:apply',
				'folder:create',
				'folder:read',
				'folder:update',
				'folder:list',
				'workflow:create',
				'workflow:read',
				'workflow:update',
				'workflow:import',
				'workflow:export',
				'workflow:list',
				'workflow:delete',
				'workflow:publish',
				'credential:read',
				'credential:list',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		const preview = await loadApplyPreview(project.id, member);
		expect(preview.resources).toContainEqual(
			expect.objectContaining({ key: `credential:${credential.id}`, change: 'modified' }),
		);
		expect(preview.check.conflicts).toEqual([]);
		expect(
			await service.applyProjectSelection(project.id, member, {
				workflowIds: [workflow.id],
				expectedPreviewRevision: preview.revision,
			}),
		).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 0, stubbed: 0, updated: 1 } },
		});
		expect(await storedCredential(credential.id)).toMatchObject({
			name: 'Billing header v2',
			data: { name: 'X-Token', value: EXPRESSION },
		});
	});

	it('writes the branch name and expression values of a selected credential and keeps its secret', async () => {
		const { remote, project, credential, reportCredential } = await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { name: '={{ $vars.HEADER }}' } },
			[reportCredential.id]: { name: 'Report header v2', data: { value: EXPRESSION } },
		});
		const reportBefore = await storedCredential(reportCredential.id);

		const result = await service.applyProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
		});

		expect(result).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 0, stubbed: 0, updated: 1 } },
		});
		expect(await storedCredential(credential.id)).toMatchObject({
			name: 'Billing header v2',
			data: { name: '={{ $vars.HEADER }}', value: 'secret' },
		});
		expect(await storedCredential(reportCredential.id)).toEqual(reportBefore);
	});

	it('applies a selected credential for a user with read access', async () => {
		const { remote, project, credential } = await prepareCredentialApply();
		await changeBranchCredentials(remote, {
			[credential.id]: { name: 'Billing header v2', data: { value: EXPRESSION } },
		});
		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(
			[
				'project:read',
				'project:list',
				'project:update',
				'promotions:apply',
				'folder:create',
				'folder:read',
				'folder:update',
				'folder:list',
				'workflow:create',
				'workflow:read',
				'workflow:update',
				'workflow:import',
				'workflow:list',
				'workflow:delete',
				'workflow:publish',
				'credential:read',
				'credential:list',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		expect(
			await service.applyProjectSelection(project.id, member, { credentialIds: [credential.id] }),
		).toMatchObject({
			status: 'applied',
			counts: { credentials: { matched: 0, stubbed: 0, updated: 1 } },
		});
		expect(await storedCredential(credential.id)).toMatchObject({
			name: 'Billing header v2',
			data: { name: 'X-Token', value: EXPRESSION },
		});
	});
});

describe('Apply data table changes', () => {
	const applyFlow = async (
		flow: 'full' | 'selection',
		{ environments, project, workflow }: Awaited<ReturnType<typeof prepareDataTableApply>>,
	) =>
		flow === 'full'
			? await service.apply(environments.apply.id, owner)
			: await service.applyProjectSelection(project.id, owner, { workflowIds: [workflow.id] });

	const renameNoteColumn = async (
		{ project, orders, dataTableService }: Awaited<ReturnType<typeof prepareDataTableApply>>,
		name: string,
	) => {
		const note = (await dataTableService.getColumns(orders.id, project.id)).find(
			(column) => column.name === 'note',
		);
		assert(note);
		await dataTableService.renameColumn(orders.id, project.id, note.id, { name });
	};

	it.each([{ flow: 'full' as const }, { flow: 'selection' as const }])(
		'blocks a $flow apply whose data table change removes column values and writes nothing',
		async ({ flow }) => {
			const promoted = await prepareDataTableApply();
			const { project, workflow, orders, dataTableService } = promoted;
			await dataTableService.addColumn(orders.id, project.id, { name: 'extra', type: 'string' });
			await dataTableService.insertRows(orders.id, project.id, [
				{ email: 'a@example.com', extra: 'keep me' },
			]);
			await dataTableService.updateDataTable(orders.id, project.id, { name: 'Local orders' });
			await renameNoteColumn(promoted, 'memo');
			await Container.get(WorkflowRepository).update(workflow.id, { name: 'Target workflow' });
			const before = await snapshotApplyState();

			const result = await applyFlow(flow, promoted);

			assert(result.status === 'blocked');
			expect(result.check.conflicts).toEqual([
				expect.objectContaining({
					kind: 'data-table',
					code: 'destructive-change',
					id: orders.id,
					name: 'Orders',
					consumers: [
						{
							project: { id: project.id, name: project.name },
							workflows: [{ id: workflow.id, name: 'Process order' }],
						},
					],
				}),
			]);
			const [conflict] = result.check.conflicts;
			assert(conflict.code === 'destructive-change');
			const { changes } = conflict;
			const removeExtra = {
				kind: 'remove-column',
				column: 'extra',
				type: 'string',
				destructive: true,
			};
			expect(changes).toContainEqual(removeExtra);
			expect(changes).toContainEqual({
				kind: 'rename-table',
				from: 'Local orders',
				to: 'Orders',
				destructive: false,
			});
			expect(changes).toContainEqual({
				kind: 'rename-column',
				from: 'memo',
				to: 'note',
				destructive: false,
			});
			expect(changes.filter(({ destructive }) => destructive)).toEqual([removeExtra]);
			expect(await snapshotApplyState()).toEqual(before);
			const { data } = await dataTableService.getManyRowsAndCount(orders.id, project.id, {});
			expect(data).toEqual([expect.objectContaining({ email: 'a@example.com', extra: 'keep me' })]);
			expect(applyPackageResultSchema.parse(result)).toEqual(result);
		},
	);

	it.each([{ flow: 'full' as const }, { flow: 'selection' as const }])(
		'applies a $flow column removal only after Continue confirms it and keeps the rows',
		async ({ flow }) => {
			const promoted = await prepareDataTableApply();
			const { environments, project, workflow, orders, dataTableService } = promoted;
			await dataTableService.addColumn(orders.id, project.id, { name: 'extra', type: 'string' });
			await dataTableService.insertRows(orders.id, project.id, [
				{ email: 'a@example.com', extra: 'keep me' },
			]);
			await dataTableService.updateDataTable(orders.id, project.id, { name: 'Local orders' });
			const continueFlow = async (
				expectedSource: ContinueApplyPackageDto['expectedSource'],
				confirmDestructiveChanges?: boolean,
			): Promise<ApplyPackageResultDto> => {
				if (flow === 'selection') {
					return await service.continueApplyProjectSelection(project.id, owner, {
						workflowIds: [workflow.id],
						expectedSource,
						confirmDestructiveChanges,
					});
				}
				const { body } = await testServer
					.publicApiAgentFor(owner)
					.post(`/promotions/environments/${environments.apply.id}/apply/continue`)
					.send({ expectedSource, confirmDestructiveChanges })
					.expect(confirmDestructiveChanges ? 200 : 422);
				return confirmDestructiveChanges ? body : body.meta.result;
			};

			const blocked = await applyFlow(flow, promoted);
			assert(blocked.status === 'blocked');
			const expectedSource = { environmentId: blocked.environmentId, ...blocked.git };

			expect(await continueFlow(expectedSource)).toEqual(blocked);
			const { data: rowsBefore } = await dataTableService.getManyRowsAndCount(
				orders.id,
				project.id,
				{},
			);
			expect(rowsBefore).toEqual([expect.objectContaining({ extra: 'keep me' })]);

			const result = await continueFlow(expectedSource, true);

			assert(result.status === 'applied', JSON.stringify(result));
			expect(result.counts.dataTables.updated).toBe(1);
			expect(await dataTableService.getOne(orders.id, project.id)).toMatchObject({
				name: 'Orders',
			});
			expect(
				(await dataTableService.getColumns(orders.id, project.id)).map(({ name }) => name),
			).toEqual(['email', 'note']);
			const { data } = await dataTableService.getManyRowsAndCount(orders.id, project.id, {});
			expect(data).toEqual([expect.objectContaining({ email: 'a@example.com' })]);
			expect(data[0]).not.toHaveProperty('extra');
		},
	);

	it.each([{ flow: 'full' as const }, { flow: 'selection' as const }])(
		'applies a $flow data table change that removes no column values, counts the table as updated and recreates a missing table',
		async ({ flow }) => {
			const promoted = await prepareDataTableApply();
			const { project, orders, customers, dataTableService } = promoted;
			const note = (await dataTableService.getColumns(orders.id, project.id)).find(
				({ name }) => name === 'note',
			);
			assert(note);
			await dataTableService.deleteColumn(orders.id, project.id, note.id);
			await dataTableService.updateDataTable(orders.id, project.id, { name: 'Local orders' });
			await dataTableService.deleteDataTable(customers.id, project.id);

			const result = await applyFlow(flow, promoted);

			assert(result.status === 'applied');
			expect(result.counts.dataTables).toEqual({ matched: 0, created: 1, updated: 1 });
			expect(await dataTableService.getOne(orders.id, project.id)).toMatchObject({
				name: 'Orders',
			});
			expect(
				(await dataTableService.getColumns(orders.id, project.id)).map(({ name, type }) => ({
					name,
					type,
				})),
			).toEqual([
				{ name: 'email', type: 'string' },
				{ name: 'note', type: 'string' },
			]);
			expect(await dataTableService.getOne(customers.id, project.id)).toMatchObject({
				name: 'Customers',
			});
		},
	);

	it.each([{ flow: 'full' as const }, { flow: 'selection' as const }])(
		'applies a $flow column rename without confirmation and keeps the values',
		async ({ flow }) => {
			const promoted = await prepareDataTableApply();
			const { project, orders, dataTableService } = promoted;
			await renameNoteColumn(promoted, 'memo');
			await dataTableService.insertRows(orders.id, project.id, [
				{ email: 'a@example.com', memo: 'keep me' },
			]);

			const result = await applyFlow(flow, promoted);

			assert(result.status === 'applied', JSON.stringify(result));
			expect(result.counts.dataTables.updated).toBe(1);
			expect(
				(await dataTableService.getColumns(orders.id, project.id)).map(({ name }) => name),
			).toEqual(['email', 'note']);
			const { data } = await dataTableService.getManyRowsAndCount(orders.id, project.id, {});
			expect(data).toEqual([expect.objectContaining({ email: 'a@example.com', note: 'keep me' })]);
			expect(await listApplyChanges(project.id)).toEqual([]);
		},
	);
});

describe('Promote a project selection — branch effects', () => {
	it('promotes a first selection to a branch without a package, then adds to it', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		await setupProjectWithWorkflows('Billing', ['b1']);
		const promoteWorkflow = async (workflowId: string) =>
			await service.promoteProjectSelection(project.id, owner, {
				workflowIds: [workflowId],
				commitMessage: 'Promote selection',
			});

		await promoteWorkflow(workflows[0].id);

		const first = await inspectBranch(remote.bareDir);
		expect((await readBranchEntities(first.dir, 'workflow.json')).map((w) => w.id)).toEqual([
			workflows[0].id,
		]);
		expect(
			(await readBranchEntities(first.dir, PACKAGE_ENTITY_LAYOUT.projects.fileName)).map(
				(p) => p.id,
			),
		).toEqual([project.id]);
		await expect(readFile(path.join(first.dir, 'README.md'), 'utf-8')).resolves.toBe(
			'# n8n promotions test\n',
		);

		await promoteWorkflow(workflows[1].id);

		const second = await inspectBranch(remote.bareDir);
		expect((await readBranchEntities(second.dir, 'workflow.json')).map((w) => w.id).sort()).toEqual(
			workflows.map((w) => w.id).sort(),
		);
	});

	it('stops the promote preview of a project only on a damaged file of that project', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const platform = await setupProjectWithWorkflows('Platform', ['Sync']);
		const billing = await setupProjectWithWorkflows('Billing', ['Report']);
		await exportPackageToRemote(remote);
		// The two projects share the repository. Damage the workflow file of billing.
		const projectsDir = path.join(remote.workingDir, 'n8n', 'projects');
		const billingDir = (await readdir(projectsDir)).find((name) =>
			name.endsWith(`-${billing.project.id}`),
		);
		assert(billingDir);
		const workflowsDir = path.join(projectsDir, billingDir, 'workflows');
		const [reportDir] = await readdir(workflowsDir);
		await writeFile(path.join(workflowsDir, reportDir, 'workflow.json'), 'not json');
		await commitAndPushRemote(remote, 'Damage a workflow file of billing');

		const preview = await changeService().getPreview(owner, platform.project.id, 'promote');

		expect(preview.commitSha).toEqual(expect.any(String));
		// The details read the same slice as the preview, so they load too.
		const sync = `workflow:${platform.workflows[0].id}`;
		const details = await changeService().getDetails(owner, platform.project.id, 'promote', {
			commitSha: preview.commitSha,
			keys: [sync],
		});
		expect(details.missingKeys).toEqual([]);
		expect(details.details).toEqual([
			expect.objectContaining({ key: sync, before: expect.objectContaining({ name: 'Sync' }) }),
		]);
		await expect(changeService().getPreview(owner, billing.project.id, 'promote')).rejects.toThrow(
			`${billingDir}/workflows/${reportDir}/workflow.json`,
		);
	});

	it('shows a data table that the branch holds in another project as unchanged, as the push keeps it there', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const billing = await createTeamProject('Billing', owner);
		const platform = await createTeamProject('Platform', owner);
		const table = await Container.get(DataTableService).createDataTable(billing.id, {
			name: 'Invoices',
			columns: [{ name: 'email', type: 'string' }],
		});
		const sync = await createWorkflow(
			{ name: 'Sync', nodes: [dataTableNode(table)], connections: {} },
			platform,
		);
		await exportPackageToRemote(remote);
		const tableFiles = async () =>
			(await createFixtureGit(remote.bareDir).raw(['ls-tree', '-r', '--name-only', 'main']))
				.split('\n')
				.filter((filePath) => filePath.endsWith(PACKAGE_ENTITY_LAYOUT.dataTables.fileName));
		const [billingTableFile] = await tableFiles();
		expect(billingTableFile).toContain(`-${billing.id}/`);
		const tableKey = `dataTable:${table.id}`;
		const syncKey = `workflow:${sync.id}`;

		const unchanged = await changeService().getPreview(owner, platform.id, 'promote');

		expect(unchanged.resources).toEqual([]);

		await Container.get(WorkflowRepository).update(sync.id, { name: 'Sync v2' });
		const renamed = await changeService().getPreview(owner, platform.id, 'promote');

		expect(renamed.resources).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ key: syncKey, change: 'modified' }),
				expect.objectContaining({ key: tableKey, change: 'unchanged' }),
			]),
		);

		await service.promoteProjectSelection(platform.id, owner, {
			workflowIds: [sync.id],
			commitMessage: 'Rename Sync',
			confirmMissingDependencies: true,
		});

		expect(await tableFiles()).toEqual([billingTableFile]);
	});

	it('stops the promote of every project on a damaged file of the branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const platform = await setupProjectWithWorkflows('Platform', ['Sync']);
		const billing = await setupProjectWithWorkflows('Billing', ['Report']);
		await exportPackageToRemote(remote);
		const projectsDir = path.join(remote.workingDir, 'n8n', 'projects');
		const billingDir = (await readdir(projectsDir)).find((name) =>
			name.endsWith(`-${billing.project.id}`),
		);
		assert(billingDir);
		const workflowsDir = path.join(projectsDir, billingDir, 'workflows');
		const [reportDir] = await readdir(workflowsDir);
		await writeFile(path.join(workflowsDir, reportDir, 'workflow.json'), 'not json');
		await commitAndPushRemote(remote, 'Damage a workflow file of billing');
		const damagedFile = `${billingDir}/workflows/${reportDir}/workflow.json`;

		// The push checks every entity file of the branch, so it is stricter than the preview.
		await expect(service.promoteProjectSelection(billing.project.id, owner, {})).rejects.toThrow(
			damagedFile,
		);
		await expect(service.promoteProjectSelection(platform.project.id, owner, {})).rejects.toThrow(
			damagedFile,
		);
	});

	it('stops the promote of every project on a damaged workflow metadata file of the branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const platform = await setupProjectWithWorkflows('Platform', ['Sync']);
		const billing = await setupProjectWithWorkflows('Billing', ['Report']);
		await exportPackageToRemote(remote);
		const projectsDir = path.join(remote.workingDir, 'n8n', 'projects');
		const billingDir = (await readdir(projectsDir)).find((name) =>
			name.endsWith(`-${billing.project.id}`),
		);
		assert(billingDir);
		const workflowsDir = path.join(projectsDir, billingDir, 'workflows');
		const [reportDir] = await readdir(workflowsDir);
		await writeFile(path.join(workflowsDir, reportDir, 'workflow-metadata.json'), 'not json');
		await commitAndPushRemote(remote, 'Damage a workflow metadata file of billing');
		const damagedFile = `${billingDir}/workflows/${reportDir}/workflow-metadata.json`;

		// Apply reads the metadata file of every workflow, so the push checks other projects too.
		await expect(service.promoteProjectSelection(billing.project.id, owner, {})).rejects.toThrow(
			damagedFile,
		);
		await expect(service.promoteProjectSelection(platform.project.id, owner, {})).rejects.toThrow(
			damagedFile,
		);
	});

	it('promotes a credential on its own under its owner project and then lists no change', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{ name: 'CRM key', type: 'httpHeaderAuth', data: { name: 'X-Key', value: 'secret' } },
			{ project, role: 'credential:owner' },
		);

		const before = await changeService().getPreview(owner, project.id, 'promote');
		expect(before.resources).toContainEqual(
			expect.objectContaining({
				key: `credential:${credential.id}`,
				change: 'added',
				selectable: true,
				parentKey: `project:${project.id}`,
			}),
		);

		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const [onBranch] = await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName);
		expect(onBranch).toMatchObject({ id: credential.id, name: 'CRM key' });
		expect(onBranch.target).toMatch(new RegExp(`^projects/[^/]+-${project.id}/credentials/`));
		expect(
			await readFile(path.join(dir, 'n8n', onBranch.target, 'credential.json'), 'utf-8'),
		).not.toContain('secret');

		const after = await changeService().getPreview(owner, project.id, 'promote');
		expect(after.resources.find(({ type }) => type === 'credential')).toBeUndefined();
	});

	it('promotes a required credential and hides its values in the preview for a read-only user', async () => {
		licenseMocker.enable('feat:sharing');
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const project = await createTeamProject('Platform', owner);
		const credential = await saveCredential(
			{ name: 'Request header', type: 'httpHeaderAuth', data: { name: '={{ "X-Test" }}' } },
			{ project, role: 'credential:owner' },
		);
		const support = await createTeamProject('Support', owner);
		const sharedCredential = await saveCredential(
			{ name: 'Shared header', type: 'httpHeaderAuth', data: { name: '={{ "X-Shared" }}' } },
			{ project: support, role: 'credential:owner' },
		);
		await shareCredentialWithProjects(sharedCredential, [project]);
		const workflow = await createWorkflow(
			{
				name: 'Send request',
				nodes: [headerAuthNode(credential), headerAuthNode(sharedCredential)],
				connections: {},
			},
			project,
		);
		await exportPackageToRemote(remote);
		const remoteGit = createFixtureGit(remote.bareDir);
		const headBefore = (await remoteGit.revparse(['main'])).trim();

		const repository = Container.get(CredentialsRepository);
		const stored = await repository.findOneByOrFail({ id: credential.id });
		Object.assign(stored, { data: { name: '={{ "X-Changed" }}' } });
		await encryptCredentialData(stored);
		await repository.update({ id: credential.id }, { data: stored.data });
		await repository.update(sharedCredential.id, { description: 'Local change' });

		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(
			['promotions:promote', 'project:export', 'workflow:export', 'credential:read'],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		await linkUserToProject(member, support, 'project:viewer');

		const changes = changeService();
		const preview = await changes.getPreview(member, project.id, 'promote');
		const key = `credential:${credential.id}`;
		expect(preview.resources).toContainEqual(expect.objectContaining({ key, change: 'modified' }));
		const { details } = await changes.getDetails(member, project.id, 'promote', {
			commitSha: preview.commitSha,
			keys: [key],
		});
		const metadata = {
			id: credential.id,
			name: credential.name,
			type: credential.type,
			description: null,
		};
		expect(details).toEqual([expect.objectContaining({ key, before: metadata, after: metadata })]);

		const result = await service.promoteProjectSelection(project.id, member, {
			workflowIds: [workflow.id],
			expectedPreviewRevision: preview.revision,
		});
		expectPushed(result);
		expect((await remoteGit.revparse(['main'])).trim()).not.toBe(headBefore);
		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName);
		const ownEntry = onBranch.find(({ id }) => id === credential.id);
		const sharedEntry = onBranch.find(({ id }) => id === sharedCredential.id);
		assert(ownEntry && sharedEntry);
		const file = jsonParse<{ data?: Record<string, string> }>(
			await readFile(path.join(dir, 'n8n', ownEntry.target, 'credential.json'), 'utf-8'),
		);
		expect(file.data).toEqual({ name: '={{ "X-Changed" }}' });
		const sharedFile = jsonParse<{ description: string | null }>(
			await readFile(path.join(dir, 'n8n', sharedEntry.target, 'credential.json'), 'utf-8'),
		);
		expect(sharedFile.description).toBeNull();
	});

	it('promotes a project credential that no workflow uses with the whole instance', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{ name: 'CRM key', type: 'httpHeaderAuth', data: { name: '={{ $vars.HEADER }}' } },
			{ project, role: 'credential:owner' },
		);

		await service.promote(environments.promote.id, owner, { commitMessage: 'Promote all' });

		const { dir } = await inspectBranch(remote.bareDir);
		const [onBranch] = await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName);
		expect(onBranch).toMatchObject({ id: credential.id });
		const file = jsonParse<{ data?: Record<string, string> }>(
			await readFile(path.join(dir, 'n8n', onBranch.target, 'credential.json'), 'utf-8'),
		);
		expect(file.data).toEqual({ name: '={{ $vars.HEADER }}' });
		const preview = await changeService().getPreview(owner, project.id, 'promote');
		expect(preview.resources.find(({ type }) => type === 'credential')).toBeUndefined();
	});

	it('lists a changed expression of a promoted credential, but not a changed secret', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{ name: 'CRM key', type: 'httpHeaderAuth', data: { name: 'X-Key', value: 'secret' } },
			{ project, role: 'credential:owner' },
		);
		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});
		const setData = async (data: Record<string, string>) => {
			const repository = Container.get(CredentialsRepository);
			const row = await repository.findOneByOrFail({ id: credential.id });
			Object.assign(row, { data });
			await encryptCredentialData(row);
			await repository.update({ id: credential.id }, { data: row.data });
		};
		const row = async () =>
			(await changeService().getPreview(owner, project.id, 'promote')).resources.find(
				({ type }) => type === 'credential',
			);

		await setData({ name: 'X-Key', value: 'another secret' });
		expect(await row()).toBeUndefined();

		await setData({ name: 'X-Key', value: '={{ $vars.CRM_TOKEN }}' });
		expect(await row()).toMatchObject({ key: `credential:${credential.id}`, change: 'modified' });
	});

	it('writes the settings of a promoted credential and lists a changed setting', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{
				name: 'File server',
				type: 'ftp',
				data: { host: 'ftp.internal', username: 'deploy', password: 'secret', port: 2121 },
			},
			{ project, role: 'credential:owner' },
		);
		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const [onBranch] = await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName);
		const content = await readFile(
			path.join(dir, 'n8n', onBranch.target, 'credential.json'),
			'utf-8',
		);
		expect(jsonParse<Record<string, unknown>>(content)).toMatchObject({
			data: { port: 2121 },
			omittedFields: ['host', 'password', 'username'],
			dataIsComplete: false,
		});
		expect(content).not.toContain('secret');

		const repository = Container.get(CredentialsRepository);
		const row = await repository.findOneByOrFail({ id: credential.id });
		Object.assign(row, {
			data: { host: 'ftp.internal', username: 'deploy', password: 'secret', port: 21 },
		});
		await encryptCredentialData(row);
		await repository.update({ id: credential.id }, { data: row.data });

		const preview = await changeService().getPreview(owner, project.id, 'promote');
		expect(preview.resources).toContainEqual(
			expect.objectContaining({ key: `credential:${credential.id}`, change: 'modified' }),
		);
	});

	it('lists a promoted credential whose exported values become complete or incomplete', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{
				name: 'CRM key',
				type: 'httpHeaderAuth',
				data: { name: '={{ $vars.HEADER }}', value: '={{ $vars.CRM_TOKEN }}' },
			},
			{ project, role: 'credential:owner' },
		);
		// Every value is an expression, so the file holds all of them and says so.
		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});
		const row = async () =>
			(await changeService().getPreview(owner, project.id, 'promote')).resources.find(
				({ type }) => type === 'credential',
			);
		expect(await row()).toBeUndefined();

		// A literal secret replaces an expression. The file drops the value and now says it is partial.
		const repository = Container.get(CredentialsRepository);
		const stored = await repository.findOneByOrFail({ id: credential.id });
		Object.assign(stored, {
			data: { name: '={{ $vars.HEADER }}', value: 'secret' },
		});
		await encryptCredentialData(stored);
		await repository.update({ id: credential.id }, { data: stored.data });

		expect(await row()).toMatchObject({ key: `credential:${credential.id}`, change: 'modified' });
	});

	it('promotes a credential that holds no values', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Platform', []);
		const credential = await saveCredential(
			{ name: 'Empty key', type: 'httpHeaderAuth', data: {} },
			{ project, role: 'credential:owner' },
		);

		const before = await changeService().getPreview(owner, project.id, 'promote');
		expect(before.resources).toContainEqual(
			expect.objectContaining({
				key: `credential:${credential.id}`,
				change: 'added',
				selectable: true,
			}),
		);

		await service.promoteProjectSelection(project.id, owner, {
			credentialIds: [credential.id],
			commitMessage: 'Promote credential',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const [onBranch] = await readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.credentials.fileName);
		expect(onBranch).toMatchObject({ id: credential.id, name: 'Empty key' });
		const after = await changeService().getPreview(owner, project.id, 'promote');
		expect(after.resources.find(({ type }) => type === 'credential')).toBeUndefined();
	});

	it('refuses to promote a credential that another project owns', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project } = await setupProjectWithWorkflows('Sales', []);
		const platform = await createTeamProject('Platform', owner);
		const credential = await saveCredential(
			{ name: 'CRM key', type: 'httpHeaderAuth', data: { name: 'X-Key', value: 'secret' } },
			{ project: platform, role: 'credential:owner' },
		);

		await expect(
			service.promoteProjectSelection(project.id, owner, {
				credentialIds: [credential.id],
			}),
		).rejects.toThrow(BadRequestError);
	});

	it.each(['n8n'])(
		'restores committed %s that the local copy lost before it pushes a selection',
		async (lostPath) => {
			const remote = await createRemote();
			const environments = await createInstanceEnvironments(remote.bareDir);
			const { environmentId } = await service.clone(environments.promote.id, owner);
			const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
			const promoteWorkflow = async (workflowId: string) =>
				await service.promoteProjectSelection(project.id, owner, {
					workflowIds: [workflowId],
					commitMessage: 'Promote selection',
				});
			await promoteWorkflow(workflows[0].id);

			const { repositoryFolder } = workingDirectory.paths(environmentId);
			await rm(path.join(repositoryFolder, lostPath), { recursive: true, force: true });

			// The direct promote resets the checkout to the remote branch first.
			await promoteWorkflow(workflows[1].id);

			const { dir } = await inspectBranch(remote.bareDir);
			expect((await readBranchEntities(dir, 'workflow.json')).map((w) => w.id).sort()).toEqual(
				workflows.map((w) => w.id).sort(),
			);
		},
	);

	it('refuses a selection when the local copy lost the committed package and the remote branch is gone', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		const promoteWorkflow = async (workflowId: string) =>
			await service.promoteProjectSelection(project.id, owner, {
				workflowIds: [workflowId],
				commitMessage: 'Promote selection',
			});
		await promoteWorkflow(workflows[0].id);
		// Without a remote branch, the reset cannot restore the lost files.
		const remoteGit = createFixtureGit(remote.bareDir);
		await remoteGit.raw(['update-ref', '-d', 'refs/heads/main']);

		const { repositoryFolder } = workingDirectory.paths(environmentId);
		await rm(path.join(repositoryFolder, 'n8n'), { recursive: true, force: true });

		await expect(promoteWorkflow(workflows[1].id)).rejects.toThrow(
			'The local copy of the promote branch is incomplete',
		);
		expect((await remoteGit.raw(['branch', '--list', 'main'])).trim()).toBe('');
	});

	it('pushes a first selection to an empty repository after a failed attempt', async () => {
		const bareDir = path.join(testRoot, 'empty-remote.git');
		await createFixtureGit().raw(['init', '--bare', bareDir]);
		const environments = await createInstanceEnvironments(bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const { repositoryFolder } = workingDirectory.paths(environmentId);
		const checkoutGit = createFixtureGit(repositoryFolder);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1']);
		const request = {
			workflowIds: [workflows[0].id],
			commitMessage: 'Add w1',
		};

		// The remote refuses the push, so the promote commits and then rolls the commit back.
		const preReceiveHook = path.join(bareDir, 'hooks', 'pre-receive');
		const pushAttempted = path.join(testRoot, 'push-attempted');
		await writeFile(preReceiveHook, `#!/bin/sh\ntouch '${pushAttempted}'\nexit 1\n`, {
			mode: 0o755,
		});
		await expect(service.promoteProjectSelection(project.id, owner, request)).rejects.toThrow();
		await expect(stat(pushAttempted)).resolves.toBeDefined();

		// The checkout is back to a branch with no commits and no package.
		await expect(stat(path.join(repositoryFolder, 'n8n'))).rejects.toMatchObject({
			code: 'ENOENT',
		});
		expect(
			(await checkoutGit.raw(['for-each-ref', '--format=%(objectname)', 'refs/heads/main'])).trim(),
		).toBe('');
		expect((await checkoutGit.status()).isClean()).toBe(true);

		await rm(preReceiveHook);
		await service.promoteProjectSelection(project.id, owner, request);

		expect((await createFixtureGit(bareDir).raw(['rev-list', '--count', 'main'])).trim()).toBe('1');
		const { dir } = await inspectBranch(bareDir);
		expect((await readBranchEntities(dir, 'workflow.json')).map((w) => w.id)).toEqual([
			workflows[0].id,
		]);
	});

	it('pushes a first branched selection off a base without a package', async () => {
		// Only a provider with reviews pushes to a new branch.
		onTestFinished(giveGenericGitReviews());
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(
			remote.bareDir,
			{ apply: 'main', promote: 'main' },
			true,
		);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const baseCommit = (await remote.git.revparse(['main'])).trim();
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1']);

		const result = await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id],
			commitMessage: 'Add w1',
		});
		expectPushed(result);

		const remoteGit = createFixtureGit(remote.bareDir);
		expect((await remoteGit.revparse([`${result.git.branchName}^`])).trim()).toBe(baseCommit);
		expect((await remoteGit.revparse(['main'])).trim()).toBe(baseCommit);
		const { repositoryFolder } = workingDirectory.paths(environmentId);
		expect((await createFixtureGit(repositoryFolder).revparse(['HEAD'])).trim()).toBe(baseCommit);

		const { dir } = await inspectBranch(remote.bareDir, result.git.branchName);
		expect((await readBranchEntities(dir, 'workflow.json')).map((w) => w.id)).toEqual([
			workflows[0].id,
		]);
	});

	it('adds only the selected workflow, leaving existing workflows untouched', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2', 'w3']);
		await exportPackageToRemote(remote);

		await createAgent({
			id: 'uT9LdQx7rK2MvB4f',
			name: 'Local Agent',
			projectId: project.id,
			schema: null,
		});
		const w4 = await createWorkflow({ name: 'w4', nodes: [], connections: {} }, project);
		const result = await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [w4.id],
			commitMessage: 'Add w4',
		});
		expectPushed(result);

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = await readBranchEntities(dir, 'workflow.json');
		const workflowIds = onBranch.map((w) => w.id);

		expect(onBranch).toHaveLength(4);
		expect(workflowIds).toContain(w4.id);
		for (const w of workflows) {
			expect(workflowIds).toContain(w.id);
		}
		expect(result.counts.workflows).toBe(1);
		await expect(readBranchEntities(dir, PACKAGE_ENTITY_LAYOUT.agents.fileName)).resolves.toEqual(
			[],
		);
	});

	it('pushes a selection to the base branch while reviews are off, also through an API key, and to a new branch again when reviews are on', async () => {
		// The provider has reviews for both pushes, so only the instance setting changes the target.
		onTestFinished(giveGenericGitReviews());
		const remote = await createRemote();
		// The environment itself pushes to a new branch.
		const environments = await createInstanceEnvironments(
			remote.bareDir,
			{ apply: 'main', promote: 'main' },
			true,
		);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		const baseCommit = (await exportPackageToRemote(remote)).git.commitSha;

		const settings = Container.get(PromotionSettingsService);
		onTestFinished(async () => {
			await settings.update(owner, { reviewsEnabled: true });
		});
		await settings.update(owner, { reviewsEnabled: false });

		const w3 = await createWorkflow({ name: 'w3', nodes: [], connections: {} }, project);
		const agent = testServer.publicApiAgentFor(
			await createOwnerWithApiKey({ scopes: ['promotions:promote'] }),
		);
		const promote = async (workflowId: string) =>
			await agent
				.post(`/promotions/projects/${project.id}/promote`)
				.send({ workflowIds: [workflowId], commitMessage: 'Add a workflow' });

		const response = await promote(w3.id);
		expect(response.status, JSON.stringify(response.body)).toBe(200);
		const direct = response.body as PromotePackageResultDto;
		expectPushed(direct);

		const remoteGit = createFixtureGit(remote.bareDir);
		// The selection lands on the base branch, on top of the previous commit.
		expect(direct.git.branchName).toBe('main');
		expect((await remoteGit.revparse(['main'])).trim()).toBe(direct.git.commitSha);
		expect((await remoteGit.revparse(['main^'])).trim()).toBe(baseCommit);

		const { dir } = await inspectBranch(remote.bareDir);
		const workflowIds = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);
		expect(workflowIds).toContain(w3.id);
		for (const w of workflows) expect(workflowIds).toContain(w.id);
		expect(direct.counts.workflows).toBe(1);

		// Reviews on again: the environment pushes to a new branch, and the base branch stays.
		await settings.update(owner, { reviewsEnabled: true });
		const w4 = await createWorkflow({ name: 'w4', nodes: [], connections: {} }, project);
		const reviewed = (await promote(w4.id)).body as PromotePackageResultDto;
		expectPushed(reviewed);
		expect(reviewed.git.branchName).toMatch(
			/^n8n-promotion\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
		);
		expect((await remoteGit.revparse([reviewed.git.branchName])).trim()).toBe(
			reviewed.git.commitSha,
		);
		expect((await remoteGit.revparse(['main'])).trim()).toBe(direct.git.commitSha);
		expect(reviewed.counts.workflows).toBe(1);

		const { dir: reviewedDir } = await inspectBranch(remote.bareDir, reviewed.git.branchName);
		const reviewedIds = (await readBranchEntities(reviewedDir, 'workflow.json')).map((w) => w.id);
		expect(reviewedIds).toContain(w4.id);
		expect(reviewedIds).toContain(w3.id);
	});

	it('updates only the selected workflow, leaving others untouched', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2', 'w3']);
		await exportPackageToRemote(remote);
		const before = await inspectBranch(remote.bareDir);
		const w1Target = (await readBranchEntities(before.dir, 'workflow.json')).find(
			(w) => w.id === workflows[0].id,
		)!.target;
		const w1FileBefore = await readFile(
			path.join(before.dir, 'n8n', w1Target, 'workflow.json'),
			'utf-8',
		);

		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.update(workflows[0].id, {
			name: 'w1-changed-but-not-selected',
			nodes: [
				{
					id: 'n1',
					name: 'NoOp',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
		});
		await workflowRepository.update(workflows[1].id, { name: 'w2-updated' });

		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[1].id],
			commitMessage: 'Update w2',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = await readBranchEntities(dir, 'workflow.json');

		expect(onBranch).toHaveLength(3);
		expect(onBranch.find((w) => w.id === workflows[1].id)!.name).toBe('w2-updated');

		const w1Entry = onBranch.find((w) => w.id === workflows[0].id)!;
		expect(w1Entry).toEqual({ id: workflows[0].id, name: 'w1', target: w1Target });
		expect(await readFile(path.join(dir, 'n8n', w1Target, 'workflow.json'), 'utf-8')).toBe(
			w1FileBefore,
		);
	});

	it('deletes the selected workflow from the branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2', 'w3']);
		await exportPackageToRemote(remote);

		// w3 is gone from the instance, so the project no longer owns it and the
		// promote classifies the selected id as a deletion.
		await Container.get(WorkflowRepository).delete({ id: workflows[2].id });
		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[2].id],
			commitMessage: 'Delete w3',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const workflowIds = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);

		expect(workflowIds).toHaveLength(2);
		expect(workflowIds).not.toContain(workflows[2].id);
		expect(workflowIds).toContain(workflows[0].id);
		expect(workflowIds).toContain(workflows[1].id);
	});

	it('handles add and delete in the same promote atomically', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2', 'w3']);
		await exportPackageToRemote(remote);
		const headAfterFull = (
			await (await inspectBranch(remote.bareDir)).git.revparse(['HEAD'])
		).trim();

		const w4 = await createWorkflow({ name: 'w4', nodes: [], connections: {} }, project);
		// w3 is gone from the instance, so it promotes as a deletion next to the new w4.
		await Container.get(WorkflowRepository).delete({ id: workflows[2].id });
		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [w4.id, workflows[2].id],
			commitMessage: 'Add w4, delete w3',
		});

		const after = await inspectBranch(remote.bareDir);
		const workflowIds = (await readBranchEntities(after.dir, 'workflow.json')).map((w) => w.id);
		const commits = (await after.git.raw(['rev-list', '--count', `${headAfterFull}..HEAD`])).trim();

		expect(commits).toBe('1');
		expect(workflowIds).toHaveLength(3);
		expect(workflowIds).toContain(w4.id);
		expect(workflowIds).not.toContain(workflows[2].id);
	});

	it('preserves workflows from other projects during a selective promote', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project: p1, workflows: p1Workflows } = await setupProjectWithWorkflows('Orders', [
			'p1-w1',
		]);
		const { workflows: p2Workflows } = await setupProjectWithWorkflows('Billing', ['p2-w1']);
		await exportPackageToRemote(remote);

		const p1w2 = await createWorkflow({ name: 'p1-w2', nodes: [], connections: {} }, p1);
		await service.promoteProjectSelection(p1.id, owner, {
			workflowIds: [p1w2.id],
			commitMessage: 'Add p1-w2',
		});

		const workflowIds = (
			await readBranchEntities((await inspectBranch(remote.bareDir)).dir, 'workflow.json')
		).map((w) => w.id);

		expect(workflowIds).toContain(p1Workflows[0].id);
		expect(workflowIds).toContain(p1w2.id);
		expect(workflowIds).toContain(p2Workflows[0].id);
	});

	it('moves a renamed workflow to its new directory and removes the old one', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		await exportPackageToRemote(remote);
		const oldTarget = (
			await readBranchEntities((await inspectBranch(remote.bareDir)).dir, 'workflow.json')
		).find((w) => w.id === workflows[1].id)!.target;

		await Container.get(WorkflowRepository).update(workflows[1].id, { name: 'Renamed' });
		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[1].id],
			commitMessage: 'Rename w2',
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = await readBranchEntities(dir, 'workflow.json');
		const renamed = onBranch.find((w) => w.id === workflows[1].id)!;

		expect(renamed.name).toBe('Renamed');
		expect(renamed.target).not.toBe(oldTarget);
		expect(renamed.target).toMatch(new RegExp(`/workflows/renamed-${workflows[1].id}$`));
		await expect(
			stat(path.join(dir, 'n8n', renamed.target, 'workflow.json')),
		).resolves.toBeDefined();
		await expect(stat(path.join(dir, 'n8n', oldTarget))).rejects.toThrow();
		expect(onBranch).toHaveLength(2);
	});

	it('promotes only a renamed folder, and the workflows inside move along unchanged', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await service.clone(environments.apply.id, owner);

		const project = await createTeamProject('Orders', owner);
		const folder = await createFolder(project, { name: 'Sales' });
		const changed = await createWorkflow(
			{ name: 'Changed', nodes: [], connections: {}, parentFolder: folder },
			project,
		);
		const unselected = await createWorkflow(
			{ name: 'Unselected', nodes: [], connections: {}, parentFolder: folder },
			project,
		);
		await exportPackageToRemote(remote);
		const folderBefore = (
			await readBranchEntities((await inspectBranch(remote.bareDir)).dir, 'folder.json')
		).find((f) => f.id === folder.id)!;

		const folderRepository = Container.get(FolderRepository);
		await folderRepository.update(folder.id, { name: 'Revenue' });
		// A local change that this promote must not carry.
		await Container.get(WorkflowRepository).update(changed.id, { name: 'Changed locally' });
		await service.promoteProjectSelection(project.id, owner, {
			folderIds: [folder.id],
		});

		const { dir, git } = await inspectBranch(remote.bareDir);
		const folders = await readBranchEntities(dir, 'folder.json');
		const workflows = await readBranchEntities(dir, 'workflow.json');
		const folderEntry = folders.find((f) => f.id === folder.id)!;
		const changedEntry = workflows.find((w) => w.id === changed.id)!;
		const unselectedEntry = workflows.find((w) => w.id === unselected.id)!;

		const renamedTarget = folderBefore.target.replace(/[^/]+$/, `revenue-${folder.id}`);
		expect((await git.log({ maxCount: 1 })).latest?.message).toBe('Promote 1 folder from "Orders"');
		expect(folderEntry).toMatchObject({ name: 'Revenue', target: renamedTarget });
		expect(changedEntry).toMatchObject({
			name: 'Changed',
			target: `${renamedTarget}/workflows/changed-${changed.id}`,
		});
		expect(unselectedEntry.target).toBe(`${renamedTarget}/workflows/unselected-${unselected.id}`);
		expect(unselectedEntry).toMatchObject({ name: 'Unselected' });
		await expect(stat(path.join(dir, 'n8n', folderBefore.target))).rejects.toThrow();

		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.delete(unselected.id);
		await service.apply(environments.apply.id, owner);

		expect(
			await workflowRepository.findOne({
				where: { id: unselected.id },
				relations: ['parentFolder'],
			}),
		).toMatchObject({ name: 'Unselected', parentFolder: { id: folder.id } });
	});
});

describe('Promote a project selection', () => {
	it('promotes a selected live workflow and returns the pushed branch and commit', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		await exportPackageToRemote(remote);

		const w3 = await createWorkflow({ name: 'w3', nodes: [], connections: {} }, project);
		const result = await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [w3.id],
		});
		expectPushed(result);

		const remoteHead = (await createFixtureGit(remote.bareDir).revparse(['main'])).trim();
		expect(result.git).toEqual({ commitSha: remoteHead, branchName: 'main' });
		expect(result.counts.workflows).toBe(1);

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);
		expect(onBranch).toContain(w3.id);
	});

	it('keeps an archived selected workflow on the branch, archived', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		await exportPackageToRemote(remote);

		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.update(workflows[0].id, { isArchived: true });

		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id],
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);
		// The archived workflow stays on the branch, carried as archived, the same
		// way a full promote treats it, so the two promotes do not fight.
		expect(onBranch).toContain(workflows[0].id);
		expect(await readBranchWorkflowArchived(dir, workflows[0].id)).toBe(true);
		expect(onBranch).toContain(workflows[1].id);
	});

	it('promotes a workflow archived since the last promote as an archived write', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		await exportPackageToRemote(remote);

		// A workflow created and archived after the baseline is not on the branch.
		const workflowRepository = Container.get(WorkflowRepository);
		const w3 = await createWorkflow({ name: 'w3', nodes: [], connections: {} }, project);
		await workflowRepository.update(w3.id, { isArchived: true });

		// Selecting it next to a valid workflow must not fail the whole request; it
		// is written to the branch as archived rather than treated as a deletion.
		await service.promoteProjectSelection(project.id, owner, {
			workflowIds: [workflows[0].id, w3.id],
		});

		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);
		expect(onBranch).toContain(w3.id);
		expect(await readBranchWorkflowArchived(dir, w3.id)).toBe(true);
		expect(onBranch).toContain(workflows[0].id);
	});

	it('refuses to drop a workflow that moved to another project, and pushes nothing', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project: orders, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', []);
		await exportPackageToRemote(remote);
		const headBefore = (await createFixtureGit(remote.bareDir).revparse(['main'])).trim();

		// Move w1 to Billing. The branch still holds it under Orders from the full promote.
		// Dropping it from Orders would make the destination delete it, so the promote refuses.
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: workflows[0].id, role: 'workflow:owner' },
			{ projectId: billing.id },
		);

		await expect(
			service.promoteProjectSelection(orders.id, owner, {
				workflowIds: [workflows[0].id],
			}),
		).rejects.toMatchObject({
			httpStatusCode: 400,
			message: expect.stringContaining(`${workflows[0].id} (now in project "Billing" here)`),
		});

		expect((await createFixtureGit(remote.bareDir).revparse(['main'])).trim()).toBe(headBefore);
		const { dir } = await inspectBranch(remote.bareDir);
		const onBranch = (await readBranchEntities(dir, 'workflow.json')).map((w) => w.id);
		expect(onBranch).toContain(workflows[0].id);
	});

	it('rejects a selection with a workflow that belongs to another project on the branch and pushes nothing', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const { project: orders } = await setupProjectWithWorkflows('Orders', ['w1']);
		const { workflows: billingWorkflows } = await setupProjectWithWorkflows('Billing', ['b1']);
		await exportPackageToRemote(remote);
		const headBefore = (await createFixtureGit(remote.bareDir).revparse(['main'])).trim();

		// b1 belongs to Billing, so Orders classifies it as a deletion. The branch
		// holds it under Billing, so assertDeletionsOnBranch refuses it before any write.
		await expect(
			service.promoteProjectSelection(orders.id, owner, {
				workflowIds: [billingWorkflows[0].id],
			}),
		).rejects.toThrow('do not belong to the selected project');

		expect((await createFixtureGit(remote.bareDir).revparse(['main'])).trim()).toBe(headBefore);
	});
});

describe('Promote from a clean checkout', () => {
	/** Pauses the next export after it starts, then runs or fails it. */
	const pauseNextExport = (outcome: 'run' | 'fail') => {
		const started = createDeferredPromise();
		const paused = createDeferredPromise();
		const exportPackage = packagesService.exportPackageToDirectory.bind(packagesService);
		const spy = vi
			.spyOn(packagesService, 'exportPackageToDirectory')
			.mockImplementationOnce(async (...args) => {
				started.resolve();
				await paused.promise;
				if (outcome === 'fail') throw new Error('The export failed');
				return await exportPackage(...args);
			});
		return { started: started.promise, resume: () => paused.resolve(), spy };
	};

	const promoteSelection = async (projectId: string, workflowId: string, commitMessage: string) => {
		const result = await service.promoteProjectSelection(projectId, owner, {
			workflowIds: [workflowId],
			commitMessage,
		});
		expectPushed(result);
		return result;
	};

	const committedPaths = async (bareDir: string, commitSha: string) =>
		(await createFixtureGit(bareDir).raw(['show', '--name-only', '--format=', commitSha]))
			.split('\n')
			.filter(Boolean);

	it('keeps the selection backup of a running selective promote and restores the package from it', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2', 'w3']);
		await promoteSelection(project.id, workflows[0].id, 'Add w1');

		const { repositoryFolder } = workingDirectory.paths(environmentId);
		const packageFolder = path.join(repositoryFolder, 'n8n');
		const backupFolder = `${packageFolder}.pre-selection`;
		const remoteGit = createFixtureGit(remote.bareDir);
		const headBefore = (await remoteGit.revparse(['main'])).trim();
		const packageBefore = await snapshotWorkingTree(packageFolder);
		const pause = pauseNextExport('fail');

		try {
			const first = promoteSelection(project.id, workflows[1].id, 'Add w2');
			await pause.started;
			// The first promote made its backup before its export started.
			expect(await snapshotWorkingTree(backupFolder)).toEqual(packageBefore);

			const second = promoteSelection(project.id, workflows[2].id, 'Add w3');
			await expect(second).rejects.toThrow(LockedError);
			await expect(second).rejects.toMatchObject({ httpStatusCode: 423 });
			expect(await snapshotWorkingTree(packageFolder)).toEqual(packageBefore);
			expect(await snapshotWorkingTree(backupFolder)).toEqual(packageBefore);
			expect(pause.spy).toHaveBeenCalledOnce();

			pause.resume();
			await expect(first).rejects.toThrow('The export failed');
		} finally {
			pause.resume();
			pause.spy.mockRestore();
		}

		expect(await snapshotWorkingTree(packageFolder)).toEqual(packageBefore);
		await expect(stat(backupFolder)).rejects.toMatchObject({ code: 'ENOENT' });
		expect((await remoteGit.revparse(['main'])).trim()).toBe(headBefore);

		const result = await promoteSelection(project.id, workflows[1].id, 'Add w2');

		expect((await remoteGit.revparse(['main^'])).trim()).toBe(headBefore);
		expect((await remoteGit.revparse(['main'])).trim()).toBe(result.git.commitSha);
		const { dir } = await inspectBranch(remote.bareDir);
		expect((await readBranchEntities(dir, 'workflow.json')).map((w) => w.id).sort()).toEqual(
			[workflows[0].id, workflows[1].id].sort(),
		);
	});

	it('restores the base branch after a refused branched promote, so a later direct promote starts from it', async () => {
		// Only a provider with reviews pushes to a new branch.
		onTestFinished(giveGenericGitReviews());
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(
			remote.bareDir,
			{ apply: 'main', promote: 'main' },
			true,
		);
		await service.clone(environments.promote.id, owner);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		const remoteGit = createFixtureGit(remote.bareDir);
		const baseCommit = (await remoteGit.revparse(['main'])).trim();

		// The remote refuses each promotion branch and records the commit it refused.
		const refusedCommitFile = path.join(testRoot, 'refused-commit');
		await writeFile(
			path.join(remote.bareDir, 'hooks', 'pre-receive'),
			[
				'#!/bin/sh',
				'while read old new ref; do',
				'  case "$ref" in',
				`    refs/heads/n8n-promotion/*) echo "$new" > '${refusedCommitFile}'; exit 1 ;;`,
				'  esac',
				'done',
				'',
			].join('\n'),
			{ mode: 0o755 },
		);

		await expect(
			service.promote(environments.promote.id, owner, {
				commitMessage: 'Interrupted promotion',
			}),
		).rejects.toThrow();
		const refusedCommit = (await readFile(refusedCommitFile, 'utf-8')).trim();
		expect(refusedCommit).toMatch(/^[0-9a-f]{40}$/);
		expect((await remoteGit.raw(['for-each-ref', 'refs/heads/n8n-promotion/'])).trim()).toBe('');

		await environmentRows().update(environments.promote.id, {
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
		});
		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Direct promotion',
		});
		expectPushed(result);

		expect(result.git.branchName).toBe('main');
		expect((await remoteGit.raw(['rev-list', 'main'])).trim().split('\n')).toEqual([
			result.git.commitSha,
			baseCommit,
		]);
		expect((await remoteGit.raw(['rev-list', 'main'])).split('\n')).not.toContain(refusedCommit);
		expect((await remoteGit.raw(['log', '--format=%s', 'main'])).split('\n')).not.toContain(
			'Interrupted promotion',
		);
	});

	it('keeps the unpushed commit of an interrupted direct promote off the remote branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		const remoteGit = createFixtureGit(remote.bareDir);
		const baseCommit = (await remoteGit.revparse(['main'])).trim();
		const { repositoryFolder } = workingDirectory.paths(environmentId);
		const checkoutGit = createFixtureGit(repositoryFolder);
		await checkoutGit.addConfig('user.name', 'Earlier attempt');
		await checkoutGit.addConfig('user.email', 'earlier@example.com');

		// A direct promote that stops after its commit, before the push and the rollback, leaves
		// this commit on the local base branch. A direct promote keeps the checkout trusted.
		const leftover = path.join(repositoryFolder, 'n8n', 'projects', 'old', 'workflow.json');
		await mkdir(path.dirname(leftover), { recursive: true });
		await writeFile(leftover, '{"id":"committed-leftover"}');
		await checkoutGit.add(['--all', '--', 'n8n']);
		await checkoutGit.commit('Unpushed promotion');
		expect((await checkoutGit.revparse(['main'])).trim()).not.toBe(baseCommit);
		await expect(workingDirectory.readDescriptor(environmentId)).resolves.not.toBeNull();

		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Direct promotion',
		});
		expectPushed(result);

		expect(result.git.branchName).toBe('main');
		expect((await remoteGit.raw(['rev-list', 'main'])).trim().split('\n')).toEqual([
			result.git.commitSha,
			baseCommit,
		]);
		expect(await committedPaths(remote.bareDir, result.git.commitSha)).not.toContain(
			'n8n/projects/old/workflow.json',
		);
	});

	it.each([false, true])(
		'commits no untracked file that an earlier selective promote left in the package (branch on promotion: %s)',
		async (createBranchOnPromotion) => {
			if (createBranchOnPromotion) onTestFinished(giveGenericGitReviews());
			const remote = await createRemote();
			const environments = await createInstanceEnvironments(
				remote.bareDir,
				{ apply: 'main', promote: 'main' },
				createBranchOnPromotion,
			);
			const { environmentId } = await service.clone(environments.promote.id, owner);
			const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1', 'w2']);
			await promoteSelection(project.id, workflows[0].id, 'Add w1');

			// A promote that stops after its folder swap and before its commit leaves new files untracked.
			const { repositoryFolder } = workingDirectory.paths(environmentId);
			const leftover = path.join(repositoryFolder, 'n8n', 'projects', 'leftover', 'workflow.json');
			await mkdir(path.dirname(leftover), { recursive: true });
			await writeFile(leftover, '{"id":"leftover"}');

			const result = await promoteSelection(project.id, workflows[1].id, 'Add w2');
			expect(result.git.branchName).toMatch(
				createBranchOnPromotion ? /^n8n-promotion\// : /^main$/,
			);

			const paths = await committedPaths(remote.bareDir, result.git.commitSha);
			expect(paths.some((filePath) => filePath.endsWith('workflow.json'))).toBe(true);
			expect(paths).not.toContain('n8n/projects/leftover/workflow.json');
			await expect(stat(leftover)).rejects.toMatchObject({ code: 'ENOENT' });
		},
	);

	it('keeps the unpushed commit of a failed first promote off the branch that a later promote creates', async () => {
		const bareDir = path.join(testRoot, 'empty-remote.git');
		await createFixtureGit().raw(['init', '--bare', bareDir]);
		const environments = await createInstanceEnvironments(bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		const checkoutGit = createFixtureGit(workingDirectory.paths(environmentId).repositoryFolder);

		// The remote refuses the first push, after the promote made its local commit.
		const preReceiveHook = path.join(bareDir, 'hooks', 'pre-receive');
		await writeFile(preReceiveHook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		await expect(
			service.promote(environments.promote.id, owner, {
				commitMessage: 'Failed promotion',
			}),
		).rejects.toThrow();
		const unpushedCommit = (
			await checkoutGit.raw(['for-each-ref', '--format=%(objectname)', 'refs/heads/main'])
		).trim();
		expect(unpushedCommit).toMatch(/^[0-9a-f]{40}$/);

		await rm(preReceiveHook);
		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'First promotion',
		});
		expectPushed(result);

		const remoteGit = createFixtureGit(bareDir);
		expect((await remoteGit.raw(['rev-list', 'main'])).trim().split('\n')).toEqual([
			result.git.commitSha,
		]);
		expect((await remoteGit.raw(['log', '--format=%s', 'main'])).trim()).toBe('First promotion');
	});

	it('commits nothing that an earlier selective promote left in the checkout before the branch exists', async () => {
		const bareDir = path.join(testRoot, 'empty-remote.git');
		await createFixtureGit().raw(['init', '--bare', bareDir]);
		const environments = await createInstanceEnvironments(bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const { repositoryFolder } = workingDirectory.paths(environmentId);
		const checkoutGit = createFixtureGit(repositoryFolder);
		await checkoutGit.addConfig('user.name', 'Earlier attempt');
		await checkoutGit.addConfig('user.email', 'earlier@example.com');
		const { project, workflows } = await setupProjectWithWorkflows('Orders', ['w1']);

		// A promote that stops before its push leaves a local commit and untracked package files.
		const committedLeftover = path.join(
			repositoryFolder,
			'n8n',
			'projects',
			'old',
			'workflow.json',
		);
		await mkdir(path.dirname(committedLeftover), { recursive: true });
		await writeFile(committedLeftover, '{"id":"committed-leftover"}');
		await checkoutGit.add(['--all', '--', 'n8n']);
		await checkoutGit.commit('Unpushed promotion');
		const untrackedLeftover = path.join(
			repositoryFolder,
			'n8n',
			'projects',
			'new',
			'workflow.json',
		);
		await mkdir(path.dirname(untrackedLeftover), { recursive: true });
		await writeFile(untrackedLeftover, '{"id":"untracked-leftover"}');

		const result = await promoteSelection(project.id, workflows[0].id, 'Add w1');

		const remoteGit = createFixtureGit(bareDir);
		expect((await remoteGit.raw(['rev-list', 'main'])).trim().split('\n')).toEqual([
			result.git.commitSha,
		]);
		const paths = await committedPaths(bareDir, result.git.commitSha);
		expect(paths).not.toContain('n8n/projects/old/workflow.json');
		expect(paths).not.toContain('n8n/projects/new/workflow.json');
		const { dir } = await inspectBranch(bareDir);
		expect((await readBranchEntities(dir, 'workflow.json')).map((w) => w.id)).toEqual([
			workflows[0].id,
		]);
	});

	it('promotes when an earlier Git process left the index lock file', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		const { environmentId } = await service.clone(environments.promote.id, owner);
		const project = await createTeamProject('Orders', owner);
		await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, project);
		const indexLock = path.join(
			workingDirectory.paths(environmentId).repositoryFolder,
			'.git',
			'index.lock',
		);
		await writeFile(indexLock, '');
		// Only a lock file older than the stale age is removed, because a running Git command can hold a new one.
		const modified = new Date(Date.now() - STALE_GIT_LOCK_AGE_MS - 60_000);
		await utimes(indexLock, modified, modified);

		const result = await service.promote(environments.promote.id, owner, {
			commitMessage: 'Promote after a crash',
		});
		expectPushed(result);

		expect((await createFixtureGit(remote.bareDir).revparse(['main'])).trim()).toBe(
			result.git.commitSha,
		);
		await expect(stat(indexLock)).rejects.toMatchObject({ code: 'ENOENT' });
	});
});

describe('Promotion base branch listing', () => {
	let project: Project;
	const listBaseBranchFiles = async (projectId: string) =>
		(await service.readBranchPackage(projectId, 'promote')).files;

	beforeEach(async () => {
		project = await createTeamProject('Orders', owner);
	});

	it('lists the exported project and its top-level dependencies', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const projectB = await createTeamProject('Marketing', owner);
		const parentFolder = await createFolder(project, { name: 'Operations' });
		const childFolder = await createFolder(project, { name: 'Orders', parentFolder });
		const dataTableService = Container.get(DataTableService);
		const projectTable = await dataTableService.createDataTable(project.id, {
			name: 'Orders',
			columns: [{ name: 'email', type: 'string' }],
		});
		const sharedTable = await dataTableService.createDataTable(
			(await getPersonalProject(owner)).id,
			{
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			},
		);
		const credential = await saveCredential(
			{
				name: 'Header credential',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: 'secret' },
			},
			{ user: owner, role: 'credential:owner' },
		);
		const variable = await createVariable('API_URL', 'https://api.example.com');
		const workflow = await createWorkflow(
			{
				name: 'Process order',
				parentFolder: childFolder,
				nodes: [
					{
						id: 'n1',
						name: 'HTTP',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 1,
						position: [0, 0],
						parameters: { url: '={{ $vars.API_URL }}' },
						credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
					},
					...[projectTable, sharedTable].map((table, index) => ({
						id: `table${index}`,
						name: table.name,
						type: 'n8n-nodes-base.dataTable',
						typeVersion: 1,
						position: [index * 200, 200] as [number, number],
						parameters: { dataTableId: { __rl: true, mode: 'id', value: table.id } },
					})),
				],
				connections: {},
			},
			project,
		);
		const tag = await createTag({ name: 'prod' }, workflow);
		await createWorkflow({ name: 'Campaign', nodes: [], connections: {} }, projectB);

		await service.promote(environments.promote.id, owner, {
			commitMessage: 'Export projects',
			// The credential of the personal project is a missing dependency.
			confirmMissingDependencies: true,
		});
		// The promote commits no manifest. The expected files are the branch files outside the
		// project folders, and the files in the folder of this project.
		const branchPaths = (
			await createFixtureGit(remote.bareDir).raw([
				'ls-tree',
				'-r',
				'--name-only',
				'main',
				'--',
				'n8n/',
			])
		)
			.split('\n')
			.filter(Boolean);
		expect(branchPaths).not.toContain('n8n/manifest.json');
		const projectsRoot = `n8n/${PACKAGE_ENTITY_LAYOUT.projects.directory}/`;
		const projectFile = branchPaths.find(
			(filePath) =>
				filePath.startsWith(projectsRoot) &&
				path.posix.basename(filePath) === PACKAGE_ENTITY_LAYOUT.projects.fileName &&
				path.posix.basename(path.posix.dirname(filePath)).endsWith(project.id),
		);
		assert(projectFile);
		const projectFolder = path.posix.dirname(projectFile);
		const entityFileNames = new Set<string>(
			Object.values(PACKAGE_ENTITY_LAYOUT).map(({ fileName }) => fileName),
		);
		const expectedPaths = branchPaths.filter(
			(filePath) =>
				entityFileNames.has(path.posix.basename(filePath)) &&
				(!filePath.startsWith(projectsRoot) || filePath.startsWith(`${projectFolder}/`)),
		);

		const files = await listBaseBranchFiles(project.id);

		expect(files.map(({ entityId, type }) => ({ entityId, type }))).toEqual(
			expect.arrayContaining([
				{ entityId: project.id, type: 'project' },
				{ entityId: parentFolder.id, type: 'folder' },
				{ entityId: childFolder.id, type: 'folder' },
				{ entityId: workflow.id, type: 'workflow' },
				{ entityId: variable.id, type: 'variable' },
				{ entityId: tag.id, type: 'tag' },
				{ entityId: projectTable.id, type: 'dataTable' },
				{ entityId: sharedTable.id, type: 'dataTable' },
			]),
		);
		// A Promote writes no file for a credential that no promoted project owns.
		expect(files.map(({ entityId }) => entityId)).not.toContain(credential.id);
		expect(files.map(({ path }) => path).sort()).toEqual(expectedPaths.sort());

		for (const file of files) {
			expect(file.blobSha).toBe(await remoteBlobSha(remote, file.path));
		}
	});

	it("uses the project's promote environment instead of the instance one", async () => {
		const remote = await createRemote();
		const projectPath = `n8n/projects/orders-${project.id}/project.json`;
		await writeRemoteFile(remote, projectPath, '{"name":"Main"}');
		await commitAndPushRemote(remote, 'Export main project');
		await remote.git.checkoutLocalBranch('production');
		await writeRemoteFile(remote, projectPath, '{"name":"Production"}');
		await remote.git.add(['--all']);
		await remote.git.commit('Export production project');
		await remote.git.push('origin', 'production');
		const instance = await createInstanceEnvironments(remote.bareDir, {
			apply: 'production',
			promote: 'main',
		});
		await service.clone(instance.promote.id, owner);
		expect(await listBaseBranchFiles(project.id)).toEqual([
			{
				entityId: project.id,
				slug: 'orders',
				projectId: project.id,
				fileName: 'project.json',
				path: projectPath,
				blobSha: await remoteBlobSha(remote, projectPath),
				type: 'project',
			},
		]);

		const projectPromote = await environmentRepository.insertEnvironment(
			{
				name: 'Project production',
				scope: 'projects',
				providerId: instance.promote.providerId,
				remote: { schemaVersion: 1, remoteUrl: remote.bareDir },
				direction: 'promote',
				settings: {
					schemaVersion: 1,
					baseBranchName: 'production',
					createBranchOnPromotion: false,
				},
			},
			{},
		);
		vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
		await linkRepository.linkProject(project.id, projectPromote.id, 'promote');
		await service.clone(projectPromote.id, owner);

		expect(await listBaseBranchFiles(project.id)).toEqual([
			{
				entityId: project.id,
				slug: 'orders',
				projectId: project.id,
				fileName: 'project.json',
				path: projectPath,
				blobSha: (await remote.git.revparse([`production:${projectPath}`])).trim(),
				type: 'project',
			},
		]);
	});

	it('reads remote updates without changing a dirty, detached checkout', async () => {
		const remote = await createRemote();
		const projectPath = `n8n/projects/ünïcode örders-${project.id}/project.json`;
		const variablePath = 'n8n/variables/my "quoted" var-Va45zz67/variable.json';
		await writeRemoteFile(remote, projectPath, '{"name":"Ünïcode örders"}');
		await writeRemoteFile(remote, variablePath, '{"name":"my var"}');
		await commitAndPushRemote(remote, 'Initial export');

		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const checkout = workingDirectory.paths(environments.promote.id).repositoryFolder;
		const checkoutGit = createFixtureGit(checkout);
		await checkoutGit.addConfig('core.autocrlf', 'true');
		await checkoutGit.raw(['checkout', '--detach']);
		await writeFile(path.join(checkout, projectPath), 'Local changes\r\n');
		await writeFile(path.join(checkout, 'untracked.txt'), 'Untracked file\n');
		const headBefore = (await checkoutGit.revparse(['HEAD'])).trim();
		const treeBefore = await snapshotWorkingTree(checkout);

		const firstListing = await listBaseBranchFiles(project.id);
		expect(firstListing).toHaveLength(2);
		expect(firstListing).toContainEqual({
			entityId: 'Va45zz67',
			slug: 'my "quoted" var',
			projectId: null,
			fileName: 'variable.json',
			path: variablePath,
			blobSha: await remoteBlobSha(remote, variablePath),
			type: 'variable',
		});

		const workflowPath = `n8n/projects/ünïcode örders-${project.id}/workflows/my-hyphen-ated-slug-Wf99zz88/workflow.json`;
		await writeRemoteFile(remote, workflowPath, '{"name":"My hyphen-ated workflow"}');
		await commitAndPushRemote(remote, 'Add workflow');

		const secondListing = await listBaseBranchFiles(project.id);

		expect(secondListing).toContainEqual({
			entityId: 'Wf99zz88',
			slug: 'my-hyphen-ated-slug',
			projectId: project.id,
			fileName: 'workflow.json',
			path: workflowPath,
			blobSha: await remoteBlobSha(remote, workflowPath),
			type: 'workflow',
		});
		expect((await checkoutGit.revparse(['HEAD'])).trim()).toBe(headBefore);
		expect(await snapshotWorkingTree(checkout)).toEqual(treeBefore);
	});

	it('returns an empty listing when the remote branch has no commits yet', async () => {
		const bareDir = path.join(testRoot, 'empty-remote.git');
		await createFixtureGit().raw(['init', '--bare', bareDir]);
		const environments = await createInstanceEnvironments(bareDir);
		await service.clone(environments.promote.id, owner);

		const branch = await service.readBranchPackage(project.id, 'promote');

		expect(branch).toMatchObject({ commitSha: null, files: [] });
	});

	it('reads the package of the apply branch at one commit', async () => {
		const remote = await createRemote();
		const projectPath = `n8n/projects/orders-${project.id}/project.json`;
		await writeRemoteFile(remote, projectPath, '{"name":"Orders"}');
		await writeRemoteFile(remote, 'n8n/manifest.json', '{"packageFormatVersion":"1"}');
		await commitAndPushRemote(remote, 'Export');
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.apply.id, owner);

		const branch = await service.readBranchPackage(project.id, 'apply');

		expect(branch.commitSha).toBe(
			(await createFixtureGit(remote.bareDir).revparse(['main'])).trim(),
		);
		expect(branch.files).toEqual([
			expect.objectContaining({ entityId: project.id, path: projectPath }),
		]);
		const nameOf = async (read: typeof branch) =>
			(await read.readIndex()).projects.find(({ id }) => id === project.id)?.name;
		await expect(nameOf(branch)).resolves.toBe('Orders');

		// A later push is read at its own commit, and the earlier commit stays readable.
		await writeRemoteFile(remote, projectPath, '{"name":"Renamed"}');
		await commitAndPushRemote(remote, 'Rename');
		const later = await service.readBranchPackage(project.id, 'apply');
		expect(later.commitSha).not.toBe(branch.commitSha);
		await expect(nameOf(later)).resolves.toBe('Renamed');
		await expect(nameOf(branch)).resolves.toBe('Orders');
	});

	it('preserves files with matching IDs or variable slugs across collections and scopes', async () => {
		const remote = await createRemote();
		const projectRoot = `n8n/projects/orders-${project.id}`;
		const entities = [
			{
				entityId: '42',
				slug: 'legacy',
				projectId: project.id,
				fileName: 'folder.json',
				type: 'folder',
				path: `${projectRoot}/folders/legacy-42/folder.json`,
			},
			{
				entityId: '42',
				slug: 'order',
				projectId: project.id,
				fileName: 'workflow.json',
				type: 'workflow',
				path: `${projectRoot}/folders/legacy-42/workflows/order-42/workflow.json`,
			},
			{
				entityId: '42',
				slug: 'api',
				projectId: project.id,
				fileName: 'credential.json',
				type: 'credential',
				path: `${projectRoot}/credentials/api-42/credential.json`,
			},
			{
				entityId: '1',
				slug: 'apiurl',
				projectId: project.id,
				fileName: 'variable.json',
				type: 'variable',
				path: `${projectRoot}/variables/apiurl-1/variable.json`,
			},
			{
				entityId: '2',
				slug: 'apiurl',
				projectId: null,
				fileName: 'variable.json',
				type: 'variable',
				path: 'n8n/variables/apiurl-2/variable.json',
			},
		];
		for (const entity of entities) {
			await writeRemoteFile(remote, entity.path, '{}');
		}
		await writeRemoteFile(remote, 'n8n/manifest.json', 'Not used for this listing');
		await writeRemoteFile(remote, 'n8n/workflows/standalone-Wf01/workflow.json', '{}');
		await writeRemoteFile(remote, 'n8n/folders/standalone-Fo01/folder.json', '{}');
		await writeRemoteFile(remote, `${projectRoot}/workflows/order-42/README.md`, 'Notes');
		await commitAndPushRemote(remote, 'Export scoped entities');
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);

		const files = await listBaseBranchFiles(project.id);

		expect(files.map(({ blobSha, ...entity }) => entity)).toEqual(expect.arrayContaining(entities));
		expect(files).toHaveLength(entities.length);
	});

	it('reports an unavailable remote before its first commit', async () => {
		const bareDir = path.join(testRoot, 'empty-remote.git');
		await createFixtureGit().raw(['init', '--bare', bareDir]);
		const environments = await createInstanceEnvironments(bareDir);
		await service.clone(environments.promote.id, owner);
		await rename(bareDir, `${bareDir}.offline`);

		await expect(listBaseBranchFiles(project.id)).rejects.toThrow(BadRequestError);
	});

	it('clones again after a base-branch change and reports a deleted branch', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		await remote.git.checkoutLocalBranch('production');
		const projectPath = `n8n/projects/orders-${project.id}/project.json`;
		await writeRemoteFile(remote, projectPath, '{}');
		await remote.git.add(['--all']);
		await remote.git.commit('Export production project');
		await remote.git.push('origin', 'production');
		await environmentRows().update(environments.promote.id, {
			settings: { schemaVersion: 1, baseBranchName: 'production', createBranchOnPromotion: false },
		});

		// No Connect: the listing replaces the checkout of the old branch by itself.
		const files = await listBaseBranchFiles(project.id);

		expect(files).toEqual([
			{
				entityId: project.id,
				slug: 'orders',
				projectId: project.id,
				fileName: 'project.json',
				path: projectPath,
				blobSha: (await remote.git.revparse([`production:${projectPath}`])).trim(),
				type: 'project',
			},
		]);

		await remote.git.raw(['push', 'origin', '--delete', 'production']);
		await createFixtureGit(remote.bareDir).raw(['update-ref', '-d', 'refs/heads/main']);
		await expect(listBaseBranchFiles(project.id)).rejects.toThrow(BadRequestError);
	});
});

describe('Promote with projects that have their own Promote environment', () => {
	/** The projects and workflows on the branch. The promote commits no manifest, so read the entity files. */
	const readBranchPackage = async (bareDir: string) => {
		const { dir } = await inspectBranch(bareDir);
		await expect(readFile(path.join(dir, 'n8n', 'manifest.json'))).rejects.toThrow();
		const hasPackage = await exists(path.join(dir, 'n8n'));
		const read = async (
			fileName: (typeof PACKAGE_ENTITY_LAYOUT)['projects' | 'workflows']['fileName'],
		) => (hasPackage ? await readBranchEntities(dir, fileName) : []);
		return {
			projects: await read(PACKAGE_ENTITY_LAYOUT.projects.fileName),
			workflows: await read(PACKAGE_ENTITY_LAYOUT.workflows.fileName),
		};
	};
	const head = async (bareDir: string) =>
		(await createFixtureGit(bareDir).revparse(['main'])).trim();

	async function promoteWithOrdersDetached() {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const {
			project: orders,
			workflows: [order],
		} = await setupProjectWithWorkflows('Orders', ['Process order']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', ['Send invoice']);
		await service.promote(environments.promote.id, owner, { commitMessage: 'Baseline' });
		const ordersTarget = (await readBranchPackage(remote.bareDir)).projects.find(
			({ id }) => id === orders.id,
		)?.target;
		assert(ordersTarget);

		vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
		const ownEnvironment = await createProjectEnvironment({
			providerId: environments.promote.providerId,
			remoteUrl: remote.bareDir,
			direction: 'promote',
		});
		await linkRepository.linkProject(orders.id, ownEnvironment.id, 'promote');

		await service.promote(environments.promote.id, owner, {});

		return { remote, environments, ownEnvironment, orders, order, billing, ordersTarget };
	}

	it('leaves out a project with its own Promote environment and removes it from the branch', async () => {
		const { remote, billing, ordersTarget } = await promoteWithOrdersDetached();

		const remoteGit = createFixtureGit(remote.bareDir);
		expect((await remoteGit.raw(['log', '-1', '--format=%B', 'main'])).trim()).toBe(
			'Promote instance: 1 project, 1 workflow',
		);
		const paths = (await remoteGit.raw(['ls-tree', '-r', '--name-only', 'main'])).split('\n');
		expect(paths.filter((filePath) => filePath.startsWith(`n8n/${ordersTarget}/`))).toEqual([]);
		expect((await readBranchPackage(remote.bareDir)).projects.map(({ id }) => id)).toEqual([
			billing.id,
		]);
	}, 60_000);

	it('writes a project back to the branch after its own Promote environment is removed', async () => {
		const { remote, environments, ownEnvironment, orders, order } =
			await promoteWithOrdersDetached();
		const headBeforeReattach = await head(remote.bareDir);

		await Container.get(PromotionEnvironmentsService).removeProject({
			user: owner,
			environmentId: ownEnvironment.id,
			projectId: orders.id,
		});
		expect(await head(remote.bareDir)).toBe(headBeforeReattach);
		await service.promote(environments.promote.id, owner, {});

		const branchPackage = await readBranchPackage(remote.bareDir);
		expect(branchPackage.projects.map(({ id }) => id)).toContain(orders.id);
		expect(branchPackage.workflows.map(({ id }) => id)).toContain(order.id);
	}, 60_000);

	it('removes every project from the branch when each team project has its own Promote environment', async () => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project: orders } = await setupProjectWithWorkflows('Orders', ['Process order']);
		const { project: billing } = await setupProjectWithWorkflows('Billing', ['Send invoice']);
		await service.promote(environments.promote.id, owner, { commitMessage: 'Baseline' });
		vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
		const ownEnvironment = await createProjectEnvironment({
			providerId: environments.promote.providerId,
			remoteUrl: remote.bareDir,
			direction: 'promote',
		});
		for (const { id } of [orders, billing]) {
			await linkRepository.linkProject(id, ownEnvironment.id, 'promote');
		}

		await service.promote(environments.promote.id, owner, {});

		expect((await readBranchPackage(remote.bareDir)).projects).toEqual([]);
		const paths = (
			await createFixtureGit(remote.bareDir).raw(['ls-tree', '-r', '--name-only', 'main'])
		).split('\n');
		expect(
			paths.filter((filePath) =>
				filePath.startsWith(`n8n/${PACKAGE_ENTITY_LAYOUT.projects.directory}/`),
			),
		).toEqual([]);
	}, 60_000);

	it.each([
		{ case: 'project environments are off', enabled: false, direction: 'promote' as const },
		{ case: 'it has only its own Apply environment', enabled: true, direction: 'apply' as const },
	])('exports a project with its own environment when $case', async ({ enabled, direction }) => {
		const remote = await createRemote();
		const environments = await createInstanceEnvironments(remote.bareDir);
		await service.clone(environments.promote.id, owner);
		const { project: orders } = await setupProjectWithWorkflows('Orders', ['Process order']);
		vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: enabled });
		const ownEnvironment = await createProjectEnvironment({
			providerId: environments.promote.providerId,
			remoteUrl: remote.bareDir,
			direction,
		});
		await linkRepository.linkProject(orders.id, ownEnvironment.id, direction);

		await service.promote(environments.promote.id, owner, {});

		expect((await readBranchPackage(remote.bareDir)).projects.map(({ id }) => id)).toEqual([
			orders.id,
		]);
	});
});
