import type {
	PromotePackageResultDto,
	PromotionResource,
	PromotionReviewChanges,
	PromotionReviewOutcome,
} from '@n8n/api-types';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Logger } from '@n8n/backend-common';
import type { Person } from '@n8n/db';
import {
	CredentialsRepository,
	GLOBAL_OWNER_ROLE,
	ProjectRepository,
	SettingsRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import {
	buildWorkflowReferencingCredential,
	executeWorkflowNode,
} from '@/modules/n8n-packages/__tests__/utils/test-builders';
import { gitBlobSha, PackageImportConfig } from '@/modules/n8n-packages';
import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { saveCredential, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createOwner, createUserShell } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionReviewRepository } from '../database/repositories/promotion-review.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { GitLabMergeRequestClient } from '../git-hosts/gitlab-merge-request.client';
import type { GitLabMergeRequest } from '../git-hosts/gitlab-merge-request.types';
import { PromotionReviewHostResolver } from '../promotion-review-host.resolver';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionReviewChangesService } from '../promotion-review-changes.service';
import { PromotionsService } from '../promotions.service';

import { createFixtureGit, createGitRemoteSeed, type TestRemote } from './utils/git-remote-fixture';
import {
	createProjectEnvironment,
	createProjectAdmin,
	expectPushed,
	giveGenericGitReviews,
	insertTokenProvider,
} from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'promotion-review-changes-'));
const remoteSeedRoot = path.join(instanceFolder, 'remote-seed');
Container.set(
	PromotionWorkingDirectoryService,
	new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder: instanceFolder })),
);
mockInstance(ActiveWorkflowManager);
// The remote is a local bare repository. Only the GitLab API is replaced.
const access = { baseUrl: 'https://gitlab.example.com', accessToken: 'token' };
const hostResolver = mockInstance(PromotionReviewHostResolver);
let takeGenericGitReviews: () => void;
const mergeRequests = mockInstance(GitLabMergeRequestClient);
const server = setupTestServer({
	reuseServer: true,
	endpointGroups: ['promotions'],
	modules: ['promotions', 'n8n-packages'],
	enabledFeatures: ['feat:promotions'],
});

const author = ['-c', 'user.name=Reviewer', '-c', 'user.email=reviewer@example.com'];
let remoteFolder: string;
let remoteSeed: Promise<TestRemote> | undefined;
let owner: Person;
let environmentId: string;
let providerId: string;
/** What GitLab reports for each merge request, by iid. */
let hostMergeRequests: Map<number, GitLabMergeRequest>;

