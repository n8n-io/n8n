import { afterEach, expect, it, vi } from 'vitest';

import { analyseCoverage } from './coverage-analysis.mjs';

// Use the same fake clock for retry delays and the overall deadline.
vi.mock('node:timers/promises', () => ({
	setTimeout: (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
}));

const sha = 'a'.repeat(40);
const flags = ['frontend', 'frontend-e2e', 'nodes-unit'];
const uploads = flags.map((flag) => ({ flags: [flag], upload_type: 'uploaded', state: 'merged' }));

function report(hits, revision = sha, lines = 100) {
	return Response.json({
		commit_file_url: `https://app.codecov.io/github/n8n-io/n8n/commit/${revision}/tree/`,
		files: [{ name: 'example.ts', totals: { lines, hits } }],
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([
	['HTTP 404', () => new Response(null, { status: 404 })],
	['stale or unverified report', () => report(10, 'b'.repeat(40))],
	['no tracked files', () => report(0, sha, 0)],
	['invalid file totals', () => report(undefined)],
])('does not report zero E2E coverage for %s', async (reason, response) => {
	vi.stubGlobal('fetch', async (url) => {
		if (String(url).includes('/uploads/')) return Response.json({ results: uploads });
		return new URL(url).searchParams.get('flag') === 'frontend-e2e' ? response() : report(0);
	});

	const { results, unavailable } = await analyseCoverage(sha);
	expect(results.map((result) => result.domainKey)).toEqual(['nodes']);
	expect(unavailable).toEqual([{ domain: 'frontend', reason: `frontend-e2e: ${reason}` }]);
});

it.each([
	[{ upload_type: 'carriedforward' }, 'stale upload'],
	[{ state: 'error' }, 'upload failed'],
])('rejects a %s layer even when a combined upload exists', async (change, reason) => {
	const results = [
		uploads[0],
		{ ...uploads[1], ...change },
		{ ...uploads[2], flags: ['nightly-full'] },
	];
	vi.stubGlobal('fetch', async (url) =>
		String(url).includes('/uploads/') ? Response.json({ results }) : report(10),
	);

	const analysis = await analyseCoverage(sha);
	expect(analysis.results).toEqual([]);
	expect(analysis.unavailable).toEqual([
		{ domain: 'frontend', reason: `frontend-e2e: ${reason}` },
		{ domain: 'nodes', reason: 'nodes-unit: missing upload' },
	]);
});

it.each([200, 202, 503])(
	'uses the requested commit when the first response is %i',
	async (status) => {
		vi.useFakeTimers();
		let attempts = 0;
		vi.stubGlobal('fetch', async (input) => {
			const url = new URL(input);
			if (url.pathname.endsWith(`/commits/${sha}/uploads/`))
				return Response.json({ results: uploads });
			const flag = url.searchParams.get('flag');
			if (!flags.includes(flag) || url.searchParams.get('sha') !== sha)
				return new Response(null, { status: 400 });
			if (flag === 'frontend-e2e' && attempts++ === 0 && status !== 200)
				return new Response(null, { status });
			return report(flag === 'frontend-e2e' ? 20 : 0);
		});

		const analysis = analyseCoverage(sha);
		await vi.advanceTimersByTimeAsync(status === 200 ? 0 : 1000);
		const { results, unavailable } = await analysis;
		expect(unavailable).toEqual([]);
		expect(results[0].gaps[0]).toMatchObject({ unitPct: 0, e2ePct: 20, uncovered: 80 });
		expect(results[1].gaps[0].uncovered).toBe(100);
	},
);

it('stops reading a stalled report at the shared deadline and keeps the other domain', async () => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', async (url, { signal }) => {
		if (String(url).includes('/uploads/')) {
			if (new URL(url).searchParams.get('page') === '1') {
				return Response.json({ results: uploads.slice(0, 2), next: 'page=2' });
			}
			await new Promise((resolve) => setTimeout(resolve, 30_000));
			return Response.json({ results: [uploads[2]] });
		}
		if (new URL(url).searchParams.get('flag') !== 'nodes-unit') return report(10);
		return new Response(
			new ReadableStream({
				start(controller) {
					signal.addEventListener('abort', () => controller.error(signal.reason));
				},
			}),
		);
	});

	const analysis = analyseCoverage(sha);
	await vi.advanceTimersByTimeAsync(90_000);
	const { results, unavailable } = await analysis;
	expect(results[0].domainKey).toBe('frontend');
	expect(unavailable).toEqual([{ domain: 'nodes', reason: 'nodes-unit: timed out' }]);
});

it('waits for a pending flag upload to merge', async () => {
	vi.useFakeTimers();
	let indexing = true;
	vi.stubGlobal('fetch', async (input) => {
		if (String(input).includes('/uploads/')) {
			if (!indexing) return Response.json({ results: uploads });
			indexing = false;
			return Response.json({
				results: [uploads[0], uploads[1], { ...uploads[2], state: 'processed' }],
			});
		}
		return report(10);
	});

	const analysis = analyseCoverage(sha);
	await vi.advanceTimersByTimeAsync(1000);
	expect((await analysis).results[1]?.domainKey).toBe('nodes');
});
