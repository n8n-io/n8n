import fc from 'fast-check';
import { expect, it } from 'vitest';

import { parityCaseArb } from './grammar/arbitrary';
import { ruleSets } from './grammar/rules';
import { checkCase } from './parity';
import { CoverageReport } from './report/coverage';
import { V1Runner } from './runners/v1-runner';
import { V2Runner } from './runners/v2-runner';

it('counts a blocked error output once as a known divergence, not a run', async () => {
	const rules = ruleSets.errorOutputs;
	const report = new CoverageReport(rules.name, 42);
	const runners = { v1: new V1Runner(), v2: new V2Runner() };
	const parityCase = fc
		.sample(parityCaseArb(rules), { seed: 42, numRuns: 20 })
		.find(({ ir }) => ir.nodes.some((node) => node.via === 'errorOutput'))!;

	const result = await checkCase(parityCase, runners, rules, report);
	await checkCase(parityCase, runners, rules, report);

	expect(result.verdict).toBe('discarded');
	expect(result.known).toEqual(['CONTINUE_ERROR_OUTPUT']);
	expect(report.knownDivergences).toEqual({ CONTINUE_ERROR_OUTPUT: 1 });
	expect(report.discarded).toBe(1);
	expect(report.ran).toBe(0);
});
