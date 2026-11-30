import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let event;
let runsByStatus;
const listWorkflowRunsForRepo = () => {};
const cancelWorkflowRun = mock.fn(async () => ({}));
const paginate = mock.fn(async (_method, params) => runsByStatus[params.status] ?? []);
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
	it('deduplicates run IDs and excludes the current workflow run', () => {
		assert.deepEqual(
			selectRunsToCancel([{ id: 10 }, { id: 20 }, { id: 10 }, { id: 99 }], 99),
			[10, 20],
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
		runsByStatus = {
			in_progress: [{ id: 101 }, { id: 999 }],
			queued: [{ id: 102 }],
		};
		paginate.mock.resetCalls();
		cancelWorkflowRun.mock.resetCalls();
		cancelWorkflowRun.mock.restore();
	});

	it('cancels in-progress and queued merge_group runs for the dead SHA', async () => {
		assert.equal(await main(), '2');
		assert.equal(paginate.mock.callCount(), 2);
		assert.deepEqual(paginate.mock.calls[0].arguments[1], {
			owner: 'n8n-io',
			repo: 'n8n',
			event: 'merge_group',
			head_sha: 'deadbeef',
			status: 'in_progress',
			per_page: 100,
		});
		assert.deepEqual(
			cancelWorkflowRun.mock.calls.map((c) => c.arguments[0]),
			[
				{ owner: 'n8n-io', repo: 'n8n', run_id: 101 },
				{ owner: 'n8n-io', repo: 'n8n', run_id: 102 },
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
