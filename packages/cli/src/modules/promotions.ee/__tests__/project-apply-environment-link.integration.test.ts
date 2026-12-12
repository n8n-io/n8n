import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Person, Project, WorkflowEntity } from '@n8n/db';
import { SettingsRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { ProjectService } from '@/services/project.service.ee';
import { createOwnerWithApiKey } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import type { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { PromotionEnvironmentLockService } from '../promotion-environment-lock.service';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { holdEnvironmentLock } from './utils/environment-lock';
import {
	copyGitRemote,
	createFixtureGit,
	createGitRemoteSeed,
	type TestRemote,
} from './utils/git-remote-fixture';
import {
	createProjectEnvironment,
	insertTokenProvider,
	writeInstancePromotionPackage,
} from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'project-apply-link-'));
const seedRoot = path.join(instanceFolder, 'seed');
Container.set(
	PromotionWorkingDirectoryService,
	new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder: instanceFolder })),
);
mockInstance(ActiveWorkflowManager);
const server = setupTestServer({
	reuseServer: true,
	endpointGroups: ['publicApi'],
	modules: ['promotions', 'n8n-packages', 'data-table'],
	enabledFeatures: ['feat:promotions', 'feat:projectRole:admin', 'feat:folders'],
	quotas: { 'quota:maxTeamProjects': 100 },
});

const LINKED_EVENT = 'promotion-environment-project-linked';
const NO_PROJECT =
	'This repository holds no project yet. Promote the project from the source instance first.';
const SEVERAL_PROJECTS = /^This repository holds several projects\./;

let remoteRoot: string;
let owner: Person;
let orders: Project;
let billing: Project;
let processOrder: WorkflowEntity;
let providerId: string;
/** The repository of the instance Apply environment. It holds Orders and Billing. */
let repositoryA: TestRemote;
/** The repository of the project Apply environment. It holds Orders only. */
let repositoryB: TestRemote;
let instanceApply: PromotionEnvironment;
let ownApply: PromotionEnvironment;
let emit: MockInstance<EventService['emit']>;

const linkRepository = () => Container.get(PromotionEnvironmentProjectRepository);
const refs = async (dir: string) => await createFixtureGit(dir).raw(['for-each-ref']);
const linkRows = async () =>
	(await linkRepository().find({ order: { projectId: 'ASC', direction: 'ASC' } })).map(
		({ projectId, environmentId, direction }) => ({ projectId, environmentId, direction }),
	);
const linkedEvents = () => emit.mock.calls.filter(([name]) => name === LINKED_EVENT);
const holdLock = async (environmentId: string) =>
	await holdEnvironmentLock(Container.get(PromotionEnvironmentLockService), environmentId);
const workflowName = async (id: string) =>
	(await Container.get(WorkflowRepository).findOneByOrFail({ id })).name;

const agent = () => server.publicApiAgentFor(owner);
const link = async (environmentId: string, projectId: string) =>
	await agent().post(`/promotions/environments/${environmentId}/projects/${projectId}`);
const repositoryProject = async (environmentId: string) =>
	await agent().get(`/promotions/environments/${environmentId}/repository-project`);

async function newRemote(name: string) {
	return await copyGitRemote(seedRoot, path.join(remoteRoot, name));
}

/** Commits the package of the projects to the branch of the remote. */
async function pushPackage(remote: TestRemote, projectIds: string[]) {
	await writeInstancePromotionPackage(owner, path.join(remote.workingDir, 'n8n'), projectIds);
	await remote.git.add(['--all']);
	await remote.git.commit('Export package');
	await remote.git.push('origin', 'main');
}

async function pointOwnApplyAt(remoteUrl: string) {
	await Container.get(PromotionEnvironmentRepository).update(ownApply.id, {
		remote: { schemaVersion: 1, remoteUrl },
	});
}

beforeAll(async () => {
	await initNodeTypes();
	await createGitRemoteSeed(seedRoot);
});

/**
 * Repository A holds Orders and Billing. Repository B holds Orders with another name for its
 * workflow. On this instance the Orders workflow has a third name.
 */
