import type { UpdatePromotionEnvironmentDto } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { createTeamProject, linkUserToProject, testDb } from '@n8n/backend-test-utils';
import { GLOBAL_ADMIN_ROLE, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import nock from 'nock';
import type { MockInstance } from 'vitest';
import { v7 as uuidv7 } from 'uuid';

import { PromotionEnvironment } from '@/modules/promotions.ee/database/entities/promotion-environment.entity';
import { PromotionProvider } from '@/modules/promotions.ee/database/entities/promotion-provider.entity';
import { PromotionEnvironmentRepository } from '@/modules/promotions.ee/database/repositories/promotion-environment.repository';
import { PromotionReviewRepository } from '@/modules/promotions.ee/database/repositories/promotion-review.repository';
import { PromotionRunRepository } from '@/modules/promotions.ee/database/repositories/promotion-run.repository';
import { insertTokenProvider } from '@/modules/promotions.ee/__tests__/utils/promotion-fixtures';
import { storePromotionRemote } from '@/modules/promotions.ee/git-hosts/git-host-remote';
import { PromotionEnvironmentResolver } from '@/modules/promotions.ee/promotion-environment.resolver';
import { PromotionEnvironmentsService } from '@/modules/promotions.ee/promotion-environments.service';
import { PromotionReviewsService } from '@/modules/promotions.ee/promotion-reviews.service';
import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import {
	createAdmin,
	createMember,
	createMemberWithApiKey,
	createOwnerWithApiKey,
	createUser,
} from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

const baseUrl = 'https://gitlab.example.com';
const token = 'review-token';
const projectId = 7;
const headSha = 'a'.repeat(40);

type MergeRequestAnswer = {
	state: string;
	detailed_merge_status?: string;
	source_branch?: string;
	has_conflicts?: boolean;
};

/** A merge request, or the HTTP status GitLab answers with. Unknown iids answer 404. */
type GitLabAnswer = MergeRequestAnswer | number;

const mergeRequest = (iid: number, answer: MergeRequestAnswer) => ({
	iid,
	project_id: projectId,
	web_url: `${baseUrl}/platform/workflows/-/merge_requests/${iid}`,
	title: `Promotion ${iid}`,
	description: 'Opened by n8n',
	source_branch: `n8n-promotion/${iid}`,
	target_branch: 'main',
	sha: headSha,
	...answer,
});

/** Answers like GitLab and returns the iids it was asked for, in call order. */
function gitlab(answers: Record<number, GitLabAnswer>) {
	const calls: number[] = [];
	nock(baseUrl)
		.persist()
		.matchHeader('PRIVATE-TOKEN', token)
		.get(new RegExp(`^/api/v4/projects/${projectId}/merge_requests/\\d+$`))
		.reply((uri) => {
			const iid = Number(uri.split('/').pop());
			calls.push(iid);
			const answer = answers[iid];
			if (answer === undefined) return [404, { message: '404 Not found' }];
			if (typeof answer === 'number') return [answer, {}];
			return [200, mergeRequest(iid, answer)];
		});
	return calls;
}

type GitLabWrites = {
	approve?: number[];
	/** `reset` drops the connection, so n8n never sees the answer. */
	merge?: Array<number | 'reset'>;
	mergeDelayMs?: number;
	beforeMerge?: () => Promise<void>;
};

/**
 * Answers the approve, merge, and note calls for one merge request with the next answer
 * in each list, and returns the calls with their bodies, in call order.
 */
function gitlabWrites(
	iid: number,
	{
		approve = [201],
		merge = [200],
		mergeDelayMs = 0,
		beforeMerge = async () => {},
	}: GitLabWrites = {},
) {
	const calls: Array<[string, unknown]> = [];
	const path = `/api/v4/projects/${projectId}/merge_requests/${iid}`;
	// The last answer repeats.
	const next = <T>(answers: T[]) => (answers.length > 1 ? answers.splice(0, 1) : answers)[0];
	const answer = (status: number, ok: object): [number, object] =>
		status < 300 ? [status, ok] : [status, { message: `${status} refused` }];
	nock(baseUrl)
		.persist()
		.matchHeader('PRIVATE-TOKEN', token)
		.post(`${path}/approve`)
		.reply((_uri, body) => {
			calls.push(['approve', body]);
			return answer(next(approve), {});
		})
		.put(`${path}/merge`)
		.delay(mergeDelayMs)
		.reply((_uri, body, respond) => {
			calls.push(['merge', body]);
			const status = next(merge);
			void beforeMerge()
				.then(() =>
					status === 'reset'
						? // nock drops the reply when it gets an error.
							respond(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), [200])
						: respond(null, answer(status, mergeRequest(iid, { state: 'merged' }))),
				)
				.catch((error: unknown) => respond(error as Error, [500]));
		})
		.post(`${path}/notes`)
		.reply((_uri, body) => {
			calls.push(['note', body]);
			return [201, {}];
		});
	return calls;
}

