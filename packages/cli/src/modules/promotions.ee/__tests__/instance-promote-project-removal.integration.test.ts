import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Person, Project, WorkflowEntity } from '@n8n/db';
import { GLOBAL_ADMIN_ROLE, ProjectRepository, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import { mkdtempSync } from 'node:fs';
import { cp, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { buildWorkflowReferencingVariables } from '@/modules/n8n-packages/__tests__/utils/test-builders';
import {
	packageManifestSchema,
	type PackageManifest,
} from '@/modules/n8n-packages/spec/manifest.schema';
import { assignTagToWorkflow, createTag } from '@test-integration/db/tags';
import { createOwnerWithApiKey, createUser } from '@test-integration/db/users';
import { createVariable } from '@test-integration/db/variables';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import type { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionReviewRepository } from '../database/repositories/promotion-review.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { GIT_DEFAULT_COMMIT_EMAIL, GIT_DEFAULT_COMMIT_NAME } from '../constants';
import { PromotionEnvironmentLockService } from '../promotion-environment-lock.service';
import { PromotionEnvironmentsService } from '../promotion-environments.service';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionsService } from '../promotions.service';
import { holdEnvironmentLock } from './utils/environment-lock';
import { createFixtureGit } from './utils/git-remote-fixture';
import { createProjectEnvironment, insertTokenProvider } from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'promote-project-removal-'));
const emptyRemoteSeed = path.join(instanceFolder, 'empty-remote.git');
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
});

const LINKED_EVENT = 'promotion-environment-project-linked';

let remoteRoot: string;
let remoteUrl: string;
let owner: Person;
let orders: Project;
let billing: Project;
let processOrder: WorkflowEntity;
let providerId: string;
let defaultEnvironment: PromotionEnvironment;
let ownPromote: PromotionEnvironment;
let emit: MockInstance<EventService['emit']>;

const linkRepository = () => Container.get(PromotionEnvironmentProjectRepository);
const git = (dir: string) => createFixtureGit(dir);
const head = async (dir = remoteUrl) => (await git(dir).revparse(['main'])).trim();
const refs = async (dir = remoteUrl) => await git(dir).raw(['for-each-ref']);
const commitsSince = async (before: string) =>
	Number((await git(remoteUrl).raw(['rev-list', '--count', `${before}..main`])).trim());
const linkRows = async () =>
	(await linkRepository().find({ order: { projectId: 'ASC', direction: 'ASC' } })).map(
		({ projectId, environmentId, direction }) => ({ projectId, environmentId, direction }),
	);
const linkedEvents = () => emit.mock.calls.filter(([name]) => name === LINKED_EVENT);
const holdDefaultEnvironment = async () =>
	await holdEnvironmentLock(Container.get(PromotionEnvironmentLockService), defaultEnvironment.id);
const branchManifest = async (ref = 'main') =>
	packageManifestSchema.parse(jsonParse(await git(remoteUrl).show([`${ref}:n8n/manifest.json`])));

async function link(environmentId: string, projectId: string) {
	return await server
		.publicApiAgentFor(owner)
		.post(`/promotions/environments/${environmentId}/projects/${projectId}`);
}

async function newRemote(name: string) {
	const dir = path.join(remoteRoot, `${name}.git`);
	await cp(emptyRemoteSeed, dir, { recursive: true });
	return dir;
}

async function pointDefaultEnvironmentAt(dir: string) {
	await Container.get(PromotionEnvironmentRepository).update(defaultEnvironment.id, {
		remote: { schemaVersion: 1, remoteUrl: dir },
	});
}

beforeAll(async () => {
	await initNodeTypes();
	await git(instanceFolder).raw(['init', '--bare', '--initial-branch=main', emptyRemoteSeed]);
});

/**
 * Orders and Billing each have a workflow. Both workflows use one global variable and one tag.
 * The instance Promote environment holds both projects after a baseline instance Promote.
 */
