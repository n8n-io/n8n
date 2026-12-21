import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findKnipResult } from './find-knip-result.mjs';

const scan = 'Run knip (17 merge workflow Linux X64 image)';
const run = { id: 10, run_attempt: 1, head_repository: { full_name: 'n8n-io/n8n' } };

function makeJob(
	id,
	{
		conclusion = 'success',
		stepName = scan,
		stepConclusion = conclusion,
		startedAt = '2026-12-22T09:00:00Z',
		completedAt = '2026-12-22T09:03:00Z',
	} = {},
) {
	return {
		name: 'Unused Dependencies',
		conclusion,
		html_url: `https://github.com/n8n-io/n8n/actions/runs/${id}/job/${id * 10}`,
		started_at: startedAt,
		completed_at: completedAt,
		steps: [
			{
				name: stepName,
				conclusion: stepConclusion,
				started_at: startedAt,
				completed_at: completedAt,
			},
		],
	};
}

const job = makeJob(10);

async function find(runs, jobs) {
	return await findKnipResult({
		runs,
		repository: 'n8n-io/n8n',
		currentRunId: 12,
		scan,
		getJobs: async (r) => jobs[r.id] ?? [],
	});
}

test('reuses an actual successful scan, not a job that only reused another scan', async () => {
	assert.equal(
		await find([{ ...run, id: 11 }, run], {
			11: [
				makeJob(11, {
					stepConclusion: 'skipped',
					startedAt: '2026-12-22T09:05:00Z',
					completedAt: '2026-12-22T09:05:20Z',
				}),
			],
			10: [job],
		}),
		job.html_url,
	);
});

test('requires the same inputs and originating repository', async () => {
	assert.equal(
		await find([run], {
			10: [makeJob(10, { stepName: `${scan} changed` })],
		}),
		'',
	);
	assert.equal(
		await find([{ ...run, head_repository: { full_name: 'fork/n8n' } }], { 10: [job] }),
		'',
	);
	assert.equal(await find([{ ...run, id: 12 }], { 12: [job] }), '');
});

test('does not fall back to an older pass after a failed matching scan', async () => {
	assert.equal(
		await find([run, { ...run, id: 11 }], {
			10: [job],
			11: [
				makeJob(11, {
					conclusion: 'failure',
					startedAt: '2026-12-22T09:05:00Z',
					completedAt: '2026-12-22T09:08:00Z',
				}),
			],
		}),
		'',
	);
});

test('does not reuse an older pass after a more recent failed rerun with a lower run ID', async () => {
	assert.equal(
		await find([{ ...run, id: 11 }, { ...run, id: 10, run_attempt: 2 }], {
			11: [
				makeJob(11, {
					startedAt: '2026-12-22T09:00:00Z',
					completedAt: '2026-12-22T09:03:00Z',
				}),
			],
			10: [
				makeJob(10, {
					conclusion: 'failure',
					startedAt: '2026-12-22T09:10:00Z',
					completedAt: '2026-12-22T09:13:00Z',
				}),
			],
		}),
		'',
	);
});

test('reuses a more recent successful rerun with a lower run ID after an older failure', async () => {
	const rerunJob = makeJob(10, {
		startedAt: '2026-12-22T09:10:00Z',
		completedAt: '2026-12-22T09:13:00Z',
	});
	assert.equal(
		await find([{ ...run, id: 11 }, { ...run, id: 10, run_attempt: 2 }], {
			11: [
				makeJob(11, {
					conclusion: 'failure',
					startedAt: '2026-12-22T09:00:00Z',
					completedAt: '2026-12-22T09:03:00Z',
				}),
			],
			10: [rerunJob],
		}),
		rerunJob.html_url,
	);
});

test('does not reuse an older pass when a newer rerun is in progress, ties on timestamp, or lacks timestamps', async () => {
	const olderPass = makeJob(11, {
		startedAt: '2026-12-22T09:00:00Z',
		completedAt: '2026-12-22T09:03:00Z',
	});

	assert.equal(
		await find([{ ...run, id: 11 }, { ...run, id: 10, run_attempt: 2 }], {
			11: [olderPass],
			10: [
				makeJob(10, {
					conclusion: null,
					startedAt: '2026-12-22T09:05:00Z',
					completedAt: null,
				}),
			],
		}),
		'',
	);

	assert.equal(
		await find([{ ...run, id: 11 }, { ...run, id: 10, run_attempt: 2 }], {
			11: [olderPass],
			10: [
				makeJob(10, {
					conclusion: 'failure',
					startedAt: '2026-12-22T09:00:00Z',
					completedAt: '2026-12-22T09:03:00Z',
				}),
			],
		}),
		'',
	);

	assert.equal(
		await find([{ ...run, id: 11 }, { ...run, id: 10, run_attempt: 2 }], {
			11: [olderPass],
			10: [
				makeJob(10, {
					conclusion: 'failure',
					startedAt: null,
					completedAt: null,
				}),
			],
		}),
		'',
	);
});
