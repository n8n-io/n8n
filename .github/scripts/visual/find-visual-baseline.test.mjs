import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASELINE_WORKFLOW_PATH, selectBaseline } from './find-visual-baseline.mjs';

const validRun = (id) => ({
	id,
	event: 'push',
	head_branch: 'master',
	path: BASELINE_WORKFLOW_PATH,
	repository: { full_name: 'n8n-io/n8n' },
	head_repository: { full_name: 'n8n-io/n8n' },
});

const artifact = (id, runId, createdAt, expired = false) => ({
	id,
	expired,
	created_at: createdAt,
	workflow_run: { id: runId },
});

/** @param {Record<number, object>} runs */
const select = (artifacts, runs) =>
	selectBaseline({ artifacts, getRun: async (runId) => runs[runId] });

describe('selectBaseline', () => {
	it('takes the newest valid baseline', async () => {
		const run = await select(
			[artifact(1, 10, '2026-12-01T00:00:00Z'), artifact(2, 20, '2026-12-02T00:00:00Z')],
			{ 10: validRun(10), 20: validRun(20) },
		);
		assert.equal(run?.id, 20);
	});

	it('accepts schedule and workflow_dispatch runs', async () => {
		for (const event of ['schedule', 'workflow_dispatch']) {
			const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z')], {
				10: { ...validRun(10), event },
			});
			assert.equal(run?.id, 10, event);
		}
	});

	it('rejects a pull_request run', async () => {
		const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z')], {
			10: { ...validRun(10), event: 'pull_request' },
		});
		assert.equal(run, null);
	});

	it('rejects a fork branch named master', async () => {
		const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z')], {
			10: { ...validRun(10), head_repository: { full_name: 'someone/n8n' } },
		});
		assert.equal(run, null);
	});

	it('rejects another workflow path', async () => {
		const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z')], {
			10: { ...validRun(10), path: '.github/workflows/ci-pull-requests.yml' },
		});
		assert.equal(run, null);
	});

	it('rejects another branch', async () => {
		const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z')], {
			10: { ...validRun(10), head_branch: 'release/2.0.0' },
		});
		assert.equal(run, null);
	});

	it('rejects an expired artifact and takes the older valid one', async () => {
		const run = await select(
			[artifact(1, 10, '2026-12-01T00:00:00Z'), artifact(2, 20, '2026-12-02T00:00:00Z', true)],
			{ 10: validRun(10), 20: validRun(20) },
		);
		assert.equal(run?.id, 10);
	});

	it('skips an invalid newer artifact for an older valid one', async () => {
		const run = await select(
			[artifact(1, 10, '2026-12-01T00:00:00Z'), artifact(2, 20, '2026-12-02T00:00:00Z')],
			{ 10: validRun(10), 20: { ...validRun(20), event: 'pull_request' } },
		);
		assert.equal(run?.id, 10);
	});

	it('gives nothing when no artifact is valid', async () => {
		assert.equal(await select([], {}), null);
		const run = await select([artifact(1, 10, '2026-12-01T00:00:00Z', true)], {
			10: validRun(10),
		});
		assert.equal(run, null);
	});
});
