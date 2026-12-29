import {
	PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE,
	type PromotionReviewState,
} from '@n8n/api-types';
import { LockService } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Person, Project, WorkflowEntity } from '@n8n/db';
import {
	GLOBAL_ADMIN_ROLE,
	ProjectRepository,
	SettingsRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync } from 'node:fs';
import { cp, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { v7 as uuidv7 } from 'uuid';
import { onTestFinished, type MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { buildWorkflowReferencingVariables } from '@/modules/n8n-packages/__tests__/utils/test-builders';
import type { PackageManifest } from '@/modules/n8n-packages';
import { assignTagToWorkflow, createTag } from '@test-integration/db/tags';
import {
	createAdminWithApiKey,
	createOwnerWithApiKey,
	createUser,
} from '@test-integration/db/users';
import { createVariable } from '@test-integration/db/variables';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionReviewRepository } from '../database/repositories/promotion-review.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { GIT_DEFAULT_COMMIT_EMAIL, GIT_DEFAULT_COMMIT_NAME } from '../constants';
import { DerivedPackageReader } from '../derived-package';
import { commitFileSource } from '../git-commit-package-reader';
import {
	PromotionEnvironmentLockService,
	promotionEnvironmentLockKey,
} from '../promotion-environment-lock.service';
import { PromotionEnvironmentsService } from '../promotion-environments.service';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionsGitService } from '../promotions-git.service';
import { PromotionsService } from '../promotions.service';
import { holdEnvironmentLock } from './utils/environment-lock';
import { createFixtureGit } from './utils/git-remote-fixture';
import {
	createProjectEnvironment,
	giveGenericGitReviews,
	insertTokenProvider,
} from './utils/promotion-fixtures';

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
const NOT_REMOVED_WARNING = {
	message:
		'The Git host rejected the push to the base branch of this Promote environment, for example because the branch is protected. n8n made the change, but the repository of this environment still holds the files of the project. Remove them by hand if needed.',
};
const UNLINKED_EVENT = 'promotion-environment-project-unlinked';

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
const environmentRows = () => Container.get(DataSource).getRepository(PromotionEnvironment);
const git = (dir: string) => createFixtureGit(dir);
const head = async (dir = remoteUrl) => (await git(dir).revparse(['main'])).trim();
const refs = async (dir = remoteUrl) => await git(dir).raw(['for-each-ref']);
const holdsProject = async (dir: string, projectId: string) =>
	(await git(dir).raw(['ls-tree', '-r', '--name-only', 'main', '--', 'n8n/'])).includes(projectId);
const lastCommitMessage = async (dir: string) =>
	(await git(dir).raw(['log', '-1', '--format=%B', 'main'])).trim();
const commitsSince = async (before: string, dir = remoteUrl) =>
	Number((await git(dir).raw(['rev-list', '--count', `${before}..main`])).trim());
const linkRows = async () =>
	(await linkRepository().find({ order: { projectId: 'ASC', direction: 'ASC' } })).map(
		({ projectId, environmentId, direction }) => ({ projectId, environmentId, direction }),
	);
const linkedEvents = () => emit.mock.calls.filter(([name]) => name === LINKED_EVENT);
const unlinkedEvents = () => emit.mock.calls.filter(([name]) => name === UNLINKED_EVENT);
const promotionEvents = () =>
	emit.mock.calls.map(([name]) => name).filter((name) => name.startsWith('promotion-'));
const holdDefaultEnvironment = async () =>
	await holdEnvironmentLock(Container.get(PromotionEnvironmentLockService), defaultEnvironment.id);
/**
 * The committed tree holds only the entity files, never a `manifest.json`. The package is
 * derived from those files, exactly like a reader of the branch does.
 */
