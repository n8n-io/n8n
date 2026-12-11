import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

const removeLabel = mock.fn(async () => {});
const postOrUpdateComment = mock.fn(async () => 1);
const appendStepSummary = mock.fn();

mock.module('../github-helpers.mjs', {
	namedExports: {
		appendStepSummary,
		ensureEnvVar: (name) => process.env[name],
		getEventFromGithubEventPath: () => ({}),
		initGithub: () => ({}),
		postOrUpdateComment,
		removeLabel,
	},
});

const { run } = await import('./handle-visual-approval-label.mjs');

const OWNER = 'n8n-io';
const REPO = 'n8n';
const HEAD_SHA = 'abc123';
const CHECK_RUN = { id: 7, name: 'Visual tests / Visual tests', status: 'completed' };

/**
 * @param {{ labeledBy?: string, authorPermission?: string, checkRun?: object | null, runStatuses?: string[],
 *           headShaAfterWait?: string }} [options]
 *   `runStatuses` are the CI run's statuses, one for each poll.
 */
function fakeOctokit({
	labeledBy = 'reviewer',
	authorPermission = 'read',
	checkRun = CHECK_RUN,
	runStatuses = ['completed'],
	headShaAfterWait = HEAD_SHA,
} = {}) {
	const pages = {
		listEvents: [
			{
				event: 'labeled',
				label: { name: 'visual:approved' },
				actor: { login: labeledBy },
				created_at: '2026-12-03T11:00:00Z',
			},
		],
		listWorkflowRuns: [
			{
				created_at: '2026-12-03T10:00:00Z',
				head_branch: 'feature',
				head_repository: { full_name: `${OWNER}/${REPO}` },
			},
		],
	};
	let polls = 0;
	const pullRequest = (sha) => ({
		data: {
			labels: [{ name: 'visual:approved' }],
			user: { login: 'author' },
			head: { sha, ref: 'feature', repo: { full_name: `${OWNER}/${REPO}` } },
		},
	});
	return {
		paginate: async (method) => pages[method],
		rest: {
			pulls: {
				// The approval check reads the PR first, and the wait reads it after the run ends.
				get: mock.fn(async () => pullRequest(polls > 0 ? headShaAfterWait : HEAD_SHA)),
			},
			issues: { listEvents: 'listEvents' },
			checks: {
				listForRef: mock.fn(async () => ({ data: { check_runs: checkRun ? [checkRun] : [] } })),
				rerequestRun: mock.fn(async () => {}),
			},
			repos: {
				getCollaboratorPermissionLevel: async ({ username }) => ({
					data: { permission: { reviewer: 'write', author: authorPermission }[username] ?? 'read' },
				}),
			},
			actions: {
				listWorkflowRuns: 'listWorkflowRuns',
				getJobForWorkflowRun: async () => ({ data: { run_id: 99 } }),
				getWorkflowRun: mock.fn(async () => ({
					data: { status: runStatuses[Math.min(polls++, runStatuses.length - 1)] },
				})),
				reRunJobForWorkflowRun: mock.fn(async () => {}),
			},
		},
	};
}

const pullRequestEvent = (action, { fork = false, label = 'visual:approved' } = {}) => ({
	action,
	label: { name: label },
	pull_request: {
		number: 42,
		head: { sha: HEAD_SHA, repo: { full_name: fork ? 'someone/n8n' : `${OWNER}/${REPO}` } },
	},
});

const sleep = mock.fn(async () => {});
const handle = (octokit, event) => run({ octokit, owner: OWNER, repo: REPO, event, sleep });
const summaries = () => appendStepSummary.mock.calls.map((call) => call.arguments[0]).join('\n');

