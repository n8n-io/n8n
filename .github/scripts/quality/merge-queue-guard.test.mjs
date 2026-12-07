import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	classifyMergeQueueFailure,
	extractFailingJobs,
	extractOverrideReason,
	findValidOverride,
	formatRemovalComment,
	formatRemovalMarker,
	nextStrikeState,
	parseMergeQueueBranch,
	parseRemovalMarker,
	runCheck,
	runNotify,
	runOverride,
} from './merge-queue-guard.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const SHA_MASTER = '0'.repeat(40);
const T1 = '2026-12-03T10:00:00.000Z';
const T2 = '2026-12-03T10:10:00.000Z';
const T3 = '2026-12-03T10:20:00.000Z';

describe('parseMergeQueueBranch & removal marker', () => {
	it('parses gh-readonly-queue branch names', () => {
		assert.deepEqual(parseMergeQueueBranch(`gh-readonly-queue/master/pr-44247-${SHA_A}`), {
			prNumber: 44247,
			baseSha: SHA_A,
		});
		assert.equal(parseMergeQueueBranch('feature/foo'), null);
	});

	it('round-trips strike marker with strike_at and accepts legacy marker', () => {
		const marker = formatRemovalMarker({ sha: SHA_A, strikes: 2, strikeAt: T2 });
		assert.deepEqual(parseRemovalMarker(`${marker}\nsome body`), {
			sha: SHA_A,
			strikes: 2,
			strikeAt: T2,
		});
		assert.deepEqual(parseRemovalMarker('<!-- merge-queue-removal -->\nold text'), {
			sha: null,
			strikes: 0,
			strikeAt: null,
		});
		assert.equal(parseRemovalMarker('plain comment'), null);
	});
});

describe('classifyMergeQueueFailure', () => {
	it('identifies head-of-chain failure when base_sha is not a failing merge_group head', () => {
		const runs = [
			{
				id: 101,
				name: 'CI: Pull Requests (Build, Test, Lint)',
				head_branch: `gh-readonly-queue/master/pr-44247-${SHA_MASTER}`,
				head_sha: SHA_A,
				conclusion: 'failure',
				created_at: '2026-12-02T18:00:00Z',
			},
		];
		const result = classifyMergeQueueFailure(44247, runs);
		assert.equal(result.kind, 'head');
		assert.equal(result.failedRun.id, 101);
	});

	it('walks stacked chain to root failing PR for collateral evictions', () => {
		const runs = [
			{
				id: 103,
				head_branch: `gh-readonly-queue/master/pr-45980-${SHA_B}`,
				head_sha: SHA_C,
				conclusion: 'failure',
				created_at: '2026-12-02T18:02:00Z',
			},
			{
				id: 102,
				head_branch: `gh-readonly-queue/master/pr-45880-${SHA_A}`,
				head_sha: SHA_B,
				conclusion: 'failure',
				created_at: '2026-12-02T18:01:00Z',
			},
			{
				id: 101,
				head_branch: `gh-readonly-queue/master/pr-44247-${SHA_MASTER}`,
				head_sha: SHA_A,
				conclusion: 'failure',
				created_at: '2026-12-02T18:00:00Z',
			},
		];
		const result = classifyMergeQueueFailure(45980, runs);
		assert.equal(result.kind, 'collateral');
		assert.equal(result.rootPrNumber, 44247);
	});

	it('returns unknown when no failing merge_group run matches the PR', () => {
		assert.deepEqual(classifyMergeQueueFailure(99999, []), { kind: 'unknown' });
	});
});