beforeAll(() => {
	Container.get(SourceControlPreferencesService).sourceControlPreferences = {
		environmentsVersion: 'v2',
	};
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

beforeEach(async () => {
	await Container.get(PromotionRunRepository).delete({});
	await Container.get(PromotionReviewRepository).delete({});
	await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await Container.get(SettingsRepository).delete({ key: 'promotions.projectEnvironments' });
	await testDb.truncate([
		'SharedCredentials',
		'CredentialsEntity',
		'SharedWorkflow',
		'WorkflowEntity',
		'ProjectRelation',
		'Project',
		'User',
	]);
	owner = await createOwner();

	remoteFolder = await mkdtemp(path.join(tmpdir(), 'promotion-review-changes-remote-'));
	remoteSeed ??= createGitRemoteSeed(remoteSeedRoot, 'empty');
	await remoteSeed;
	await cp(path.join(remoteSeedRoot, 'remote.git'), remoteFolder, { recursive: true });

	hostMergeRequests = new Map();
	hostResolver.resolve.mockResolvedValue({ access, projectPath: 'platform/workflows' });
	hostResolver.resolveForEnvironment.mockResolvedValue(access);
	mergeRequests.createMergeRequest.mockImplementation(async (_access, input) => {
		const iid = hostMergeRequests.size + 1;
		const mergeRequest: GitLabMergeRequest = {
			iid,
			project_id: 7,
			web_url: `${access.baseUrl}/platform/workflows/-/merge_requests/${iid}`,
			title: input.title,
			description: input.description,
			state: 'opened',
			source_branch: input.sourceBranch,
			target_branch: input.targetBranch,
			has_conflicts: false,
		};
		hostMergeRequests.set(iid, mergeRequest);
		return mergeRequest;
	});
	mergeRequests.getMergeRequest.mockImplementation(async (_access, { iid }) => {
		const mergeRequest = hostMergeRequests.get(iid);
		if (!mergeRequest) throw new Error(`Unknown merge request ${iid}`);
		return mergeRequest;
	});

	takeGenericGitReviews = giveGenericGitReviews();
	providerId = (await insertTokenProvider({ name: 'Reviews' })).id;
	const environment = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
		{
			name: 'Reviews',
			scope: 'instance',
			providerId,
			remote: { schemaVersion: 1, remoteUrl: remoteFolder },
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
		},
		{},
	);
	environmentId = environment.id;
	await Container.get(PromotionsService).clone(environmentId, owner);
});

afterEach(async () => {
	takeGenericGitReviews();
	await rm(remoteFolder, { recursive: true, force: true });
});

/** Promotes to a new branch, opens its merge request, and publishes the GitLab head ref. */
async function promote(commitMessage: string) {
	return await publishReview(
		await Container.get(PromotionsService).promote(environmentId, owner, {
			commitMessage,
		}),
	);
}

/** Publishes the GitLab head ref of the review that a Promote opened. */
async function publishReview(result: PromotePackageResultDto) {
	expectPushed(result);
	if (!result.review) throw new Error('The promotion opened no review');
	const { reviewId, number: iid } = result.review;
	await moveReviewHead(iid, result.git.commitSha);
	return { reviewId, iid, branchName: result.git.branchName, commitSha: result.git.commitSha };
}

async function moveReviewHead(iid: number, sha: string) {
	await createFixtureGit(remoteFolder).raw(['update-ref', `refs/merge-requests/${iid}/head`, sha]);
	const mergeRequest = hostMergeRequests.get(iid);
	if (mergeRequest) hostMergeRequests.set(iid, { ...mergeRequest, sha });
}

/** Merges like GitLab with a fast-forward merge, and returns the base that GitLab records. */
async function mergeOnHost(iid: number, headSha: string) {
	const remote = createFixtureGit(remoteFolder);
	const baseSha = (await remote.revparse(['main'])).trim();
	await remote.raw(['update-ref', 'refs/heads/main', headSha]);
	const mergeRequest = hostMergeRequests.get(iid);
	if (!mergeRequest) throw new Error(`Unknown merge request ${iid}`);
	hostMergeRequests.set(iid, {
		...mergeRequest,
		state: 'merged',
		diff_refs: { base_sha: baseSha, head_sha: headSha },
	});
}

async function dropReviewRefs(iid: number, branchName: string) {
	const remote = createFixtureGit(remoteFolder);
	await remote.raw(['update-ref', '-d', `refs/merge-requests/${iid}/head`]);
	await remote.raw(['update-ref', '-d', `refs/heads/${branchName}`]);
	// A clone of a local path copies every object, so the host must also drop the loose ones.
	await remote.raw(['reflog', 'expire', '--expire=now', '--all']);
	await remote.raw(['gc', '--prune=now', '--quiet']);
}

/** Commits on a branch of the remote from a temporary clone, and returns the new head. */
async function commitOnBranch(branchName: string, change: (folder: string) => Promise<void>) {
	const folder = await mkdtemp(path.join(tmpdir(), 'promotion-review-changes-clone-'));
	try {
		await createFixtureGit().clone(remoteFolder, folder, ['--branch', branchName]);
		const git = createFixtureGit(folder);
		await change(folder);
		await git.raw(['add', '--all']);
		await git.raw([...author, 'commit', '--allow-empty', '-m', 'Edit on the host']);
		await git.raw(['push', 'origin', `HEAD:refs/heads/${branchName}`]);
		return (await git.revparse(['HEAD'])).trim();
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

/** Commits on `main` of the remote, as a push on the host does. */
async function commitOnMain(change: (folder: string) => Promise<void>) {
	await commitOnBranch('main', change);
}

/** Rebases the review branch onto `main` of the remote, as the GitLab rebase button does. */
async function rebaseOnHost({ iid, branchName }: { iid: number; branchName: string }) {
	const folder = await mkdtemp(path.join(tmpdir(), 'promotion-review-changes-rebase-'));
	try {
		await createFixtureGit().clone(remoteFolder, folder, ['--branch', branchName]);
		const git = createFixtureGit(folder);
		await git.raw([...author, 'rebase', 'origin/main']);
		await git.raw(['push', '--force', 'origin', `HEAD:refs/heads/${branchName}`]);
		await moveReviewHead(iid, (await git.revparse(['HEAD'])).trim());
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

/** Adds a commit to the review branch on the host, as a push from another clone does. */
async function commitOnReview(
	{ iid, branchName }: { iid: number; branchName: string },
	change: (folder: string) => Promise<void>,
) {
	await moveReviewHead(iid, await commitOnBranch(branchName, change));
}

const changesOf = async (reviewId: string, user: Person = owner): Promise<PromotionReviewChanges> =>
	(await server.authAgentFor(user).get(`/promotions/reviews/${reviewId}/changes`).expect(200)).body
		.data;

const changed = (resources: PromotionResource[]) =>
	resources.filter(({ change }) => change !== 'unchanged').map(({ key, change }) => [key, change]);

it('lists the workflows and dependencies that an open review changes in several projects', async () => {
	const sales = await createTeamProject('Sales', owner);
	const support = await createTeamProject('Support', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, sales);
	await createWorkflow({ name: 'Untouched', nodes: [], connections: {} }, support);
	const first = await promote('Baseline');
	await mergeOnHost(first.iid, first.commitSha);

	await Container.get(WorkflowRepository).update(quote.id, { name: 'Send quote' });
	const credential = await saveCredential(
		{ name: 'Helpdesk API', type: 'httpHeaderAuth', data: {} },
		{ project: support, role: 'credential:owner' },
	);
	const ticket = await buildWorkflowReferencingCredential({
		name: 'Open ticket',
		project: support,
		credential,
	});
	const second = await promote('Changes');

	const changes = await changesOf(second.reviewId);

	expect(changes).toMatchObject({
		baselineCommitSha: first.commitSha,
		warnings: [],
		missingDependencies: [],
	});
	expect(changes.headCommitSha).toBe(second.commitSha);
	expect(changed(changes.resources)).toEqual([
		[`workflow:${ticket.id}`, 'added'],
		[`workflow:${quote.id}`, 'modified'],
		[`credential:${credential.id}`, 'added'],
	]);
	expect(changes.resources).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ key: `project:${sales.id}`, change: 'unchanged' }),
			expect.objectContaining({ key: `project:${support.id}`, change: 'unchanged' }),
			expect.objectContaining({ key: `workflow:${quote.id}`, previousName: 'Quote' }),
		]),
	);
	expect(changes.dependencies).toEqual([
		{
			workflowKey: `workflow:${ticket.id}`,
			resourceKey: `credential:${credential.id}`,
			included: true,
		},
	]);

	const { body } = await server
		.authAgentFor(owner)
		.post(`/promotions/reviews/${second.reviewId}/changes/details`)
		.send({
			baselineCommitSha: changes.baselineCommitSha,
			headCommitSha: changes.headCommitSha,
			keys: [`workflow:${quote.id}`, 'workflow:unknown'],
		})
		.expect(200);
	expect(body.data.missingKeys).toEqual(['workflow:unknown']);
	expect(body.data.details).toEqual([
		expect.objectContaining({
			key: `workflow:${quote.id}`,
			before: expect.objectContaining({ name: 'Quote' }),
			after: expect.objectContaining({ name: 'Send quote' }),
		}),
	]);

	// A review of one project shows only that project, also in a repository that projects share.
	// A project admin reads it: the role gives them the reviews of their project.
	await Container.get(PromotionReviewRepository).update(second.reviewId, { projectId: sales.id });
	const salesAdmin = await createProjectAdmin(sales);
	const salesChanges = await changesOf(second.reviewId, salesAdmin);
	expect(changed(salesChanges.resources)).toEqual([[`workflow:${quote.id}`, 'modified']]);
	expect(salesChanges.resources).not.toContainEqual(
		expect.objectContaining({ key: `project:${support.id}` }),
	);
	const { body: salesDetails } = await server
		.authAgentFor(salesAdmin)
		.post(`/promotions/reviews/${second.reviewId}/changes/details`)
		.send({
			baselineCommitSha: salesChanges.baselineCommitSha,
			headCommitSha: salesChanges.headCommitSha,
			keys: [`workflow:${quote.id}`, `workflow:${ticket.id}`],
		})
		.expect(200);
	expect(salesDetails.data.missingKeys).toEqual([`workflow:${ticket.id}`]);
	expect(salesDetails.data.details).toEqual([
		expect.objectContaining({ key: `workflow:${quote.id}` }),
	]);
}, 60_000);

