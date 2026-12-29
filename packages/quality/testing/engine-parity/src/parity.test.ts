import fc from 'fast-check';
import { expect, it } from 'vitest';

import { parityCaseArb } from './grammar/arbitrary';
import { ruleSets } from './grammar/rules';
import { checkCase } from './parity';
import { CoverageReport } from './report/coverage';
import { V1Runner } from './runners/v1-runner';
import { V2Runner } from './runners/v2-runner';

const rules = ruleSets.errorOutputs;
const runners = { v1: new V1Runner(), v2: new V2Runner() };

function errorOutputCase() {
	return fc
		.sample(parityCaseArb(rules), { seed: 42, numRuns: 20 })
		.find(({ ir }) => ir.nodes.some((node) => node.via === 'errorOutput'))!;
}

it('does not classify other blockers as the known error output gap', async () => {
	const parityCase = errorOutputCase();
	const node = parityCase.workflow.nodes.find((entry) => entry.onError === 'continueErrorOutput')!;
	node.retryOnFail = true;
	const report = new CoverageReport(rules.name, 42);

	const result = await checkCase(parityCase, runners, rules, report);

	expect(report.discardReasons).toMatchObject({ CONTINUE_ERROR_OUTPUT: 1, RETRY_ON_FAIL: 1 });
	expect(result.known).toEqual([]);
	expect(report.knownDivergences).toEqual({});
});

it('counts a blocked error output once as a known divergence, not a run', async () => {
	const report = new CoverageReport(rules.name, 42);
	const parityCase = errorOutputCase();

	const result = await checkCase(parityCase, runners, rules, report);
	await checkCase(parityCase, runners, rules, report);

	expect(result.verdict).toBe('discarded');
	expect(result.known).toEqual(['CONTINUE_ERROR_OUTPUT']);
	expect(report.knownDivergences).toEqual({ CONTINUE_ERROR_OUTPUT: 1 });
	expect(report.discarded).toBe(1);
	expect(report.ran).toBe(0);
});
