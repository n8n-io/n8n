import { z } from 'zod';

import { windows } from './trend-math';

export const exampleLimit = 5;
export const rollingWindow = z.enum(Object.keys(windows) as (keyof typeof windows)[]);
export const comparePrevious = z
	.boolean()
	.default(false)
	.describe('Compare with the preceding period of the same length.');

export const latencyMetrics = {
	avgLatencyMs: 'Mean elapsed milliseconds.',
	p50LatencyMs: 'Nearest-rank 50th percentile of elapsed milliseconds.',
	p95LatencyMs: 'Nearest-rank 95th percentile of elapsed milliseconds.',
};

export const comparison =
	'Delta is current minus previous. For rates, a delta of 0.05 means five percentage points. ' +
	'RelativeChange is delta divided by previous (0.25 means a 25% increase). It is null for a zero baseline. ' +
	'Rates and latency without observations are null. Changes with a missing value are null.';

export const discoverDatasets = {
	tool: 'discover_operations',
	arguments: { query: 'execution analytics metric dictionary' },
};