it('lists workflow credentials and context for credential changes that the review viewer can read', async () => {
	const sales = await createTeamProject('Sales', owner);
	const support = await createTeamProject('Support', owner);
	const credential = await saveCredential(
		{ name: 'Helpdesk API', type: 'httpHeaderAuth', data: { name: '={{ "X-Test" }}' } },
		{ project: support, role: 'credential:owner' },
	);
	const workflow = await buildWorkflowReferencingCredential({
		name: 'Open ticket',
		project: sales,
		credential,
	});
	const salesAdmin = await createProjectAdmin(sales);
	const first = await promote('Baseline');
	await Container.get(PromotionReviewRepository).update(first.reviewId, { projectId: sales.id });

	const ownerBaseline = await changesOf(first.reviewId);
	expect(ownerBaseline.resources).toContainEqual(
		expect.objectContaining({ key: `credential:${credential.id}` }),
	);
	expect(ownerBaseline.dependencies).toContainEqual({
		workflowKey: `workflow:${workflow.id}`,
		resourceKey: `credential:${credential.id}`,
		included: true,
	});
	const salesBaseline = await changesOf(first.reviewId, salesAdmin);
	expect(salesBaseline.resources.map(({ key }) => key)).toEqual([
		`project:${sales.id}`,
		`workflow:${workflow.id}`,
	]);
	expect(salesBaseline.dependencies).toEqual([]);

	await mergeOnHost(first.iid, first.commitSha);
	await Container.get(CredentialsRepository).update(credential.id, {
		description: 'Opens helpdesk tickets',
	});
	const review = await promote('Changes');
	await Container.get(PromotionReviewRepository).update(review.reviewId, { projectId: sales.id });

	const ownerChanges = await changesOf(review.reviewId);
	expect(ownerChanges.resources.map(({ key, change }) => [key, change])).toEqual([
		[`project:${sales.id}`, 'unchanged'],
		[`workflow:${workflow.id}`, 'unchanged'],
		[`credential:${credential.id}`, 'modified'],
	]);
	expect(ownerChanges.dependencies).toEqual([
		{
			workflowKey: `workflow:${workflow.id}`,
			resourceKey: `credential:${credential.id}`,
			included: true,
		},
	]);

	expect(await changesOf(review.reviewId, salesAdmin)).toMatchObject({
		resources: [],
		dependencies: [],
	});

	await linkUserToProject(salesAdmin, support, 'project:viewer');
	const { body } = await server
		.authAgentFor(salesAdmin)
		.post(`/promotions/reviews/${review.reviewId}/changes/details`)
		.send({
			baselineCommitSha: ownerChanges.baselineCommitSha,
			headCommitSha: ownerChanges.headCommitSha,
			keys: [`credential:${credential.id}`],
		})
		.expect(200);
	const metadata = { id: credential.id, name: credential.name, type: credential.type };
	expect(body.data.details).toEqual([
		expect.objectContaining({
			key: `credential:${credential.id}`,
			before: { ...metadata, description: null },
			after: { ...metadata, description: 'Opens helpdesk tickets' },
		}),
	]);
}, 60_000);