const branchManifest = async (ref = 'main', dir = remoteUrl): Promise<PackageManifest> => {
	const entries = (await git(dir).raw(['ls-tree', '-r', '--name-only', ref, '--', 'n8n/']))
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const files = new Map<string, Buffer>();
	for (const entry of entries) {
		const content = await git(dir).raw(['show', `${ref}:${entry}`]);
		// Package paths are relative to the `n8n/` package root.
		files.set(entry.replace(/^n8n\//, ''), Buffer.from(content));
	}
	const derived = await Container.get(DerivedPackageReader).read(commitFileSource(files));
	if (!derived) throw new Error('No package derived from the committed tree');
	return derived.manifest;
};

function abortableLease(environmentId: () => string, abort: AbortSignal) {
	const lockService = Container.get(LockService);
	const withLease = lockService.withLease.bind(lockService);
	const spy = vi
		.spyOn(lockService, 'withLease')
		.mockImplementation(
			async (namespace, key, fn, options) =>
				await withLease(
					namespace,
					key,
					async (signal) =>
						await fn(
							key === promotionEnvironmentLockKey(environmentId())
								? AbortSignal.any([signal, abort])
								: signal,
						),
					options,
				),
		);
	return () => spy.mockRestore();
}

async function link(environmentId: string, projectId: string) {
	return await server
		.publicApiAgentFor(owner)
		.post(`/promotions/environments/${environmentId}/projects/${projectId}`);
}

async function unlink(environmentId: string, projectId: string, user: Person = owner) {
	return await server
		.publicApiAgentFor(user)
		.delete(`/promotions/environments/${environmentId}/projects/${projectId}`);
}

async function deleteEnvironment(environmentId: string) {
	return await server.publicApiAgentFor(owner).delete(`/promotions/environments/${environmentId}`);
}

async function linkAndPromoteOrders() {
	const ownRemote = await newRemote('own');
	expect((await link(ownPromote.id, orders.id)).status).toBe(200);
	const promoted = await server
		.publicApiAgentFor(owner)
		.post(`/promotions/projects/${orders.id}/promote`)
		.send({ workflowIds: [processOrder.id], commitMessage: 'Promote orders' });
	expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
	return ownRemote;
}

async function insertHoldingReview(
	environmentId: string,
	state: PromotionReviewState,
	projectIds?: string[],
) {
	const review = await Container.get(PromotionReviewRepository).insertReview({
		id: uuidv7(),
		environmentId,
		projectId: null,
		type: 'gitlab',
		remoteReviewId: `7!${uuidv7()}`,
		createdById: owner.id,
	});
	await Container.get(PromotionReviewRepository).update(review.id, { state });
	await Container.get(PromotionRunRepository).insertRun({
		environmentId,
		createdById: owner.id,
		direction: 'promote',
		type: 'git',
		details: {
			schemaVersion: 1,
			branchName: 'n8n-promotion/1',
			commitSha: 'a'.repeat(40),
			...(projectIds && { contents: { projectIds } }),
		},
		reviewId: review.id,
	});
	return review;
}

async function newRemote(name: string) {
	const dir = path.join(remoteRoot, `${name}.git`);
	await cp(emptyRemoteSeed, dir, { recursive: true });
	return dir;
}

async function pointDefaultEnvironmentAt(dir: string) {
	await environmentRows().update(defaultEnvironment.id, {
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
	await Container.get(PromotionReviewRepository).delete({});
	await linkRepository().delete({});
	await environmentRows().delete({});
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
	defaultEnvironment = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
		{
			name: 'Default',
			scope: 'instance',
			providerId,
			remote: { schemaVersion: 1, remoteUrl },
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
		},
		{},
	);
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
		// The branch has no manifest. The removal of the project deletes only its folder.
		expect(changes.filter((line) => !line.startsWith(`D\tn8n/${ordersTarget}/`))).toEqual([]);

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
		onTestFinished(giveGenericGitReviews());
		await environmentRows().update(defaultEnvironment.id, {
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
			message: `Remove project "Orders" from this Promote environment\n\nProject ID: ${orders.id}`,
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
				await environmentRows().delete({ id: defaultEnvironment.id });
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
			{
				status: 409,
				message: /already has a linked project/,
				send: async () => await link(otherPromote.id, billing.id),
			},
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
		for (const refusal of refusals) {
			const response = await refusal.send();
			expect(response.status, JSON.stringify(response.body)).toBe(refusal.status);
			if (refusal.message) expect(response.body.message).toMatch(refusal.message);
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
		expect(response.body.message).toMatch(
			/^Another promotion operation is running for this environment\./,
		);
		expect(response.body.message).not.toMatch(/instance Promote environment/);
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);
	});

	it('fails and saves nothing when another Git error occurs, and links after the cause is fixed', async () => {
		const gitService = Container.get(PromotionsGitService);
		const commitAndPush = gitService.commitAndPush.bind(gitService);
		let concurrent = '';
		vi.spyOn(gitService, 'commitAndPush').mockImplementationOnce(async (...args) => {
			const tree = (await git(remoteUrl).raw(['rev-parse', 'main^{tree}'])).trim();
			concurrent = (
				await createFixtureGit(remoteUrl, {
					config: ['user.name=n8n test', 'user.email=n8n-test@example.com'],
				}).raw(['commit-tree', tree, '-p', 'main', '-m', 'Concurrent'])
			).trim();
			await git(remoteUrl).raw(['update-ref', 'refs/heads/main', concurrent]);
			return await commitAndPush(...args);
		});

		const response = await link(ownPromote.id, orders.id);

		expect(response.status).toBe(400);
		expect(response.body.message).toMatch(
			/^The branch on the Git host has changes that n8n does not have yet/,
		);
		expect(await head()).toBe(concurrent);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);

		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		expect(await commitsSince(concurrent)).toBe(1);
	}, 30_000);

	it('saves the link with a warning when the Git host refuses the push, and the next Promote of the default environment removes the project', async () => {
		const before = await head();
		const hook = path.join(remoteUrl, 'hooks', 'pre-receive');
		await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

		const response = await link(ownPromote.id, orders.id);
		await rm(hook);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({
			projectId: orders.id,
			environmentId: ownPromote.id,
			warnings: [
				{
					message: expect.stringMatching(
						/^The Git host rejected the push to the base branch of the default Promote environment, .*still holds the project\. The next Promote of the default environment includes its removal\.$/,
					),
				},
			],
		});
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([
			{ projectId: orders.id, environmentId: ownPromote.id, direction: 'promote' },
		]);
		expect(linkedEvents()).toHaveLength(1);
		expect(linkedEvents()[0][1]).not.toHaveProperty('commitSha');
		expect(linkedEvents()[0][1]).not.toHaveProperty('instanceEnvironmentId');

		const promoted = await Container.get(PromotionsService).promote(defaultEnvironment.id, owner, {
			commitMessage: 'Next',
		});
		expect(promoted.status).toBe('promoted');
		const manifest = await branchManifest();
		expect(manifest.projects?.map(({ id }) => id)).toEqual([billing.id]);
	}, 30_000);

	it('reports a new link once', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);

		expect(linkedEvents()).toEqual([
			[
				LINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: ownPromote.id,
					environmentName: ownPromote.name,
					direction: 'promote',
					projectId: orders.id,
					instanceEnvironmentId: defaultEnvironment.id,
					commitSha: await head(),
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
		// The promote writes no committed manifest; the package is derived from the entity files.
		await expect(git(ownRemote).show(['main:n8n/manifest.json'])).rejects.toThrow();
		const manifest = await branchManifest('main', ownRemote);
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
		// The baseline already committed this workflow to the instance repository. Change it, so the
		// derived package is different from the branch and the promote has a change to commit.
		await Container.get(WorkflowRepository).update(processOrder.id, { name: 'Process order v2' });
		const instanceHead = await head();

		const response = await server
			.publicApiAgentFor(owner)
			.post(`/promotions/projects/${orders.id}/promote`)
			.send({ workflowIds: [processOrder.id], commitMessage: 'Promote orders' });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toMatchObject({ status: 'promoted' });
		// The commit lands on the instance repository, and the linked project remote stays empty.
		expect(await commitsSince(instanceHead)).toBe(1);
		expect(await refs(ownRemote)).toBe('');
	});
});

describe('Link checks on the target project environment and on open reviews', () => {
	it('refuses a Promote link while an open review of the default Promote environment holds the project', async () => {
		await insertHoldingReview(defaultEnvironment.id, 'open', [orders.id]);
		const before = await head();

		const response = await link(ownPromote.id, orders.id);

		expect(response.status).toBe(409);
		expect(response.body).toEqual({
			message: 'Orders has open promotion reviews in Default. Close them, then try again.',
			meta: { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE },
		});
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([]);
		expect(linkedEvents()).toEqual([]);
	});

	it('fails with 404 before any commit when the target environment is deleted before the link starts', async () => {
		const environmentLock = Container.get(PromotionEnvironmentLockService);
		const run = environmentLock.run.bind(environmentLock);
		vi.spyOn(environmentLock, 'run').mockImplementation(async (environmentId, fn) => {
			if (environmentId === ownPromote.id) {
				await Container.get(PromotionEnvironmentRepository).deleteEnvironment(ownPromote.id, {});
			}
			return await run(environmentId, fn);
		});
		const before = await head();

		const response = await link(ownPromote.id, orders.id);
		vi.mocked(environmentLock.run).mockRestore();

		expect(response.status).toBe(404);
		expect(await head()).toBe(before);
		expect(await linkRows()).toEqual([]);
	});

	it('refuses a delete of the target environment with 423 while the link runs', async () => {
		const linkProject = linkRepository().linkProject.bind(linkRepository());
		let deleteStatus: number | undefined;
		const spy = vi.spyOn(linkRepository(), 'linkProject').mockImplementation(async (...args) => {
			deleteStatus = (await deleteEnvironment(ownPromote.id)).status;
			return await linkProject(...args);
		});

		const response = await link(ownPromote.id, orders.id);
		spy.mockRestore();

		expect(deleteStatus).toBe(423);
		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(
			await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
		).toEqual(new Set([ownPromote.id]));
	});
});

describe('Unlinking a project from its own environment', () => {
	it('removes the project from the repository with one commit, deletes the link and reports the unlink with the commit', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const admin = await createAdminWithApiKey();
		const before = await head(ownRemote);
		emit.mockClear();

		const response = await unlink(ownPromote.id, orders.id, admin);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({});
		expect(await commitsSince(before, ownRemote)).toBe(1);
		expect(await holdsProject(ownRemote, orders.id)).toBe(false);
		expect(await lastCommitMessage(ownRemote)).toBe(
			`Remove project "Orders" from this Promote environment\n\nProject ID: ${orders.id}`,
		);
		expect(await linkRows()).toEqual([]);
		expect(unlinkedEvents()).toEqual([
			[
				UNLINKED_EVENT,
				{
					user: expect.objectContaining({ id: admin.id }),
					environmentId: ownPromote.id,
					environmentName: ownPromote.name,
					direction: 'promote',
					projectId: orders.id,
					commitSha: await head(ownRemote),
				},
			],
		]);
	}, 60_000);

	it('fails with 423 and keeps the link while another operation holds the project environment', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const rows = await linkRows();
		const release = await holdEnvironmentLock(
			Container.get(PromotionEnvironmentLockService),
			ownPromote.id,
		);

		const response = await unlink(ownPromote.id, orders.id);
		await release();

		expect(response.status).toBe(423);
		expect(response.body.message).toBe(
			'Another promotion operation is running for this environment. Try again when it finishes.',
		);
		expect(await linkRows()).toEqual(rows);
		expect(unlinkedEvents()).toEqual([]);
	});

	it('fails with 409, keeps the link and writes nothing to Git when a review opens before the unlink takes the lock', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const before = await head(ownRemote);
		const rows = await linkRows();
		emit.mockClear();
		const environmentLock = Container.get(PromotionEnvironmentLockService);
		const run = environmentLock.run.bind(environmentLock);
		const spy = vi.spyOn(environmentLock, 'run').mockImplementation(async (environmentId, fn) => {
			if (environmentId === ownPromote.id) {
				await insertHoldingReview(ownPromote.id, 'open', [orders.id]);
			}
			return await run(environmentId, fn);
		});

		const response = await unlink(ownPromote.id, orders.id);
		spy.mockRestore();

		expect(response.status, JSON.stringify(response.body)).toBe(409);
		expect(await linkRows()).toEqual(rows);
		expect(unlinkedEvents()).toEqual([]);
		expect(await head(ownRemote)).toBe(before);
		expect(await holdsProject(ownRemote, orders.id)).toBe(true);
	});

	it('fails with 503 and keeps the link when the lock is lost before the delete', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const rows = await linkRows();
		emit.mockClear();
		const controller = new AbortController();
		const restoreLease = abortableLease(() => ownPromote.id, controller.signal);
		const reviews = Container.get(PromotionReviewRepository);
		const findOpen = reviews.findOpenByEnvironmentId.bind(reviews);
		const reviewSpy = vi
			.spyOn(reviews, 'findOpenByEnvironmentId')
			.mockImplementation(async (environmentId) => {
				const open = await findOpen(environmentId);
				controller.abort();
				return open;
			});

		const response = await unlink(ownPromote.id, orders.id);
		restoreLease();
		reviewSpy.mockRestore();

		expect(response.status).toBe(503);
		expect(response.body.message).toBe(
			"The operation stopped before it made any changes. n8n couldn't confirm that no other operation is running on this environment. Try again.",
		);
		expect(await linkRows()).toEqual(rows);
		expect(unlinkedEvents()).toEqual([]);
	});

	it('answers 200 without contacting Git when another request unlinked the project before the unlink takes the lock', async () => {
		const ownRemote = await linkAndPromoteOrders();
		emit.mockClear();
		const environmentLock = Container.get(PromotionEnvironmentLockService);
		const run = environmentLock.run.bind(environmentLock);
		const spy = vi.spyOn(environmentLock, 'run').mockImplementation(async (environmentId, fn) => {
			if (environmentId === ownPromote.id) {
				await linkRepository().unlinkProject(orders.id, ownPromote.id);
			}
			return await run(environmentId, fn);
		});
		await rename(ownRemote, `${ownRemote}.offline`);

		const response = await unlink(ownPromote.id, orders.id);
		spy.mockRestore();
		await rename(`${ownRemote}.offline`, ownRemote);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({});
		expect(await linkRows()).toEqual([]);
		expect(unlinkedEvents()).toEqual([]);
	}, 60_000);

	it('fails with 409 without contacting Git when the project moved to another environment before the unlink takes the lock', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const otherPromote = await createProjectEnvironment({
			providerId,
			remoteUrl: path.join(remoteRoot, 'other.git'),
			direction: 'promote',
		});
		emit.mockClear();
		const environmentLock = Container.get(PromotionEnvironmentLockService);
		const run = environmentLock.run.bind(environmentLock);
		const spy = vi.spyOn(environmentLock, 'run').mockImplementation(async (environmentId, fn) => {
			if (environmentId === ownPromote.id) {
				await linkRepository().unlinkProject(orders.id, ownPromote.id);
				await linkRepository().linkProject(orders.id, otherPromote.id, 'promote');
			}
			return await run(environmentId, fn);
		});
		await rename(ownRemote, `${ownRemote}.offline`);

		const response = await unlink(ownPromote.id, orders.id);
		spy.mockRestore();
		await rename(`${ownRemote}.offline`, ownRemote);

		expect(response.status, JSON.stringify(response.body)).toBe(409);
		expect(unlinkedEvents()).toEqual([]);
	}, 60_000);

	it('unlinks from an Apply environment and writes nothing to Git, even while another operation holds the environment', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const ownApply = await createProjectEnvironment({
			providerId,
			remoteUrl: ownRemote,
			direction: 'apply',
		});
		await linkRepository().linkProject(orders.id, ownApply.id, 'apply');
		const before = await head(ownRemote);
		emit.mockClear();
		const release = await holdEnvironmentLock(
			Container.get(PromotionEnvironmentLockService),
			ownApply.id,
		);

		const response = await unlink(ownApply.id, orders.id);
		await release();

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({});
		expect(await head(ownRemote)).toBe(before);
		expect(await holdsProject(ownRemote, orders.id)).toBe(true);
		expect(await linkRows()).toEqual([
			expect.objectContaining({ projectId: orders.id, environmentId: ownPromote.id }),
		]);
		expect(unlinkedEvents()).toEqual([
			[
				UNLINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: ownApply.id,
					environmentName: ownApply.name,
					direction: 'apply',
					projectId: orders.id,
				},
			],
		]);
	}, 60_000);

	it('answers 200 without warnings for a project that is not linked and reports no unlink', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const rows = await linkRows();
		emit.mockClear();

		const response = await unlink(ownPromote.id, billing.id);

		expect(response.status).toBe(200);
		expect(response.body).toEqual({});
		expect(await linkRows()).toEqual(rows);
		expect(unlinkedEvents()).toEqual([]);
	}, 60_000);

	it('keeps the link when n8n cannot read the open reviews', async () => {
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		const rows = await linkRows();
		emit.mockClear();
		vi.spyOn(
			Container.get(PromotionReviewRepository),
			'findOpenByEnvironmentId',
		).mockRejectedValueOnce(new Error('connection lost'));

		const response = await unlink(ownPromote.id, orders.id);

		expect(response.status).toBe(500);
		expect(await linkRows()).toEqual(rows);
		expect(unlinkedEvents()).toEqual([]);
	});

	it.each([
		{
			case: 'an open review whose run lists the project',
			state: 'open',
			projects: 'orders',
			status: 409,
		},
		{
			case: 'a review with changes requested whose run has no project list',
			state: 'changes_requested',
			projects: 'all',
			status: 409,
		},
		{
			case: 'an open review whose run lists another project',
			state: 'open',
			projects: 'billing',
			status: 200,
		},
		{
			case: 'a merged review whose run lists the project',
			state: 'merged',
			projects: 'orders',
			status: 200,
		},
	] as const)(
		'answers $status for $case, from the review records of n8n only',
		async ({ state, projects, status }) => {
			await newRemote('own');
			expect((await link(ownPromote.id, orders.id)).status).toBe(200);
			await insertHoldingReview(
				ownPromote.id,
				state,
				projects === 'all' ? undefined : [projects === 'orders' ? orders.id : billing.id],
			);
			const rows = await linkRows();
			emit.mockClear();

			const response = await unlink(ownPromote.id, orders.id);

			expect(response.status, JSON.stringify(response.body)).toBe(status);
			if (status === 409) {
				expect(response.body).toEqual({
					message: `Orders has open promotion reviews in ${ownPromote.name}. Close them, then try again.`,
					meta: { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE },
				});
				expect(await linkRows()).toEqual(rows);
				expect(unlinkedEvents()).toEqual([]);
			} else {
				expect(await linkRows()).toEqual([]);
				expect(unlinkedEvents()).toHaveLength(1);
			}
		},
	);
});