describe('extractFailingJobs & strike tracking', () => {
	it('filters all three rollup jobs and extracts failed step names', () => {
		const jobs = [
			{
				name: 'Required Checks',
				conclusion: 'failure',
				steps: [{ name: 'Validate', conclusion: 'failure' }],
			},
			{ name: 'Required PR Quality Checks', conclusion: 'failure', steps: [] },
			{ name: 'Unit tests / Unit tests', conclusion: 'failure', steps: [] },
			{
				name: 'Unit tests / Frontend (4/4)',
				conclusion: 'failure',
				html_url: 'https://github.com/n8n-io/n8n/actions/runs/1/job/2',
				steps: [
					{ name: 'Checkout', conclusion: 'success' },
					{ name: 'Test', conclusion: 'failure' },
				],
			},
		];
		assert.deepEqual(extractFailingJobs(jobs), [
			{
				name: 'Unit tests / Frontend (4/4)',
				htmlUrl: 'https://github.com/n8n-io/n8n/actions/runs/1/job/2',
				failedSteps: ['Test'],
			},
		]);
	});

	it('increments strikes only on head failures, preserves strike_at on collateral/non-CI, and resets on new SHA', () => {
		const strike1Body = formatRemovalMarker({ sha: SHA_A, strikes: 1, strikeAt: T1 });
		assert.deepEqual(nextStrikeState(null, SHA_A, 'head', T1), { strikes: 1, strikeAt: T1 });
		assert.deepEqual(nextStrikeState(strike1Body, SHA_A, 'head', T2), { strikes: 2, strikeAt: T2 });
		// Collateral or unknown preserves both strikes and strikeAt so accepted overrides survive
		assert.deepEqual(nextStrikeState(strike1Body, SHA_A, 'collateral', T3), {
			strikes: 1,
			strikeAt: T1,
		});
		assert.deepEqual(nextStrikeState(strike1Body, SHA_A, 'unknown', T3), {
			strikes: 1,
			strikeAt: T1,
		});
		// New SHA resets
		assert.deepEqual(nextStrikeState(strike1Body, SHA_B, 'head', T3), { strikes: 1, strikeAt: T3 });
		assert.deepEqual(nextStrikeState(strike1Body, SHA_B, 'collateral', T3), {
			strikes: 0,
			strikeAt: null,
		});
	});

	it('formats distinct comments for collateral, strike 1, and strike 2', () => {
		const collateral = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 0,
			diagnosis: { kind: 'collateral', rootPrNumber: 44247, rootRun: {}, failedRun: {} },
			failingJobs: [],
			timestamp: T1,
		});
		assert.match(collateral, /collateral behind failing PR #44247/);

		const strike2 = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 2,
			strikeAt: T2,
			diagnosis: {
				kind: 'head',
				failedRun: { name: 'CI', html_url: 'https://example.com/run/1' },
			},
			failingJobs: [
				{
					name: 'Unit tests / Frontend',
					htmlUrl: 'https://example.com/job/2',
					failedSteps: ['Test'],
				},
			],
			timestamp: T2,
		});
		assert.match(strike2, /Merge queue blocked on `aaaaaaa` \(2 head-of-chain CI failures\)/);
		assert.match(strike2, /\/merge-queue-override <reason>/);
	});
});

