import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

const removeLabel = mock.fn(async () => {});
const appendStepSummary = mock.fn();

mock.module('../github-helpers.mjs', {
	namedExports: {
		appendStepSummary,
		ensureEnvVar: (name) => process.env[name],
		getEventFromGithubEventPath: () => ({}),
		initGithub: () => ({}),
		removeLabel,
	},
});

const { run } = await import('./handle-visual-approval-label.mjs');

const OWNER = 'n8n-io';
const REPO = 'n8n';
const HEAD_SHA = 'abc123';

const visualCheckRun = (status = 'completed') => ({
	id: 7,
	name: 'Visual tests / Visual tests',
	status,
});

function fakeOctokit({ labeledBy = 'reviewer', checkRuns = [visualCheckRun()] } = {}) {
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
		listForRef: [{ id: 3, name: 'Unit tests', status: 'completed' }, ...checkRuns],
	};
	return {
		paginate: async (method) => pages[method],
		rest: {
			pulls: {
				get: async () => ({
					data: {
						labels: [{ name: 'visual:approved' }],
						user: { login: 'author' },
						head: { ref: 'feature', repo: { full_name: `${OWNER}/${REPO}` } },
					},
				}),
			},
			issues: { listEvents: 'listEvents' },
			checks: {
				listForRef: 'listForRef',
				rerequestRun: mock.fn(async () => {}),
			},
			repos: {
				getCollaboratorPermissionLevel: async ({ username }) => ({
					data: { permission: username === 'reviewer' ? 'write' : 'read' },
				}),
			},
			actions: {
				listWorkflowRuns: 'listWorkflowRuns',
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

const handle = (octokit, event) => run({ octokit, owner: OWNER, repo: REPO, event });

describe('handle-visual-approval-label', () => {
	beforeEach(() => {
		removeLabel.mock.resetCalls();
		appendStepSummary.mock.resetCalls();
	});

	it('re-requests Visual tests when a valid user adds the label', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled'));

		assert.deepEqual(octokit.rest.checks.rerequestRun.mock.calls[0].arguments, [
			{ owner: OWNER, repo: REPO, check_run_id: 7 },
		]);
		assert.equal(removeLabel.mock.callCount(), 0);
	});

	it('removes an invalid label and fails with the reason', async () => {
		const octokit = fakeOctokit({ labeledBy: 'author' });
		await assert.rejects(handle(octokit, pullRequestEvent('labeled')), /is the PR author/);

		assert.deepEqual(removeLabel.mock.calls[0].arguments, [42, 'visual:approved']);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.match(appendStepSummary.mock.calls[0].arguments[0], /Removed `visual:approved`/);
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

	it('writes nothing on a fork PR', async () => {
		const octokit = fakeOctokit();
		for (const action of ['labeled', 'unlabeled', 'synchronize']) {
			await handle(octokit, pullRequestEvent(action, { fork: true }));
		}

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.equal(octokit.rest.actions.reRunJobForWorkflowRun.mock.callCount(), 0);
		assert.match(
			appendStepSummary.mock.calls[0].arguments[0],
			/re-runs the failed `Visual tests` job/,
		);
	});

	it('does nothing while Visual tests is still running', async () => {
		const octokit = fakeOctokit({ checkRuns: [visualCheckRun('in_progress')] });
		await handle(octokit, pullRequestEvent('labeled'));

		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
		assert.match(appendStepSummary.mock.calls[0].arguments[0], /still running/);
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

	it('ignores other labels', async () => {
		const octokit = fakeOctokit();
		await handle(octokit, pullRequestEvent('labeled', { label: 'Do Not Merge' }));

		assert.equal(removeLabel.mock.callCount(), 0);
		assert.equal(octokit.rest.checks.rerequestRun.mock.callCount(), 0);
	});
});