describe('A failure after the pushed link removal', () => {
	it.each([
		{ lease: 'target', leaseEnvironmentId: () => ownPromote.id },
		{ lease: 'instance', leaseEnvironmentId: () => defaultEnvironment.id },
	])(
		'says so when the $lease lock is lost after the push, and a retry links without a second commit',
		async ({ leaseEnvironmentId }) => {
			const before = await head();
			const controller = new AbortController();
			const restoreLease = abortableLease(leaseEnvironmentId, controller.signal);
			const gitService = Container.get(PromotionsGitService);
			const commitAndPush = gitService.commitAndPush.bind(gitService);
			const pushSpy = vi.spyOn(gitService, 'commitAndPush').mockImplementation(async (input) => {
				const result = await commitAndPush(input);
				controller.abort();
				return result;
			});

			const response = await link(ownPromote.id, orders.id);
			restoreLease();
			pushSpy.mockRestore();

			expect(response.status).toBe(503);
			expect(response.body.message).toBe(
				"n8n removed the project from the default Promote environment, but didn't save the link, because it couldn't confirm that no other operation is running. Link the project again.",
			);
			expect(await linkRows()).toEqual([]);

			expect((await link(ownPromote.id, orders.id)).status).toBe(200);
			expect(await commitsSince(before)).toBe(1);
		},
		60_000,
	);

	it('says so when the database write fails after the push, and a retry links without a second commit', async () => {
		const before = await head();
		vi.spyOn(linkRepository(), 'linkProject').mockRejectedValueOnce(new Error('connection lost'));

		const response = await link(ownPromote.id, orders.id);

		expect(response.status).toBe(500);
		expect(response.body.message).toBe(
			"n8n pushed the commit that removes the project from the default Promote environment, but couldn't save the link. Link the project again.",
		);
		expect(await linkRows()).toEqual([]);

		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		expect(await commitsSince(before)).toBe(1);
	}, 60_000);
});