beforeEach(async () => {
	await Container.get(PromotionRunRepository).delete({});
	await linkRepository().delete({});
	await Container.get(PromotionEnvironmentRepository).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await Container.get(SettingsRepository).delete({ key: 'promotions.requireApproval' });
	await testDb.truncate([
		'WorkflowTagMapping',
		'TagEntity',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
		'Variables',
	]);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');

	owner = await createOwnerWithApiKey();
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	orders = await createTeamProject('Orders', owner);
	billing = await createTeamProject('Billing', owner);
	await createVariable('API_URL', 'https://example.com');
	await Container.get(VariablesService).updateCache();
	const variableNames = ['API_URL'];
	processOrder = await buildWorkflowReferencingVariables({
		name: 'Process order',
		project: orders,
		variableNames,
	});
	const sendInvoice = await buildWorkflowReferencingVariables({
		name: 'Send invoice',
		project: billing,
		variableNames,
	});
	const tag = await createTag({ name: 'Shared' }, processOrder);
	await assignTagToWorkflow(tag, sendInvoice);

	remoteRoot = await mkdtemp(path.join(tmpdir(), 'promote-project-removal-remote-'));
	remoteUrl = await newRemote('default');
	providerId = (await insertTokenProvider({ name: 'Default' })).id;
	defaultEnvironment = await Container.get(PromotionEnvironmentRepository).insertEnvironment({
		name: 'Default',
		scope: 'instance',
		providerId,
		remote: { schemaVersion: 1, remoteUrl },
		direction: 'promote',
		settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
	});
	const baseline = await Container.get(PromotionsService).promote(defaultEnvironment.id, owner, {
		commitMessage: 'Baseline',
	});
	expect(baseline.status).toBe('promoted');
	ownPromote = await createProjectEnvironment({
		providerId,
		remoteUrl: path.join(remoteRoot, 'own.git'),
		direction: 'promote',
	});

	emit = vi.spyOn(Container.get(EventService), 'emit');
	emit.mockClear();
}, 60_000);

