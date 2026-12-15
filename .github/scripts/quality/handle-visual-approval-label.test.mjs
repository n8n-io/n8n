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
const GATE = 'Visual tests / Visual tests';

/** A `ci-pull-requests.yml` run of the head commit on the PR branch. */
const ciRun = (id, status) => ({
	id,
	status,
	created_at: `2026-12-03T10:0${id % 10}:00Z`,
	head_branch: 'feature',
	head_repository: { full_name: `${OWNER}/${REPO}` },
});

/**
 * @param {{ labeledBy?: string, authorPermission?: string, runs?: object[][],
 *           jobs?: Record<number, object[]>, headShaAfterWait?: string }} [options]
 *   `runs[n]` is what GitHub lists after the handler slept `n` times. `jobs` lists the jobs of each run.
 */
function fakeOctokit({
	labeledBy = 'reviewer',
	authorPermission = 'read',
	runs = [[ciRun(99, 'completed')]],
	jobs = {
		99: [
			{ id: 3, name: 'Visual tests / Render screenshots' },
			{ id: 7, name: GATE },
		],
	},
	headShaAfterWait = HEAD_SHA,
} = {}) {
	const now = () => runs[Math.min(sleep.mock.callCount(), runs.length - 1)];
	const pages = {
		listEvents: () => [
			{
				event: 'labeled',
				label: { name: 'visual:approved' },
				actor: { login: labeledBy },
				created_at: '2026-12-03T11:00:00Z',
			},
		],
		listWorkflowRuns: () => now(),
		listJobsForWorkflowRun: ({ run_id }) => jobs[run_id] ?? [],
	};
	const pullRequest = (sha) => ({
		data: {
			labels: [{ name: 'visual:approved' }],
			user: { login: 'author' },
			head: { sha, ref: 'feature', repo: { full_name: `${OWNER}/${REPO}` } },
		},
	});
	return {
		paginate: mock.fn(async (method, params) => pages[method](params)),
		rest: {
			pulls: {
				// The approval check reads the PR first, and the wait reads it after the run ends.
				get: mock.fn(async () =>
					pullRequest(sleep.mock.callCount() > 0 ? headShaAfterWait : HEAD_SHA),
				),
			},
			issues: { listEvents: 'listEvents' },
			repos: {
				getCollaboratorPermissionLevel: async ({ username }) => ({
					data: { permission: { reviewer: 'write', author: authorPermission }[username] ?? 'read' },
				}),
			},
			actions: {
				listWorkflowRuns: 'listWorkflowRuns',
				listJobsForWorkflowRun: 'listJobsForWorkflowRun',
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

	it('re-runs Visual tests when a valid user adds the label', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(octokit.rest.actions.reRunJobForWorkflowRun.mock.calls[0].arguments, [
			{ owner: OWNER, repo: REPO, job_id: 7 },
		]);
		assert.equal(sleep.mock.callCount(), 0);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('waits for the CI run to end, then re-runs Visual tests', async () => {
		const octokit = fakeOctokit({
			runs: [[ciRun(99, 'in_progress')], [ciRun(99, 'in_progress')], [ciRun(99, 'completed')]],
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(sleep.mock.callCount(), 2);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 1);
	});

	it('re-runs the gate of the newest CI run, never of an older one', async () => {
		const older = ciRun(98, 'completed');
		const octokit = fakeOctokit({
			// The newer run has no gate job until its render ends.
			runs: [
				[older, ciRun(99, 'in_progress')],
				[older, ciRun(99, 'completed')],
			],
			jobs: { 98: [{ id: 6, name: GATE }], 99: [{ id: 7, name: GATE }] },
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(
			octokit.rest.actions.reRunJobForWorkflowRun.mock.calls.map(
				(call) => call.arguments[0].job_id,
			),
			[7],
		);
	});

	it('waits for a CI run that starts during the wait', async () => {
		const octokit = fakeOctokit({
			runs: [
				[ciRun(98, 'in_progress')],
				[ciRun(98, 'completed'), ciRun(99, 'queued')],
				[ciRun(98, 'completed'), ciRun(99, 'completed')],
			],
			jobs: { 98: [{ id: 6, name: GATE }], 99: [{ id: 7, name: GATE }] },
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(sleep.mock.callCount(), 2);
		assert.deepEqual(
			octokit.rest.actions.reRunJobForWorkflowRun.mock.calls.map(
				(call) => call.arguments[0].job_id,
			),
			[7],
		);
	});

	it('does nothing when the newest CI run has no Visual tests job', async () => {
		const octokit = fakeOctokit({ jobs: { 99: [{ id: 3, name: 'Unit tests' }] } });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /has no `Visual tests \/ Visual tests` job/);
	});

	it('does not re-run when the PR head moved during the wait', async () => {
		const octokit = fakeOctokit({
			runs: [[ciRun(99, 'in_progress')], [ciRun(99, 'completed')]],
			headShaAfterWait: 'def456',
		});
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /newer commit/);
	});

	it('says what to do when the CI run does not end in time', async () => {
		const octokit = fakeOctokit({ runs: [[ciRun(99, 'in_progress')]] });
		await assert.rejects(
			handle(octokit, pullRequestEvent('labeled')),
			/did not end in 40 minutes\. Re-run the failed `Visual tests \/ Visual tests` job from the Checks tab/,
		);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
	});

	it('says what to do when GitHub refuses the re-run', async () => {
		const octokit = fakeOctokit();
		octokit.rest.actions.reRunJobForWorkflowRun.mock.mockImplementation(async () => {
			throw new Error('This workflow is already running');
		});
		await assert.rejects(
			handle(octokit, pullRequestEvent('labeled')),
			/GitHub did not re-run `Visual tests \/ Visual tests` \(Error: This workflow is already running\)\. Re-run the failed `Visual tests \/ Visual tests` job from the Checks tab/,
		);
	});

	it('re-runs Visual tests when the PR author adds the label', async () => {
		const octokit = fakeOctokit({ labeledBy: 'author', authorPermission: 'write' });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 1);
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
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
	});

	it('removes the label on a new push', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('synchronize'));

		assert.deepEqual(removeLabel.mock.calls[0].arguments, [42, 'visual:approved']);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
	});

	it('re-runs Visual tests when the label is removed', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('unlabeled'));

		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 1);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('tells a fork PR that a removed label needs a manual re-run', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('unlabeled', { fork: true }));

		assert.match(summaries(), /still shows the result of the old label/);
	});

	it('writes nothing on a fork PR', async () => {
		const octokit = fakeOctokit();
		for (const action of ['labeled', 'unlabeled', 'synchronize']) {
			await handle(octokit, pullRequestEvent(action, { fork: true }));
		}

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(postOrUpdateComment.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(summaries(), /A maintainer re-runs it from the Checks tab/);
	});

	it('ignores other labels', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled', { label: 'Do Not Merge' }));

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
	});
});