describe('Deleting a project environment with a linked project', () => {
	it('removes the project from the repository of a Promote environment, then deletes the environment and reports the unlink with the commit', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const before = await head(ownRemote);
		emit.mockClear();

		const response = await deleteEnvironment(ownPromote.id);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({});
		expect(await commitsSince(before, ownRemote)).toBe(1);
		expect(await holdsProject(ownRemote, orders.id)).toBe(false);
		expect(await lastCommitMessage(ownRemote)).toBe(
			`Remove project "Orders" from this Promote environment\n\nProject ID: ${orders.id}`,
		);
		expect(await linkRows()).toEqual([]);
		expect(promotionEvents()).toEqual(['promotion-environment-deleted', UNLINKED_EVENT]);
		expect(unlinkedEvents()).toEqual([
			[
				UNLINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: ownPromote.id,
					environmentName: ownPromote.name,
					direction: 'promote',
					projectId: orders.id,
					commitSha: await head(ownRemote),
				},
			],
		]);
	}, 60_000);

	it('deletes an Apply environment with its link and commits nothing', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const ownApply = await createProjectEnvironment({
			providerId,
			remoteUrl: ownRemote,
			direction: 'apply',
		});
		await linkRepository().linkProject(orders.id, ownApply.id, 'apply');
		const before = await head(ownRemote);
		emit.mockClear();

		const response = await deleteEnvironment(ownApply.id);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({});
		expect(await head(ownRemote)).toBe(before);
		expect(await holdsProject(ownRemote, orders.id)).toBe(true);
		expect(await linkRows()).toEqual([
			expect.objectContaining({ projectId: orders.id, environmentId: ownPromote.id }),
		]);
		expect(unlinkedEvents()).toEqual([
			[
				UNLINKED_EVENT,
				{
					user: expect.objectContaining({ id: owner.id }),
					environmentId: ownApply.id,
					environmentName: ownApply.name,
					direction: 'apply',
					projectId: orders.id,
				},
			],
		]);
	}, 60_000);

	it.each([
		{
			case: 'refuses the delete while an open review holds the linked project',
			projects: 'orders',
			status: 409,
		},
		{
			case: 'deletes and closes an open review that holds another project',
			projects: 'billing',
			status: 200,
		},
	] as const)('$case', async ({ projects, status }) => {
		const ownRemote = await linkAndPromoteOrders();
		const before = await head(ownRemote);
		const review = await insertHoldingReview(ownPromote.id, 'open', [
			projects === 'orders' ? orders.id : billing.id,
		]);
		const rows = await linkRows();
		emit.mockClear();

		const response = await deleteEnvironment(ownPromote.id);

		expect(response.status, JSON.stringify(response.body)).toBe(status);
		const { state } = await Container.get(PromotionReviewRepository).findOneByOrFail({
			id: review.id,
		});
		if (status === 409) {
			expect(response.body.message).toBe(
				`Orders has open promotion reviews in ${ownPromote.name}. Close them, then try again.`,
			);
			expect(
				await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
			).toEqual(new Set([ownPromote.id]));
			expect(await linkRows()).toEqual(rows);
			expect(state).toBe('open');
			expect(promotionEvents()).toEqual([]);
			expect(await head(ownRemote)).toBe(before);
			expect(await holdsProject(ownRemote, orders.id)).toBe(true);
		} else {
			expect(state).toBe('closed');
		}
	});
});