it('lists the missing dependencies that the head uses, as each reviewer sees them now', async () => {
	const sales = await createTeamProject('Sales', owner);
	const support = await createTeamProject('Support', owner);
	const credential = await saveCredential(
		{ name: 'Helpdesk API', type: 'httpHeaderAuth', data: {} },
		{ project: support, role: 'credential:owner' },
	);
	await shareCredentialWithProjects(credential, [sales]);
	const helper = await createWorkflow({ name: 'My helper', nodes: [], connections: {} }, owner);
	// The shared branch already has a consumer of the helper in another project.
	const otherConsumer = await createWorkflow(
		{ name: 'Support request', nodes: [executeWorkflowNode(helper.id)], connections: {} },
		support,
	);
	const baseline = await publishReview(
		await Container.get(PromotionsService).promoteProjectSelection(support.id, owner, {
			workflowIds: [otherConsumer.id],
			confirmMissingDependencies: true,
		}),
	);
	await mergeOnHost(baseline.iid, baseline.commitSha);
	// Sales owns this sub-workflow, and the selection leaves it out of the head.
	const salesHelper = await createWorkflow(
		{ name: 'Sales helper', nodes: [], connections: {} },
		sales,
	);
	const ticket = await createWorkflow(
		{
			name: 'Open ticket',
			nodes: [
				{
					id: 'http',
					name: 'HTTP',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
				},
				executeWorkflowNode(helper.id),
				executeWorkflowNode(salesHelper.id),
			],
			connections: {},
		},
		sales,
	);
	const review = await publishReview(
		await Container.get(PromotionsService).promoteProjectSelection(sales.id, owner, {
			workflowIds: [ticket.id],
			confirmMissingDependencies: true,
		}),
	);

	const headFiles = await createFixtureGit(remoteFolder).raw([
		'ls-tree',
		'-r',
		'--name-only',
		review.commitSha,
	]);
	expect(headFiles).not.toContain(salesHelper.id);

	const changes = await changesOf(review.reviewId);

	const consumers = [
		{
			project: { id: sales.id, name: 'Sales' },
			workflows: [{ id: ticket.id, name: 'Open ticket' }],
		},
	];
	expect(changes.missingDependencies).toEqual([
		{
			kind: 'credential',
			id: credential.id,
			name: 'Helpdesk API',
			credentialType: 'httpHeaderAuth',
			group: 'other-project',
			reason: 'not-on-branch',
			accessible: true,
			// The author can read Support, so the entry names it.
			project: { id: support.id, name: 'Support' },
			blocking: false,
			consumers,
		},
		{
			kind: 'workflow',
			id: helper.id,
			name: 'My helper',
			group: 'personal',
			reason: 'personal-project',
			accessible: true,
			blocking: false,
			consumers,
		},
	]);
	// A dependency of the reviewed project is not missing, though the head does not hold it.
	expect(JSON.stringify(changes.missingDependencies)).not.toContain(salesHelper.id);
	// The description of the merge request lists the same entries.
	expect(hostMergeRequests.get(review.iid)?.description).toContain(
		[
			'Missing dependencies:',
			`- credential: Helpdesk API (${credential.id})`,
			`- workflow: My helper (${helper.id})`,
		].join('\n'),
	);

	// A reviewer without access to Support or to the personal project of the author.
	const reviewer = await createProjectAdmin(sales);
	const forReviewer = await changesOf(review.reviewId, reviewer);
	expect(forReviewer.missingDependencies).toMatchObject([
		{ id: credential.id, group: 'outside-access', reason: 'not-on-branch', accessible: false },
		{ id: helper.id, group: 'personal', reason: 'personal-project', accessible: false },
	]);
	expect(JSON.stringify(forReviewer.missingDependencies)).not.toContain(support.id);
	expect(JSON.stringify(forReviewer.missingDependencies)).not.toContain('Support');

	// A reviewer who can read Support gets its name, as the author does.
	await linkUserToProject(reviewer, support, 'project:viewer');
	const forSupportViewer = await changesOf(review.reviewId, reviewer);
	expect(forSupportViewer.missingDependencies).toMatchObject([
		{
			id: credential.id,
			group: 'other-project',
			accessible: true,
			project: { id: support.id, name: 'Support' },
		},
		{ id: helper.id, group: 'personal', accessible: false },
	]);
	expect(forSupportViewer.missingDependencies[1]).not.toHaveProperty('project');

	// A dependency that this instance no longer holds is not a missing dependency any more.
	await Container.get(WorkflowRepository).delete(helper.id);
	expect((await changesOf(review.reviewId)).missingDependencies).toMatchObject([
		{ id: credential.id },
	]);
}, 60_000);

