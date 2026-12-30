import {
	AgentJsonConfigSchema,
	type PromotionDirection,
	type PromotionResource,
} from '@n8n/api-types';
import {
	createTeamProject,
	createWorkflow,
	createWorkflowWithHistory,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	CredentialsRepository,
	FolderRepository,
	type Project,
	ProjectRepository,
	SettingsRepository,
	SharedWorkflowRepository,
	TagRepository,
	type User,
	VariablesRepository,
	WorkflowRepository,
	WorkflowTagMappingRepository,
} from '@n8n/db';
import { GLOBAL_MEMBER_SCOPES, GLOBAL_OWNER_SCOPES } from '@n8n/permissions';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CredentialTypes } from '@/credential-types';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { mockDataTableSizeValidator } from '@n8n/backend-module-data-table/testing';
import { DataTableService } from '@n8n/backend-module-data-table';
import {
	buildWorkflowReferencingCredential,
	buildWorkflowReferencingDataTables,
	buildWorkflowReferencingVariables,
	executeWorkflowNode,
} from '@/modules/n8n-packages/__tests__/utils/test-builders';
import { gitBlobSha } from '@/modules/n8n-packages';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import { TagService } from '@/services/tag.service';
import { createAgent } from '@test-integration/db/agents';
import { saveCredential } from '@test-integration/db/credentials';
import { createTag } from '@test-integration/db/tags';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import {
	createMember,
	createOwner,
	createOwnerWithApiKey,
	createUser,
} from '@test-integration/db/users';
import { createFolder } from '@test-integration/db/folders';
import { createVariable } from '@test-integration/db/variables';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionsService } from '../promotions.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { createFixtureGit } from './utils/git-remote-fixture';
import {
	giveGenericGitReviews,
	insertTokenProvider,
	writeInstancePromotionPackage,
} from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'promotion-preview-'));
const emptyRemoteSeed = path.join(instanceFolder, 'empty-remote.git');
Container.set(
	PromotionWorkingDirectoryService,
	new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder: instanceFolder })),
);
mockInstance(ActiveWorkflowManager);
// The Apply preview plans the import, which checks node and credential types.
mockInstance(CredentialTypes).recognizes.mockReturnValue(true);
beforeAll(async () => {
	await testModules.loadModules(['agents']);
	await initNodeTypes();
});
const server = setupTestServer({
	reuseServer: true,
	endpointGroups: ['publicApi'],
	modules: ['promotions', 'n8n-packages', 'data-table'],
	enabledFeatures: [
		'feat:promotions',
		'feat:projectRole:admin',
		'feat:folders',
		'feat:customRoles',
	],
});

let remoteRoot: string;
let remoteFolder: string;
let sourceFixture: ReturnType<typeof createSourceFixture> | undefined;

beforeAll(async () => {
	await createFixtureGit().raw(['init', '--bare', '--initial-branch=main', emptyRemoteSeed]);
});

beforeEach(async () => {
	await Container.get(PromotionEnvironmentProjectRepository).delete({});
	await Container.get(AgentRepository).delete({});
	await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await testDb.truncate([
		'WorkflowTagMapping',
		'TagEntity',
		'WorkflowEntity',
		'SharedWorkflow',
		'Folder',
		'ProjectRelation',
		'Project',
		'Variables',
		'DataTable',
		'DataTableColumn',
	]);
	await Container.get(VariablesService).updateCache();
	mockDataTableSizeValidator();
	remoteRoot = await mkdtemp(path.join(tmpdir(), 'promotion-preview-remote-'));
	remoteFolder = path.join(remoteRoot, 'remote.git');
	await cp(emptyRemoteSeed, remoteFolder, { recursive: true });
	sourceFixture = undefined;
});

afterEach(async () => {
	await rm(remoteRoot, { recursive: true, force: true });
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

/** Both directions point at `main` of the same remote, so one instance can play source and destination. */
async function createInstanceEnvironments(directions: PromotionDirection[] = ['promote']) {
	const provider = await insertTokenProvider({ name: 'Preview' });
	const environments = {} as Record<PromotionDirection, PromotionEnvironment>;
	for (const direction of directions) {
		environments[direction] = await addEnvironment(provider.id, direction);
	}
	return environments;
}

async function addEnvironment(providerId: string, direction: PromotionDirection) {
	const environment = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
		{
			name: 'Preview',
			scope: 'instance',
			providerId,
			remote: { schemaVersion: 1, remoteUrl: remoteFolder },
			...(direction === 'promote'
				? {
						direction,
						settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
					}
				: { direction, settings: { schemaVersion: 1, branchName: 'main' } }),
		},
		{},
	);
	await Container.get(PromotionsService).clone(environment.id, { id: 'clone-actor' } as User);
	return environment;
}

async function remoteHead(): Promise<string> {
	return (await createFixtureGit(remoteFolder).revparse(['main'])).trim();
}

const fixtureGitConfig = ['user.name=n8n test', 'user.email=n8n-test@example.com'];

async function createSourceFixture() {
	const dir = path.join(remoteRoot, 'source');
	await createFixtureGit().clone(remoteFolder, dir);
	return { dir, git: createFixtureGit(dir, { config: fixtureGitConfig }) };
}

/** Builds branch data for preview checks. Roundtrip tests still run Promote. */
async function exportPreviewBaseline(environment: PromotionEnvironment, owner: User) {
	const checkout =
		environment.direction === 'promote'
			? Container.get(PromotionWorkingDirectoryService).paths(environment.id).repositoryFolder
			: undefined;
	const source = checkout
		? { dir: checkout, git: createFixtureGit(checkout, { config: fixtureGitConfig }) }
		: await (sourceFixture ??= createSourceFixture());
	await writeInstancePromotionPackage(owner, path.join(source.dir, 'n8n'));
	await source.git.add('--all');
	await source.git.commit('Preview fixture');
	await source.git.push('origin', 'HEAD:refs/heads/main');
}

/** The source a preview reports for an environment created by `createInstanceEnvironments`. */
function sourceOf(environment: PromotionEnvironment) {
	return { environmentId: environment.id, branchName: 'main' };
}

/** The resources that the operation changes. Unchanged resources only give context. */
function changedResources({ resources }: { resources: PromotionResource[] }) {
	return resources.filter(({ change }) => change !== 'unchanged');
}

/** A member with `role` in the project. */
async function createProjectMember(project: Project, role: 'project:admin' | 'project:editor') {
	const member = await createMember();
	await linkUserToProject(member, project, role);
	return member;
}

function changedWorkflows(preview: { resources: PromotionResource[] }) {
	return changedResources(preview).filter(({ type }) => type === 'workflow');
}

it.each(['whole', 'selection'] as const)(
	'%s workflow Promotions preserve Agent folders and definitions',
	async (mode) => {
		const owner = await createOwner();
		const project = await createTeamProject('Support', owner);
		const workflowFolder = await createFolder(project, { name: 'Workflows' });
		const agentFolder = await createFolder(project, { name: 'Agents', resourceType: 'agent' });
		const nested = await createFolder(project, {
			name: 'Research',
			resourceType: 'agent',
			parentFolder: agentFolder,
		});
		const empty = await createFolder(project, { name: 'Empty', resourceType: 'agent' });
		const workflow = await createWorkflow(
			{ name: 'Support workflow', nodes: [], parentFolder: workflowFolder },
			project,
		);
		const agents = Container.get(AgentRepository);
		await createAgent({
			id: 'active-agent',
			name: 'Active Agent',
			projectId: project.id,
			parentFolderId: nested.id,
		});
		await createAgent({
			id: 'archived-agent',
			name: 'Archived Agent',
			projectId: project.id,
			parentFolderId: agentFolder.id,
			isArchived: true,
		});
		const environments = await createInstanceEnvironments(['promote', 'apply']);
		const service = Container.get(PromotionsService);
		const options = { commitMessage: 'Workflow changes' };

		if (mode === 'whole') {
			await service.promote(environments.promote.id, owner, options);
		} else {
			await service.promoteProjectSelection(project.id, owner, {
				...options,
				workflowIds: [workflow.id],
				folderIds: [workflowFolder.id],
			});
		}

		// The promote commits no manifest.json; the branch holds the entity files only.
		const git = createFixtureGit(remoteFolder);
		await expect(git.raw(['show', 'main:n8n/manifest.json'])).rejects.toThrow();
		const committed = await git.raw(['ls-tree', '-r', '--name-only', 'main', '--', 'n8n/']);
		// It promoted the workflow folder only, and no agents or agent folders.
		const folderIds = await Promise.all(
			committed
				.split('\n')
				.filter((filePath) => filePath.endsWith('/folder.json'))
				.map(async (filePath) => {
					const folder = JSON.parse(await git.raw(['show', `main:${filePath}`])) as { id: string };
					return folder.id;
				}),
		);
		expect(folderIds).toEqual([workflowFolder.id]);
		expect(committed).not.toMatch(/\bagent\.json\b/);
		const folders = Container.get(FolderRepository);
		await folders.update(nested.id, { name: 'Local research' });
		await agents.update('active-agent', { name: 'Local Agent' });
		const agentBefore = await agents.findById('active-agent');
		const archivedBefore = await agents.findById('archived-agent');
		const foldersBefore = await Promise.all(
			[agentFolder, nested, empty].map(async ({ id }) => await folders.findOneByOrFail({ id })),
		);
		const client = server.publicApiAgentWithCookie(owner);
		const preview = await client
			.get(`/promotions/projects/${project.id}/changes/promote`)
			.expect(200);

		expect(changedResources(preview.body)).toEqual([]);
		await Container.get(WorkflowRepository).update(workflow.id, { name: 'Local workflow' });
		const result =
			mode === 'whole'
				? await service.apply(environments.apply.id, owner)
				: await service.applyProjectSelection(project.id, owner, {
						workflowIds: [workflow.id],
						folderIds: [workflowFolder.id],
					});

		expect(result.status).toBe('applied');
		expect(
			await Container.get(WorkflowRepository).findOneByOrFail({ id: workflow.id }),
		).toMatchObject({
			name: 'Support workflow',
		});
		expect(await agents.findById('active-agent')).toEqual(agentBefore);
		expect(await agents.findById('archived-agent')).toEqual(archivedBefore);

		for (const folder of foldersBefore) {
			expect(await folders.findOneByOrFail({ id: folder.id })).toEqual(folder);
		}
	},
	60_000,
);

it("previews against the project's environment, not the instance one", async () => {
	const owner = await createOwner();
	const linked = await createTeamProject('Linked', owner);
	const other = await createTeamProject('Other', owner);
	const instance = await createInstanceEnvironments();
	const projectPromote = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
		{
			name: 'Project',
			scope: 'projects',
			providerId: instance.promote.providerId,
			remote: { schemaVersion: 1, remoteUrl: remoteFolder },
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'production', createBranchOnPromotion: false },
		},
		{},
	);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
	onTestFinished(async () => {
		vi.unstubAllEnvs();
		await Container.get(SettingsRepository).delete({ key: 'promotions.projectEnvironments' });
	});
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	await Container.get(PromotionEnvironmentProjectRepository).linkProject(
		linked.id,
		projectPromote.id,
		'promote',
	);
	await Container.get(PromotionsService).clone(projectPromote.id, owner);
	const agent = server.publicApiAgentWithCookie(owner);

	const linkedPreview = await agent
		.get(`/promotions/projects/${linked.id}/changes/promote`)
		.expect(200);
	expect(linkedPreview.body.source).toEqual({
		environmentId: projectPromote.id,
		branchName: 'production',
	});
	expect(linkedPreview.body.environment).toEqual({
		name: 'Project',
		providerType: 'git',
		createBranchOnPromotion: false,
	});
	const otherPreview = await agent
		.get(`/promotions/projects/${other.id}/changes/promote`)
		.expect(200);
	expect(otherPreview.body.source).toEqual(sourceOf(instance.promote));
}, 30_000);