afterEach(async () => {
	emit?.mockRestore();
	vi.unstubAllEnvs();
	await rm(remoteRoot, { recursive: true, force: true });
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

describe('Linking a project to its own Promote environment', () => {
	it('commits the removal to the base branch of the instance Promote environment, then saves the link', async () => {
		const before = await head();

		const response = await link(ownPromote.id, orders.id);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({ projectId: orders.id, environmentId: ownPromote.id });
		expect(await commitsSince(before)).toBe(1);
		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownPromote.id, direction: 'promote' },
		]);
	});

	it('removes only the folder of the project ID and its manifest entries, also after a rename', async () => {
		const before = await head();
		const baseline = await branchManifest();
		const ordersTarget = baseline.projects?.find(({ id }) => id === orders.id)?.target;
		expect(ordersTarget).toBeDefined();
		const inOrders = (target: string) =>
			target === ordersTarget || target.startsWith(`${ordersTarget}/`);
		const ordersWorkflowIds = new Set(
			(baseline.workflows ?? []).filter(({ target }) => inOrders(target)).map(({ id }) => id),
		);
		expect(baseline.requirements?.variables?.[0]?.usedBy).toHaveLength(2);
		await Container.get(ProjectRepository).update(orders.id, { name: 'Orders renamed' });

		expect((await link(ownPromote.id, orders.id)).status).toBe(200);

		const changes = (await git(remoteUrl).raw(['diff', '--name-status', before, 'main']))
			.trim()
			.split('\n');
		expect(
			await git(remoteUrl).raw([
				'ls-tree',
				'-r',
				'--name-only',
				'main',
				'--',
				`n8n/${ordersTarget}`,
			]),
		).toBe('');
		expect(changes.filter((line) => !line.startsWith(`D\tn8n/${ordersTarget}/`))).toEqual([
			'M\tn8n/manifest.json',
		]);

		const manifest = await branchManifest();
		const sorted = (entries: unknown[] | undefined) =>
			(entries ?? []).map((entry) => JSON.stringify(entry)).sort();
		const collections = [
			'projects',
			'folders',
			'workflows',
			'credentials',
			'dataTables',
			'variables',
			'tags',
		] as const satisfies ReadonlyArray<keyof PackageManifest>;
		for (const collection of collections) {
			expect(sorted(manifest[collection]), collection).toEqual(
				sorted((baseline[collection] ?? []).filter(({ target }) => !inOrders(target))),
			);
		}
		type Rows = Array<{ usedBy: Array<{ kind: string; id: string }> }> | undefined;
		const sortUsedBy = (rows: Rows) =>
			(rows ?? []).map((row) => ({
				...row,
				usedBy: [...row.usedBy].sort((a, b) =>
					`${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
				),
			}));
		const withoutOrders = (rows: Rows) =>
			sortUsedBy(rows)
				.map((row) => ({
					...row,
					usedBy: row.usedBy.filter(
						({ kind, id }) => kind !== 'workflow' || !ordersWorkflowIds.has(id),
					),
				}))
				.filter(({ usedBy }) => usedBy.length > 0);
		const requirementKinds = [
			'credentials',
			'dataTables',
			'workflows',
			'agents',
			'variables',
			'tags',
			'nodeTypes',
		] as const;
		for (const kind of requirementKinds) {
			expect(sorted(sortUsedBy(manifest.requirements?.[kind])), kind).toEqual(
				sorted(withoutOrders(baseline.requirements?.[kind])),
			);
		}
		const billingWorkflowIds = (manifest.workflows ?? []).map(({ id }) => id);
		expect(manifest.requirements?.variables).toEqual([
			expect.objectContaining({
				name: 'API_URL',
				usedBy: [expect.objectContaining({ kind: 'workflow', id: billingWorkflowIds[0] })],
			}),
		]);
	}, 30_000);

	it('commits to the base branch when promotions use a new branch and approval is always required', async () => {
		await Container.get(PromotionEnvironmentRepository).update(defaultEnvironment.id, {
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
		});
		await Container.get(PromotionSettingsService).update(owner, {
			requireApproval: 'alwaysRequired',
		});
		const before = await head();
		const refsBefore = (await refs()).split('\n').length;
		const runs = await Container.get(PromotionRunRepository).count();
		const reviews = await Container.get(PromotionReviewRepository).count();

		expect((await link(ownPromote.id, orders.id)).status).toBe(200);

		expect(await commitsSince(before)).toBe(1);
		expect((await refs()).split('\n')).toHaveLength(refsBefore);
		expect(await Container.get(PromotionRunRepository).count()).toBe(runs);
		expect(await Container.get(PromotionReviewRepository).count()).toBe(reviews);
	}, 30_000);

	it.each([
		{
			actor: 'a person',
			user: async () => owner,
			author: () => ({ name: `${owner.firstName} ${owner.lastName}`, email: owner.email }),
		},
		{
			actor: 'a service account',
			user: async () => await createUser({ kind: 'service', role: GLOBAL_ADMIN_ROLE }),
			author: () => ({ name: GIT_DEFAULT_COMMIT_NAME, email: GIT_DEFAULT_COMMIT_EMAIL }),
		},
	])('commits as $actor and names the project in the message', async ({ user, author }) => {
		await Container.get(PromotionEnvironmentsService).addProject({
			user: await user(),
			environmentId: ownPromote.id,
			projectId: orders.id,
		});

		const [name, email, ...message] = (
			await git(remoteUrl).raw(['log', '-1', '--format=%an%n%ae%n%B', 'main'])
		)
			.trim()
			.split('\n');
		expect({ name, email, message: message.join('\n') }).toEqual({
			...author(),
			message: `Move project "Orders" to its own Promote environment\n\nProject ID: ${orders.id}`,
		});
	});

	it('returns a repeated link without a commit, even while the instance Promote environment is busy', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const after = await head();
		emit.mockClear();
		const release = await holdDefaultEnvironment();

		const again = await link(ownPromote.id, orders.id);
		await release();

		expect(again.status).toBe(200);
		expect(again.body).toEqual({ projectId: orders.id, environmentId: ownPromote.id });
		expect(await head()).toBe(after);
		expect(linkedEvents()).toEqual([]);
	}, 30_000);

	it.each([
		{
			case: 'there is no instance Promote environment',
			setup: async () => {
				await Container.get(PromotionEnvironmentRepository).delete({ id: defaultEnvironment.id });
				return { projectId: orders.id, remote: remoteUrl };
			},
		},
		{
			case: 'the remote is empty',
			setup: async () => {
				const remote = await newRemote('empty');
				await pointDefaultEnvironmentAt(remote);
				return { projectId: orders.id, remote };
			},
		},
		{
			case: 'the remote has no base branch and n8n has no checkout of it',
			setup: async () => {
				const remote = path.join(remoteRoot, 'other-branch.git');
				await git(remoteUrl).raw(['clone', '--bare', remoteUrl, remote]);
				await git(remote).raw(['branch', '-m', 'main', 'release']);
				await pointDefaultEnvironmentAt(remote);
				return { projectId: orders.id, remote };
			},
		},
		{
			case: 'the base branch does not hold the project',
			setup: async () => {
				const shipping = await createTeamProject('Shipping', owner);
				return { projectId: shipping.id, remote: remoteUrl };
			},
		},
	])('saves the link without a commit when $case', async ({ setup }) => {
		const { projectId, remote } = await setup();
		const before = await refs(remote);

		const response = await link(ownPromote.id, projectId);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(await refs(remote)).toBe(before);
		expect(await linkRows()).toEqual([
			{ projectId, environmentId: ownPromote.id, direction: 'promote' },
		]);
		expect(linkedEvents()).toHaveLength(1);
		const [[, payload]] = linkedEvents();
		expect(payload).not.toHaveProperty('instanceEnvironmentId');
		expect(payload).not.toHaveProperty('commitSha');
	});

	it('links to an Apply environment and leaves the instance Promote repository alone, even while it is busy', async () => {
		const ownApply = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'own-apply.git'),
			direction: 'apply',
		});
		const before = await head();
		const release = await holdDefaultEnvironment();

		const response = await link(ownApply.id, orders.id);
		await release();

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownApply.id, direction: 'apply' },
		]);
	});

	it('changes nothing when the link is refused', async () => {
		const otherPromote = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'other.git'),
			direction: 'promote',
		});
		await linkRepository().linkProject(orders.id, otherPromote.id, 'promote');
		const personal = await getPersonalProject(owner);
		const before = await head();
		const rowsBefore = await linkRows();
		emit.mockClear();

		const refusals = [
			{ status: 400, send: async () => await link(ownPromote.id, personal.id) },
			{ status: 400, send: async () => await link(defaultEnvironment.id, billing.id) },
			{ status: 404, send: async () => await link(ownPromote.id, 'doesNotExist') },
			{ status: 404, send: async () => await link(uuidv7(), billing.id) },
			{ status: 409, send: async () => await link(ownPromote.id, orders.id) },
			{ status: 409, send: async () => await link(otherPromote.id, billing.id) },
			{
				status: 403,
				send: async () => {
					// The settings API refuses this while project environments exist, so write the row.
					await Container.get(SettingsRepository).upsertByKey(
						'promotions.projectEnvironments',
						'false',
						false,
						{},
					);
					return await link(ownPromote.id, billing.id);
				},
			},
		];
		for (const { status, send } of refusals) {
			const response = await send();
			expect(response.status, JSON.stringify(response.body)).toBe(status);
		}

		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual(rowsBefore);
		expect(linkedEvents()).toEqual([]);
	});

	it('fails with 423 and changes nothing while another operation holds the instance Promote environment', async () => {
		const before = await head();
		const release = await holdDefaultEnvironment();

		const response = await link(ownPromote.id, orders.id);
		await release();

		expect(response.status).toBe(423);
		expect(response.body.message).toMatch(
			/instance Promote environment\. n8n didn't link the project\./,
		);
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);
	});

	it('fails with 423 and changes nothing while another operation holds the project Promote environment', async () => {
		const before = await head();
		const release = await holdEnvironmentLock(
			Container.get(PromotionEnvironmentLockService),
			ownPromote.id,
		);

		const response = await link(ownPromote.id, orders.id);
		await release();

		expect(response.status).toBe(423);
		expect(response.body.message).not.toMatch(/instance Promote environment/);
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);
	});

	it.each([
		{
			case: 'the remote is not reachable',
			message: /^Could not complete the Git operation/,
			cause: async () => {
				await rename(remoteUrl, `${remoteUrl}.offline`);
				return async () => await rename(`${remoteUrl}.offline`, remoteUrl);
			},
		},
		{
			case: 'the remote rejects the push',
			message:
				/^The Git host rejected the push\. .*base branch of the instance Promote environment\. .*branch protection and push rules.*provider credentials to push/,
			cause: async () => {
				const hook = path.join(remoteUrl, 'hooks', 'pre-receive');
				await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
				return async () => await rm(hook);
			},
		},
	])(
		'fails with the Git error when $case, and links after the cause is fixed',
		async ({ message, cause }) => {
			const before = await head();
			const fix = await cause();

			const response = await link(ownPromote.id, orders.id);
			await fix();

			expect(response.status).toBe(400);
			expect(response.body.message).toMatch(message);
			expect(await head()).toBe(before);
			expect(await linkRows()).toEqual([]);
			expect(linkedEvents()).toEqual([]);

			expect((await link(ownPromote.id, orders.id)).status).toBe(200);
			expect(await commitsSince(before)).toBe(1);
		},
		30_000,
	);

	it.each(['promote', 'apply'] as const)('reports a new %s link once', async (direction) => {
		const environment =
			direction === 'promote'
				? ownPromote
				: await createProjectEnvironment({
						providerId,
						remoteUrl: path.join(remoteRoot, 'own-apply.git'),
						direction,
					});

		expect((await link(environment.id, orders.id)).status).toBe(200);

		expect(linkedEvents()).toEqual([
			[
				LINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: environment.id,
					environmentName: environment.name,
					direction,
					projectId: orders.id,
					...(direction === 'promote' && {
						instanceEnvironmentId: defaultEnvironment.id,
						commitSha: await head(),
					}),
				},
			],
		]);
	});
});

describe("Promote of a project into the project's own Promote environment", () => {
	it("promotes a selection into the empty repository of the project's own Promote environment and leaves the instance Promote repository unchanged", async () => {
		const ownRemote = await newRemote('own');
		expect(await refs(ownRemote)).toBe('');
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const instanceHead = await head();

		const response = await server
			.publicApiAgentFor(owner)
			.post(`/promotions/projects/${orders.id}/promote`)
			.send({ workflowIds: [processOrder.id], commitMessage: 'Promote orders' });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toMatchObject({ status: 'promoted', git: { branchName: 'main' } });
		expect((await git(ownRemote).raw(['rev-list', '--count', 'main'])).trim()).toBe('1');
		const manifest = packageManifestSchema.parse(
			jsonParse(await git(ownRemote).show(['main:n8n/manifest.json'])),
		);
		expect(manifest.projects?.map(({ id }) => id)).toEqual([orders.id]);
		expect(manifest.workflows?.map(({ id }) => id)).toEqual([processOrder.id]);
		expect(await head()).toBe(instanceHead);
	});

	it('promotes into the instance Promote repository while project environments are off, even with a stored link', async () => {
		const ownRemote = await newRemote('own');
		await linkRepository().linkProject(orders.id, ownPromote.id, 'promote');
		// The settings API refuses this while project environments exist, so write the row.
		await Container.get(SettingsRepository).upsertByKey(
			'promotions.projectEnvironments',
			'false',
			false,
			{},
		);
		const instanceHead = await head();

		const response = await server
			.publicApiAgentFor(owner)
			.post(`/promotions/projects/${orders.id}/promote`)
			.send({ workflowIds: [processOrder.id], commitMessage: 'Promote orders' });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toMatchObject({ status: 'promoted' });
		expect(await commitsSince(instanceHead)).toBe(1);
		expect(await refs(ownRemote)).toBe('');
	});
});