it('shows only the changes of the review after a rebase on the host', async () => {
	const project = await createTeamProject('Sales', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	const invoice = await createWorkflow({ name: 'Invoice', nodes: [], connections: {} }, project);
	const first = await promote('Baseline');
	await mergeOnHost(first.iid, first.commitSha);
	await Container.get(WorkflowRepository).update(quote.id, { name: 'Send quote' });
	const review = await promote('Changes');

	// Somebody changes another workflow on the target branch, then rebases the review on it.
	await commitOnMain(async (folder) => {
		const [file] = (
			await createFixtureGit(folder).raw(['ls-files', `*-${invoice.id}/workflow.json`])
		)
			.split('\n')
			.filter(Boolean);
		const workflow = JSON.parse(await readFile(path.join(folder, file), 'utf8'));
		await writeFile(
			path.join(folder, file),
			JSON.stringify({ ...workflow, settings: { executionOrder: 'v1' } }),
		);
	});
	await rebaseOnHost(review);
	const mainTip = (await createFixtureGit(remoteFolder).revparse(['main'])).trim();

	const changes = await changesOf(review.reviewId);

	expect(changes.baselineCommitSha).toBe(mainTip);
	expect(changes.headCommitSha).not.toBe(review.commitSha);
	expect(changed(changes.resources)).toEqual([[`workflow:${quote.id}`, 'modified']]);
}, 60_000);

it('shows how a finished review ended when the host dropped its commits', async () => {
	await createTeamProject('Sales', owner);
	const review = await promote('Changes');
	// The rebase gives the review a head that only the host has. Then the host drops it too.
	await commitOnMain(async () => {});
	await rebaseOnHost(review);
	const openMergeRequest = hostMergeRequests.get(review.iid);
	assert(openMergeRequest?.sha);
	const headSha = openMergeRequest.sha;
	const baseSha = (await createFixtureGit(remoteFolder).revparse(['main'])).trim();
	await dropReviewRefs(review.iid, review.branchName);
	// A fresh checkout has none of the review commits, as after a reconnect.
	await Container.get(PromotionsService).clone(environmentId, owner);

	// An open review has no outcome to show, so it still fails.
	await server
		.authAgentFor(owner)
		.get(`/promotions/reviews/${review.reviewId}/changes`)
		.expect(400);

	type HostState = Partial<GitLabMergeRequest>;
	type ReviewRow = {
		state?: 'closed';
		approvedById?: string;
		approvedAt?: Date;
		lastStateChangeAt?: Date;
	};
	const setHostState = (host: HostState) =>
		hostMergeRequests.set(review.iid, {
			...openMergeRequest,
			diff_refs: { base_sha: baseSha, head_sha: headSha },
			...host,
		});
	/** Starts from an open review on both sides, so no case sees the state of an earlier one. */
	const setReviewState = async (host: HostState, row: ReviewRow) => {
		await Container.get(PromotionReviewRepository).update(review.reviewId, {
			state: 'open',
			approvedById: null,
			approvedAt: null,
			lastStateChangeAt: null,
			...row,
		});
		setHostState(host);
	};
	const expectOutcome = async (name: string, outcome: Omit<PromotionReviewOutcome, 'webUrl'>) =>
		expect(await changesOf(review.reviewId), name).toEqual({
			baselineCommitSha: baseSha,
			headCommitSha: headSha,
			resources: [],
			dependencies: [],
			warnings: ['commitsUnavailable'],
			outcome: { ...outcome, webUrl: openMergeRequest.web_url },
			missingDependencies: [],
		});

	const namelessApprover = await createUserShell(GLOBAL_OWNER_ROLE);
	const approval = {
		approvedAt: new Date('2026-10-03T09:00:00.000Z'),
		lastStateChangeAt: new Date('2026-10-20T09:00:00.000Z'),
	};
	const closedInN8n = {
		state: 'closed' as const,
		lastStateChangeAt: new Date('2026-10-05T10:00:00.000Z'),
	};
	const cases: {
		name: string;
		host: HostState;
		row: ReviewRow;
		outcome: Omit<PromotionReviewOutcome, 'webUrl'>;
	}[] = [
		{
			name: 'states who merged the review and when',
			host: {
				state: 'merged',
				merged_at: '2026-10-01T10:00:00.000Z',
				merge_user: { name: 'Ada Lovelace' },
			},
			row: {},
			outcome: { state: 'merged', at: '2026-10-01T10:00:00.000Z', by: 'Ada Lovelace' },
		},
		{
			name: 'names the n8n approver over the token user, but not the time n8n noticed the merge',
			host: { state: 'merged', merge_user: { name: 'n8n' } },
			row: { ...approval, approvedById: owner.id },
			outcome: { state: 'merged', at: null, by: [owner.firstName, owner.lastName].join(' ') },
		},
		{
			name: 'names the token user when the n8n approver has no name and no email',
			host: { state: 'merged', merge_user: { name: 'Ada Lovelace' } },
			row: { ...approval, approvedById: namelessApprover.id },
			outcome: { state: 'merged', at: null, by: 'Ada Lovelace' },
		},
		{
			name: 'states who closed the review and when',
			host: {
				state: 'closed',
				closed_at: '2026-10-02T10:00:00.000Z',
				closed_by: { name: 'Grace Hopper' },
			},
			row: {},
			outcome: { state: 'closed', at: '2026-10-02T10:00:00.000Z', by: 'Grace Hopper' },
		},
		{
			name: 'names the host user when the host closed the review before n8n closed it',
			host: {
				state: 'closed',
				closed_at: '2026-10-04T10:00:00.000Z',
				closed_by: { name: 'Grace Hopper' },
			},
			row: closedInN8n,
			outcome: { state: 'closed', at: '2026-10-04T10:00:00.000Z', by: 'Grace Hopper' },
		},
		{
			name: 'names the host user when the host merged the review before n8n closed it',
			host: {
				state: 'merged',
				merged_at: '2026-10-04T10:00:00.000Z',
				merge_user: { name: 'Ada Lovelace' },
			},
			row: closedInN8n,
			outcome: { state: 'merged', at: '2026-10-04T10:00:00.000Z', by: 'Ada Lovelace' },
		},
	];
	for (const { name, host, row, outcome } of cases) {
		await setReviewState(host, row);
		await expectOutcome(name, outcome);
	}

	// A close by n8n stays, whatever the host does later.
	const closedByN8n = { state: 'closed' as const, at: '2026-10-05T10:00:00.000Z', by: 'n8n' };
	await setReviewState({}, closedInN8n);
	await expectOutcome('keeps the close of n8n while the host has the review open', closedByN8n);
	setHostState({
		state: 'merged',
		merged_at: '2026-10-06T10:00:00.000Z',
		merge_user: { name: 'Ada Lovelace' },
	});
	await expectOutcome('keeps the close of n8n after the host merges the review', closedByN8n);
}, 60_000);

it('lists what a full promotion archives and removes: a workflow, credentials with and without a workflow, and a project', async () => {
	const support = await createTeamProject('Support', owner);
	const archive = await createTeamProject('Archive', owner);
	const credential = await saveCredential(
		{ name: 'Helpdesk API', type: 'httpHeaderAuth', data: {} },
		{ project: support, role: 'credential:owner' },
	);
	const unusedCredential = await saveCredential(
		{ name: 'Unused key', type: 'httpHeaderAuth', data: {} },
		{ project: support, role: 'credential:owner' },
	);
	const ticket = await buildWorkflowReferencingCredential({
		name: 'Open ticket',
		project: support,
		credential,
	});
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, support);
	const first = await promote('Baseline');
	await mergeOnHost(first.iid, first.commitSha);

	await Container.get(WorkflowRepository).update(ticket.id, { nodes: [] });
	await Container.get(WorkflowRepository).update(quote.id, { isArchived: true });
	await Container.get(CredentialsRepository).delete(credential.id);
	await Container.get(CredentialsRepository).delete(unusedCredential.id);
	await Container.get(ProjectRepository).delete({ id: archive.id });
	const review = await promote('Cleanup');

	const changes = await changesOf(review.reviewId);

	expect(changed(changes.resources)).toEqual([
		[`project:${archive.id}`, 'deleted'],
		[`workflow:${ticket.id}`, 'modified'],
		[`workflow:${quote.id}`, 'archived'],
		[`credential:${credential.id}`, 'deleted'],
		[`credential:${unusedCredential.id}`, 'deleted'],
	]);
}, 60_000);

