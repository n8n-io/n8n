import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let event;
let runs;
const listWorkflowRunsForRepo = () => {};
const cancelWorkflowRun = mock.fn(async () => ({}));
const paginate = mock.fn(async () => runs);
const octokit = {
	paginate,
	rest: {
		actions: {
			listWorkflowRunsForRepo,
			cancelWorkflowRun,
		},
	},
};

mock.module('./github-helpers.mjs', {
	namedExports: {
		getEventFromGithubEventPath: () => event,
		initGithub: () => ({ octokit, owner: 'n8n-io', repo: 'n8n' }),
	},
});

const { main, selectRunsToCancel, shouldCancelDestroyedMergeGroup } = await import(
	'./cancel-destroyed-merge-group.mjs'
);

describe('shouldCancelDestroyedMergeGroup', () => {
	it('cancels invalidated and dequeued merge groups', () => {
		assert.equal(shouldCancelDestroyedMergeGroup('invalidated'), true);
		assert.equal(shouldCancelDestroyedMergeGroup('dequeued'), true);
	});

	it('does not cancel merged or unknown reasons', () => {
		assert.equal(shouldCancelDestroyedMergeGroup('merged'), false);
		assert.equal(shouldCancelDestroyedMergeGroup(undefined), false);
	});
});

describe('selectRunsToCancel', () => {
	it('deduplicates non-completed run IDs and excludes completed and current runs', () => {
		assert.deepEqual(
			selectRunsToCancel(
				[
					{ id: 10, status: 'in_progress' },
					{ id: 20, status: 'queued' },
					{ id: 25, status: 'waiting' },
					{ id: 30, status: 'completed' },
					{ id: 10, status: 'in_progress' },
					{ id: 99, status: 'in_progress' },
				],
				99,
			),
			[10, 20, 25],
		);
	});
});

describe('main', () => {
	beforeEach(() => {
		process.env.GITHUB_RUN_ID = '999';
		event = {
			reason: 'invalidated',
			merge_group: { head_sha: 'deadbeef' },
		};
		runs = [
			{ id: 101, status: 'in_progress' },
			{ id: 102, status: 'queued' },
			{ id: 103, status: 'pending' },
			{ id: 104, status: 'completed' },
			{ id: 999, status: 'in_progress' },
		];
		paginate.mock.resetCalls();
		cancelWorkflowRun.mock.resetCalls();
		cancelWorkflowRun.mock.restore();
	});

	it('cancels all non-completed merge_group runs for the dead SHA in one query', async () => {
		assert.equal(await main(), '3');
		assert.equal(paginate.mock.callCount(), 1);
		assert.deepEqual(paginate.mock.calls[0].arguments[1], {
			owner: 'n8n-io',
			repo: 'n8n',
			event: 'merge_group',
			head_sha: 'deadbeef',
			per_page: 100,
		});
		assert.deepEqual(
			cancelWorkflowRun.mock.calls.map((c) => c.arguments[0]),
			[
				{ owner: 'n8n-io', repo: 'n8n', run_id: 101 },
				{ owner: 'n8n-io', repo: 'n8n', run_id: 102 },
				{ owner: 'n8n-io', repo: 'n8n', run_id: 103 },
			],
		);
	});

	it('skips cancellation when the merge group was merged', async () => {
		event.reason = 'merged';
		assert.equal(await main(), '0');
		assert.equal(paginate.mock.callCount(), 0);
		assert.equal(cancelWorkflowRun.mock.callCount(), 0);
	});

	it('continues when a run completes before cancellation (HTTP 409)', async () => {
		runs = [
			{ id: 101, status: 'in_progress' },
			{ id: 102, status: 'queued' },
		];
		cancelWorkflowRun.mock.mockImplementation(async ({ run_id }) => {
			if (run_id === 101) {
				const err = new Error('Cannot cancel a workflow run that is completed.');
				err.status = 409;
				throw err;
			}
		});
		assert.equal(await main(), '1');
		assert.equal(cancelWorkflowRun.mock.callCount(), 2);
	});
});