describe('A project leaves a Promote environment whose repository does not take the removal', () => {
	const rejectPushes = async (dir: string) => {
		const hook = path.join(dir, 'hooks', 'pre-receive');
		await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		return async () => await rm(hook);
	};

	const takeOffline = async (dir: string) => {
		await rename(dir, `${dir}.offline`);
		return async () => await rename(`${dir}.offline`, dir);
	};

	it('removes the project with a warning when the Git host rejects the push, and the repository still holds it', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const before = await head(ownRemote);
		emit.mockClear();
		const fix = await rejectPushes(ownRemote);

		const response = await unlink(ownPromote.id, orders.id);
		await fix();

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({ warnings: [NOT_REMOVED_WARNING] });
		expect(await head(ownRemote)).toBe(before);
		expect(await holdsProject(ownRemote, orders.id)).toBe(true);
		expect(await linkRows()).toEqual([]);
		expect(unlinkedEvents()).toEqual([
			[UNLINKED_EVENT, expect.not.objectContaining({ commitSha: expect.anything() })],
		]);
	}, 60_000);

	it('removes the environment with a warning when the Git host rejects the push, and the repository still holds the project', async () => {
		const ownRemote = await linkAndPromoteOrders();
		const before = await head(ownRemote);
		emit.mockClear();
		const fix = await rejectPushes(ownRemote);

		const response = await deleteEnvironment(ownPromote.id);
		await fix();

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({ warnings: [NOT_REMOVED_WARNING] });
		expect(await head(ownRemote)).toBe(before);
		expect(await holdsProject(ownRemote, orders.id)).toBe(true);
		expect(
			await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
		).toEqual(new Set());
		expect(unlinkedEvents()).toEqual([
			[UNLINKED_EVENT, expect.not.objectContaining({ commitSha: expect.anything() })],
		]);
	}, 60_000);

	it.each([
		{ action: 'Remove project', run: async () => await unlink(ownPromote.id, orders.id) },
		{ action: 'Remove environment', run: async () => await deleteEnvironment(ownPromote.id) },
	])(
		'$action fails and changes nothing when the repository is not reachable, and a retry removes the project',
		async ({ run }) => {
			const ownRemote = await linkAndPromoteOrders();
			const before = await head(ownRemote);
			emit.mockClear();
			const fix = await takeOffline(ownRemote);

			const failed = await run();
			await fix();

			expect(failed.status, JSON.stringify(failed.body)).toBe(400);
			expect(await head(ownRemote)).toBe(before);
			expect(await linkRows()).toContainEqual(
				expect.objectContaining({ environmentId: ownPromote.id }),
			);
			expect(unlinkedEvents()).toEqual([]);

			const retried = await run();

			expect(retried.status, JSON.stringify(retried.body)).toBe(200);
			expect(retried.body).toEqual({});
			expect(await holdsProject(ownRemote, orders.id)).toBe(false);
		},
		60_000,
	);
});

