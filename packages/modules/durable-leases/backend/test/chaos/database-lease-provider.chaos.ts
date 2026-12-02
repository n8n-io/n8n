import { inject } from 'vitest';

import { violations } from './checker';
import type { Violation } from './checker';
import { missingEffect, runScenario } from './runner';
import type { Run } from './runner';
import { controls, profile, scenarios } from './scenarios';
import type { Scenario, Setup } from './types';

const infra = inject('chaos');

function report(scenario: Setup, run: Run, found: Violation[]): void {
	console.log(
		`${scenario.name}: ${scenario.mains} mains, ${run.history.claims.length} claims, ${run.history.writes.length} fenced writes, ${found.length} violations`,
	);
	for (const violation of found.slice(0, 5)) {
		console.log(`  ${violation.rule} on ${violation.key}: ${violation.detail}`);
	}
}

function itKeepsTheGuarantees(scenario: Scenario): void {
	it(scenario.name, async () => {
		const run = await runScenario(scenario, infra);
		const found = violations(run.history);
		report(scenario, run, found);

		expect(found).toEqual([]);
		expect(missingEffect(scenario.effect, run)).toBeUndefined();
		expect(run.recovered).toBe(true);
		expect(run.crashes).toEqual([]);
	});
}

/** A database pause stops every database of the shared container, so its scenario runs after the others. */
function pausesDatabase(scenario: Scenario): boolean {
	return scenario.steps.some((step) => step.do === 'pauseDatabase');
}

const describeGroup = profile.parallel ? describe.concurrent : describe;

describeGroup('controls: the harness reports a broken fence', () => {
	for (const scenario of controls) {
		it(scenario.name, async () => {
			const run = await runScenario(scenario, infra);
			const found = violations(run.history);
			report(scenario, run, found);

			expect(found.length).toBeGreaterThan(0);
		});
	}
});

describeGroup('the lease engine keeps its guarantees under faults', () => {
	for (const scenario of scenarios.filter((candidate) => !pausesDatabase(candidate))) {
		itKeepsTheGuarantees(scenario);
	}
});

describe('the lease engine keeps its guarantees while the database is paused', () => {
	for (const scenario of scenarios.filter(pausesDatabase)) {
		itKeepsTheGuarantees(scenario);
	}
});
