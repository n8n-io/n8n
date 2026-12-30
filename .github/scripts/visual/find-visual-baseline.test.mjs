import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { BASELINE_WORKFLOW_PATH, findBaseline, selectBaseline } from './find-visual-baseline.mjs';
import { BASELINE_KEY_PREFIX } from './visual-inputs-hash.mjs';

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

describe('findBaseline', () => {
	/** @param {Parameters<typeof findBaseline>[0]} input */
	const find = async (input) => {
		const log = mock.method(console, 'log', () => {});
		try {
			return {
				result: await findBaseline(input),
				lines: log.mock.calls.map((c) => c.arguments[0]),
			};
		} finally {
			log.mock.restore();
		}
	};

	it('gives the key and the run of the newest valid baseline', async () => {
		const { result } = await find({
			baseRef: 'HEAD',
			listArtifacts: async () => [artifact(1, 10, '2026-12-01T00:00:00Z')],
			getRun: async (runId) => validRun(runId),
		});
		assert.ok(result.key.startsWith(BASELINE_KEY_PREFIX));
		assert.equal(result.runId, '10');
	});

	it('renders the base if it cannot identify the runner fonts', async () => {
		const { result, lines } = await find({
			baseRef: 'HEAD',
			environment: () => {
				throw new Error('fc-list failed');
			},
			listArtifacts: async () => [artifact(1, 10, '2026-12-01T00:00:00Z')],
			getRun: async (runId) => validRun(runId),
		});
		assert.deepEqual(result, { key: '', runId: '' });
		assert.match(lines.at(-1), /baseline lookup failed .*fc-list failed/);
	});

	it('warns and gives no baseline when the API fails', async () => {
		const { result, lines } = await find({
			baseRef: 'HEAD',
			listArtifacts: async () => {
				throw new Error('Server Error');
			},
			getRun: async (runId) => validRun(runId),
		});
		assert.equal(result.runId, '');
		assert.ok(result.key.startsWith(BASELINE_KEY_PREFIX));
		assert.match(lines.at(-1), /^::warning::The baseline lookup failed \(Server Error\)/);
	});

	it('warns and gives no baseline when the base commit is missing', async () => {
		let listed = false;
		const { result, lines } = await find({
			baseRef: '0'.repeat(40),
			listArtifacts: async () => {
				listed = true;
				return [];
			},
			getRun: async (runId) => validRun(runId),
		});
		assert.equal(listed, false);
		assert.deepEqual(result, { key: '', runId: '' });
		assert.match(lines.at(-1), /^::warning::The baseline lookup failed/);
	});
});