beforeEach(async () => {
	await Container.get(PromotionRunRepository).delete({});
	await linkRepository().delete({});
	await Container.get(PromotionEnvironmentRepository).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');

	owner = await createOwnerWithApiKey();
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	orders = await createTeamProject('Orders', owner);
	billing = await createTeamProject('Billing', owner);
	processOrder = await createWorkflow({ name: 'Process order' }, orders);
	await createWorkflow({ name: 'Send invoice' }, billing);

	remoteRoot = await mkdtemp(path.join(tmpdir(), 'project-apply-link-remote-'));
	repositoryA = await newRemote('a');
	repositoryB = await newRemote('b');
	await pushPackage(repositoryA, [orders.id, billing.id]);
	await Container.get(WorkflowRepository).update(processOrder.id, { name: 'Process order B' });
	await pushPackage(repositoryB, [orders.id]);
	await Container.get(WorkflowRepository).update(processOrder.id, { name: 'Local order' });

	providerId = (await insertTokenProvider({ name: 'Default' })).id;
	instanceApply = await Container.get(PromotionEnvironmentRepository).insertEnvironment({
		name: 'Default',
		scope: 'instance',
		providerId,
		remote: { schemaVersion: 1, remoteUrl: repositoryA.bareDir },
		direction: 'apply',
		settings: { schemaVersion: 1, branchName: 'main' },
	});
	ownApply = await createProjectEnvironment({
		providerId,
		remoteUrl: repositoryB.bareDir,
		direction: 'apply',
	});

	emit = vi.spyOn(Container.get(EventService), 'emit');
	emit.mockClear();
}, 60_000);

