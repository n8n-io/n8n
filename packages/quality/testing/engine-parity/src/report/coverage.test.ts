import { expect, it } from 'vitest';

import { handWrittenCases } from '../fixtures/hand-written';
import { CoverageReport } from './coverage';

it('counts the trigger and body of a sub-workflow once per distinct case', () => {
	const report = new CoverageReport('subWorkflows', 1);
	const parityCase = handWrittenCases['sub-workflow'];

	report.recordCase(parityCase, []);
	report.recordCase(parityCase, []);

	expect(report.nodes['trigger.executeWorkflow']).toBe(1);
	expect(report.nodes['set.manual']).toBe(2);
	expect(report.combinators.chain).toBe(2);
});
