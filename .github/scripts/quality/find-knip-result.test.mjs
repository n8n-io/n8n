import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findKnipResult } from './find-knip-result.mjs';

const scan = 'Run knip (17 merge workflow Linux X64 image)';
const run = { id: 10, run_attempt: 1, head_repository: { full_name: 'n8n-io/n8n' } };
const job = {
	name: 'Unused Dependencies',
	conclusion: 'success',
	html_url: 'https://github.com/n8n-io/n8n/actions/runs/10/job/100',
	steps: [{ name: scan, conclusion: 'success' }],
};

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
			11: [{ ...job, steps: [{ name: scan, conclusion: 'skipped' }] }],
			10: [job],
		}),
		job.html_url,
	);
});

test('requires the same inputs and originating repository', async () => {
	assert.equal(
		await find([run], {
			10: [{ ...job, steps: [{ name: `${scan} changed`, conclusion: 'success' }] }],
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
			11: [{ ...job, conclusion: 'failure', steps: [{ name: scan, conclusion: 'failure' }] }],
		}),
		'',
	);
});