afterEach(async () => {
	emit?.mockRestore();
	vi.unstubAllEnvs();
	// beforeEach can fail before it creates the folder.
	if (remoteRoot) {
		await rm(remoteRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	}
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

describe('Linking a project to its own Apply environment', () => {
	it('links the one project of the repository at once and writes nothing to Git', async () => {
		const instancePromote = await Container.get(PromotionEnvironmentRepository).insertEnvironment({
			name: 'Default Promote',
			scope: 'instance',
			providerId,
			remote: { schemaVersion: 1, remoteUrl: repositoryA.bareDir },
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
		});
		const before = [await refs(repositoryA.bareDir), await refs(repositoryB.bareDir)];
		const release = await holdLock(instancePromote.id);

		const response = await link(ownApply.id, orders.id);
		await release();

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({ projectId: orders.id, environmentId: ownApply.id });
		expect([await refs(repositoryA.bareDir), await refs(repositoryB.bareDir)]).toEqual(before);
		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownApply.id, direction: 'apply' },
		]);
		expect(linkedEvents()).toEqual([
			[
				LINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: ownApply.id,
					environmentName: ownApply.name,
					direction: 'apply',
					projectId: orders.id,
				},
			],
		]);
	});

	it('links when the instance has no Apply environment', async () => {
		await Container.get(PromotionEnvironmentRepository).delete({ id: instanceApply.id });

		const response = await link(ownApply.id, orders.id);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownApply.id, direction: 'apply' },
		]);
	});

	it('lets a project use one Apply and one Promote environment', async () => {
		const ownPromote = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'own-promote.git'),
			direction: 'promote',
		});

		expect((await link(ownApply.id, orders.id)).status).toBe(200);
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);

		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownApply.id, direction: 'apply' },
			{ projectId: orders.id, environmentId: ownPromote.id, direction: 'promote' },
		]);
	});

	it.each([
		{
			case: 'several projects',
			message: SEVERAL_PROJECTS,
			setup: async () => await pushPackage(repositoryB, [orders.id, billing.id]),
		},
		{
			case: 'no commit',
			message: NO_PROJECT,
			setup: async () => {
				const empty = path.join(remoteRoot, 'empty.git');
				await createFixtureGit().raw(['init', '--bare', '--initial-branch=main', empty]);
				await pointOwnApplyAt(empty);
			},
		},
		{
			case: 'no branch, and n8n has no checkout',
			message: NO_PROJECT,
			setup: async () => {
				await createFixtureGit(repositoryB.bareDir).raw(['branch', '-m', 'main', 'release']);
			},
		},
		{
			case: 'no branch, and n8n has a checkout of it',
			message: NO_PROJECT,
			setup: async () => {
				expect((await repositoryProject(ownApply.id)).status).toBe(200);
				await createFixtureGit(repositoryB.bareDir).raw(['branch', '-m', 'main', 'release']);
			},
		},
		{
			case: 'no package',
			message: NO_PROJECT,
			setup: async () => await pointOwnApplyAt((await newRemote('readme-only')).bareDir),
		},
		{
			case: 'a package without projects',
			message: NO_PROJECT,
			setup: async () => {
				const remote = await newRemote('no-projects');
				await pushPackage(remote, []);
				await pointOwnApplyAt(remote.bareDir);
			},
		},
		{
			case: 'another project',
			message: /^This repository holds another project: "Orders"\./,
			projectId: () => billing.id,
			setup: async () => {},
		},
	])(
		'refuses the link and links nothing when the repository holds $case',
		async ({ case: name, message, setup, projectId }) => {
			await setup();

			const read = await repositoryProject(ownApply.id);
			const response = await link(ownApply.id, projectId?.() ?? orders.id);

			expect(response.status, JSON.stringify(response.body)).toBe(400);
			expect(response.body.message).toMatch(message);
			if (name === 'another project') {
				expect(read.status, JSON.stringify(read.body)).toBe(200);
			} else {
				expect(read.status, JSON.stringify(read.body)).toBe(400);
				expect(read.body.message).toMatch(message);
			}
			expect(await linkRows()).toEqual([]);
			expect(linkedEvents()).toEqual([]);
		},
		30_000,
	);

	it('reads the repository again on each request', async () => {
		const first = await repositoryProject(ownApply.id);
		expect(first.status, JSON.stringify(first.body)).toBe(200);
		expect(first.body).toEqual({
			environmentId: ownApply.id,
			git: { branchName: 'main', commitSha: (await repositoryB.git.revparse(['HEAD'])).trim() },
			project: expect.objectContaining({ id: orders.id, name: 'Orders' }),
			missing: false,
		});

		await pushPackage(repositoryB, [orders.id, billing.id]);

		const response = await link(ownApply.id, orders.id);
		const read = await repositoryProject(ownApply.id);
		expect([response.status, read.status]).toEqual([400, 400]);
		expect(read.body.message).toMatch(SEVERAL_PROJECTS);
		expect(response.body.message).toMatch(SEVERAL_PROJECTS);
		expect(await linkRows()).toEqual([]);
	});

	it.each([
		{
			case: 'another operation holds the environment',
			status: 423,
			message: /^Another promotion operation is running for this environment\./,
			cause: async () => await holdLock(ownApply.id),
		},
		{
			case: 'another operation holds the instance Apply environment',
			status: 423,
			message: /instance Apply environment\. n8n didn't link the project\./,
			cause: async () => await holdLock(instanceApply.id),
		},
		{
			case: 'the repository cannot be reached',
			status: 400,
			message: /^Could not complete the Git operation/,
			cause: async () => {
				await rename(repositoryB.bareDir, `${repositoryB.bareDir}.offline`);
				return async () => await rename(`${repositoryB.bareDir}.offline`, repositoryB.bareDir);
			},
		},
		{
			case: 'the repository cannot be reached, and n8n has a checkout of it',
			status: 400,
			message: /^Could not complete the Git operation/,
			cause: async () => {
				expect((await repositoryProject(ownApply.id)).status).toBe(200);
				await rename(repositoryB.bareDir, `${repositoryB.bareDir}.offline`);
				return async () => await rename(`${repositoryB.bareDir}.offline`, repositoryB.bareDir);
			},
		},
	])('refuses the link and links nothing while $case', async ({ status, message, cause }) => {
		const fix = await cause();

		const response = await link(ownApply.id, orders.id);
		await fix();

		expect(response.status, JSON.stringify(response.body)).toBe(status);
		expect(response.body.message).toMatch(message);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);
	});

	it('refuses before it reads the repository', async () => {
		const otherApply = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'other-apply.git'),
			direction: 'apply',
		});
		const secondApply = await createProjectEnvironment({
			providerId,
			remoteUrl: repositoryB.bareDir,
			direction: 'apply',
		});
		await linkRepository().linkProject(orders.id, otherApply.id, 'apply');
		await linkRepository().linkProject(billing.id, secondApply.id, 'apply');
		const ownPromote = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'own-promote.git'),
			direction: 'promote',
		});
		const personal = await getPersonalProject(owner);
		await rename(repositoryB.bareDir, `${repositoryB.bareDir}.offline`);
		const rowsBefore = await linkRows();

		const responses = [
			await link(ownApply.id, orders.id),
			await link(ownApply.id, personal.id),
			await link(secondApply.id, (await createTeamProject('Returns', owner)).id),
			await repositoryProject(instanceApply.id),
			await repositoryProject(ownPromote.id),
			await repositoryProject(uuidv7()),
		];
		await rename(`${repositoryB.bareDir}.offline`, repositoryB.bareDir);

		expect(responses.map(({ status, body }) => ({ status, message: body.message }))).toEqual([
			{ status: 409, message: 'This project already has a apply promotion environment' },
			{ status: 400, message: 'Only team projects can be linked to a promotion environment' },
			{ status: 409, message: expect.stringMatching(/already has a linked project/) },
			{ status: 400, message: expect.stringMatching(/project Apply environment/) },
			{ status: 400, message: 'The promotion environment is for promote, not apply' },
			{ status: 404, message: 'Promotion environment not found' },
		]);
		expect(await linkRows()).toEqual(rowsBefore);
		expect(linkedEvents()).toEqual([]);
	});

	it('reads the repository project but refuses the link while project environments are off', async () => {
		// The settings API refuses this while project environments exist, so write the row.
		await Container.get(SettingsRepository).upsertByKey(
			'promotions.projectEnvironments',
			'false',
			false,
			{},
		);

		const read = await repositoryProject(ownApply.id);
		const response = await link(ownApply.id, orders.id);

		expect(read.status, JSON.stringify(read.body)).toBe(200);
		expect(response.status).toBe(403);
		expect(await linkRows()).toEqual([]);
	});
});

