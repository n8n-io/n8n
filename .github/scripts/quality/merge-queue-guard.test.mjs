import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	classifyMergeQueueFailure,
	extractFailingJobs,
	extractOverrideReason,
	findValidOverride,
	formatRemovalComment,
	formatRemovalMarker,
	nextStrikeCount,
	parseMergeQueueBranch,
	parseRemovalMarker,
	runCheck,
	runOverride,
} from './merge-queue-guard.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const SHA_MASTER = '0'.repeat(40);

describe('parseMergeQueueBranch & removal marker', () => {
	it('parses gh-readonly-queue branch names', () => {
		assert.deepEqual(parseMergeQueueBranch(`gh-readonly-queue/master/pr-44247-${SHA_A}`), {
			prNumber: 44247,
			baseSha: SHA_A,
		});
		assert.equal(parseMergeQueueBranch('feature/foo'), null);
	});

	it('round-trips strike marker and accepts legacy marker', () => {
		const marker = formatRemovalMarker({ sha: SHA_A, strikes: 2 });
		assert.deepEqual(parseRemovalMarker(`${marker}\nsome body`), { sha: SHA_A, strikes: 2 });
		assert.deepEqual(parseRemovalMarker('<!-- merge-queue-removal -->\nold text'), {
			sha: null,
			strikes: 0,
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
	it('filters rollup jobs and extracts failed step names', () => {
		const jobs = [
			{
				name: 'Required Checks',
				conclusion: 'failure',
				steps: [{ name: 'Validate', conclusion: 'failure' }],
			},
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

	it('increments strikes only on head-of-chain failures for the same SHA and resets on new SHA', () => {
		const strike1Body = formatRemovalMarker({ sha: SHA_A, strikes: 1 });
		assert.equal(nextStrikeCount(null, SHA_A, 'head'), 1);
		assert.equal(nextStrikeCount(strike1Body, SHA_A, 'head'), 2);
		assert.equal(nextStrikeCount(strike1Body, SHA_A, 'collateral'), 1);
		assert.equal(nextStrikeCount(strike1Body, SHA_B, 'head'), 1);
		assert.equal(nextStrikeCount(strike1Body, SHA_B, 'collateral'), 0);
	});

	it('formats distinct comments for collateral, strike 1, and strike 2', () => {
		const collateral = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 0,
			diagnosis: { kind: 'collateral', rootPrNumber: 44247, rootRun: {}, failedRun: {} },
			failingJobs: [],
			timestamp: '2026-12-03T00:00:00Z',
		});
		assert.match(collateral, /collateral behind failing PR #44247/);

		const strike2 = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 2,
			diagnosis: { kind: 'head', failedRun: { name: 'CI', html_url: 'https://example.com/run/1' } },
			failingJobs: [
				{
					name: 'Unit tests / Frontend',
					htmlUrl: 'https://example.com/job/2',
					failedSteps: ['Test'],
				},
			],
			timestamp: '2026-12-03T00:00:00Z',
		});
		assert.match(strike2, /Merge queue blocked on `aaaaaaa` \(2 head-of-chain CI failures\)/);
		assert.match(strike2, /\/merge-queue-override <reason>/);
	});
});

describe('override parsing & check/override enforcement', () => {
	it('requires a non-empty reason after /merge-queue-override', () => {
		assert.equal(extractOverrideReason('/merge-queue-override'), null);
		assert.equal(extractOverrideReason('/merge-queue-override   '), null);
		assert.equal(extractOverrideReason('/merge-queue-override-other foo'), null);
		assert.equal(
			extractOverrideReason('/merge-queue-override master was broken on Nov 30'),
			'master was broken on Nov 30',
		);
	});

	it('accepts override only after the sticky comment timestamp and from a write user', async () => {
		const perms = { outsider: 'read', maintainer: 'write' };
		const getPermission = async (u) => perms[u] ?? 'none';

		// Stale override before strike 2 and read-only user override are both rejected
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

	it('runCheck blocks at 2 strikes on same SHA and passes on new SHA or valid override', async () => {
		const sticky = {
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 2 })}\nblocked`,
			updated_at: '2026-12-03T10:00:00Z',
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

		// Valid override after sticky updated_at clears
		await runCheck({
			octokit: makeOctokit([
				sticky,
				{
					user: { login: 'maintainer' },
					body: '/merge-queue-override infra outage',
					created_at: '2026-12-03T10:01:00Z',
				},
			]),
			owner: 'n8n-io',
			repo: 'n8n',
			prNumber: 1,
			headSha: SHA_A,
		});
	});

	it('runOverride rejects non-write users and missing reasons', async () => {
		const createdComments = [];
		const makeOctokit = (permission) => ({
			rest: {
				repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission } }) },
				issues: { createComment: async (args) => createdComments.push(args) },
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
	});
});