describe('handle-visual-approval-label', () => {
	beforeEach(() => {
		removeLabel.mock.resetCalls();
		postOrUpdateComment.mock.resetCalls();
		appendStepSummary.mock.resetCalls();
		sleep.mock.resetCalls();
	});

	it('re-requests Visual tests when a valid user adds the label', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(octokit.rest.checks.listForRef.mock.calls[0].arguments, [
			{
				owner: OWNER,
				repo: REPO,
				ref: HEAD_SHA,
				check_name: 'Visual tests / Visual tests',
				per_page: 1,
			},
		]);
		assert.deepEqual(octokit.rest.checks.rerequestRun.mock.calls[0].arguments, [
			{ owner: OWNER, repo: REPO, check_run_id: 7 },
		]);
		assert.equal(sleep.mock.callCount(), 0);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('waits for the CI run to end, then re-requests Visual tests', async () => {
		const octokit = fakeOctokit({ runStatuses: ['in_progress', 'in_progress', 'completed'] });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(sleep.mock.callCount(), 2);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 1);
	});

	it('does not re-request when the PR head moved during the wait', async () => {
		const octokit = fakeOctokit({
			runStatuses: ['in_progress', 'completed'],
			headShaAfterWait: 'def456',
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /newer commit/);
	});

	it('says what to do when the CI run does not end in time', async () => {
		const octokit = fakeOctokit({ runStatuses: ['in_progress'] });
		await assert.rejects(
			handle(octokit, pullRequestEvent('labeled')),
			/did not end in 40 minutes\. Re-run the failed `Visual tests \/ Visual tests` job from the Checks tab/,
		);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
	});

	it('re-runs the job when the check run cannot be re-requested', async () => {
		const octokit = fakeOctokit();
		octokit.rest.checks.rerequestRun.mock.mockImplementation(async () => {
			throw new Error('Resource not accessible');
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(octokit.rest.actions.reRunJobForWorkflowRun.mock.calls[0].arguments, [
			{ owner: OWNER, repo: REPO, job_id: 7 },
		]);
	});

	it('says what to do when both re-run calls fail', async () => {
		const octokit = fakeOctokit();
		octokit.rest.checks.rerequestRun.mock.mockImplementation(async () => {
			throw new Error('Resource not accessible');
		});
		octokit.rest.actions.reRunJobForWorkflowRun.mock.mockImplementation(async () => {
			throw new Error('This workflow is already running');
		});
		await assert.rejects(
			handle(octokit, pullRequestEvent('labeled')),
			/GitHub did not re-run `Visual tests \/ Visual tests` \(.*This workflow is already running\)\. Re-run the failed `Visual tests \/ Visual tests` job from the Checks tab/,
		);
	});

	it('re-requests Visual tests when the PR author adds the label', async () => {
		const octokit = fakeOctokit({ labeledBy: 'author', authorPermission: 'write' });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 1);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('removes an invalid label, explains it in one PR comment, and ends green', async () => {
		const octokit = fakeOctokit({ labeledBy: 'triager' });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(removeLabel.mock.calls[0].arguments, [42, 'visual:approved']);
		const [prNumber, body, marker] = postOrUpdateComment.mock.calls[0].arguments;
		assert.equal(prNumber, 42);
		assert.ok(body.startsWith(marker));
		assert.match(body, /@triager has `read` access/);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
	});

	it('removes the label on a new push', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('synchronize'));

		assert.deepEqual(removeLabel.mock.calls[0].arguments, [42, 'visual:approved']);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
	});

	it('re-requests Visual tests when the label is removed', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('unlabeled'));

		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 1);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('does nothing while Visual tests is still running', async () => {
		const octokit = fakeOctokit({ checkRun: { ...CHECK_RUN, status: 'in_progress' } });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.getWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /still running/);
	});

	it('writes nothing on a fork PR', async () => {
		const octokit = fakeOctokit();
		for (const action of ['labeled', 'unlabeled', 'synchronize']) {
			await handle(octokit, pullRequestEvent(action, { fork: true }));
		}

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(postOrUpdateComment.mock.callCount(), 0);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /re-runs the failed `Visual tests \/ Visual tests` job/);
	});

	it('ignores other labels', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled', { label: 'Do Not Merge' }));

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
	});
});
