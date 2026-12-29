import type { InlineConfig } from 'vitest/node';

import { failureReporter } from './failure-reporter.js';
import { profilingReporters } from './profiling.js';

export function testReporters(configured?: InlineConfig['reporters']): InlineConfig['reporters'] {
	const reporters = profilingReporters(
		configured ?? (process.env.CI === 'true' ? ['default', 'junit'] : ['default']),
	);
	const failure = failureReporter();
	if (!failure) return reporters;
	return [...(Array.isArray(reporters) ? reporters : [reporters]), failure];
}