it('lists new, changed, moved, archived, restored and deleted workflows through the endpoint', async () => {
	const owner = await createOwner();
	const project = await createTeamProject('Preview', owner);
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
	const otherProject = await createTeamProject('Other', owner);
	const publishable = await createWorkflowWithHistory(
		{ name: 'Publication', nodes: [], connections: {} },
		project,
	);
	const modified = await createWorkflow({ name: 'Modified', nodes: [], connections: {} }, project);
	const archived = await createWorkflow({ name: 'Archived', nodes: [], connections: {} }, project);
	const removed = await createWorkflow({ name: 'Removed', nodes: [], connections: {} }, project);
	const environments = await createInstanceEnvironments();
	const service = Container.get(PromotionsService);
	const endpoint = `/promotions/projects/${project.id}/changes/promote`;
	const agent = server.publicApiAgentWithCookie(owner);
	const initial = await agent.get(endpoint).expect(200);
	// The branch has no commit yet, so there is no commit to pin.
	expect(initial.body.commitSha).toBeNull();
	expect(changedWorkflows(initial.body)).toHaveLength(4);
	expect(changedWorkflows(initial.body)).toContainEqual(
		expect.objectContaining({ id: modified.id, change: 'added' }),
	);
	await service.promote(environments.promote.id, owner, {
		commitMessage: 'Baseline',
	});

	const workflows = Container.get(WorkflowRepository);
	// Publication is state in the metadata file, not content, so it never lists.
	await workflows.update(publishable.id, { activeVersionId: publishable.versionId });
	const synced = (await agent.get(endpoint).expect(200)).body;
	expect(synced).toMatchObject({
		commitSha: await remoteHead(),
		source: sourceOf(environments.promote),
	});
	expect(changedResources(synced)).toEqual([]);
	await workflows.update(modified.id, { name: 'Renamed', settings: { executionOrder: 'v1' } });
	await workflows.update(archived.id, { isArchived: true });
	await workflows.delete(removed.id);
	const created = await createWorkflow({ name: 'New', nodes: [], connections: {} }, project);
	await createWorkflow({ name: 'Not in preview', nodes: [], connections: {} }, otherProject);

	const response = await agent.get(endpoint).expect(200);
	expect(changedWorkflows(response.body)).toHaveLength(4);
	expect(changedWorkflows(response.body)).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				id: modified.id,
				name: 'Renamed',
				previousName: 'Modified',
				change: 'modified',
			}),
			expect.objectContaining({ id: archived.id, change: 'archived' }),
			expect.objectContaining({ id: removed.id, change: 'deleted' }),
			expect.objectContaining({ id: created.id, name: 'New', change: 'added' }),
		]),
	);

	await service.promote(environments.promote.id, owner, {
		commitMessage: 'Changes',
	});
	await workflows.update(archived.id, { isArchived: false });
	expect(changedResources((await agent.get(endpoint).expect(200)).body)).toEqual([
		expect.objectContaining({ id: archived.id, change: 'modified' }),
	]);
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: modified.id, role: 'workflow:owner' },
		{ projectId: otherProject.id },
	);
	const movedOutPreview = (await agent.get(endpoint).expect(200)).body;
	// Promote refuses a workflow that moved to another project, so the preview names that project.
	expect(movedOutPreview.resources).toContainEqual(
		expect.objectContaining({
			key: `workflow:${modified.id}`,
			change: 'deleted',
			movedToProject: { id: otherProject.id, name: otherProject.name },
		}),
	);
	// The other side of the same move: the branch still holds the workflow in the first project.
	const movedInPreview = (
		await agent.get(`/promotions/projects/${otherProject.id}/changes/promote`).expect(200)
	).body;
	expect(movedInPreview.resources).toContainEqual(
		expect.objectContaining({
			key: `workflow:${modified.id}`,
			change: 'added',
			movedFromProject: { id: project.id, name: project.name },
		}),
	);
	// A personal project's name holds its owner's email, so the preview leaves it out.
	const personal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(owner.id);
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: modified.id, role: 'workflow:owner' },
		{ projectId: personal.id },
	);
	expect((await agent.get(endpoint).expect(200)).body.resources).toContainEqual(
		expect.objectContaining({
			key: `workflow:${modified.id}`,
			movedToProject: { id: personal.id },
		}),
	);
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: modified.id, role: 'workflow:owner' },
		{ projectId: otherProject.id },
	);
}, 30_000);

it('lists a workflow whose only change is its description', async () => {
	const owner = await createOwner();
	const project = await createTeamProject('Preview', owner);
	const workflow = await createWorkflow(
		{ name: 'Documented', nodes: [], connections: {} },
		project,
	);
	const environments = await createInstanceEnvironments();
	const endpoint = `/promotions/projects/${project.id}/changes/promote`;
	const agent = server.publicApiAgentWithCookie(owner);
	await Container.get(PromotionsService).promote(environments.promote.id, owner, {
		commitMessage: 'Baseline',
	});
	expect(changedResources((await agent.get(endpoint).expect(200)).body)).toEqual([]);

	await Container.get(WorkflowRepository).update(workflow.id, {
		description: 'Deprecated, use v2',
	});

	const response = await agent.get(endpoint).expect(200);
	expect(changedWorkflows(response.body)).toEqual([
		expect.objectContaining({ id: workflow.id, change: 'modified' }),
	]);
});

it('marks a workflow that moved into a project that has no files on the branch yet', async () => {
	const owner = await createOwner();
	const billing = await createTeamProject('Billing', owner);
	const workflow = await createWorkflow({ name: 'Invoices', nodes: [], connections: {} }, billing);
	const environments = await createInstanceEnvironments();
	await exportPreviewBaseline(environments.promote, owner);
	// Created after the promote, so the branch holds nothing for it.
	const later = await createTeamProject('Later', owner);
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: workflow.id, role: 'workflow:owner' },
		{ projectId: later.id },
	);
	const branch = await Container.get(PromotionsService).readBranchPackage(later.id, 'promote');
	expect(branch.files).toEqual([]);

	const preview = (
		await server
			.publicApiAgentWithCookie(owner)
			.get(`/promotions/projects/${later.id}/changes/promote`)
			.expect(200)
	).body;

	expect(preview.resources).toContainEqual(
		expect.objectContaining({
			key: `workflow:${workflow.id}`,
			change: 'added',
			movedFromProject: { id: billing.id, name: billing.name },
		}),
	);
}, 30_000);