describe('A failure after the pushed removal from the repository of a Promote environment', () => {
	const actions = [
		{
			action: 'Remove project',
			run: async () => await unlink(ownPromote.id, orders.id),
			kept: async () =>
				expect((await linkRows()).map(({ projectId }) => projectId)).toContain(orders.id),
			gone: async () =>
				expect((await linkRows()).map(({ projectId }) => projectId)).not.toContain(orders.id),
			lockLost:
				"n8n removed the project from the repository of this Promote environment, but didn't remove it from the environment, because it couldn't confirm that no other operation is running. Remove the project again.",
			failed:
				"n8n pushed the commit that removes the project from the repository of this Promote environment, but couldn't remove it from the environment. Remove the project again.",
			failWrite: () =>
				vi
					.spyOn(linkRepository(), 'unlinkProject')
					.mockRejectedValueOnce(new Error('connection lost')),
		},
		{
			action: 'Remove environment',
			run: async () => await deleteEnvironment(ownPromote.id),
			kept: async () =>
				expect(
					await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
				).toEqual(new Set([ownPromote.id])),
			gone: async () =>
				expect(
					await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
				).toEqual(new Set()),
			lockLost:
				"n8n removed the project from the repository of this Promote environment, but didn't remove the environment, because it couldn't confirm that no other operation is running. Remove the environment again.",
			failed:
				"n8n pushed the commit that removes the project from the repository of this Promote environment, but couldn't remove the environment. Remove the environment again.",
			failWrite: () =>
				vi
					.spyOn(Container.get(PromotionEnvironmentRepository), 'deleteEnvironment')
					.mockRejectedValueOnce(new Error('connection lost')),
		},
	];

	it.each(actions)(
		'$action says so when the lock is lost after the push, and a retry finishes without a second commit',
		async ({ run, kept, gone, lockLost }) => {
			const ownRemote = await linkAndPromoteOrders();
			const before = await head(ownRemote);
			const controller = new AbortController();
			const restoreLease = abortableLease(() => ownPromote.id, controller.signal);
			const gitService = Container.get(PromotionsGitService);
			const commitAndPush = gitService.commitAndPush.bind(gitService);
			const pushSpy = vi.spyOn(gitService, 'commitAndPush').mockImplementation(async (input) => {
				const result = await commitAndPush(input);
				controller.abort();
				return result;
			});

			const response = await run();
			restoreLease();
			pushSpy.mockRestore();

			expect(response.status).toBe(503);
			expect(response.body.message).toBe(lockLost);
			await kept();
			expect(await commitsSince(before, ownRemote)).toBe(1);
			expect(await holdsProject(ownRemote, orders.id)).toBe(false);
			const pushed = await head(ownRemote);

			const retry = await run();
			expect(retry.status, JSON.stringify(retry.body)).toBe(200);
			expect(retry.body).toEqual({});
			expect(await head(ownRemote)).toBe(pushed);
			await gone();
		},
		60_000,
	);

	it('Remove environment stops with 503 and keeps the environment when the lock is lost during a removal that pushes nothing', async () => {
		await newRemote('own');
		expect((await link(ownPromote.id, orders.id)).status).toBe(200);
		emit.mockClear();
		const controller = new AbortController();
		const restoreLease = abortableLease(() => ownPromote.id, controller.signal);
		const gitService = Container.get(PromotionsGitService);
		const prepare = gitService.prepareCheckoutForPromotion.bind(gitService);
		const prepareSpy = vi
			.spyOn(gitService, 'prepareCheckoutForPromotion')
			.mockImplementation(async (checkout) => {
				try {
					return await prepare(checkout);
				} finally {
					controller.abort();
				}
			});

		const response = await deleteEnvironment(ownPromote.id);
		restoreLease();
		prepareSpy.mockRestore();

		expect(response.status, JSON.stringify(response.body)).toBe(503);
		expect(response.body.message).toBe(
			"The operation stopped before it made any changes. n8n couldn't confirm that no other operation is running on this environment. Try again.",
		);
		expect(
			await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
		).toEqual(new Set([ownPromote.id]));
		expect(unlinkedEvents()).toEqual([]);
	}, 60_000);

	it('Remove environment stops with 503 and keeps the environment when the lock is lost while n8n reads an empty list of links', async () => {
		emit.mockClear();
		const controller = new AbortController();
		const restoreLease = abortableLease(() => ownPromote.id, controller.signal);
		const links = linkRepository();
		const findLinks = links.findLinksByEnvironmentIds.bind(links);
		const linksSpy = vi
			.spyOn(links, 'findLinksByEnvironmentIds')
			.mockImplementation(async (...args) => {
				const found = await findLinks(...args);
				controller.abort();
				return found;
			});

		const response = await deleteEnvironment(ownPromote.id);
		restoreLease();
		linksSpy.mockRestore();

		expect(response.status, JSON.stringify(response.body)).toBe(503);
		expect(
			await Container.get(PromotionEnvironmentRepository).findExistingIds([ownPromote.id], {}),
		).toEqual(new Set([ownPromote.id]));
	});

	it.each(actions)(
		'$action says so when the database write fails after the push, and a retry finishes without a second commit',
		async ({ run, kept, gone, failed, failWrite }) => {
			const ownRemote = await linkAndPromoteOrders();
			const before = await head(ownRemote);
			failWrite();

			const response = await run();

			expect(response.status).toBe(500);
			expect(response.body.message).toBe(failed);
			await kept();
			expect(await commitsSince(before, ownRemote)).toBe(1);
			expect(await holdsProject(ownRemote, orders.id)).toBe(false);
			const pushed = await head(ownRemote);

			const retry = await run();
			expect(retry.status, JSON.stringify(retry.body)).toBe(200);
			expect(retry.body).toEqual({});
			expect(await head(ownRemote)).toBe(pushed);
			await gone();
		},
		60_000,
	);
});