describe('override parsing & check/notify/override end-to-end', () => {
	it('requires a non-empty reason after /merge-queue-override', () => {
		assert.equal(extractOverrideReason('/merge-queue-override'), null);
		assert.equal(extractOverrideReason('/merge-queue-override   '), null);
		assert.equal(extractOverrideReason('/merge-queue-override-other foo'), null);
		assert.equal(
			extractOverrideReason('/merge-queue-override master was broken on Nov 30'),
			'master was broken on Nov 30',
		);
	});

	it('accepts override only after strike_at and from a write user', async () => {
		const perms = { outsider: 'read', maintainer: 'write' };
		const getPermission = async (u) => perms[u] ?? 'none';

		const rejected = await findValidOverride(
			[
				{
					body: '/merge-queue-override stale reason',
					created_at: '2026-12-03T09:00:00Z',
					user: { login: 'maintainer' },
				},
				{
					body: '/merge-queue-override community user',
					created_at: '2026-12-03T10:05:00Z',
					user: { login: 'outsider' },
				},
			],
			{ since: '2026-12-03T10:00:00Z', getPermission },
		);
		assert.equal(rejected, null);

		const accepted = await findValidOverride(
			[
				{
					body: '/merge-queue-override broken master fixed in #45783',
					created_at: '2026-12-03T10:05:00Z',
					user: { login: 'maintainer' },
				},
			],
			{ since: '2026-12-03T10:00:00Z', getPermission },
		);
		assert.deepEqual(accepted, {
			commenter: 'maintainer',
			reason: 'broken master fixed in #45783',
		});
	});

	it('runCheck blocks at 2 strikes, clears on new SHA, and keeps override valid after later collateral comment updates', async () => {
		const sticky = {
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 2, strikeAt: T1 })}\ncollateral later`,
			// Comment was updated at T3 by a collateral removal, AFTER the T2 override
			updated_at: T3,
		};
		const makeOctokit = (comments, permission = 'write') => ({
			paginate: async () => comments,
			rest: {
				issues: { listComments: {} },
				repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission } }) },
			},
		});

		await assert.rejects(
			() =>
				runCheck({
					octokit: makeOctokit([sticky]),
					owner: 'n8n-io',
					repo: 'n8n',
					prNumber: 1,
					headSha: SHA_A,
				}),
			/failed at the head of the merge queue 2 times/,
		);

		// New commit SHA clears automatically
		await runCheck({
			octokit: makeOctokit([sticky]),
			owner: 'n8n-io',
			repo: 'n8n',
			prNumber: 1,
			headSha: SHA_B,
		});

		// Override posted at T2 (after strikeAt=T1, even though before collateral updated_at=T3) stays valid
		await runCheck({
			octokit: makeOctokit([
				sticky,
				{
					user: { login: 'maintainer' },
					body: '/merge-queue-override infra outage',
					created_at: T2,
				},
			]),
			owner: 'n8n-io',
			repo: 'n8n',
			prNumber: 1,
			headSha: SHA_A,
		});
	});

	it('runNotify at strike 2 re-requests Merge Queue Guard, sends webhook when configured, and preserves strikes on non-CI removals', async () => {
		const rerequested = [];
		const updatedComments = [];
		const fetchCalls = [];
		const origFetch = globalThis.fetch;
		globalThis.fetch = async (url, init) => {
			fetchCalls.push({ url, body: JSON.parse(init.body), headers: init.headers });
			return { ok: true, status: 200 };
		};

		try {
			const existingSticky = {
				id: 99,
				user: { login: 'github-actions[bot]' },
				body: `${formatRemovalMarker({ sha: SHA_A, strikes: 1, strikeAt: T1 })}\nstrike 1`,
			};
			const makeOctokit = (checkRuns) => ({
				paginate: async () => [existingSticky],
				rest: {
					actions: {
						listWorkflowRunsForRepo: async () => ({
							data: {
								workflow_runs: [
									{
										id: 500,
										name: 'CI: Pull Requests',
										html_url: 'https://example.com/run/500',
										head_branch: `gh-readonly-queue/master/pr-42-${SHA_MASTER}`,
										head_sha: SHA_B,
										conclusion: 'failure',
										created_at: T2,
									},
								],
							},
						}),
						listJobsForWorkflowRun: async () => ({
							data: {
								jobs: [
									{
										name: 'Unit tests / Frontend (4/4)',
										conclusion: 'failure',
										html_url: 'https://example.com/job/1',
										steps: [{ name: 'Test', conclusion: 'failure' }],
									},
								],
							},
						}),
					},
					issues: {
						listComments: {},
						updateComment: async (args) => updatedComments.push(args),
					},
					checks: {
						listForRef: async () => ({ data: { check_runs: checkRuns } }),
						rerequestRun: async (args) => rerequested.push(args),
					},
				},
			});

			const pr = {
				number: 42,
				html_url: 'https://github.com/n8n-io/n8n/pull/42',
				title: 'feat: test',
				user: { login: 'alice' },
				head: { sha: SHA_A },
			};

			// Non-CI removal preserves existing strike 1
			await runNotify({
				octokit: makeOctokit([]),
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_TIMEOUT',
				webhookUrl: 'https://hooks.example.com/strike',
				webhookToken: 'tok',
				now: T2,
			});
			assert.match(
				updatedComments.at(-1).body,
				new RegExp(`sha=${SHA_A} strikes=1 strike_at=${T1}`),
			);
			assert.equal(fetchCalls.length, 0);

			// Strike 2 re-requests completed check run and fires webhook (even if webhook unset case skips)
			await runNotify({
				octokit: makeOctokit([
					{ id: 701, status: 'in_progress', completed_at: null },
					{ id: 700, status: 'completed', completed_at: T1 },
				]),
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_FAILURE',
				webhookUrl: 'https://hooks.example.com/strike',
				webhookToken: 'tok',
				now: T2,
			});
			assert.deepEqual(rerequested, [{ owner: 'n8n-io', repo: 'n8n', check_run_id: 700 }]);
			assert.equal(fetchCalls.length, 1);
			assert.equal(fetchCalls[0].body.strikes, 2);
			assert.equal(fetchCalls[0].headers['x-api-token'], 'tok');

			// Unset webhook URL does not call fetch
			await runNotify({
				octokit: makeOctokit([{ id: 700, status: 'completed', completed_at: T1 }]),
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_FAILURE',
				webhookUrl: '',
				webhookToken: '',
				now: T2,
			});
			assert.equal(fetchCalls.length, 1);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it('runOverride rejects non-write users/missing reasons and re-requests guard + reacts +1 on valid override', async () => {
		const createdComments = [];
		const rerequested = [];
		const reactions = [];
		const makeOctokit = (permission) => ({
			rest: {
				repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission } }) },
				issues: { createComment: async (args) => createdComments.push(args) },
				pulls: { get: async () => ({ data: { head: { sha: SHA_A } } }) },
				checks: {
					listForRef: async () => ({
						data: {
							check_runs: [
								{ id: 801, status: 'in_progress', completed_at: null },
								{ id: 800, status: 'completed', completed_at: T1 },
							],
						},
					}),
					rerequestRun: async (args) => rerequested.push(args),
				},
				reactions: { createForIssueComment: async (args) => reactions.push(args) },
			},
		});

		await assert.rejects(
			() =>
				runOverride({
					octokit: makeOctokit('read'),
					owner: 'n8n-io',
					repo: 'n8n',
					prNumber: 1,
					commenter: 'outsider',
					commentId: 10,
					commentBody: '/merge-queue-override please',
				}),
			/requires write access/,
		);

		await assert.rejects(
			() =>
				runOverride({
					octokit: makeOctokit('write'),
					owner: 'n8n-io',
					repo: 'n8n',
					prNumber: 1,
					commenter: 'maintainer',
					commentId: 11,
					commentBody: '/merge-queue-override',
				}),
			/requires a non-empty reason/,
		);
		assert.equal(createdComments.length, 1);

		await runOverride({
			octokit: makeOctokit('write'),
			owner: 'n8n-io',
			repo: 'n8n',
			prNumber: 1,
			commenter: 'maintainer',
			commentId: 12,
			commentBody: '/merge-queue-override master broken on Nov 30',
		});
		assert.deepEqual(rerequested, [{ owner: 'n8n-io', repo: 'n8n', check_run_id: 800 }]);
		assert.deepEqual(reactions, [{ owner: 'n8n-io', repo: 'n8n', comment_id: 12, content: '+1' }]);
	});
});