describe('Promotion reviews in the Inbox', () => {
	const testServer = setupTestServer({
		reuseServer: true,
		endpointGroups: ['promotions', 'publicApi', 'apiKeys'],
		enabledFeatures: ['feat:promotions'],
		modules: ['inbox', 'promotions'],
	});
	let owner: User;
	let environmentId: string;
	let reviewRepository: PromotionReviewRepository;

	/** Without `projectId`, the review holds a promotion of the whole instance. */
	async function insertReview(
		iid: number,
		over: { environmentId?: string; projectId?: string; createdBy?: User } = {},
	) {
		const reviewEnvironmentId = over.environmentId ?? environmentId;
		const createdById = (over.createdBy ?? owner).id;
		const review = await reviewRepository.insertReview({
			id: uuidv7(),
			environmentId: reviewEnvironmentId,
			projectId: over.projectId ?? null,
			type: 'gitlab',
			remoteReviewId: `${projectId}!${iid}`,
			createdById,
		});
		await reviewRepository.update(
			{ id: review.id },
			{ createdAt: new Date(Date.UTC(2026, 9, iid)) },
		);
		await Container.get(PromotionRunRepository).insertRun({
			environmentId: reviewEnvironmentId,
			createdById,
			direction: 'promote',
			type: 'git',
			details: { schemaVersion: 1, branchName: `n8n-promotion/${iid}`, commitSha: 'c'.repeat(40) },
			reviewId: review.id,
		});
		return review.id;
	}

	async function createEnvironment(
		provider: Parameters<typeof insertTokenProvider>[0],
		target: { name: string; scope: 'instance' | 'projects'; remoteUrl: string },
	) {
		// Provider validation has separate API tests. Inbox tests need stored fixtures.
		const created = await insertTokenProvider(provider);
		const environment = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
			{
				name: target.name,
				scope: target.scope,
				providerId: created.id,
				// Stored like the API stores it: a repository path for a Git host.
				remote: storePromotionRemote(created, { schemaVersion: 1, remoteUrl: target.remoteUrl }),
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
			},
			{},
		);
		return environment.id;
	}

	/** Adds `member` as an admin of `project`. */
	async function makeProjectAdmin<T extends User>(member: T, project: Project) {
		await linkUserToProject(member, project, 'project:admin');
		return member;
	}

	/** A plain Git provider has no host API, so its reviews report no_connection. */
	const createGitEnvironment = async (name: string) =>
		await createEnvironment(
			{ name, type: 'git' },
			{ name, scope: 'projects', remoteUrl: `https://example.com/org/${name}.git` },
		);

	const inbox = async (user: User, query: Record<string, string>) => {
		const response = await testServer.authAgentFor(user).get('/inbox').query(query);
		expect(response.status, response.text).toBe(200);
		return response;
	};

	/** The public API list. The key of `user` holds only `promotions:readReviews`. */
	const reviews = async (user: User, query: Record<string, string> = {}) => {
		const response = await testServer
			.publicApiAgentFor(user)
			.get('/promotions/reviews')
			.query(query);
		expect(response.status, response.text).toBe(200);
		return response.body as { data: Array<{ id: string }>; nextCursor: string | null };
	};

	/** The public API leaves out the Inbox type and what the viewer can do. */
	const toPublicItem = ({
		type: _,
		viewerApproval: __,
		viewerCanClose: ___,
		...review
	}: Record<string, unknown>) => review;

	const approve = async (user: User, reviewId: string, headCommitSha = headSha) =>
		await testServer
			.authAgentFor(user)
			.post(`/promotions/reviews/${reviewId}/approve`)
			.send({ headCommitSha });

	const approvedById = async (reviewId: string) =>
		(await reviewRepository.findOneByOrFail({ id: reviewId })).approvedById;

	beforeAll(async () => {
		Container.get(SourceControlPreferencesService).sourceControlPreferences = {
			environmentsVersion: 'v2',
		};
		reviewRepository = Container.get(PromotionReviewRepository);
	});

	let emitSpy: MockInstance | undefined;

	afterEach(() => {
		emitSpy?.mockRestore();
	});

	beforeEach(async () => {
		testServer.license.reset();
		emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		await Container.get(PromotionRunRepository).delete({});
		await reviewRepository.delete({});
		await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
		await Container.get(DataSource).getRepository(PromotionProvider).delete({});
		await testDb.truncate(['ProjectRelation', 'Project', 'User']);
		owner = await createOwnerWithApiKey({ scopes: ['promotions:readReviews'] });
		environmentId = await createEnvironment(
			{ name: 'GitLab', type: 'gitlab', password: token, config: { schemaVersion: 1, baseUrl } },
			{ name: 'To production', scope: 'instance', remoteUrl: `${baseUrl}/platform/workflows.git` },
		);
	});

	afterEach(() => nock.cleanAll());

	describe('when an admin changes the environment', () => {
		const stateOf = async (reviewId: string) =>
			(await reviewRepository.findOneByOrFail({ id: reviewId })).state;

		// The public API tests cover the endpoints. These tests need only the service.
		const environments = () => Container.get(PromotionEnvironmentsService);

		it('closes the open reviews of a deleted environment and keeps the merged ones', async () => {
			const open = await insertReview(1);
			const merged = await insertReview(2);
			await reviewRepository.update({ id: merged }, { state: 'merged' });

			await environments().delete(environmentId, owner);

			expect(await stateOf(open)).toBe('closed');
			expect(await stateOf(merged)).toBe('merged');
		});

		it.each<{
			change: string;
			expected: string;
			update: () => Promise<UpdatePromotionEnvironmentDto>;
		}>([
			{ change: 'a rename', expected: 'open', update: async () => ({ name: 'Renamed' }) },
			{
				// Another base URL can name the same host, so only the repository decides.
				change: 'another GitLab provider for the same repository',
				expected: 'open',
				update: async () => ({
					providerId: (
						await insertTokenProvider({
							name: 'GitLab alias',
							type: 'gitlab',
							password: token,
							config: { schemaVersion: 1, baseUrl: 'https://gitlab-alias.example.com' },
						})
					).id,
				}),
			},
			{
				change: 'another repository',
				expected: 'closed',
				update: async () => ({
					remote: { schemaVersion: 1, remoteUrl: `${baseUrl}/platform/other.git` },
				}),
			},
			{
				change: 'a plain Git provider',
				expected: 'closed',
				update: async () => ({
					providerId: (await insertTokenProvider({ name: 'Plain', type: 'git' })).id,
				}),
			},
		])('after $change, the open review is $expected', async ({ expected, update }) => {
			const review = await insertReview(1);

			await environments().update(environmentId, await update(), owner);

			expect(await stateOf(review)).toBe(expected);
		});
	});

	it('lists the review opened by the promotion write path for its environment', async () => {
		const branchName = 'n8n-promotion/1';
		const commitSha = 'c'.repeat(40);
		const run = await Container.get(PromotionRunRepository).insertRun({
			environmentId,
			createdById: owner.id,
			direction: 'promote',
			type: 'git',
			details: { schemaVersion: 1, branchName, commitSha },
			reviewId: null,
		});
		const opened = nock(baseUrl)
			.matchHeader('PRIVATE-TOKEN', token)
			.post('/api/v4/projects/platform%2Fworkflows/merge_requests', {
				source_branch: branchName,
				target_branch: 'main',
				title: 'Promotion 1',
				description: /^Opened by n8n/,
				remove_source_branch: false,
			})
			.reply(201, {
				iid: 1,
				project_id: projectId,
				web_url: `${baseUrl}/platform/workflows/-/merge_requests/1`,
				title: 'Promotion 1',
				description: 'Opened by n8n',
				state: 'opened',
				source_branch: branchName,
				target_branch: 'main',
			});
		const input = await Container.get(PromotionEnvironmentResolver).resolveForEnvironment(
			environmentId,
			'promote',
		);
		const result = await Container.get(PromotionReviewsService).openMergeRequest(
			input,
			owner,
			{ projectId: null, branchName, baseBranchName: 'main', commitSha, title: 'Promotion 1' },
			run.id,
		);
		opened.done();
		expect(result.warnings).toEqual([]);
		expect(result.review).toMatchObject({ number: 1 });
		gitlab({ 1: { state: 'opened' } });

		const response = await inbox(owner, { state: 'open', category: 'waiting' });

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body.data.data).toEqual([
			expect.objectContaining({
				id: result.review?.reviewId,
				title: 'Promotion 1',
				branchName,
				environmentName: 'To production',
				requester: expect.objectContaining({ id: owner.id }),
				remoteError: null,
			}),
		]);
	});

	it('syncs from any tab, keeps reviews GitLab did not answer for, closes reviews without a GitLab environment, and ignores a merge request from another branch', async () => {
		const opened = await insertReview(1);
		const changesRequested = await insertReview(2);
		const merged = await insertReview(3);
		const closed = await insertReview(4);
		const notFound = await insertReview(5);
		const rejected = await insertReview(6);
		const unreachable = await insertReview(7);
		const otherBranch = await insertReview(8);
		const plainGit = await insertReview(9, { environmentId: await createGitEnvironment('Plain') });
		const deletedEnvironmentId = await createGitEnvironment('Deleted');
		const deleted = await insertReview(10, { environmentId: deletedEnvironmentId });
		await Container.get(DataSource)
			.getRepository(PromotionEnvironment)
			.delete({ id: deletedEnvironmentId });
		gitlab({
			1: { state: 'opened' },
			2: { state: 'opened', detailed_merge_status: 'requested_changes' },
			3: { state: 'merged' },
			4: { state: 'closed' },
			6: 401,
			7: 503,
			8: { state: 'merged', source_branch: 'n8n-promotion/elsewhere' },
		});

		// The public API reads first, so its own sync must record the host states.
		const publicClosed = await reviews(owner, { state: 'closed' });
		const publicOpen = await reviews(owner, { state: 'open' });
		const closedList = await inbox(owner, { state: 'closed' });
		const open = await inbox(owner, { state: 'open', category: 'waiting' });

		expect(publicClosed.data).toEqual(closedList.body.data.data.map(toPublicItem));
		expect(publicOpen.data).toEqual(open.body.data.data.map(toPublicItem));
		expect(closedList.status, JSON.stringify(closedList.body)).toBe(200);
		expect(closedList.body.data.data).toHaveLength(4);
		expect(closedList.body.data.data).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: merged, state: 'closed', reviewState: 'merged' }),
				expect.objectContaining({ id: closed, state: 'closed', reviewState: 'closed' }),
				expect.objectContaining({
					id: plainGit,
					reviewState: 'closed',
					remoteError: 'no_connection',
				}),
				expect.objectContaining({
					id: deleted,
					reviewState: 'closed',
					remoteError: 'no_connection',
				}),
			]),
		);
		expect(open.body.data.data).toHaveLength(6);
		expect(open.body.data.data).toEqual(
			expect.arrayContaining([
				{
					type: 'promotion_review',
					id: opened,
					state: 'open',
					reviewState: 'open',
					reviewType: 'gitlab',
					title: 'Promotion 1',
					webUrl: `${baseUrl}/platform/workflows/-/merge_requests/1`,
					branchName: 'n8n-promotion/1',
					environmentName: 'To production',
					requester: expect.objectContaining({ id: owner.id }),
					approver: null,
					remoteError: null,
					headCommitSha: headSha,
					runCommitSha: 'c'.repeat(40),
					hasConflicts: false,
					createdAt: expect.any(String),
					updatedAt: expect.any(String),
					viewerApproval: 'allowed',
					viewerCanClose: true,
				},
				expect.objectContaining({ id: changesRequested, reviewState: 'changes_requested' }),
				expect.objectContaining({
					id: notFound,
					title: null,
					webUrl: null,
					branchName: 'n8n-promotion/5',
					remoteError: 'not_found',
				}),
				expect.objectContaining({ id: rejected, remoteError: 'auth' }),
				expect.objectContaining({ id: unreachable, remoteError: 'unreachable' }),
				expect.objectContaining({
					id: otherBranch,
					reviewState: 'open',
					title: null,
					remoteError: 'not_found',
				}),
			]),
		);
		expect(JSON.stringify([open.body, closedList.body])).not.toContain(token);
	});

	it('counts local reviews without contacting GitLab and reflects the next list sync', async () => {
		await insertReview(1);
		const stillOpen = await insertReview(2);
		const calls = gitlab({ 1: { state: 'merged' }, 2: { state: 'opened' } });

		const before = await testServer.authAgentFor(owner).get('/inbox/summary');
		expect(calls).toEqual([]);
		expect(before.body.data.counts).toEqual({ open: 2, closed: 0 });

		const open = await inbox(owner, { state: 'open', category: 'waiting' });
		const summary = await testServer.authAgentFor(owner).get('/inbox/summary');

		expect(open.body.data.data.map(({ id }: { id: string }) => id)).toEqual([stillOpen]);
		expect(summary.body.data.counts).toEqual({ open: 1, closed: 1 });
		expect(calls.toSorted()).toEqual([1, 2]);
	});

	it('pages with the Inbox cursor and reads only the next batch from GitLab', async () => {
		const oldest = await insertReview(1);
		const middle = await insertReview(2);
		const newest = await insertReview(3);
		const calls = gitlab({
			1: { state: 'opened' },
			2: { state: 'opened' },
			3: { state: 'opened' },
		});

		const first = await inbox(owner, { state: 'open', category: 'waiting', limit: '2' });
		const callsForFirstPage = calls.length;
		const second = await inbox(owner, {
			state: 'open',
			category: 'waiting',
			limit: '2',
			cursor: first.body.data.nextCursor,
		});

		expect(first.body.data.data.map(({ id }: { id: string }) => id)).toEqual([newest, middle]);
		expect(second.body.data.data.map(({ id }: { id: string }) => id)).toEqual([oldest]);
		expect(second.body.data.nextCursor).toBeNull();
		expect(callsForFirstPage).toBe(3);
		expect(calls.slice(callsForFirstPage)).toEqual([1]);

		const publicFirst = await reviews(owner, { limit: '2' });
		const callsBeforeSecondPage = calls.length;
		const publicSecond = await reviews(owner, { limit: '2', cursor: publicFirst.nextCursor ?? '' });

		expect(publicFirst.data.map(({ id }) => id)).toEqual([newest, middle]);
		expect(publicSecond.data.map(({ id }) => id)).toEqual([oldest]);
		expect(publicSecond.nextCursor).toBeNull();
		expect(calls.slice(callsBeforeSecondPage)).toEqual([1]);
		const otherTab = await testServer
			.publicApiAgentFor(owner)
			.get('/promotions/reviews')
			.query({ state: 'closed', cursor: publicFirst.nextCursor });
		expect(otherTab.status).toBe(400);
	});

	it('shows a project admin and a custom reviewer role only the reviews of their projects, also through a key, keeps instance reviews with instance admins, and shows none on environments v1', async () => {
		const [projectA, projectB] = [
			await createTeamProject('A', owner),
			await createTeamProject('B', owner),
		];
		const ofA = await insertReview(1, { projectId: projectA.id });
		const ofB = await insertReview(2, { projectId: projectB.id });
		const ofInstance = await insertReview(3);
		gitlab({ 1: { state: 'opened' }, 2: { state: 'opened' }, 3: { state: 'opened' } });
		const writes = gitlabWrites(3);
		const member = await makeProjectAdmin(await createMember(), projectA);

		const asMember = await inbox(member, { state: 'open', category: 'waiting' });
		expect(asMember.body.data.data).toEqual([
			expect.objectContaining({ id: ofA, viewerApproval: 'allowed', viewerCanClose: false }),
		]);
		expect((await testServer.authAgentFor(member).get('/inbox/summary')).body.data.counts).toEqual({
			open: 1,
			closed: 0,
		});

		// Every member can add the scope to a key. The key reads what the member's Inbox shows.
		const created = await testServer
			.authAgentFor(member)
			.post('/api-keys')
			.send({ label: 'Reviews', expiresAt: null, scopes: ['promotions:readReviews'] });
		expect(created.status, created.text).toBe(200);
		const memberKey = testServer.publicApiAgentWithApiKey(created.body.data.rawApiKey);
		// One review for each page: the two newer, hidden reviews must not fill the first page.
		const memberList = await memberKey.get('/promotions/reviews').query({ limit: '1' });
		expect(memberList.status, memberList.text).toBe(200);
		expect(memberList.body.data.map(({ id }: { id: string }) => id)).toEqual([ofA]);
		expect(memberList.body.nextCursor).toBeNull();
		expect((await memberKey.get(`/promotions/reviews/${ofB}`)).status).toBe(404);
		expect((await memberKey.get(`/promotions/reviews/${ofInstance}`)).status).toBe(404);
		expect((await approve(member, ofInstance)).status).toBe(404);
		expect(
			(await testServer.authAgentFor(member).get(`/promotions/reviews/${ofB}/changes`)).status,
		).toBe(404);

		// A custom project role reads and approves the reviews of its project.
		const reviewerRole = await createCustomRoleWithScopeSlugs(
			['promotions:readReviews', 'promotions:approveReviews'],
			{ roleType: 'project' },
		);
		const reviewer = await createMember();
		await linkUserToProject(reviewer, projectB, reviewerRole.slug);
		expect((await inbox(reviewer, { state: 'open', category: 'waiting' })).body.data.data).toEqual([
			expect.objectContaining({ id: ofB, viewerApproval: 'allowed' }),
		]);
		expect((await approve(reviewer, ofA)).status).toBe(404);
		expect(writes).toEqual([]);
		gitlabWrites(2);
		const approved = await approve(reviewer, ofB);
		expect(approved.status, approved.text).toBe(200);
		expect(await approvedById(ofB)).toBe(reviewer.id);
		expect(await approvedById(ofA)).toBeNull();
		expect(
			(await testServer.publicApiAgentFor(owner).get(`/promotions/reviews/${uuidv7()}`)).status,
		).toBe(404);

		const preferences = Container.get(SourceControlPreferencesService);
		preferences.sourceControlPreferences = { environmentsVersion: 'v1' };
		try {
			const onV1 = await inbox(owner, { state: 'open', category: 'waiting' });
			expect(onV1.body.data.data).toEqual([]);
			expect(onV1.body.data.disabledSources).toContain('promotion_review');
			expect((await testServer.publicApiAgentFor(owner).get('/promotions/reviews')).status).toBe(
				403,
			);
		} finally {
			preferences.sourceControlPreferences = { environmentsVersion: 'v2' };
		}
	});

	describe('approve and merge', () => {
		it('lets a project admin approve and merge the head they saw, names them in a note, and closes the review', async () => {
			const project = await createTeamProject('A', owner);
			const reviewId = await insertReview(1, { projectId: project.id });
			gitlab({ 1: { state: 'opened' } });
			const writes = gitlabWrites(1);
			// The approver needs only the readReviews scope on the key.
			const approver = await makeProjectAdmin(
				await createMemberWithApiKey({ scopes: ['promotions:readReviews'] }),
				project,
			);
			const readReview = async () => {
				const response = await testServer
					.publicApiAgentFor(approver)
					.get(`/promotions/reviews/${reviewId}`);
				expect(response.status, response.text).toBe(200);
				return response.body;
			};

			// Nobody opened the Inbox yet, so the read alone must reach GitLab.
			expect(await readReview()).toEqual(
				expect.objectContaining({
					id: reviewId,
					state: 'open',
					reviewState: 'open',
					webUrl: `${baseUrl}/platform/workflows/-/merge_requests/1`,
					branchName: 'n8n-promotion/1',
					requester: expect.objectContaining({ id: owner.id }),
					approver: null,
				}),
			);
			const [row] = (await inbox(approver, { state: 'open', category: 'waiting' })).body.data.data;
			const response = await approve(approver, reviewId, row.headCommitSha);

			expect(response.status, JSON.stringify(response.body)).toBe(200);
			expect(writes).toEqual([
				['approve', { sha: headSha }],
				['merge', { sha: headSha, should_remove_source_branch: true }],
				[
					'note',
					{ body: `Approved and merged in n8n by ${approver.firstName} ${approver.lastName}.` },
				],
			]);
			const merged = expect.objectContaining({
				id: reviewId,
				state: 'closed',
				reviewState: 'merged',
				approver: expect.objectContaining({ id: approver.id }),
			});
			expect(response.body.data).toEqual(merged);
			expect((await inbox(approver, { state: 'closed' })).body.data.data).toEqual([merged]);
			expect(await readReview()).toEqual(merged);
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-approved',
				expect.objectContaining({
					reviewId,
					reviewType: 'gitlab',
					outcome: 'merged',
					durationMs: expect.any(Number),
				}),
			);
		});

		it('refuses a member and an instance on environments v1 without a GitLab write', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened' } });
			const writes = gitlabWrites(1);

			// A member without a project role cannot see the review.
			expect((await approve(await createMember(), reviewId)).status).toBe(404);
			const preferences = Container.get(SourceControlPreferencesService);
			preferences.sourceControlPreferences = { environmentsVersion: 'v1' };
			try {
				expect((await approve(await createAdmin(), reviewId)).status).toBe(403);
			} finally {
				preferences.sourceControlPreferences = { environmentsVersion: 'v2' };
			}
			expect(writes).toEqual([]);
		});

		it('refuses a project admin who made a run in the review, and lets an instance owner approve their own promotion', async () => {
			const project = await createTeamProject('A', owner);
			const projectAdmin = await makeProjectAdmin(await createMember(), project);
			const ownReview = await insertReview(1, { projectId: project.id, createdBy: projectAdmin });
			const ownerReview = await insertReview(2);
			gitlab({ 1: { state: 'opened' }, 2: { state: 'opened' } });
			const refusedWrites = gitlabWrites(1);
			gitlabWrites(2);

			expect((await inbox(projectAdmin, { state: 'open' })).body.data.data).toEqual([
				expect.objectContaining({ id: ownReview, viewerApproval: 'madeRun', viewerCanClose: true }),
			]);
			expect((await approve(projectAdmin, ownReview)).status).toBe(403);
			expect(refusedWrites).toEqual([]);
			expect(await approvedById(ownReview)).toBeNull();

			const response = await approve(owner, ownerReview);
			expect(response.status, response.text).toBe(200);
			expect(response.body.data).toEqual(
				expect.objectContaining({ id: ownerReview, reviewState: 'merged' }),
			);
		});

		it.each([
			['changes are requested', { detailed_merge_status: 'requested_changes' }, headSha, 409],
			['the merge request has conflicts', { has_conflicts: true }, headSha, 409],
			['GitLab has a newer head', {}, 'b'.repeat(40), 409],
			['the merge request comes from another branch', { source_branch: 'other' }, headSha, 404],
		])('answers without a GitLab write when %s', async (_case, answer, sha, status) => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened', ...answer } });
			const writes = gitlabWrites(1);

			expect((await approve(await createAdmin(), reviewId, sha)).status).toBe(status);
			expect(writes).toEqual([]);
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-approved',
				expect.objectContaining({
					reviewId,
					outcome: 'failed',
					failureKind: 'user',
				}),
			);
			expect(await approvedById(reviewId)).toBeNull();
		});

		it('lets one of two admins approve at the same time', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened' } });
			const writes = gitlabWrites(1, { mergeDelayMs: 300 });
			const [first, second] = [await createAdmin(), await createAdmin()];

			const responses = await Promise.all([approve(first, reviewId), approve(second, reviewId)]);

			expect(responses.map(({ status }) => status).toSorted()).toEqual([200, 409]);
			expect(writes.filter(([call]) => call === 'merge')).toHaveLength(1);
		});

		it('releases the claim when GitLab refuses the merge, so the admin can retry', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened' } });
			// The second approval fails because GitLab already counts the first one.
			const writes = gitlabWrites(1, { approve: [201, 401], merge: [405, 200] });
			const admin = await createUser({ role: GLOBAL_ADMIN_ROLE, firstName: '', lastName: '' });

			const refused = await approve(admin, reviewId);
			expect(refused.status).toBe(400);
			expect(refused.body.message).toContain("GitLab can't merge this merge request now.");
			expect(JSON.stringify(refused.body)).not.toContain(token);
			expect(await approvedById(reviewId)).toBeNull();

			expect((await approve(admin, reviewId)).status).toBe(200);
			expect(writes.map(([call]) => call)).toEqual([
				'approve',
				'merge',
				'approve',
				'merge',
				'note',
			]);
			expect(writes.at(-1)).toEqual(['note', { body: 'Approved and merged in n8n.' }]);
		});

		it('answers Merged when an Inbox sync records the merge first', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened' } });
			gitlabWrites(1, {
				beforeMerge: async () => {
					await reviewRepository.update({ id: reviewId }, { state: 'merged' });
				},
			});

			const response = await approve(await createAdmin(), reviewId);

			expect(response.body.data).toMatchObject({ state: 'closed', reviewState: 'merged' });
		});

		it('finishes the approval when GitLab merged but its answer was lost', async () => {
			const reviewId = await insertReview(1);
			const answers: Record<number, GitLabAnswer> = { 1: { state: 'opened' } };
			gitlab(answers);
			const writes = gitlabWrites(1, {
				merge: ['reset'],
				beforeMerge: async () => {
					answers[1] = { state: 'merged' };
				},
			});
			const admin = await createAdmin();

			const response = await approve(admin, reviewId);

			expect(response.status, JSON.stringify(response.body)).toBe(200);
			expect(response.body.data).toMatchObject({
				reviewState: 'merged',
				approver: expect.objectContaining({ id: admin.id }),
			});
			expect(writes.at(-1)?.[0]).toBe('note');
		});

		it('keeps the claim, and shows no approver, when GitLab does not confirm the merge', async () => {
			const reviewId = await insertReview(1);
			const answers: Record<number, GitLabAnswer> = { 1: { state: 'opened' } };
			gitlab(answers);
			gitlabWrites(1, {
				merge: ['reset'],
				beforeMerge: async () => {
					answers[1] = 503;
				},
			});
			const admin = await createAdmin();

			const response = await approve(admin, reviewId);

			expect(response.status).toBe(503);
			expect(response.body.message).toContain("GitLab didn't confirm the merge");
			expect(await approvedById(reviewId)).toBe(admin.id);
			answers[1] = { state: 'opened' };
			expect((await approve(await createAdmin(), reviewId)).status).toBe(409);
			const [row] = (await inbox(admin, { state: 'open', category: 'waiting' })).body.data.data;
			expect(row).toMatchObject({ id: reviewId, approver: null });
		});

		it('lets an admin take a claim older than two minutes', async () => {
			const stale = await insertReview(1);
			const live = await insertReview(2);
			const other = await createAdmin();
			const claimedAgo = async (reviewId: string, ms: number) =>
				await reviewRepository.update(
					{ id: reviewId },
					{ approvedById: other.id, approvedAt: new Date(Date.now() - ms) },
				);
			await claimedAgo(stale, 3 * 60_000);
			await claimedAgo(live, 30_000);
			gitlab({ 1: { state: 'opened' }, 2: { state: 'opened' } });
			gitlabWrites(1);
			gitlabWrites(2);
			const admin = await createAdmin();

			expect((await approve(admin, stale)).status).toBe(200);
			expect((await approve(admin, live)).status).toBe(409);
			expect(await approvedById(live)).toBe(other.id);
		});
	});

	describe('close', () => {
		const close = async (user: User, reviewId: string) =>
			await testServer.authAgentFor(user).post(`/promotions/reviews/${reviewId}/close`);

		const stateOf = async (reviewId: string) =>
			(await reviewRepository.findOneByOrFail({ id: reviewId })).state;

		it('lets the requester close their review in n8n only, and a later Inbox sync does not open it again', async () => {
			const project = await createTeamProject('A', owner);
			const requester = await makeProjectAdmin(await createMember(), project);
			const reviewId = await insertReview(1, { projectId: project.id, createdBy: requester });
			// GitLab keeps answering that the merge request is open.
			gitlab({ 1: { state: 'opened' } });
			const writes = gitlabWrites(1);

			const response = await close(requester, reviewId);

			expect(response.status, JSON.stringify(response.body)).toBe(200);
			expect(response.body.data).toMatchObject({
				id: reviewId,
				state: 'closed',
				reviewState: 'closed',
			});
			expect(writes).toEqual([]);

			// The list syncs only open reviews with the host.
			const closed = (await inbox(requester, { state: 'closed' })).body.data;
			expect(closed.data).toEqual([
				expect.objectContaining({ id: reviewId, reviewState: 'closed' }),
			]);
			expect((await inbox(requester, { state: 'open' })).body.data.data).toEqual([]);
			expect(await stateOf(reviewId)).toBe('closed');
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-closed',
				expect.objectContaining({
					reviewId,
					reviewType: 'gitlab',
					hostStatus: 'open',
					outcome: 'closed',
					durationMs: expect.any(Number),
				}),
			);
		});

		it('closes a review on which a reviewer requested changes', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: { state: 'opened', detailed_merge_status: 'requested_changes' } });

			expect((await close(await createAdmin(), reviewId)).status).toBe(200);
			expect(await stateOf(reviewId)).toBe('closed');
		});

		it('refuses to let a project reader who is not the requester close or approve, hides the review from a member, and answers 404 for an unknown review', async () => {
			const project = await createTeamProject('A', owner);
			const reviewId = await insertReview(1, { projectId: project.id });
			gitlab({ 1: { state: 'opened' } });
			const writes = gitlabWrites(1);
			// A custom project role that reads the reviews, but cannot approve them.
			const readerRole = await createCustomRoleWithScopeSlugs(['promotions:readReviews'], {
				roleType: 'project',
			});
			const reader = await createMember();
			await linkUserToProject(reader, project, readerRole.slug);

			expect((await close(reader, reviewId)).status).toBe(403);
			expect((await approve(reader, reviewId)).status).toBe(403);
			expect(writes).toEqual([]);
			expect((await close(await createMember(), reviewId)).status).toBe(404);
			expect(await stateOf(reviewId)).toBe('open');
			expect((await close(await createAdmin(), uuidv7())).status).toBe(404);
		});

		it('lets a project editor approve without closing the review of another member, and hides the review from a project viewer', async () => {
			const project = await createTeamProject('A', owner);
			const reviewId = await insertReview(1, { projectId: project.id });
			gitlab({ 1: { state: 'opened' } });
			gitlabWrites(1);
			const editor = await createMember();
			await linkUserToProject(editor, project, 'project:editor');
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			expect((await approve(viewer, reviewId)).status).toBe(404);
			expect((await inbox(editor, { state: 'open' })).body.data.data).toEqual([
				expect.objectContaining({ id: reviewId, viewerApproval: 'allowed', viewerCanClose: false }),
			]);
			expect((await close(editor, reviewId)).status).toBe(403);

			const approved = await approve(editor, reviewId);
			expect(approved.status, approved.text).toBe(200);
			expect(await approvedById(reviewId)).toBe(editor.id);
		});

		it.each(['merged', 'closed'] as const)(
			'records a merge request that already %s on GitLab, and refuses the close',
			async (state) => {
				const reviewId = await insertReview(1);
				gitlab({ 1: { state } });

				const response = await close(await createAdmin(), reviewId);

				expect(response.status).toBe(409);
				expect(await stateOf(reviewId)).toBe(state);
			},
		);

		it('refuses a review that is already closed in n8n', async () => {
			const reviewId = await insertReview(1);
			await reviewRepository.update({ id: reviewId }, { state: 'closed' });

			expect((await close(await createAdmin(), reviewId)).status).toBe(409);
			// n8n never asked GitLab, so the event names no host status.
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-closed',
				expect.objectContaining({ hostStatus: null, outcome: 'failed', failureKind: 'user' }),
			);
		});

		it('keeps the review open and asks to try again when GitLab does not answer', async () => {
			const reviewId = await insertReview(1);
			gitlab({ 1: 503 });

			const response = await close(await createAdmin(), reviewId);

			expect(response.status).toBe(503);
			expect(response.body.message).toContain('Try again');
			expect(await stateOf(reviewId)).toBe('open');
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-closed',
				expect.objectContaining({ hostStatus: 'unreachable', outcome: 'failed' }),
			);
		});

		it('reports an invalid GitLab answer as an unexpected failure, not as a host outage', async () => {
			const reviewId = await insertReview(1);
			nock(baseUrl)
				.matchHeader('PRIVATE-TOKEN', token)
				.get(`/api/v4/projects/${projectId}/merge_requests/1`)
				.reply(200, { iid: 'not a number' });

			const response = await close(await createAdmin(), reviewId);

			expect(response.status).toBe(500);
			expect(response.body.message).not.toContain('Try again');
			expect(await stateOf(reviewId)).toBe('open');
			expect(emitSpy).toHaveBeenCalledWith(
				'promotion-review-closed',
				expect.objectContaining({ outcome: 'failed', failureKind: 'unexpected' }),
			);
		});

		it('keeps a review closed when a sync that read it while open writes its older state later', async () => {
			const reviewId = await insertReview(1);
			// GitLab holds its answer until the test releases it, so the order of the steps is fixed.
			const requested = createDeferredPromise<undefined>();
			const release = createDeferredPromise<undefined>();
			nock(baseUrl)
				.matchHeader('PRIVATE-TOKEN', token)
				.get(`/api/v4/projects/${projectId}/merge_requests/1`)
				.reply((_uri, _body, respond) => {
					requested.resolve(undefined);
					void release.promise.then(() =>
						respond(null, [
							200,
							mergeRequest(1, { state: 'opened', detailed_merge_status: 'requested_changes' }),
						]),
					);
				});
			const admin = await createAdmin();
			const recordHostState = vi.spyOn(reviewRepository, 'recordHostState');
			const sync = inbox(admin, { state: 'open' });

			// The sync has loaded the open review and now waits for GitLab.
			await requested.promise;
			const closedAt = new Date();
			expect(await reviewRepository.closeByUser(reviewId, closedAt, new Date(0), {})).toBe(true);
			release.resolve(undefined);
			await sync;

			// The sync tried to record `changes_requested`. The database refused it.
			expect(recordHostState).toHaveBeenCalledWith(reviewId, 'changes_requested', expect.any(Date));
			await expect(recordHostState.mock.results[0].value).resolves.toBe(false);
			expect(await reviewRepository.findOneByOrFail({ id: reviewId })).toMatchObject({
				state: 'closed',
				lastStateChangeAt: closedAt,
			});
			recordHostState.mockRestore();
		});

		it('closes a review that GitLab cannot find, or whose environment no longer uses GitLab', async () => {
			const missing = await insertReview(1);
			const withoutHost = await insertReview(2, {
				environmentId: await createGitEnvironment('git'),
			});
			const hostCalls = gitlab({});
			const admin = await createAdmin();

			expect((await close(admin, missing)).status).toBe(200);
			expect((await close(admin, withoutHost)).status).toBe(200);
			// A review without a GitLab environment never reaches the host.
			expect(hostCalls).toEqual([1]);
			expect(await stateOf(missing)).toBe('closed');
			expect(await stateOf(withoutHost)).toBe('closed');
		});

		it('refuses a review with a live approval claim, and closes one with an old claim', async () => {
			const live = await insertReview(1);
			const stale = await insertReview(2);
			const approver = await createAdmin();
			const claimedAgo = async (reviewId: string, ms: number) =>
				await reviewRepository.update(
					{ id: reviewId },
					{ approvedById: approver.id, approvedAt: new Date(Date.now() - ms) },
				);
			await claimedAgo(live, 30_000);
			await claimedAgo(stale, 3 * 60_000);
			gitlab({ 1: { state: 'opened' }, 2: { state: 'opened' } });
			const admin = await createAdmin();

			expect((await close(admin, live)).status).toBe(409);
			expect(await stateOf(live)).toBe('open');
			expect((await close(admin, stale)).status).toBe(200);
		});
	});
});
