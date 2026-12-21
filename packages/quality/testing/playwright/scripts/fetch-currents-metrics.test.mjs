import { afterEach, expect, it, vi } from 'vitest';

import { fetchSpecPerformance } from './fetch-currents-metrics.mjs';

afterEach(() => vi.unstubAllGlobals());

it('uses only measured E2E durations from the selected group across pages', async () => {
	const row = (spec, avgDuration) => ({
		spec,
		metrics: { avgDuration, suiteSize: 3, flakeRate: 0.01 },
	});
	const pages = [
		{ list: [row('tests/e2e/a.spec.ts', 14999.8), row('tests/e2e/b.spec.ts', 0)], nextPage: 1 },
		{
			list: [row('tests/e2e/c.spec.ts', 5000), row('tests/other/d.spec.ts', 100)],
			nextPage: false,
		},
	];
	vi.stubGlobal('fetch', async (url) => {
		if (url.searchParams.get('groups[]') !== 'multi-main:e2e') {
			return new Response(null, { status: 400 });
		}
		return Response.json({ data: pages[Number(url.searchParams.get('page'))] });
	});

	const specs = await fetchSpecPerformance('test', 'project', 'multi-main:e2e');
	expect(specs).toEqual({
		'tests/e2e/a.spec.ts': { avgDuration: 15000, testCount: 3, flakyRate: 0.01 },
		'tests/e2e/c.spec.ts': { avgDuration: 5000, testCount: 3, flakyRate: 0.01 },
	});
});