it('lists the project variable that a workflow reads, not the global variable that it shadows', async () => {
	// The key of a pipeline that may only promote.
	const owner = await createOwnerWithApiKey({ scopes: ['promotions:promote'] });
	const project = await createTeamProject('Dependencies', owner);
	const global = await createVariable('API_URL', 'global');
	const variables = Container.get(VariablesRepository);
	const scoped = await variables.save({
		id: 'VariableZ',
		key: 'API_URL',
		value: 'project',
		project,
	});
	await Container.get(VariablesService).updateCache();
	await buildWorkflowReferencingVariables({
		name: 'Variable',
		project,
		variableNames: ['API_URL'],
	});
	const environments = await createInstanceEnvironments(['promote', 'apply']);
	await exportPreviewBaseline(environments.promote, owner);
	const agent = server.publicApiAgentFor(owner);
	const endpoint = `/promotions/projects/${project.id}/changes/promote`;
	const changed = async () => changedResources((await agent.get(endpoint).expect(200)).body);

	await variables.update(global.id, { value: 'changed global' });
	await Container.get(VariablesService).updateCache();
	expect(await changed()).toEqual([]);

	await variables.update(scoped.id, { value: 'changed project' });
	await Container.get(VariablesService).updateCache();
	const variableKey = `variable:project:${project.id}:API_URL`;
	expect(await changed()).toEqual([
		expect.objectContaining({ key: variableKey, change: 'modified' }),
	]);

	// The owner's role can list variables, so the details show the values. The key scopes do not matter.
	const { commitSha } = (await agent.get(endpoint).expect(200)).body;
	const { body } = await agent
		.post(`${endpoint}/details`)
		.send({ commitSha, keys: [variableKey] })
		.expect(200);
	expect(body.details).toEqual([
		expect.objectContaining({
			key: variableKey,
			before: { name: 'API_URL', type: expect.any(String), value: 'project' },
			after: { name: 'API_URL', type: expect.any(String), value: 'changed project' },
		}),
	]);

	const applyOwner = await createOwnerWithApiKey({ scopes: ['promotions:apply'] });
	const applyAgent = server.publicApiAgentFor(applyOwner);
	const applyEndpoint = `/promotions/environments/${environments.apply.id}/changes`;
	const { body: applyPreview } = await applyAgent.get(applyEndpoint).expect(200);
	expect(applyPreview.source).toEqual(sourceOf(environments.apply));
	const { body: applyDetails } = await applyAgent
		.post(`${applyEndpoint}/details`)
		.send({ commitSha: applyPreview.commitSha, keys: [variableKey] })
		.expect(200);
	expect(applyDetails.details).toEqual([
		expect.objectContaining({
			key: variableKey,
			before: { name: 'API_URL', type: expect.any(String), value: 'changed project' },
			after: { name: 'API_URL', type: expect.any(String), value: 'project' },
		}),
	]);
}, 30_000);

it('lists what applying the branch changes on this instance, named and archived as the branch says', async () => {
	const owner = await createOwner();
	const project = await createTeamProject('Destination', owner);
	const otherProject = await createTeamProject('Other', owner);
	const variable = await createVariable('SHARED_URL', 'https://before.example.com');
	await Container.get(VariablesService).updateCache();
	const renamed = await createWorkflow(
		{ name: 'Branch name', nodes: [], connections: {} },
		project,
	);
	const archived = await createWorkflow(
		{ name: 'Archived on branch', nodes: [], connections: {} },
		project,
	);
	const incoming = await createWorkflow({ name: 'Incoming', nodes: [], connections: {} }, project);
	const dependent = await buildWorkflowReferencingVariables({
		name: 'Dependent',
		project,
		variableNames: ['SHARED_URL'],
	});
	const elsewhere = await buildWorkflowReferencingVariables({
		name: 'Elsewhere',
		project: otherProject,
		variableNames: ['SHARED_URL'],
	});
	const workflows = Container.get(WorkflowRepository);
	await workflows.update(archived.id, { isArchived: true });
	const environments = await createInstanceEnvironments(['promote', 'apply']);
	const service = Container.get(PromotionsService);
	await service.promote(environments.promote.id, owner, {
		commitMessage: 'Baseline',
	});
	const baseline = await remoteHead();
	const agent = server.publicApiAgentWithCookie(owner);
	const endpoint = `/promotions/projects/${project.id}/changes/promote`;
	const applyEndpoint = `/promotions/projects/${project.id}/changes/apply`;

	const synced = (await agent.get(applyEndpoint).expect(200)).body;
	expect(synced).toMatchObject({ commitSha: baseline, source: sourceOf(environments.apply) });
	expect(changedResources(synced)).toEqual([]);

	// A binding creates the variable with a new ID and this instance's own value. Apply keeps it.
	const variables = Container.get(VariablesRepository);
	await variables.delete(variable.id);
	const bound = await createVariable('SHARED_URL', 'https://destination.example.com');
	await Container.get(VariablesService).updateCache();
	expect(changedResources((await agent.get(applyEndpoint).expect(200)).body)).toEqual([]);
	// A project variable that the workflow reads instead leaves the global one out of the export.
	// Apply still finds the global one here, so nothing changes.
	await variables.save({ id: 'ProjectUrl', key: 'SHARED_URL', value: 'project', project });
	await Container.get(VariablesService).updateCache();
	expect(changedResources((await agent.get(applyEndpoint).expect(200)).body)).toEqual([]);
	await variables.delete('ProjectUrl');

	await workflows.update(renamed.id, { name: 'Local name', settings: { executionOrder: 'v1' } });
	await workflows.update(archived.id, { isArchived: false });
	await workflows.delete(incoming.id);
	const outgoing = await createWorkflow({ name: 'Outgoing', nodes: [], connections: {} }, project);
	await variables.delete(bound.id);
	await Container.get(VariablesService).updateCache();

	const response = (await agent.get(applyEndpoint).expect(200)).body;
	expect(response.commitSha).toBe(baseline);
	expect(changedWorkflows(response)).toHaveLength(4);
	expect(changedWorkflows(response)).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				id: renamed.id,
				name: 'Branch name',
				previousName: 'Local name',
				change: 'modified',
			}),
			expect.objectContaining({ id: archived.id, name: 'Archived on branch', change: 'archived' }),
			expect.objectContaining({ id: incoming.id, name: 'Incoming', change: 'added' }),
			expect.objectContaining({ id: outgoing.id, name: 'Outgoing', change: 'deleted' }),
		]),
	);
	// Apply creates the variable that this instance lacks, and the workflow that uses it carries it.
	const variableKey = 'variable:global:SHARED_URL';
	expect(changedResources(response)).toContainEqual(
		expect.objectContaining({ key: variableKey, change: 'added' }),
	);
	expect(response.dependencies).toContainEqual({
		workflowKey: `workflow:${dependent.id}`,
		resourceKey: variableKey,
		included: true,
	});
	// The branch manifest covers every project, but only this project's workflows may show.
	expect(response.resources.map(({ key }: { key: string }) => key)).not.toContain(
		`workflow:${elsewhere.id}`,
	);
	// The Promote side keeps reading the instance as the desired state.
	expect(changedWorkflows((await agent.get(endpoint).expect(200)).body)).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ id: renamed.id, name: 'Local name', change: 'modified' }),
			expect.objectContaining({ id: incoming.id, change: 'deleted' }),
			expect.objectContaining({ id: outgoing.id, name: 'Outgoing', change: 'added' }),
		]),
	);

	await service.promote(environments.promote.id, owner, {
		commitMessage: 'Sync',
	});
	const after = (await agent.get(applyEndpoint).expect(200)).body;
	expect(after).toMatchObject({
		commitSha: await remoteHead(),
		source: sourceOf(environments.apply),
	});
	expect(changedResources(after)).toEqual([]);
	expect(after.commitSha).not.toBe(baseline);
}, 30_000);

it('answers for a destination that has only an apply environment', async () => {
	const owner = await createOwner();
	const project = await createTeamProject('Destination', owner);
	const workflow = await createWorkflow(
		{ name: 'Local only', nodes: [], connections: {} },
		project,
	);
	const environments = await createInstanceEnvironments(['apply']);
	const agent = server.publicApiAgentWithCookie(owner);
	const endpoint = `/promotions/projects/${project.id}/changes/promote`;
	const applyEndpoint = `/promotions/projects/${project.id}/changes/apply`;

	// The branch has no commit yet, so there is no package to read. Promote has no environment here.
	const exportSpy = vi.spyOn(Container.get(N8nPackagesService), 'exportPackageToWriter');
	const empty = await agent.get(applyEndpoint).expect(400);
	expect(empty.body.message).toContain('no exported package');
	// The branch is read before the export, so an empty branch costs no project export.
	expect(exportSpy).not.toHaveBeenCalled();
	exportSpy.mockRestore();
	await agent.get(endpoint).expect(404);

	await exportPreviewBaseline(environments.apply, owner);
	await Container.get(WorkflowRepository).delete(workflow.id);

	const response = (await agent.get(applyEndpoint).expect(200)).body;
	expect(response).toMatchObject({
		commitSha: await remoteHead(),
		source: sourceOf(environments.apply),
	});
	expect(changedResources(response)).toEqual([
		expect.objectContaining({ id: workflow.id, name: 'Local only', change: 'added' }),
	]);
	await agent.get(endpoint).expect(404);
}, 30_000);

