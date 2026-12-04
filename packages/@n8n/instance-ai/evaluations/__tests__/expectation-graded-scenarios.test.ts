import { bucketFromEvaluation } from '../comparison/bucket-from-evaluation';
import { evaluateGate } from '../comparison/gate';
import { aggregateResults } from '../run/aggregator';
import { computePassRatePerIter } from '../run/persist';
import { getRunScoredCounts } from '../summary';
import type { ExecutionScenario, WorkflowTestCase, WorkflowTestCaseResult } from '../types';

// A scenario graded by expectations is not a scored unit itself.
// Its expectations are. The scenario row stays, for display and for rows that
// never reached the judge (framework issues). A scenario without expectations
// counts as before.

const graded: ExecutionScenario = {
	name: 'track-order',
	description: '',
	dataSetup: '',
	successCriteria: '',
	expectations: ['Gives the ship date'],
};

const checklist: ExecutionScenario = {
	name: 'plain',
	description: '',
	dataSetup: '',
	successCriteria: 'works',
};

const testCase: WorkflowTestCase = {
	complexity: 'simple',
	tags: [],
	datasets: ['pr'],
	agentRun: {},
	executionScenarios: [graded, checklist],
};

const expectationKey = 'track-order › Gives the ship date';
const verdict = { expectation: expectationKey, pass: false, reason: 'no date' };

function run(): WorkflowTestCaseResult {
	return {
		testCase,
		workflowBuildSuccess: true,
		executionScenarioResults: [
			{
				scenario: graded,
				success: false,
				score: 0,
				reasoning: 'Failed expectations',
				expectationResults: [verdict],
			},
			{ scenario: checklist, success: true, score: 1, reasoning: 'ok' },
		],
		buildExpectationResults: [verdict],
	};
}

/** The graded scenario's run failed before the judge, e.g. the server refused it. */
function runEndedBeforeJudge(): WorkflowTestCaseResult {
	return {
		testCase,
		workflowBuildSuccess: true,
		executionScenarioResults: [
			{
				scenario: graded,
				success: false,
				score: 0,
				reasoning: 'Agent scenario execution error: n8n API POST failed (400)',
				failureCategory: 'framework_issue',
				attribution: 'framework_issue',
			},
			{ scenario: checklist, success: true, score: 1, reasoning: 'ok' },
		],
		buildExpectationResults: [],
	};
}

function evaluation() {
	return aggregateResults([[run()]], 1);
}

describe('scenarios graded by expectations', () => {
	it('keep their runs but count no trials; their expectations count instead', () => {
		const [tc] = evaluation().testCases;

		const [gradedUnit, checklistUnit] = tc.executionScenarios;
		expect(gradedUnit.runs).toHaveLength(1);
		expect(gradedUnit.evaluatedCount).toBe(0);
		expect(checklistUnit.evaluatedCount).toBe(1);
		expect(tc.buildExpectations.map((e) => [e.expectation, e.evaluatedCount])).toEqual([
			[expectationKey, 1],
		]);
	});

	it('are left out of the per-run scored counts', () => {
		expect(getRunScoredCounts(run())).toEqual({ passCount: 1, totalCount: 2 });
	});

	it('are left out of the per-iteration pass rate', () => {
		expect(computePassRatePerIter(evaluation())).toBe('50%');
	});

	it('are not comparison units', () => {
		const bucket = bucketFromEvaluation(evaluation(), [{ testCase, fileSlug: 'agent-case' }], 'x');

		expect([...bucket.evaluationUnits.keys()].sort()).toEqual([
			`agent-case#expectation:${expectationKey}`,
			'agent-case/plain',
		]);
		expect(bucket.trialTotal).toBe(1);
	});

	it('are not gated', () => {
		const gate = evaluateGate(evaluation(), {
			slugByTestCase: new Map([[testCase, 'agent-case']]),
		});

		expect(gate.units.map((unit) => unit.slug)).not.toContain('agent-case/track-order');
		expect(gate.excluded.map((unit) => unit.slug)).not.toContain('agent-case/track-order');
	});
});

describe('scenarios graded by expectations whose run ended before the judge', () => {
	const ended = () => aggregateResults([[runEndedBeforeJudge()]], 1);

	it('count that run as a failed trial of the scenario', () => {
		const [gradedUnit] = ended().testCases[0].executionScenarios;

		expect(gradedUnit.evaluatedCount).toBe(1);
		expect(gradedUnit.passCount).toBe(0);
	});

	it('count in the per-run scored counts', () => {
		expect(getRunScoredCounts(runEndedBeforeJudge())).toEqual({ passCount: 1, totalCount: 2 });
	});

	it('count in the per-iteration pass rate', () => {
		expect(computePassRatePerIter(ended())).toBe('50%');
	});

	it('are a failing gate unit', () => {
		const gate = evaluateGate(ended(), {
			slugByTestCase: new Map([[testCase, 'agent-case']]),
		});

		expect(gate.units).toContainEqual(
			expect.objectContaining({ slug: 'agent-case/track-order', passCount: 0, total: 1 }),
		);
		expect(gate.green).toBe(false);
	});

	it('are a failed comparison unit', () => {
		const bucket = bucketFromEvaluation(ended(), [{ testCase, fileSlug: 'agent-case' }], 'x');

		expect(bucket.evaluationUnits.get('agent-case/track-order')).toMatchObject({
			passed: 0,
			total: 1,
			failureCategories: { framework_issue: 1 },
		});
		expect(bucket.trialTotal).toBe(2);
	});

	it('stay out of the count when the run is incomplete', () => {
		const result = runEndedBeforeJudge();
		result.executionScenarioResults[0].incomplete = true;

		expect(getRunScoredCounts(result)).toEqual({ passCount: 1, totalCount: 1 });
		expect(aggregateResults([[result]], 1).testCases[0].executionScenarios[0].evaluatedCount).toBe(
			0,
		);
	});
});
