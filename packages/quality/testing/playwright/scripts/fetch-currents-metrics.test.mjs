import { afterEach, expect, it, vi } from 'vitest';

import { fetchSpecPerformance } from './fetch-currents-metrics.mjs';

afterEach(() => vi.unstubAllGlobals());

it('uses only measured E2E durations from the selected group across pages', async () => {
	const row = (spec, avgDuration) => ({ spec, metrics: { avgDuration } });
	vi.stubGlobal('fetch', async (url) => {
		if (url.searchParams.get('groups[]') !== 'multi-main:e2e')
			return new Response(null, { status: 400 });
		const data =
			url.searchParams.get('page') === '0'
				? { list: [row('tests/e2e/a.spec.ts', 15000), row('tests/e2e/b.spec.ts', 0)], nextPage: 1 }
				: {
						list: [row('tests/e2e/c.spec.ts', 5000), row('tests/other/d.spec.ts', 100)],
						nextPage: false,
					};
		return Response.json({ data });
	});

	const rows = await fetchSpecPerformance('test', 'project', 'multi-main:e2e');
	expect(rows.map((item) => item.spec)).toEqual(['tests/e2e/a.spec.ts', 'tests/e2e/c.spec.ts']);
});
