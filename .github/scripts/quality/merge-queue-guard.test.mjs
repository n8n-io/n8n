import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	classifyMergeQueueFailure,
	extractBranchProtectionIssues,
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

	it('formats distinct comments with GitHub alert callouts for strike 1, strike 2, and BRANCH_PROTECTIONS', () => {
		const collateral = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 0,
			diagnosis: { kind: 'collateral', rootPrNumber: 44247, rootRun: {}, failedRun: {} },
			failingJobs: [],
			timestamp: T1,
		});
		assert.match(collateral, /collateral behind failing PR #44247/);
		assert.doesNotMatch(collateral, /> \[!(?:WARNING|CAUTION)\]/);

		const strike1 = formatRemovalComment({
			reason: 'CI_FAILURE',
			headSha: SHA_A,
			strikes: 1,
			strikeAt: T1,
			diagnosis: {
				kind: 'head',
				failedRun: { name: 'CI', html_url: 'https://example.com/run/1' },
			},
			failingJobs: [
				{
					name: 'Unit tests / Backend',
					htmlUrl: 'https://example.com/job/1',
					failedSteps: ['Test'],
				},
			],
			timestamp: T1,
		});
		assert.match(strike1, /^<!-- merge-queue-removal .+ -->\n\n> \[!WARNING\]\n/);
		assert.match(strike1, /> - \[Unit tests \/ Backend\]\(https:\/\/example\.com\/job\/1\)/);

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
		assert.match(strike2, /^<!-- merge-queue-removal .+ -->\n\n> \[!CAUTION\]\n/);
		assert.match(
			strike2,
			/Merge queue strike limit reached on `aaaaaaa` \(2 head-of-chain CI failures\)/,
		);
		assert.match(strike2, /\/merge-queue-override <reason>/);

		const branchProtectionsWithDetails = formatRemovalComment({
			reason: 'BRANCH_PROTECTIONS',
			headSha: SHA_A,
			strikes: 1,
			strikeAt: T1,
			diagnosis: { kind: 'unknown' },
			failingJobs: [],
			branchProtectionIssues: [
				'Required review approval is missing (including any required code owner reviews).',
				'Failing check: [Merge Queue Guard](https://example.com/check/1) (`failure`)',
			],
			timestamp: T2,
		});
		assert.match(
			branchProtectionsWithDetails,
			/^<!-- merge-queue-removal .+ -->\n\n> \[!WARNING\]\n/,
		);
		assert.match(branchProtectionsWithDetails, /> Unmet requirements:/);
		assert.match(branchProtectionsWithDetails, /> - Required review approval is missing/);
		assert.match(
			branchProtectionsWithDetails,
			/> - Failing check: \[Merge Queue Guard\]\(https:\/\/example\.com\/check\/1\) \(`failure`\)/,
		);

		const branchProtectionsFallback = formatRemovalComment({
			reason: 'BRANCH_PROTECTIONS',
			headSha: SHA_A,
			strikes: 0,
			diagnosis: { kind: 'unknown' },
			failingJobs: [],
			branchProtectionIssues: [],
			timestamp: T2,
		});
		assert.match(branchProtectionsFallback, /^<!-- merge-queue-removal .+ -->\n\n> \[!WARNING\]\n/);
		assert.match(branchProtectionsFallback, /Could not identify the specific unmet rule/);
	});
});