it.each(['project', 'instance'])(
	'lists nothing after apply in the %s preview, although the destination mints its own version',
	async (scope) => {
		const owner = await createOwner();
		const project = await createTeamProject('Destination', owner);
		const workflow = await createWorkflow({ name: 'Orders', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments(['promote', 'apply']);
		const service = Container.get(PromotionsService);
		const workflows = Container.get(WorkflowRepository);
		await initNodeTypes();
		// The source edits the workflow and promotes it.
		await workflows.update(workflow.id, {
			versionId: 'source-version',
			nodes: [
				{
					id: 'set',
					name: 'Set',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
		});
		await service.promote(environments.promote.id, owner, {
			commitMessage: 'Source edit',
		});
		// The destination still runs the previous content under a version of its own.
		await workflows.update(workflow.id, { versionId: 'destination-version', nodes: [] });
		const agent = server.publicApiAgentWithCookie(owner);
		const endpoint =
			scope === 'instance'
				? `/promotions/environments/${environments.apply.id}/changes`
				: `/promotions/projects/${project.id}/changes/apply`;
		const changed = async () => changedResources((await agent.get(endpoint).expect(200)).body);
		const summary = (await agent.get(endpoint).expect(200)).body;
		expect(changedResources(summary)).toEqual([
			expect.objectContaining({ id: workflow.id, change: 'modified' }),
		]);
		const { body } = await agent
			.post(`${endpoint}/details`)
			.send({ commitSha: summary.commitSha, keys: [`workflow:${workflow.id}`] })
			.expect(200);
		// The card has the revision of the summary, so it is not stale.
		expect(body.details).toEqual([
			expect.objectContaining({ revision: changedResources(summary)[0].revision }),
		]);

		expect((await service.apply(environments.apply.id, owner)).status).toBe('applied');

		expect(await changed()).toEqual([]);
		const stored = await workflows.findOneByOrFail({ id: workflow.id });
		expect(stored.nodes).toHaveLength(1);
		expect(stored.versionId).not.toBe('source-version');
	},
	30_000,
);

it('lists every local workflow as deleted when a valid branch manifest has no entry for the project', async () => {
	const owner = await createOwner();
	const otherProject = await createTeamProject('Other', owner);
	await createWorkflow({ name: 'Elsewhere', nodes: [], connections: {} }, otherProject);
	const environments = await createInstanceEnvironments(['apply']);
	await exportPreviewBaseline(environments.apply, owner);
	// The project appears after the promotion, so the branch manifest does not know it.
	const project = await createTeamProject('Destination', owner);
	const workflow = await createWorkflow(
		{ name: 'Local only', nodes: [], connections: {} },
		project,
	);

	const response = await server
		.publicApiAgentWithCookie(owner)
		.get(`/promotions/projects/${project.id}/changes/apply`)
		.expect(200);
	expect(changedResources(response.body)).toEqual([
		expect.objectContaining({ id: workflow.id, name: 'Local only', change: 'deleted' }),
	]);
}, 30_000);

describe('resources in the preview', () => {
	it('lists a renamed folder, a new empty folder and a moved workflow', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Reports', owner);
		const reports = await createFolder(project, { name: 'Reports' });
		const weekly = await createFolder(project, { name: 'Weekly', parentFolder: reports });
		const workflow = await createWorkflow(
			{ name: 'Weekly report', nodes: [], connections: {}, parentFolder: weekly },
			project,
		);
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		await Container.get(FolderRepository).update(weekly.id, { name: 'Monthly' });
		const drafts = await createFolder(project, { name: 'Drafts', parentFolder: reports });

		const agent = server.publicApiAgentWithCookie(owner);
		const endpoint = `/promotions/projects/${project.id}/changes/promote`;
		const { body } = await agent.get(endpoint).expect(200);

		expect(body.resources).toEqual([
			expect.objectContaining({ key: `project:${project.id}`, change: 'unchanged' }),
			expect.objectContaining({
				key: `folder:${drafts.id}`,
				parentKey: `folder:${reports.id}`,
				change: 'added',
				selectable: true,
			}),
			expect.objectContaining({
				key: `folder:${weekly.id}`,
				name: 'Monthly',
				previousName: 'Weekly',
				parentKey: `folder:${reports.id}`,
				change: 'modified',
				selectable: true,
			}),
			expect.objectContaining({
				key: `folder:${reports.id}`,
				parentKey: `project:${project.id}`,
				change: 'unchanged',
			}),
			expect.objectContaining({
				key: `workflow:${workflow.id}`,
				parentKey: `folder:${weekly.id}`,
				change: 'unchanged',
				selectable: true,
			}),
		]);

		// A workflow that moves to another folder shows where it was.
		await Container.get(WorkflowRepository).update(workflow.id, { parentFolder: reports });
		const moved = (await agent.get(endpoint).expect(200)).body;
		expect(moved.resources).toContainEqual(
			expect.objectContaining({
				key: `workflow:${workflow.id}`,
				parentKey: `folder:${reports.id}`,
				previousParentKey: `folder:${weekly.id}`,
				change: 'modified',
			}),
		);
	}, 30_000);

	it('shows on Apply the import conflicts that stop it, and each move between projects once', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Releases', owner);
		const elsewhere = await createTeamProject('Elsewhere', owner);
		const shared = await createWorkflow({ name: 'Shared', nodes: [], connections: {} }, project);
		const custom = await createWorkflow(
			{
				name: 'Uses a custom node',
				nodes: [
					{
						id: 'custom',
						name: 'Custom',
						type: 'n8n-nodes-custom.notInstalled',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			},
			project,
		);
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		// This instance moves a workflow to another project, which Apply of the branch cannot undo.
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: shared.id },
			{ projectId: elsewhere.id },
		);

		const preview = (
			await server
				.publicApiAgentWithCookie(owner)
				.get(`/promotions/projects/${project.id}/changes/apply`)
				.expect(200)
		).body;

		const releases = { id: project.id, name: 'Releases' };
		expect(preview.check.conflicts).toEqual([
			{
				kind: 'workflow',
				code: 'missing-node-type',
				reason: 'n8n-nodes-custom.notInstalled@1',
				consumers: [
					{ project: releases, workflows: [{ id: custom.id, name: 'Uses a custom node' }] },
				],
			},
		]);
		expect(preview.check.movedWorkflows).toEqual([
			{
				id: shared.id,
				name: 'Shared',
				project: releases,
				projectExists: true,
				instanceProject: { id: elsewhere.id, name: 'Elsewhere' },
			},
		]);
	}, 30_000);

	it('lets a project editor apply into their project, stops Apply when this instance changed after the preview, then applies what the preview shows with the project details of the branch', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const projects = Container.get(ProjectRepository);
		await projects.update(project.id, { description: 'Invoices and payments' });
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.update(workflow.id, { name: 'Invoice (local)' });
		// Project editors do not hold project:update, which the project details need otherwise.
		await projects.update(project.id, { name: 'Billing (local)', description: 'Local notes' });
		const editor = await createProjectMember(project, 'project:editor');

		const agent = server.publicApiAgentWithCookie(editor);
		const endpoint = `/promotions/projects/${project.id}/changes/apply`;
		const loadPreview = async () => (await agent.get(endpoint).expect(200)).body;
		const applyShown = async (
			httpStatus: number,
			preview: {
				source: { environmentId: string; branchName: string };
				commitSha: string;
				revision: string;
			},
		) =>
			(
				await agent
					.post(`/promotions/projects/${project.id}/apply`)
					.send({
						workflowIds: [workflow.id],
						expectedSource: {
							environmentId: preview.source.environmentId,
							branchName: preview.source.branchName,
							commitSha: preview.commitSha,
						},
						expectedPreviewRevision: preview.revision,
					})
					.expect(httpStatus)
			).body;

		const stale = await loadPreview();
		const { details } = (
			await agent
				.post(`${endpoint}/details`)
				.send({ commitSha: stale.commitSha, keys: [`workflow:${workflow.id}`] })
				.expect(200)
		).body;
		expect(details).toEqual([
			expect.objectContaining({ after: expect.objectContaining({ name: 'Invoice' }) }),
		]);
		await workflowRepository.update(workflow.id, { name: 'Invoice (edited again)' });
		expect(await applyShown(409, stale)).toMatchObject({
			meta: { result: { status: 'preview-changed' } },
		});
		expect(await workflowRepository.findOneByOrFail({ id: workflow.id })).toMatchObject({
			name: 'Invoice (edited again)',
		});

		expect(await applyShown(200, await loadPreview())).toMatchObject({ status: 'applied' });
		expect(await projects.findOneByOrFail({ id: project.id })).toMatchObject({
			name: 'Billing',
			description: 'Invoices and payments',
		});
		expect(changedResources(await loadPreview())).toEqual([]);
	}, 60_000);

	it('shows the branch value of a missing variable on Apply to a role that cannot list variables, and no value on Promote', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Config', owner);
		const variables = Container.get(VariablesRepository);
		const variable = await createVariable('API_URL', 'https://branch.example.com');
		await Container.get(VariablesService).updateCache();
		await buildWorkflowReferencingVariables({
			name: 'Caller',
			project,
			variableNames: ['API_URL'],
		});
		const environments = await createInstanceEnvironments(['promote', 'apply']);
		await exportPreviewBaseline(environments.promote, owner);
		// Only the branch holds the variable, so Apply asks for it with the branch value.
		await variables.delete(variable.id);
		await Container.get(VariablesService).updateCache();
		// The instance role decides, not the key: only a custom role lacks `variable:list`.
		const instanceRole = await createCustomRoleWithScopeSlugs(
			GLOBAL_MEMBER_SCOPES.filter((scope) => scope !== 'variable:list'),
			{ roleType: 'global' },
		);
		const member = await createUser({ role: instanceRole });
		const projectRole = await createCustomRoleWithScopeSlugs(
			[
				'promotions:promote',
				'promotions:apply',
				'project:read',
				'project:export',
				'folder:read',
				'workflow:read',
				'workflow:export',
				'credential:read',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, projectRole.slug);
		const agent = server.publicApiAgentWithCookie(member);
		const detailsOf = async (direction: PromotionDirection) => {
			const endpoint = `/promotions/projects/${project.id}/changes/${direction}`;
			const { commitSha } = (await agent.get(endpoint).expect(200)).body;
			const { body } = await agent
				.post(`${endpoint}/details`)
				.send({ commitSha, keys: ['variable:global:API_URL'] })
				.expect(200);
			return body.details;
		};
		const withoutValue = { name: 'API_URL', type: expect.any(String) };

		expect(await detailsOf('apply')).toEqual([
			expect.objectContaining({
				before: null,
				after: { ...withoutValue, value: 'https://branch.example.com' },
			}),
		]);
		expect(await detailsOf('promote')).toEqual([
			expect.objectContaining({ before: withoutValue, after: null, valueHidden: true }),
		]);
	}, 60_000);

	it('lets a project admin and a custom project role promote their project, stops Promote when the project or its branch changed after the preview, then pushes what the preview shows', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const invoice = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const reminder = await createWorkflow(
			{ name: 'Reminder', nodes: [], connections: {} },
			project,
		);
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		const workflowRepository = Container.get(WorkflowRepository);
		await workflowRepository.update(invoice.id, { name: 'Invoice (local)' });
		await workflowRepository.update(reminder.id, { name: 'Reminder (local)' });
		const projectAdmin = await createProjectMember(project, 'project:admin');

		const agent = server.publicApiAgentWithCookie(projectAdmin);
		const loadPreview = async () =>
			(await agent.get(`/promotions/projects/${project.id}/changes/promote`).expect(200)).body;
		const promoteShown = async (httpStatus: number, preview: { revision: string }) =>
			(
				await agent
					.post(`/promotions/projects/${project.id}/promote`)
					.send({ workflowIds: [invoice.id], expectedPreviewRevision: preview.revision })
					.expect(httpStatus)
			).body;
		const stopped = {
			message: expect.any(String),
			meta: {
				code: 'promotions-not-completed',
				result: { status: 'preview-changed', environmentId: environments.promote.id },
			},
		};

		// A colleague edits a workflow of the project during the review.
		const beforeEdit = await loadPreview();
		const { details } = (
			await agent
				.post(`/promotions/projects/${project.id}/changes/promote/details`)
				.send({ commitSha: beforeEdit.commitSha, keys: [`workflow:${invoice.id}`] })
				.expect(200)
		).body;
		expect(details).toEqual([
			expect.objectContaining({ after: expect.objectContaining({ name: 'Invoice (local)' }) }),
		]);
		await workflowRepository.update(invoice.id, { name: 'Invoice (edited again)' });
		const head = await remoteHead();
		expect(await promoteShown(409, beforeEdit)).toEqual(stopped);
		expect(await remoteHead()).toBe(head);

		// A release manager promotes the project during the review. An instance admin created
		// their role with the scopes that the role editor selects with promote.
		const beforePromotion = await loadPreview();
		const { body: releaseRole } = await server
			.publicApiAgentWithCookie(owner)
			.post('/roles')
			.send({
				displayName: 'Release manager',
				roleType: 'project',
				scopes: [
					'promotions:promote',
					'promotions:readReviews',
					'project:export',
					'workflow:export',
					'folder:read',
					'dataTable:read',
				],
			})
			.expect(201);
		const releaseManager = await createMember();
		await linkUserToProject(releaseManager, project, releaseRole.slug);
		const otherProject = await createTeamProject('Payroll', owner);
		await linkUserToProject(releaseManager, otherProject, 'project:viewer');
		const releaseAgent = server.publicApiAgentWithCookie(releaseManager);
		const { revision } = (
			await releaseAgent.get(`/promotions/projects/${project.id}/changes/promote`).expect(200)
		).body;
		await releaseAgent
			.post(`/promotions/projects/${project.id}/promote`)
			.send({ workflowIds: [reminder.id], expectedPreviewRevision: revision })
			.expect(200);
		await releaseAgent.get(`/promotions/projects/${otherProject.id}/changes/promote`).expect(403);
		const promotedHead = await remoteHead();
		expect(promotedHead).not.toBe(head);
		expect(await promoteShown(409, beforePromotion)).toEqual(stopped);
		expect(await remoteHead()).toBe(promotedHead);

		// An admin turns on a new branch for each Promote during the review. The confirmation
		// named the base branch as the target, so the Promote stops. Only a provider with
		// reviews pushes to a new branch.
		onTestFinished(giveGenericGitReviews());
		const environmentRepository = Container.get(PromotionEnvironmentRepository);
		const { id, providerId } = environments.promote;
		const promoteSettings = (createBranchOnPromotion: boolean) => ({
			settings: { schemaVersion: 1 as const, baseBranchName: 'main', createBranchOnPromotion },
		});
		const beforeSetting = await loadPreview();
		await environmentRepository.updateEnvironment(id, providerId, promoteSettings(true), {});
		expect(await promoteShown(409, beforeSetting)).toEqual(stopped);
		expect(await remoteHead()).toBe(promotedHead);
		await environmentRepository.updateEnvironment(id, providerId, promoteSettings(false), {});

		// A rename only labels the preview, so the Promote goes ahead.
		const beforeRename = await loadPreview();
		await environmentRepository.updateEnvironment(id, providerId, { name: 'Production' }, {});
		expect(await promoteShown(200, beforeRename)).toMatchObject({ status: 'promoted' });
		expect(changedResources(await loadPreview())).toEqual([]);
	}, 60_000);

	it('lists a changed data table once, with each workflow that uses it, and describes the new column', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Orders', owner);
		const tables = Container.get(DataTableService);
		const table = await tables.createDataTable(project.id, {
			name: 'Orders',
			columns: [{ name: 'customer', type: 'string' }],
		});
		const importing = await buildWorkflowReferencingDataTables({
			name: 'Import orders',
			project,
			references: [{ dataTableId: table.id }],
		});
		const shipping = await buildWorkflowReferencingDataTables({
			name: 'Ship orders',
			project,
			references: [{ dataTableId: table.id }],
		});
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		await tables.addColumn(table.id, project.id, { name: 'total', type: 'number' });
		const agent = server.publicApiAgentWithCookie(owner);

		const { body } = await agent
			.get(`/promotions/projects/${project.id}/changes/promote`)
			.expect(200);

		const tableKey = `dataTable:${table.id}`;
		expect(body.resources).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ key: tableKey, change: 'modified' }),
				expect.objectContaining({
					key: `workflow:${importing.id}`,
					change: 'unchanged',
					selectable: true,
				}),
				expect.objectContaining({
					key: `workflow:${shipping.id}`,
					change: 'unchanged',
					selectable: true,
				}),
			]),
		);
		expect(body.resources.filter(({ key }: { key: string }) => key === tableKey)).toHaveLength(1);
		expect(body.dependencies).toEqual(
			expect.arrayContaining([
				{ workflowKey: `workflow:${importing.id}`, resourceKey: tableKey, included: true },
				{ workflowKey: `workflow:${shipping.id}`, resourceKey: tableKey, included: true },
			]),
		);

		const details = await agent
			.post(`/promotions/projects/${project.id}/changes/promote/details`)
			.send({ commitSha: body.commitSha, keys: [tableKey] })
			.expect(200);
		expect(details.body.details).toEqual([
			expect.objectContaining({
				key: tableKey,
				type: 'dataTable',
				dataTableChanges: [expect.objectContaining({ kind: 'add-column', column: 'total' })],
			}),
		]);
		// The preview shows the table schema only. Rows never travel with a promotion.
		expect(details.body.details[0].after).not.toHaveProperty('rows');
	}, 30_000);

	it('promotes and applies a project whose archived and active workflows use a deleted data table', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Orders', owner);
		const tables = Container.get(DataTableService);
		const columns = [{ name: 'customer', type: 'string' as const }];
		const deleted = await tables.createDataTable(project.id, { name: 'Old orders', columns });
		const kept = await tables.createDataTable(project.id, { name: 'Orders', columns });
		const using = async (name: string, dataTableId: string) =>
			await buildWorkflowReferencingDataTables({ name, project, references: [{ dataTableId }] });
		const archived = await using('Old import', deleted.id);
		const active = await using('Import orders', deleted.id);
		const healthy = await using('Ship orders', kept.id);
		const workflows = Container.get(WorkflowRepository);
		await workflows.update(archived.id, { isArchived: true });
		await tables.deleteDataTable(deleted.id, project.id);
		await createInstanceEnvironments(['promote', 'apply']);
		const agent = server.publicApiAgentWithCookie(owner);
		const changes = `/promotions/projects/${project.id}/changes`;
		const workflowIds = [archived.id, active.id, healthy.id];
		const missingTable = {
			kind: 'dataTable',
			id: deleted.id,
			consumers: [
				{
					project: { id: project.id, name: 'Orders' },
					workflows: [
						{ id: archived.id, name: 'Old import' },
						{ id: active.id, name: 'Import orders' },
					].sort((a, b) => (a.id < b.id ? -1 : 1)),
				},
			],
		};

		const { body: promotion } = await agent.get(`${changes}/promote`).expect(200);
		expect(promotion.warnings).toEqual([
			expect.objectContaining({ ...missingTable, code: 'missing-on-source' }),
		]);
		const { body: shown } = await agent
			.post(`${changes}/promote/details`)
			.send({ commitSha: promotion.commitSha, keys: [`workflow:${healthy.id}`] })
			.expect(200);
		expect(shown.details).toEqual([
			expect.objectContaining({ after: expect.objectContaining({ name: 'Ship orders' }) }),
		]);
		const { body: promoted } = await agent
			.post(`/promotions/projects/${project.id}/promote`)
			.send({ workflowIds, expectedPreviewRevision: promotion.revision })
			.expect(200);
		expect(promoted.status).toBe('promoted');

		// The branch has the file of this table, so Apply creates it again.
		await tables.deleteDataTable(kept.id, project.id);
		await workflows.update(active.id, { name: 'Import orders (local)' });
		const { body: preview } = await agent.get(`${changes}/apply`).expect(200);
		expect(preview.check.missingDependencies).toEqual([
			expect.objectContaining({ ...missingTable, reason: 'not-on-branch', blocking: false }),
		]);
		const applyPath = `/promotions/projects/${project.id}/apply`;
		const { body: blocked } = await agent.post(applyPath).send({ workflowIds }).expect(422);

		expect(blocked.meta.result).toMatchObject({ status: 'blocked' });
		expect(await workflows.findOneByOrFail({ id: active.id })).toMatchObject({
			name: 'Import orders (local)',
		});
		const { body: applied } = await agent
			.post(`${applyPath}/continue`)
			.send({
				workflowIds,
				expectedSource: { ...preview.source, commitSha: preview.commitSha },
				expectedPreviewRevision: preview.revision,
				confirmMissingDependencies: true,
			})
			.expect(200);
		expect(applied).toMatchObject({ status: 'applied' });
		expect(await workflows.findOneByOrFail({ id: active.id })).toMatchObject({
			name: 'Import orders',
			nodes: [
				expect.objectContaining({
					parameters: { dataTableId: expect.objectContaining({ value: deleted.id }) },
				}),
			],
		});
		expect(await workflows.findOneByOrFail({ id: archived.id })).toMatchObject({
			isArchived: true,
		});
		expect(await tables.findDataTablesByIds([deleted.id, kept.id])).toEqual([
			expect.objectContaining({ id: kept.id, name: 'Orders' }),
		]);
	}, 60_000);

	it('hides the columns of a data table on Apply from a role that cannot read data tables, which can still confirm the change', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Orders', owner);
		const tables = Container.get(DataTableService);
		const table = await tables.createDataTable(project.id, {
			name: 'Orders',
			columns: [{ name: 'customer', type: 'string' }],
		});
		const workflow = await buildWorkflowReferencingDataTables({
			name: 'Import orders',
			project,
			references: [{ dataTableId: table.id }],
		});
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		await tables.addColumn(table.id, project.id, { name: 'localOnly', type: 'number' });
		const role = await createCustomRoleWithScopeSlugs(
			[
				'promotions:apply',
				'project:read',
				'project:export',
				'folder:read',
				'workflow:read',
				'workflow:export',
				'workflow:update',
				'dataTable:update',
			],
			{ roleType: 'project' },
		);
		const member = await createMember();
		await linkUserToProject(member, project, role.slug);
		const tableKey = `dataTable:${table.id}`;
		const shownTo = async (user: User) => {
			const agent = server.publicApiAgentWithCookie(user);
			const endpoint = `/promotions/projects/${project.id}/changes/apply`;
			const { body: preview } = await agent.get(endpoint).expect(200);
			const { body: details } = await agent
				.post(`${endpoint}/details`)
				.send({ commitSha: preview.commitSha, keys: [tableKey] })
				.expect(200);
			const { body: refusal } = await agent
				.post(`/promotions/projects/${project.id}/apply`)
				.send({ workflowIds: [workflow.id] })
				.expect(422);
			const blocked = refusal.meta.result;
			expect(blocked.status).toBe('blocked');
			const inPreview = preview.resources.find(({ key }: PromotionResource) => key === tableKey);
			return {
				revision: preview.revision,
				source: { ...preview.source, commitSha: preview.commitSha },
				previewed: inPreview.revision,
				detailed: details.details[0].revision,
				details: JSON.stringify(details),
				conflicts: [preview.check.conflicts, blocked.check.conflicts],
			};
		};

		const shownToOwner = await shownTo(owner);
		expect(shownToOwner.details).toContain('localOnly');
		const removal = expect.objectContaining({
			code: 'destructive-change',
			changes: [expect.objectContaining({ kind: 'remove-column', column: 'localOnly' })],
		});
		expect(shownToOwner.conflicts).toEqual([[removal], [removal]]);

		const shownToMember = await shownTo(member);
		expect(shownToMember.details).not.toContain('localOnly');
		expect(shownToMember.details).toContain('"columnsHidden":true');
		const conflict = {
			kind: 'data-table',
			code: 'destructive-change',
			id: table.id,
			name: 'Orders',
			changes: [],
			consumers: [
				{
					project: { id: project.id, name: 'Orders' },
					workflows: [{ id: workflow.id, name: 'Import orders' }],
				},
			],
		};
		expect(shownToMember.conflicts).toEqual([[conflict], [conflict]]);

		// The hash of the schema stays, so a later change makes the reviewed preview outdated.
		expect(shownToMember.previewed).toEqual(shownToOwner.previewed);
		expect(shownToMember.detailed).toEqual(shownToOwner.previewed);
		await tables.addColumn(table.id, project.id, { name: 'addedLater', type: 'number' });
		const afterChange = await shownTo(member);
		expect(afterChange.revision).not.toBe(shownToMember.revision);

		const { body: applied } = await server
			.publicApiAgentWithCookie(member)
			.post(`/promotions/projects/${project.id}/apply/continue`)
			.send({
				workflowIds: [workflow.id],
				expectedSource: afterChange.source,
				expectedPreviewRevision: afterChange.revision,
				confirmDestructiveChanges: true,
			})
			.expect(200);
		expect(applied.status).toBe('applied');
		const [current] = await tables.findDataTablesByIds([table.id]);
		expect(current.columns.map(({ name }) => name)).toEqual(['customer']);
	}, 60_000);

	it('lists sub-workflows as references that the operation does not carry, with their own dependencies', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Escalations', owner);
		const table = await Container.get(DataTableService).createDataTable(project.id, {
			name: 'Contacts',
			columns: [{ name: 'email', type: 'string' }],
		});
		const notify = await buildWorkflowReferencingDataTables({
			name: 'Notify',
			project,
			references: [{ dataTableId: table.id }],
		});
		const escalate = await createWorkflow(
			{ name: 'Escalate', nodes: [executeWorkflowNode(notify.id)], connections: {} },
			project,
		);
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		// The new error workflow no longer exists, so neither side holds it. The reference still shows.
		await Container.get(WorkflowRepository).update(escalate.id, {
			settings: { errorWorkflow: 'DeletedErrorFlow' },
		});

		const { body } = await server
			.publicApiAgentWithCookie(owner)
			.get(`/promotions/projects/${project.id}/changes/promote`)
			.expect(200);

		expect(body.resources).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ key: `workflow:${escalate.id}`, change: 'modified' }),
				expect.objectContaining({ key: `workflow:${notify.id}`, change: 'unchanged' }),
				expect.objectContaining({ key: `dataTable:${table.id}`, change: 'unchanged' }),
				expect.objectContaining({
					key: 'workflow:DeletedErrorFlow',
					selectable: false,
					revision: { before: null, after: null },
				}),
			]),
		);
		expect(body.dependencies).toEqual(
			expect.arrayContaining([
				{
					workflowKey: `workflow:${escalate.id}`,
					resourceKey: `workflow:${notify.id}`,
					included: false,
				},
				{
					workflowKey: `workflow:${escalate.id}`,
					resourceKey: 'workflow:DeletedErrorFlow',
					included: false,
				},
				{
					workflowKey: `workflow:${notify.id}`,
					resourceKey: `dataTable:${table.id}`,
					included: true,
				},
			]),
		);
	}, 30_000);

	it('leaves out changes that Apply does not make and shows the credential name that Apply writes', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const folder = await createFolder(project, { name: 'Invoices' });
		const invoices = await createWorkflow(
			{ name: 'Send invoices', nodes: [], connections: {}, parentFolder: folder },
			project,
		);
		const credential = await saveCredential(
			{ name: 'Billing API', type: 'httpHeaderAuth', data: {} },
			{ project, role: 'credential:owner' },
		);
		const charge = await buildWorkflowReferencingCredential({
			name: 'Charge customers',
			project,
			credential,
		});
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		// Apply gives the folder and the credential, which the project owns, the names on the branch.
		// No local workflow uses the credential, so the local export does not hold it.
		await Container.get(FolderRepository).update(folder.id, { name: 'Local invoices' });
		await Container.get(CredentialsRepository).update(credential.id, { name: 'Local billing API' });
		await Container.get(WorkflowRepository).delete(charge.id);

		const { body } = await server
			.publicApiAgentWithCookie(owner)
			.get(`/promotions/projects/${project.id}/changes/apply`)
			.expect(200);

		expect(body.resources).toEqual([
			expect.objectContaining({ key: `project:${project.id}`, change: 'unchanged' }),
			expect.objectContaining({
				key: `folder:${folder.id}`,
				name: 'Invoices',
				previousName: 'Local invoices',
				change: 'modified',
			}),
			expect.objectContaining({ key: `workflow:${charge.id}`, change: 'added' }),
			// Apply renames the folder only together with a selected workflow inside it.
			expect.objectContaining({ key: `workflow:${invoices.id}`, change: 'unchanged' }),
			expect.objectContaining({
				key: `credential:${credential.id}`,
				name: 'Billing API',
				previousName: 'Local billing API',
				change: 'modified',
			}),
		]);
	}, 30_000);

	it.each([
		{
			drift: 'a renamed local tag',
			changeLocalTag: async (tagId: string) =>
				await Container.get(TagRepository).update(tagId, { name: 'released' }),
			expected: { previousName: 'released' },
			local: { name: 'released' },
		},
		{
			drift: 'a renamed local tag that no local workflow uses',
			changeLocalTag: async (tagId: string) => {
				await Container.get(TagRepository).update(tagId, { name: 'released' });
				await Container.get(WorkflowTagMappingRepository).delete({ tagId });
			},
			expected: { previousName: 'released' },
			local: { name: 'released' },
		},
		{
			drift: 'a local tag with the same name and another id',
			changeLocalTag: async (tagId: string) =>
				await Container.get(TagService).reconcileTagId(tagId, 'localTagId'),
			expected: { previousId: 'localTagId' },
			local: { id: 'localTagId', name: 'release' },
		},
	])(
		'lists and details the tag change that Apply makes for $drift',
		async ({ changeLocalTag, expected, local }) => {
			const owner = await createOwner();
			const project = await createTeamProject('Releases', owner);
			const workflow = await createWorkflow({ name: 'Ship', nodes: [], connections: {} }, project);
			const tag = await createTag({ name: 'release' }, workflow);
			const environments = await createInstanceEnvironments(['apply']);
			await exportPreviewBaseline(environments.apply, owner);
			await changeLocalTag(tag.id);

			const agent = server.publicApiAgentWithCookie(owner);
			const endpoint = `/promotions/projects/${project.id}/changes/apply`;
			const summary = (await agent.get(endpoint).expect(200)).body;
			const key = `tag:${tag.id}`;
			const resource = summary.resources.find(
				(candidate: { key: string }) => candidate.key === key,
			);
			const { body } = await agent
				.post(`${endpoint}/details`)
				.send({ commitSha: summary.commitSha, keys: [key] })
				.expect(200);

			expect(resource).toEqual(
				expect.objectContaining({ name: 'release', change: 'modified', ...expected }),
			);
			// The card shows the local tag, with the revision of the summary, so it is not stale.
			expect(body.details).toEqual([
				expect.objectContaining({
					before: expect.objectContaining(local),
					after: expect.objectContaining({ id: tag.id, name: 'release' }),
					revision: resource.revision,
				}),
			]);
		},
		30_000,
	);

	it('returns both sides of a changed workflow from the reviewed commit and reports later local changes', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Finance', owner);
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		const workflows = Container.get(WorkflowRepository);
		await workflows.update(workflow.id, { name: 'Invoice v2' });
		const draft = await createWorkflow({ name: 'Draft', nodes: [], connections: {} }, project);
		const agent = server.publicApiAgentWithCookie(owner);
		const endpoint = `/promotions/projects/${project.id}/changes/promote`;
		const key = `workflow:${workflow.id}`;
		const summary = (await agent.get(endpoint).expect(200)).body;
		const { revision } = summary.resources.find(
			(resource: { key: string }) => resource.key === key,
		);
		const loadDetail = async () =>
			(
				await agent
					.post(`${endpoint}/details`)
					.send({ commitSha: summary.commitSha, keys: [key] })
					.expect(200)
			).body.details[0];

		expect(await loadDetail()).toEqual(
			expect.objectContaining({
				before: expect.objectContaining({ name: 'Invoice' }),
				after: expect.objectContaining({ name: 'Invoice v2' }),
				revision,
			}),
		);

		// A local edit after the summary changes the local blob SHA, so the card can ask for a refresh.
		await workflows.update(workflow.id, { name: 'Invoice v3' });
		// The draft was never promoted, so after its deletion neither side holds it.
		await workflows.delete(draft.id);
		await Container.get(PromotionsService).promote(environments.promote.id, owner, {
			commitMessage: 'Moves the branch',
		});
		const later = await loadDetail();
		expect(later.revision.after).not.toBe(revision.after);
		// The branch moved, but the detail still reads the reviewed commit.
		expect(later.revision.before).toBe(revision.before);
		expect(later.before).toEqual(expect.objectContaining({ name: 'Invoice' }));

		const draftKey = `workflow:${draft.id}`;
		const { body } = await agent
			.post(`${endpoint}/details`)
			.send({ commitSha: summary.commitSha, keys: [key, draftKey] })
			.expect(200);
		expect(body.details).toEqual([expect.objectContaining({ key })]);
		expect(body.missingKeys).toEqual([draftKey]);
	}, 30_000);

	it("leaves out a credential on the branch that the project admin can't read, on Promote and Apply", async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const payments = await createTeamProject('Payments', owner);
		const credential = await saveCredential(
			{
				name: 'Payments API',
				type: 'httpHeaderAuth',
				data: { name: 'Authorization', value: '={{ $json.token }}' },
			},
			{ project: payments, role: 'credential:owner' },
		);
		// The owner can use every credential, so the branch holds one that Billing can't read.
		const charge = await buildWorkflowReferencingCredential({
			name: 'Charge customers',
			project,
			credential,
		});
		// Both environments read the same branch.
		const environments = await createInstanceEnvironments(['promote', 'apply']);
		await exportPreviewBaseline(environments.promote, owner);
		const projectAdmin = await createProjectMember(project, 'project:admin');
		const agent = server.publicApiAgentWithCookie(projectAdmin);
		const credentialKey = `credential:${credential.id}`;
		const workflowKey = `workflow:${charge.id}`;

		const loadDetails = async (direction: PromotionDirection) => {
			const endpoint = `/promotions/projects/${project.id}/changes/${direction}`;
			const { commitSha } = (await agent.get(endpoint).expect(200)).body;
			return (
				await agent
					.post(`${endpoint}/details`)
					.send({ commitSha, keys: [credentialKey, workflowKey] })
					.expect(200)
			).body;
		};

		const expected = {
			missingKeys: [credentialKey],
			details: [expect.objectContaining({ key: workflowKey })],
		};
		for (const direction of ['promote', 'apply'] as const) {
			expect(await loadDetails(direction)).toEqual(expected);
		}

		// The branch still holds the credential after its deletion on this instance.
		await Container.get(CredentialsRepository).delete(credential.id);
		for (const direction of ['promote', 'apply'] as const) {
			expect(await loadDetails(direction)).toEqual(expected);
		}

		// Apply now blocks on the missing credential. Its expressions fill the editor of the user who
		// can create it in Payments. Billing's admin can't reach Payments, so for them it is a
		// missing dependency outside their access, which carries no expressions.
		await Container.get(WorkflowRepository).update(charge.id, { name: 'Charge customers (local)' });
		const loadCheck = async (user: User, operation: 'preview' | 'apply') => {
			const userAgent = server.publicApiAgentWithCookie(user);
			if (operation === 'preview') {
				const { body } = await userAgent
					.get(`/promotions/projects/${project.id}/changes/apply`)
					.expect(200);
				return body.check;
			}
			const { body } = await userAgent
				.post(`/promotions/projects/${project.id}/apply`)
				.send({ workflowIds: [charge.id] })
				.expect(422);
			return body.meta.result.check;
		};
		const missingCredential = (check: { missingBindings: Array<{ sourceId?: string }> }) =>
			check.missingBindings.find((binding) => binding.sourceId === credential.id);
		expect(missingCredential(await loadCheck(owner, 'preview'))).toMatchObject({
			expressionData: { value: '={{ $json.token }}' },
		});
		for (const operation of ['preview', 'apply'] as const) {
			const check = await loadCheck(projectAdmin, operation);
			expect(missingCredential(check)).toBeUndefined();
			expect(check.missingDependencies).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						kind: 'credential',
						id: credential.id,
						group: 'outside-access',
					}),
				]),
			);
			expect(JSON.stringify(check)).not.toContain('$json.token');
		}

		const creator = await createCustomRoleWithScopeSlugs(
			['project:read', 'credential:read', 'credential:create'],
			{ roleType: 'project' },
		);
		await linkUserToProject(projectAdmin, payments, creator.slug);
		for (const operation of ['preview', 'apply'] as const) {
			const binding = missingCredential(await loadCheck(projectAdmin, operation));
			expect(binding).toMatchObject({ sourceId: credential.id });
			expect(binding).not.toHaveProperty('expressionData');
		}
	}, 60_000);

	it('shows the credential that Apply writes in the Apply details, with the revision of the branch file', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const credential = await saveCredential(
			{
				name: 'Billing API',
				type: 'httpHeaderAuth',
				data: { name: 'Authorization', value: '={{ $json.token }}' },
			},
			{ project, role: 'credential:owner' },
		);
		await buildWorkflowReferencingCredential({ name: 'Charge customers', project, credential });
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		// The branch file holds a plain value that the credential type does not declare.
		const { dir, git } = await (sourceFixture ??= createSourceFixture());
		const [relativePath] = (await readdir(dir, { recursive: true })).filter((file) =>
			file.endsWith(`-${credential.id}${path.sep}credential.json`),
		);
		const filePath = path.join(dir, relativePath);
		const file = JSON.parse(await readFile(filePath, 'utf8'));
		const branchContent = `${JSON.stringify(
			{ ...file, data: { ...file.data, extra: 'plain-value' } },
			null,
			2,
		)}\n`;
		await writeFile(filePath, branchContent);
		await git.add('--all').commit('Add a plain value to the credential');
		await git.push('origin', 'HEAD:refs/heads/main');
		const agent = server.publicApiAgentWithCookie(owner);
		const key = `credential:${credential.id}`;

		for (const endpoint of [
			`/promotions/projects/${project.id}/changes/apply`,
			`/promotions/environments/${environments.apply.id}/changes`,
		]) {
			const { commitSha } = (await agent.get(endpoint).expect(200)).body;
			const { body } = await agent
				.post(`${endpoint}/details`)
				.send({ commitSha, keys: [key] })
				.expect(200);

			expect(body.details).toEqual([
				expect.objectContaining({
					key,
					after: expect.objectContaining({
						id: credential.id,
						data: { value: '={{ $json.token }}' },
					}),
					revision: expect.objectContaining({ after: gitBlobSha(branchContent) }),
				}),
			]);
		}

		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(
			['promotions:apply', 'project:export', 'workflow:export', 'credential:read'],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		const memberAgent = server.publicApiAgentWithCookie(member);
		const endpoint = `/promotions/projects/${project.id}/changes/apply`;
		const { commitSha } = (await memberAgent.get(endpoint).expect(200)).body;
		const { body } = await memberAgent
			.post(`${endpoint}/details`)
			.send({ commitSha, keys: [key] })
			.expect(200);
		const metadata = {
			id: credential.id,
			name: credential.name,
			type: credential.type,
			description: null,
		};
		expect(body.details).toEqual([
			expect.objectContaining({ key, before: metadata, after: metadata }),
		]);
	}, 30_000);

	it('returns both sides of a project whose id has a colon', async () => {
		const owner = await createOwner();
		const projects = Container.get(ProjectRepository);
		const project = await projects.save(
			projects.create({ id: 'Finance:EU', name: 'Finance', type: 'team', creatorId: owner.id }),
		);
		await linkUserToProject(owner, project, 'project:admin');
		await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments();
		await exportPreviewBaseline(environments.promote, owner);
		await projects.update(project.id, { name: 'Finance EU' });
		const agent = server.publicApiAgentWithCookie(owner);
		const endpoint = `/promotions/projects/${project.id}/changes/promote`;
		const key = `project:${project.id}`;
		const summary = (await agent.get(endpoint).expect(200)).body;

		const { body } = await agent
			.post(`${endpoint}/details`)
			.send({ commitSha: summary.commitSha, keys: [key] })
			.expect(200);

		expect(body.details).toEqual([
			expect.objectContaining({
				key,
				before: expect.objectContaining({ name: 'Finance' }),
				after: expect.objectContaining({ name: 'Finance EU' }),
			}),
		]);
		expect(body.missingKeys).toEqual([]);
	}, 30_000);

	it("leaves out a credential on the branch that the user can't read, on the whole-instance Apply", async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Billing', owner);
		const payments = await createTeamProject('Payments', owner);
		const credential = await saveCredential(
			{
				name: 'Payments API',
				type: 'httpHeaderAuth',
				data: { name: 'Authorization', value: '={{ $json.token }}' },
			},
			{ project: payments, role: 'credential:owner' },
		);
		const charge = await buildWorkflowReferencingCredential({
			name: 'Charge customers',
			project,
			credential,
		});
		const environments = await createInstanceEnvironments(['promote', 'apply']);
		await exportPreviewBaseline(environments.promote, owner);
		// Only a custom instance role can apply the whole instance without reading every credential.
		const instanceRole = await createCustomRoleWithScopeSlugs(
			GLOBAL_OWNER_SCOPES.filter((scope) => scope !== 'credential:read'),
			{ roleType: 'global' },
		);
		const applier = await createUser({ role: instanceRole });
		const agent = server.publicApiAgentWithCookie(applier);
		const endpoint = `/promotions/environments/${environments.apply.id}/changes`;
		const credentialKey = `credential:${credential.id}`;
		const workflowKey = `workflow:${charge.id}`;

		const { commitSha } = (await agent.get(endpoint).expect(200)).body;
		const { body } = await agent
			.post(`${endpoint}/details`)
			.send({ commitSha, keys: [credentialKey, workflowKey] })
			.expect(200);

		expect(body).toEqual({
			missingKeys: [credentialKey],
			details: [expect.objectContaining({ key: workflowKey })],
		});
	});

	it('loads details before the first promotion when the repository holds only a README', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('New team', owner);
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const { dir, git } = await (sourceFixture ??= createSourceFixture());
		await writeFile(path.join(dir, 'README.md'), '# Workflows\n');
		await git.add('README.md').commit('Add README');
		await git.push(remoteFolder, 'HEAD:main');
		await createInstanceEnvironments();
		const agent = server.publicApiAgentWithCookie(owner);
		const endpoint = `/promotions/projects/${project.id}/changes/promote`;
		const summary = (await agent.get(endpoint).expect(200)).body;
		expect(summary.commitSha).toEqual(expect.any(String));

		const { body } = await agent
			.post(`${endpoint}/details`)
			.send({ commitSha: summary.commitSha, keys: [`workflow:${workflow.id}`] })
			.expect(200);

		expect(body.details).toEqual([
			expect.objectContaining({
				before: null,
				after: expect.objectContaining({ name: 'Invoice' }),
			}),
		]);
	}, 30_000);

	it('fetches the commit of a change list that another main served', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Finance', owner);
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments(['apply']);
		// Another clone pushes, so this main's checkout is older than the branch.
		await exportPreviewBaseline(environments.apply, owner);
		await Container.get(WorkflowRepository).update(workflow.id, { name: 'Invoice local' });
		const key = `workflow:${workflow.id}`;
		const commitSha = await remoteHead();

		const { body } = await server
			.publicApiAgentWithCookie(owner)
			.post(`/promotions/projects/${project.id}/changes/apply/details`)
			.send({ commitSha, keys: [key] })
			.expect(200);

		expect(body.details).toEqual([
			expect.objectContaining({
				key,
				before: expect.objectContaining({ name: 'Invoice local' }),
				after: expect.objectContaining({ name: 'Invoice' }),
			}),
		]);
	}, 30_000);

	it('fails with 400 and names the file when a file at the commit of the change list cannot be read', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Finance', owner);
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		const { dir, git } = await (sourceFixture ??= createSourceFixture());
		await mkdir(path.join(dir, 'n8n', 'tags', 'broken-t1'), { recursive: true });
		await writeFile(path.join(dir, 'n8n', 'tags', 'broken-t1', 'tag.json'), 'not json');
		await git.add('--all').commit('Add a broken tag file');
		await git.push('origin', 'HEAD:refs/heads/main');
		const commitSha = await remoteHead();

		const { body } = await server
			.publicApiAgentWithCookie(owner)
			.post(`/promotions/projects/${project.id}/changes/apply/details`)
			.send({ commitSha, keys: [`workflow:${workflow.id}`] })
			.expect(400);

		expect(body.message).toBe('Package tag file at tags/broken-t1/tag.json is not valid JSON.');
	}, 30_000);

	it('fails with 400 when the branch does not hold the commit of the change list', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Finance', owner);
		const workflow = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
		const environments = await createInstanceEnvironments(['apply']);
		await exportPreviewBaseline(environments.apply, owner);
		// A commit that the remote never received, as after a force-push.
		const { dir, git } = await (sourceFixture ??= createSourceFixture());
		await writeFile(path.join(dir, 'README.md'), '# Workflows\n');
		await git.add('README.md').commit('Not pushed');
		const commitSha = (await git.revparse(['HEAD'])).trim();

		const { body } = await server
			.publicApiAgentWithCookie(owner)
			.post(`/promotions/projects/${project.id}/changes/apply/details`)
			.send({ commitSha, keys: [`workflow:${workflow.id}`] })
			.expect(400);

		expect(body.message).toBe(
			'The branch no longer has the commit of the preview. Load the preview again.',
		);
	}, 30_000);
});