it('lists a workflow that moves to another project without other changes', async () => {
	const sales = await createTeamProject('Sales', owner);
	const support = await createTeamProject('Support', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, sales);
	const first = await promote('Baseline');
	await mergeOnHost(first.iid, first.commitSha);

	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: quote.id },
		{ projectId: support.id },
	);
	// Promote now refuses a move between projects, but a branch can still get one from an older
	// version or a hand edit, so the review must still show it. Skip the refusal to write one.
	const guard = vi
		.spyOn(
			Container.get(PromotionsService) as unknown as {
				assertNoProjectMovesSinceBranch: () => Promise<void>;
			},
			'assertNoProjectMovesSinceBranch',
		)
		.mockResolvedValue();
	const review = await promote('Move');
	guard.mockRestore();

	const changes = await changesOf(review.reviewId);

	expect(changed(changes.resources)).toEqual([[`workflow:${quote.id}`, 'modified']]);
	expect(changes.resources).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				key: `workflow:${quote.id}`,
				parentKey: `project:${support.id}`,
				previousParentKey: `project:${sales.id}`,
			}),
		]),
	);
}, 60_000);

it('diffs a merged review against the base that the host recorded, after the host deleted its head ref', async () => {
	const project = await createTeamProject('Sales', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	const review = await promote('Changes');
	// The rebase gives the review a head that only the host has.
	await commitOnMain(async () => {});
	await rebaseOnHost(review);
	const headSha = hostMergeRequests.get(review.iid)?.sha;
	if (!headSha) throw new Error('The rebase recorded no head');
	const baseSha = (await createFixtureGit(remoteFolder).revparse(['main'])).trim();
	await mergeOnHost(review.iid, headSha);
	await createFixtureGit(remoteFolder).raw([
		'update-ref',
		'-d',
		`refs/merge-requests/${review.iid}/head`,
	]);

	const changes = await changesOf(review.reviewId);

	expect(changes).toMatchObject({
		baselineCommitSha: baseSha,
		headCommitSha: headSha,
		outcome: { state: 'merged', by: null, webUrl: expect.stringContaining('/merge_requests/') },
	});
	expect(changed(changes.resources)).toEqual([
		[`project:${project.id}`, 'added'],
		[`workflow:${quote.id}`, 'added'],
	]);
}, 60_000);

it('lists a project that moved to its own Promote environment as deleted, and records only the exported projects in the run', async () => {
	const orders = await createTeamProject('Orders', owner);
	const order = await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, orders);
	const baseline = await promote('Baseline');
	await mergeOnHost(baseline.iid, baseline.commitSha);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	const ownEnvironment = await createProjectEnvironment({
		providerId,
		remoteUrl: remoteFolder,
		direction: 'promote',
	});
	await Container.get(PromotionEnvironmentProjectRepository).linkProject(
		orders.id,
		ownEnvironment.id,
		'promote',
	);

	const review = await promote('Release 42');

	expect(changed((await changesOf(review.reviewId)).resources)).toEqual([
		[`project:${orders.id}`, 'deleted'],
		[`workflow:${order.id}`, 'deleted'],
	]);
	const [run] = await Container.get(PromotionRunRepository).findByReviewIds([review.reviewId]);
	expect(run.details).toMatchObject({ contents: { projectIds: [] } });
}, 60_000);