describe('Project Apply through its own Apply environment', () => {
	it('lists the missing project, creates it, links it, and fills it from its own repository', async () => {
		await Container.get(ProjectService).deleteProject(owner, orders.id);

		const missing = await agent().get(`/promotions/environments/${ownApply.id}/missing-projects`);
		expect(missing.status, JSON.stringify(missing.body)).toBe(200);
		expect(missing.body.data).toEqual([expect.objectContaining({ id: orders.id, name: 'Orders' })]);
		const before = await repositoryProject(ownApply.id);
		expect(before.body).toMatchObject({ project: { id: orders.id }, missing: true });

		const created = await agent().post('/projects').send(before.body.project);
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		expect((await repositoryProject(ownApply.id)).body.missing).toBe(false);
		expect((await link(ownApply.id, orders.id)).status).toBe(200);

		const applied = await agent()
			.post(`/promotions/projects/${orders.id}/apply`)
			.send({ workflowIds: [processOrder.id] });

		expect(applied.status, JSON.stringify(applied.body)).toBe(200);
		expect(applied.body).toMatchObject({
			status: 'applied',
			counts: { workflows: { created: 1 } },
		});
		expect(await workflowName(processOrder.id)).toBe('Process order B');
	}, 30_000);

	it('previews and applies a linked project from its own repository, and an unlinked project from the instance Apply environment', async () => {
		expect((await link(ownApply.id, orders.id)).status).toBe(200);

		const ordersPreview = await agent().get(`/promotions/projects/${orders.id}/changes/apply`);
		const billingPreview = await agent().get(`/promotions/projects/${billing.id}/changes/apply`);
		const applied = await agent()
			.post(`/promotions/projects/${orders.id}/apply`)
			.send({ workflowIds: [processOrder.id] });

		expect(ordersPreview.status, JSON.stringify(ordersPreview.body)).toBe(200);
		expect(ordersPreview.body.environment.name).toBe(ownApply.name);
		expect(billingPreview.status, JSON.stringify(billingPreview.body)).toBe(200);
		expect(billingPreview.body.environment.name).toBe(instanceApply.name);
		expect(applied.status, JSON.stringify(applied.body)).toBe(200);
		expect(await workflowName(processOrder.id)).toBe('Process order B');
	}, 30_000);
});
