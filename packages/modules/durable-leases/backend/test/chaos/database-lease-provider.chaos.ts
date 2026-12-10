import { inject } from 'vitest';

import { violations } from './checker';
import type { Violation } from './checker';
import { missingEffect, runScenario } from './runner';
import type { Run } from './runner';
import { controls, profile, scenarios } from './scenarios';
import type { Setup } from './types';

const infra = inject('chaos');

function report(scenario: Setup, run: Run, found: Violation[]): void {
	console.log(
		`${scenario.name}: ${scenario.mains} mains, ${run.history.claims.length} claims, ${run.history.writes.length} fenced writes, ${found.length} violations`,
	);
	for (const violation of found.slice(0, 5)) {
		console.log(`  ${violation.rule} on ${violation.key}: ${violation.detail}`);
	}
}

const describeGroup = profile.parallel ? describe.concurrent : describe;

describeGroup('controls: the harness reports a broken fence', () => {
	for (const scenario of controls) {
		it(scenario.name, async () => {
			const run = await runScenario(scenario, infra);
			const found = violations(run.history);
			report(scenario, run, found);

			const [{ stalledWrite }] = run.events;
			expect(found).toContainEqual(
				expect.objectContaining({
					rule: 'write-after-claim',
					detail: expect.stringMatching(`^write ${stalledWrite} `),
				}),
			);
		});
	}
});

describeGroup('the lease engine keeps its guarantees under faults', () => {
	for (const scenario of scenarios) {
		it(scenario.name, async () => {
			const run = await runScenario(scenario, infra);
			const found = violations(run.history);
			report(scenario, run, found);

			expect(found).toEqual([]);
			expect(run.events.map((event) => event.stalledWrite)).toEqual([null]);
			expect(missingEffect(scenario.effect, run)).toBeUndefined();
			expect(run.recovered).toBe(true);
			expect(run.crashes).toEqual([]);
		});
	}
});