const writeUnreadableManifest = async (folder: string) => {
	await mkdir(path.join(folder, 'n8n'), { recursive: true });
	await writeFile(path.join(folder, 'n8n', 'manifest.json'), '{ not json');
};

const writeBrokenTag = async (folder: string) => {
	await mkdir(path.join(folder, 'n8n', 'tags', 'broken-t1'), { recursive: true });
	await writeFile(path.join(folder, 'n8n', 'tags', 'broken-t1', 'tag.json'), 'not json');
};

it('refuses a promote when a file on the target branch cannot be read, and names the file', async () => {
	const project = await createTeamProject('Sales', owner);
	await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	await commitOnMain(writeBrokenTag);
	const mainBefore = (await createFixtureGit(remoteFolder).revparse(['main'])).trim();

	await expect(promote('Changes')).rejects.toThrow(
		'Package tag file at tags/broken-t1/tag.json is not valid JSON.',
	);
	expect(hostMergeRequests.size).toBe(0);
	expect((await createFixtureGit(remoteFolder).raw(['branch', '--list'])).trim()).toBe('* main');
	expect((await createFixtureGit(remoteFolder).revparse(['main'])).trim()).toBe(mainBefore);
}, 60_000);

it('warns when a file in the review cannot be read, logs the file, and fails the details with 400', async () => {
	const project = await createTeamProject('Sales', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	const review = await promote('Changes');
	await commitOnReview(review, writeBrokenTag);
	const { logger } = Container.get(PromotionReviewChangesService) as unknown as { logger: Logger };
	const warn = vi.spyOn(logger, 'warn');
	onTestFinished(() => warn.mockRestore());

	const changes = await changesOf(review.reviewId);

	expect(changes).toMatchObject({
		resources: [],
		dependencies: [],
		warnings: ['headManifestUnreadable'],
	});
	expect(warn).toHaveBeenCalledWith(
		'Could not read the package of a promotion review',
		expect.objectContaining({
			reviewId: review.reviewId,
			side: 'head',
			error: expect.stringContaining('tags/broken-t1/tag.json'),
		}),
	);

	const { baselineCommitSha, headCommitSha } = changes;
	const response = await server
		.authAgentFor(owner)
		.post(`/promotions/reviews/${review.reviewId}/changes/details`)
		.send({ baselineCommitSha, headCommitSha, keys: [`workflow:${quote.id}`] })
		.expect(400);
	expect(response.body.message).toBe(
		'Package tag file at tags/broken-t1/tag.json is not valid JSON.',
	);
}, 60_000);

it('shows the credential that Apply writes in the review details, with the revision of the branch file', async () => {
	const sales = await createTeamProject('Sales', owner);
	const credential = await saveCredential(
		{
			name: 'Helpdesk API',
			type: 'httpHeaderAuth',
			data: { name: 'Authorization', value: '={{ $json.token }}' },
		},
		{ project: sales, role: 'credential:owner' },
	);
	await buildWorkflowReferencingCredential({ name: 'Open ticket', project: sales, credential });
	const review = await promote('Changes');
	const { baselineCommitSha } = await changesOf(review.reviewId);
	// The head file holds a plain value that the credential type does not declare.
	let headContent = '';
	await commitOnReview(review, async (folder) => {
		const [relativePath] = (await readdir(folder, { recursive: true })).filter((file) =>
			file.endsWith(`-${credential.id}${path.sep}credential.json`),
		);
		const filePath = path.join(folder, relativePath);
		const file = JSON.parse(await readFile(filePath, 'utf8'));
		headContent = `${JSON.stringify({ ...file, data: { ...file.data, extra: 'plain-value' } }, null, 2)}\n`;
		await writeFile(filePath, headContent);
	});
	const key = `credential:${credential.id}`;

	const { body } = await server
		.authAgentFor(owner)
		.post(`/promotions/reviews/${review.reviewId}/changes/details`)
		.send({ baselineCommitSha, headCommitSha: hostMergeRequests.get(review.iid)?.sha, keys: [key] })
		.expect(200);

	expect(body.data.details).toEqual([
		expect.objectContaining({
			key,
			after: expect.objectContaining({ id: credential.id, data: { value: '={{ $json.token }}' } }),
			revision: expect.objectContaining({ after: gitBlobSha(headContent) }),
		}),
	]);
}, 60_000);

it('fails to list the changes of a review over the import limits', async () => {
	const project = await createTeamProject('Sales', owner);
	await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	const review = await promote('Changes');
	const config = Container.get(PackageImportConfig);
	const { maxEntries } = config;
	config.maxEntries = 1;
	onTestFinished(() => {
		config.maxEntries = maxEntries;
	});

	const response = await server
		.authAgentFor(owner)
		.get(`/promotions/reviews/${review.reviewId}/changes`)
		.expect(400);

	expect(response.body.message).toBe('Package contains too many entries');
}, 60_000);

it('does not read an unreadable manifest on the base of a closed review', async () => {
	const project = await createTeamProject('Sales', owner);
	const quote = await createWorkflow({ name: 'Quote', nodes: [], connections: {} }, project);
	const review = await promote('Changes');
	// The manifest on `main` became unreadable after the promote, and the host recorded that
	// commit as the base of the review when it closed. The base holds no entity files, so the
	// reader finds no package there and does not read the manifest.
	await commitOnMain(writeUnreadableManifest);
	const baseSha = (await createFixtureGit(remoteFolder).revparse(['main'])).trim();
	const mergeRequest = hostMergeRequests.get(review.iid);
	assert(mergeRequest);
	hostMergeRequests.set(review.iid, {
		...mergeRequest,
		state: 'closed',
		diff_refs: { base_sha: baseSha, head_sha: review.commitSha },
	});

	const changes = await changesOf(review.reviewId);

	expect(changes).toMatchObject({ warnings: [], missingDependencies: [] });
	expect(changed(changes.resources)).toEqual([
		[`project:${project.id}`, 'added'],
		[`workflow:${quote.id}`, 'added'],
	]);
}, 60_000);