describe('extractBranchProtectionIssues', () => {
	it('extracts draft, conflict, behind, and review decision blockers', () => {
		const issues = extractBranchProtectionIssues({
			prState: {
				isDraft: true,
				mergeable: 'CONFLICTING',
				mergeStateStatus: 'BEHIND',
				reviewDecision: 'CHANGES_REQUESTED',
				unresolvedReviewThreads: 2,
			},
			checkRuns: [],
		});
		assert.deepEqual(issues, [
			'PR is marked as a draft (mark it ready for review).',
			'PR has merge conflicts with the base branch.',
			'PR branch is behind the base branch (update or rebase on the base branch).',
			'Changes requested by a reviewer (address or dismiss requested changes).',
		]);

		const reviewRequired = extractBranchProtectionIssues({
			prState: {
				isDraft: false,
				mergeable: 'MERGEABLE',
				mergeStateStatus: 'BLOCKED',
				reviewDecision: 'REVIEW_REQUIRED',
				unresolvedReviewThreads: 0,
			},
			checkRuns: [],
		});
		assert.deepEqual(reviewRequired, [
			'Required review approval is missing (including any required code owner reviews).',
		]);
	});

	it('deduplicates check runs, excludes current notify run, filters rollups when specific checks exist, and caps long lists', () => {
		const issues = extractBranchProtectionIssues({
			prState: { mergeStateStatus: 'BLOCKED', reviewDecision: 'APPROVED' },
			currentRunId: '900',
			checkRuns: [
				// Old failed run superseded by newer successful re-run: must NOT be reported
				{
					id: 10,
					name: 'Lint',
					status: 'completed',
					conclusion: 'failure',
					html_url: 'https://example.com/actions/runs/100/job/10',
				},
				{
					id: 20,
					name: 'Lint',
					status: 'completed',
					conclusion: 'success',
					html_url: 'https://example.com/actions/runs/101/job/20',
				},
				// Current notify workflow run: must be excluded
				{
					id: 30,
					name: 'notify',
					status: 'in_progress',
					conclusion: null,
					html_url: 'https://example.com/actions/runs/900/job/30',
				},
				// Different run whose ID starts with '900' must NOT be excluded
				{
					id: 31,
					name: 'E2E',
					status: 'queued',
					conclusion: null,
					html_url: 'https://example.com/actions/runs/9001/job/31',
				},
				// Rollup failure alongside concrete failure: rollup filtered out
				{
					id: 40,
					name: 'Required PR Quality Checks',
					status: 'completed',
					conclusion: 'failure',
					html_url: 'https://example.com/actions/runs/200/job/40',
				},
				{
					id: 41,
					name: 'Merge Queue Guard',
					status: 'completed',
					conclusion: 'failure',
					html_url: 'https://example.com/actions/runs/200/job/41',
				},
				// Passing/neutral/skipped checks: ignored
				{ id: 50, name: 'Skipped Job', status: 'completed', conclusion: 'skipped' },
				{ id: 51, name: 'Neutral Job', status: 'completed', conclusion: 'neutral' },
			],
		});
		assert.deepEqual(issues, [
			'Failing check: [Merge Queue Guard](https://example.com/actions/runs/200/job/41) (`failure`)',
			'Pending check: [E2E](https://example.com/actions/runs/9001/job/31) (`queued`)',
		]);

		// When only a rollup check failed, keep it instead of returning nothing
		const rollupOnly = extractBranchProtectionIssues({
			prState: null,
			checkRuns: [{ id: 1, name: 'Required Checks', status: 'completed', conclusion: 'failure' }],
		});
		assert.deepEqual(rollupOnly, ['Failing check: `Required Checks` (`failure`)']);

		// More than 10 failing checks are capped with overflow count
		const manyFailing = Array.from({ length: 12 }, (_, i) => ({
			id: i + 1,
			name: `Check ${i + 1}`,
			status: 'completed',
			conclusion: 'failure',
		}));
		const capped = extractBranchProtectionIssues({ prState: null, checkRuns: manyFailing });
		assert.equal(capped.length, 1);
		assert.match(
			capped[0],
			/^Failing checks: `Check 1` \(`failure`\), .+, `Check 10` \(`failure`\) \(\+2 more\)$/,
		);
	});

	it('falls back to unresolved review threads or generic mergeStateStatus only when no primary blocker exists', () => {
		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: {
					mergeStateStatus: 'BLOCKED',
					reviewDecision: 'APPROVED',
					unresolvedReviewThreads: 1,
				},
				checkRuns: [],
			}),
			['1 unresolved review conversation.'],
		);

		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: {
					mergeStateStatus: 'BLOCKED',
					reviewDecision: 'APPROVED',
					unresolvedReviewThreads: 2,
					reviewThreadsTruncated: true,
				},
				checkRuns: [],
			}),
			['At least 2 unresolved review conversations (not all review threads were checked).'],
		);

		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: {
					mergeStateStatus: 'BLOCKED',
					reviewDecision: 'APPROVED',
					unresolvedReviewThreads: 0,
					reviewThreadsTruncated: true,
				},
				checkRuns: [],
			}),
			[
				'Blocked by a branch protection rule or ruleset (`mergeStateStatus: BLOCKED`; not all review threads were checked for unresolved conversations).',
			],
		);

		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: {
					mergeStateStatus: 'BLOCKED',
					reviewDecision: 'APPROVED',
					unresolvedReviewThreads: 0,
				},
				checkRuns: [],
			}),
			['Blocked by a branch protection rule or ruleset (`mergeStateStatus: BLOCKED`).'],
		);

		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: { mergeStateStatus: 'UNSTABLE', reviewDecision: 'APPROVED' },
				checkRuns: [],
			}),
			['One or more status checks failed or are pending (`mergeStateStatus: UNSTABLE`).'],
		);

		assert.deepEqual(
			extractBranchProtectionIssues({
				prState: { mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' },
				checkRuns: [],
			}),
			[],
		);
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

		// When an older marker comment remains after a failed delete, runCheck reads the latest marker
		const olderStrike1 = {
			id: 10,
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 1, strikeAt: T1 })}\nstrike 1`,
		};
		const newerStrike2 = {
			id: 11,
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 2, strikeAt: T2 })}\nstrike 2`,
		};
		await assert.rejects(
			() =>
				runCheck({
					octokit: makeOctokit([olderStrike1, newerStrike2]),
					owner: 'n8n-io',
					repo: 'n8n',
					prNumber: 1,
					headSha: SHA_A,
				}),
			/failed at the head of the merge queue 2 times/,
		);
	});

	function guardActions(prNumber, reruns) {
		return {
			listWorkflowRuns: async ({ workflow_id, event, head_sha }) => {
				assert.equal(workflow_id, 'ci-pr-quality.yml');
				assert.equal(event, 'pull_request');
				assert.equal(head_sha, SHA_A);
				return {
					data: {
						workflow_runs: [
							{ id: 604, status: 'in_progress', pull_requests: [{ number: prNumber }] },
							{ id: 603, status: 'completed', pull_requests: [{ number: 99 }] },
							{ id: 602, status: 'completed', pull_requests: [{ number: prNumber }] },
							{ id: 601, status: 'completed', pull_requests: [{ number: prNumber }] },
						],
					},
				};
			},
			listJobsForWorkflowRun: async ({ run_id }) => {
				assert.equal(run_id, 602);
				return {
					data: {
						jobs: [
							{ id: 699, name: 'Static Analysis' },
							{ id: 700, name: 'Merge Queue Guard' },
						],
					},
				};
			},
			reRunJobForWorkflowRun: async (args) => reruns.push(args),
		};
	}

	it('runNotify reruns the guard job at strike 2 and preserves strikes on non-CI removals', async () => {
		const reruns = [];
		const deletedComments = [];
		const createdComments = [];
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
			const guard = guardActions(42, reruns);
			const makeOctokit = () => ({
				paginate: async () => [existingSticky],
				rest: {
					actions: {
						...guard,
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
						listJobsForWorkflowRun: async (args) => {
							if (args.run_id !== 500) return guard.listJobsForWorkflowRun(args);
							const failedJob = {
								name: 'Unit tests / Frontend (4/4)',
								conclusion: 'failure',
								html_url: 'https://example.com/job/1',
								steps: [{ name: 'Test', conclusion: 'failure' }],
							};
							return { data: { jobs: [failedJob] } };
						},
					},
					issues: {
						listComments: {},
						deleteComment: async (args) => deletedComments.push(args),
						createComment: async (args) => createdComments.push(args),
						updateComment: async (args) => updatedComments.push(args),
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

			// Non-CI removal deletes old comment, posts fresh comment, and preserves existing strike 1
			await runNotify({
				octokit: makeOctokit(),
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_TIMEOUT',
				webhookUrl: 'https://hooks.example.com/strike',
				webhookToken: 'tok',
				now: T2,
			});
			assert.deepEqual(deletedComments, [{ owner: 'n8n-io', repo: 'n8n', comment_id: 99 }]);
			assert.equal(updatedComments.length, 0);
			assert.equal(createdComments.length, 1);
			assert.match(
				createdComments.at(-1).body,
				new RegExp(`sha=${SHA_A} strikes=1 strike_at=${T1}`),
			);
			assert.equal(fetchCalls.length, 0);

			assert.deepEqual(reruns, []);

			await runNotify({
				octokit: makeOctokit(),
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_FAILURE',
				webhookUrl: 'https://hooks.example.com/strike',
				webhookToken: 'tok',
				now: T2,
			});
			assert.equal(deletedComments.length, 2);
			assert.equal(createdComments.length, 2);
			assert.equal(updatedComments.length, 0);
			assert.match(createdComments.at(-1).body, /> \[!CAUTION\]/);
			assert.deepEqual(reruns, [{ owner: 'n8n-io', repo: 'n8n', job_id: 700 }]);
			assert.equal(fetchCalls.length, 1);
			assert.equal(fetchCalls[0].body.strikes, 2);
			assert.equal(fetchCalls[0].headers['x-api-token'], 'tok');

			// A failed rerun must not leave the notification workflow green.
			const octokit = makeOctokit();
			octokit.rest.actions.reRunJobForWorkflowRun = async () => {
				throw new Error('GitHub rejected the rerun');
			};
			await assert.rejects(
				runNotify({
					octokit,
					owner: 'n8n-io',
					repo: 'n8n',
					pr,
					reason: 'CI_FAILURE',
					webhookUrl: '',
					webhookToken: '',
					now: T2,
				}),
				/GitHub rejected the rerun/,
			);
			assert.equal(fetchCalls.length, 1);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it('runNotify creates fresh comment before deleting old ones, falls back to updateComment if createComment fails, and ignores deleteComment errors', async () => {
		const pr = {
			number: 42,
			html_url: 'https://github.com/n8n-io/n8n/pull/42',
			title: 'feat: test',
			user: { login: 'alice' },
			head: { sha: SHA_A },
		};
		const olderSticky = {
			id: 98,
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 0, strikeAt: null })}\nolder`,
		};
		const existingSticky = {
			id: 99,
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 1, strikeAt: T1 })}\nold`,
		};

		// Creates replacement BEFORE deleting old marker comments, reads latest marker, and cleans up all stale markers
		const callOrder = [];
		await runNotify({
			octokit: {
				paginate: async () => [olderSticky, existingSticky],
				rest: {
					issues: {
						listComments: {},
						createComment: async (args) => {
							callOrder.push({ op: 'create', body: args.body });
						},
						deleteComment: async (args) => {
							callOrder.push({ op: 'delete', id: args.comment_id });
						},
						updateComment: async () => {
							callOrder.push({ op: 'update' });
						},
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'CI_TIMEOUT',
			now: T2,
		});
		assert.deepEqual(
			callOrder.map((c) => (c.op === 'delete' ? `${c.op}:${c.id}` : c.op)),
			['create', 'delete:98', 'delete:99'],
		);
		assert.match(callOrder[0].body, new RegExp(`sha=${SHA_A} strikes=1 strike_at=${T1}`));

		// createComment fails -> never deletes existing marker, falls back to updateComment
		const deletedOnCreateErr = [];
		const updatedOnCreateErr = [];
		await runNotify({
			octokit: {
				paginate: async () => [existingSticky],
				rest: {
					issues: {
						listComments: {},
						createComment: async () => {
							throw new Error('rate limit');
						},
						deleteComment: async (args) => deletedOnCreateErr.push(args),
						updateComment: async (args) => updatedOnCreateErr.push(args),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'CI_TIMEOUT',
			now: T2,
		});
		assert.equal(deletedOnCreateErr.length, 0);
		assert.equal(updatedOnCreateErr.length, 1);
		assert.equal(updatedOnCreateErr[0].comment_id, 99);
		assert.match(updatedOnCreateErr[0].body, new RegExp(`sha=${SHA_A} strikes=1 strike_at=${T1}`));

		// deleteComment fails (403 or 404) after createComment succeeds -> non-fatal, fresh comment remains
		for (const status of [403, 404]) {
			const created = [];
			const updated = [];
			await runNotify({
				octokit: {
					paginate: async () => [existingSticky],
					rest: {
						issues: {
							listComments: {},
							createComment: async (args) => created.push(args),
							deleteComment: async () => {
								const err = new Error(`http ${status}`);
								err.status = status;
								throw err;
							},
							updateComment: async (args) => updated.push(args),
						},
					},
				},
				owner: 'n8n-io',
				repo: 'n8n',
				pr,
				reason: 'CI_TIMEOUT',
				now: T2,
			});
			assert.equal(created.length, 1);
			assert.equal(updated.length, 0);
		}
	});

	it('runNotify diagnoses BRANCH_PROTECTIONS via GraphQL + check runs, falls back to REST, and stays non-fatal on API errors', async () => {
		const pr = {
			number: 42,
			html_url: 'https://github.com/n8n-io/n8n/pull/42',
			title: 'feat: test',
			user: { login: 'alice' },
			head: { sha: SHA_A },
		};
		const existingSticky = {
			id: 77,
			user: { login: 'github-actions[bot]' },
			body: `${formatRemovalMarker({ sha: SHA_A, strikes: 1, strikeAt: T1 })}\nold`,
		};

		// GraphQL + check runs diagnosis
		const createdGraphql = [];
		const deletedGraphql = [];
		await runNotify({
			octokit: {
				paginate: async () => [existingSticky],
				graphql: async () => ({
					repository: {
						pullRequest: {
							isDraft: false,
							mergeable: 'MERGEABLE',
							mergeStateStatus: 'BLOCKED',
							reviewDecision: 'REVIEW_REQUIRED',
							reviewThreads: { nodes: [] },
						},
					},
				}),
				rest: {
					issues: {
						listComments: {},
						deleteComment: async (args) => deletedGraphql.push(args),
						createComment: async (args) => createdGraphql.push(args),
						updateComment: async () => {
							throw new Error('should not update when delete succeeds');
						},
					},
					checks: {
						listForRef: async () => ({
							data: {
								check_runs: [
									{
										id: 1,
										name: 'Merge Queue Guard',
										status: 'completed',
										conclusion: 'failure',
										html_url: 'https://example.com/actions/runs/50/job/1',
									},
									{
										id: 2,
										name: 'notify',
										status: 'in_progress',
										conclusion: null,
										html_url: 'https://example.com/actions/runs/999/job/2',
									},
								],
							},
						}),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'BRANCH_PROTECTIONS',
			now: T2,
			currentRunId: '999',
		});
		assert.deepEqual(deletedGraphql, [{ owner: 'n8n-io', repo: 'n8n', comment_id: 77 }]);
		assert.equal(createdGraphql.length, 1);
		assert.match(createdGraphql[0].body, new RegExp(`sha=${SHA_A} strikes=1 strike_at=${T1}`));
		assert.match(createdGraphql[0].body, /> \[!WARNING\]/);
		assert.match(createdGraphql[0].body, /Required review approval is missing/);
		assert.match(
			createdGraphql[0].body,
			/Failing check: \[Merge Queue Guard\]\(https:\/\/example\.com\/actions\/runs\/50\/job\/1\) \(`failure`\)/,
		);
		assert.doesNotMatch(createdGraphql[0].body, /Pending check/);

		// GraphQL fails -> falls back to REST pulls.get
		const createdRestFallback = [];
		await runNotify({
			octokit: {
				paginate: async () => [],
				graphql: async () => {
					throw new Error('graphql down');
				},
				rest: {
					pulls: {
						get: async () => ({
							data: { draft: false, mergeable: false, mergeable_state: 'dirty' },
						}),
					},
					checks: {
						listForRef: async () => ({ data: { check_runs: [] } }),
					},
					issues: {
						listComments: {},
						createComment: async (args) => createdRestFallback.push(args),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'BRANCH_PROTECTIONS',
			now: T2,
		});
		assert.equal(createdRestFallback.length, 1);
		assert.match(createdRestFallback[0].body, /PR has merge conflicts with the base branch/);

		// All diagnostic queries fail -> non-fatal, still posts [!WARNING] comment
		const createdApiFail = [];
		await runNotify({
			octokit: {
				paginate: async () => [],
				graphql: async () => {
					throw new Error('graphql error');
				},
				rest: {
					pulls: {
						get: async () => {
							throw new Error('rest error');
						},
					},
					checks: {
						listForRef: async () => {
							throw new Error('checks error');
						},
					},
					issues: {
						listComments: {},
						createComment: async (args) => createdApiFail.push(args),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'BRANCH_PROTECTIONS',
			now: T2,
		});
		assert.equal(createdApiFail.length, 1);
		assert.match(createdApiFail[0].body, /> \[!WARNING\]/);
		assert.match(createdApiFail[0].body, /Could not identify the specific unmet rule/);

		// Paginates reviewThreads across pages so unresolved threads beyond the first 100 are found
		const graphqlCursors = [];
		const createdPaginated = [];
		await runNotify({
			octokit: {
				paginate: async () => [],
				graphql: async (_query, vars) => {
					graphqlCursors.push(vars.after ?? null);
					if (!vars.after) {
						return {
							repository: {
								pullRequest: {
									isDraft: false,
									mergeable: 'MERGEABLE',
									mergeStateStatus: 'BLOCKED',
									reviewDecision: 'APPROVED',
									reviewThreads: {
										pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
										nodes: [{ isResolved: true }, { isResolved: true }],
									},
								},
							},
						};
					}
					return {
						repository: {
							pullRequest: {
								reviewThreads: {
									pageInfo: { hasNextPage: false, endCursor: 'cursor-2' },
									nodes: [{ isResolved: false }, { isResolved: true }],
								},
							},
						},
					};
				},
				rest: {
					checks: {
						listForRef: async () => ({ data: { check_runs: [] } }),
					},
					issues: {
						listComments: {},
						createComment: async (args) => createdPaginated.push(args),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'BRANCH_PROTECTIONS',
			now: T2,
		});
		assert.deepEqual(graphqlCursors, [null, 'cursor-1']);
		assert.equal(createdPaginated.length, 1);
		assert.match(createdPaginated[0].body, /1 unresolved review conversation\./);

		// When a later reviewThreads page fails, preserves page-1 PR state and notes incomplete thread check
		const createdPartialPage = [];
		await runNotify({
			octokit: {
				paginate: async () => [],
				graphql: async (_query, vars) => {
					if (!vars.after) {
						return {
							repository: {
								pullRequest: {
									isDraft: false,
									mergeable: 'MERGEABLE',
									mergeStateStatus: 'BLOCKED',
									reviewDecision: 'APPROVED',
									reviewThreads: {
										pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
										nodes: [{ isResolved: true }],
									},
								},
							},
						};
					}
					throw new Error('page 2 failed');
				},
				rest: {
					checks: {
						listForRef: async () => ({ data: { check_runs: [] } }),
					},
					issues: {
						listComments: {},
						createComment: async (args) => createdPartialPage.push(args),
					},
				},
			},
			owner: 'n8n-io',
			repo: 'n8n',
			pr,
			reason: 'BRANCH_PROTECTIONS',
			now: T2,
		});
		assert.equal(createdPartialPage.length, 1);
		assert.match(
			createdPartialPage[0].body,
			/not all review threads were checked for unresolved conversations/,
		);
	});

	it('runOverride reruns the guard and reacts only for a maintainer with a reason', async () => {
		const createdComments = [];
		const reruns = [];
		const reactions = [];
		const makeOctokit = (permission) => ({
			rest: {
				repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission } }) },
				issues: { createComment: async (args) => createdComments.push(args) },
				pulls: { get: async () => ({ data: { head: { sha: SHA_A } } }) },
				actions: guardActions(1, reruns),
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
		assert.deepEqual(reruns, [{ owner: 'n8n-io', repo: 'n8n', job_id: 700 }]);
		assert.deepEqual(reactions, [{ owner: 'n8n-io', repo: 'n8n', comment_id: 12, content: '+1' }]);
	});
});
