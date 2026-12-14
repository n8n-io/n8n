import { mkdtempSync, readFileSync } from 'fs';
import { jsonParse } from 'n8n-workflow';
import { tmpdir } from 'os';
import { join } from 'path';

import type { InstanceAiEvalAgentExecutionResult } from '@n8n/api-types';
import { aggregateResults } from '../run/aggregator';
import { writeEvalResults } from '../run/persist';
import type { ExecutionScenario, WorkflowTestCase, WorkflowTestCaseResult } from '../types';

// The lang-tracer dispatcher reads `eval-results.json`, not the in-memory
// aggregation. These tests pin that the `notVerified` status actually survives
// serialization: per-case `testCases[].status` and top-level `summary.notVerified`.

const scenario: ExecutionScenario = {
	name: 'happy-path',
	description: 'baseline',
	dataSetup: 'plain',
	successCriteria: 'works',
};

function scenarioCase(): WorkflowTestCase {
	return {
		conversation: [{ role: 'user', text: 'build it' }],
		complexity: 'simple',
		tags: [],
		executionScenarios: [scenario],
		datasets: ['full'],
	};
}

function runResult(
	testCase: WorkflowTestCase,
	run: { success: boolean; incomplete?: boolean },
): WorkflowTestCaseResult {
	return {
		testCase,
		workflowBuildSuccess: true,
		executionScenarioResults: [
			{
				scenario,
				success: run.success,
				score: run.success ? 1 : 0,
				reasoning: run.success ? 'ok' : 'nope',
				...(run.incomplete ? { incomplete: true } : {}),
			},
		],
	};
}

interface SerializedResults {
	summary: { notVerified: number };
	testCases: Array<{ status: string; testCaseFile?: string }>;
}

function writeAndRead(): SerializedResults {
	const notVerifiedCase = scenarioCase();
	const verifiedCase = scenarioCase();

	// Two iterations. Case 0: every run incomplete → notVerified.
	// Case 1: one pass, one fail → verified.
	const evaluation = aggregateResults(
		[
			[
				runResult(notVerifiedCase, { success: false, incomplete: true }),
				runResult(verifiedCase, { success: true }),
			],
			[
				runResult(notVerifiedCase, { success: false, incomplete: true }),
				runResult(verifiedCase, { success: false }),
			],
		],
		2,
	);

	const slugByTestCase = new Map<WorkflowTestCase, string>([
		[notVerifiedCase, 'behavioral-not-verified'],
		[verifiedCase, 'scenario-verified'],
	]);

	const dir = mkdtempSync(join(tmpdir(), 'eval-results-test-'));
	const { jsonPath } = writeEvalResults(
		evaluation,
		1234,
		dir,
		'exp-test',
		undefined,
		undefined,
		slugByTestCase,
		undefined,
		undefined,
	);

	return jsonParse<SerializedResults>(readFileSync(jsonPath, 'utf8'));
}

describe('writeEvalResults — notVerified serialization', () => {
	it('serializes per-case status and the top-level notVerified count', () => {
		const report = writeAndRead();

		const byFile = new Map(report.testCases.map((tc) => [tc.testCaseFile, tc.status]));
		expect(byFile.get('behavioral-not-verified')).toBe('notVerified');
		expect(byFile.get('scenario-verified')).toBe('verified');
		expect(report.summary.notVerified).toBe(1);
	});

	// The committed fixture is the cross-repo contract anchor consumed by the
	// lang-tracer dispatcher test. Guard it so the pinned fields can't silently drift.
	it('matches the committed golden fixture on the pinned fields', () => {
		const golden = jsonParse<SerializedResults>(
			readFileSync(join(__dirname, 'fixtures', 'eval-results.not-verified.json'), 'utf8'),
		);

		const live = writeAndRead();
		expect(golden.summary.notVerified).toBe(live.summary.notVerified);
		expect(golden.testCases.map((tc) => [tc.testCaseFile, tc.status])).toEqual(
			live.testCases.map((tc) => [tc.testCaseFile, tc.status]),
		);
	});
});

describe('writeEvalResults — not-tested expectations', () => {
	it('reports not-tested verdicts per expectation and in the summary', () => {
		const testCase: WorkflowTestCase = {
			...scenarioCase(),
			executionScenarios: undefined,
			processExpectations: ['on suspend, explains the credential'],
		};
		const run = (notTested: boolean): WorkflowTestCaseResult => ({
			testCase,
			workflowBuildSuccess: true,
			executionScenarioResults: [],
			buildExpectationResults: [
				{
					expectation: 'on suspend, explains the credential',
					pass: !notTested,
					reason: notTested ? 'not tested: never suspended' : 'explained',
					...(notTested ? { incomplete: true, notTested: true } : {}),
				},
			],
		});
		const evaluation = aggregateResults([[run(true)], [run(false)], [run(true)]], 3);

		const dir = mkdtempSync(join(tmpdir(), 'eval-results-test-'));
		const { jsonPath } = writeEvalResults(
			evaluation,
			1,
			dir,
			'exp-test',
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
		);
		const report = jsonParse<{
			summary: { notTested: number };
			testCases: Array<{
				buildExpectations: Array<{ evaluatedCount: number; notTestedCount: number }>;
			}>;
		}>(readFileSync(jsonPath, 'utf8'));

		expect(report.summary.notTested).toBe(2);
		expect(report.testCases[0].buildExpectations[0]).toMatchObject({
			evaluatedCount: 1,
			notTestedCount: 2,
		});
	});
});

describe('writeEvalResults — agent scenario runs', () => {
	it('records the turn count and duration of an agent scenario run', () => {
		const testCase = scenarioCase();
		const result = runResult(testCase, { success: true });
		result.executionScenarioResults[0] = {
			...result.executionScenarioResults[0],
			agentTurnCount: 5,
			durationMs: 61_000,
		};
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-test-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[result]], 1),
			1234,
			dir,
			'exp-test',
			undefined,
			undefined,
			new Map([[testCase, 'agent-case']]),
			undefined,
			undefined,
		);

		const report = jsonParse<{
			testCases: Array<{ scenarios: Array<{ runs: Array<Record<string, unknown>> }> }>;
		}>(readFileSync(jsonPath, 'utf8'));
		expect(report.testCases[0]?.scenarios[0]?.runs[0]).toMatchObject({
			agentTurnCount: 5,
			durationMs: 61_000,
		});
	});

	function writeAgentRun(agentEvalResult: InstanceAiEvalAgentExecutionResult | undefined) {
		const testCase = scenarioCase();
		const result = runResult(testCase, { success: true });
		result.executionScenarioResults[0] = { ...result.executionScenarioResults[0], agentEvalResult };
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-test-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[result]], 1),
			1234,
			dir,
			'exp-test',
			undefined,
			undefined,
			new Map([[testCase, 'agent-case']]),
			undefined,
			undefined,
		);
		const report = jsonParse<{
			testCases: Array<{ scenarios: Array<{ runs: Array<Record<string, unknown>> }> }>;
		}>(readFileSync(jsonPath, 'utf8'));
		return report.testCases[0]?.scenarios[0]?.runs[0];
	}

	const agentResult = {
		runId: 'run-1',
		success: true,
		errors: [],
		finalText: 'Noted.',
		toolCalls: [],
		modelTurns: [],
		seed: { openingMessage: 'hi', globalContext: '', toolHints: {}, warnings: [] },
		skippedFeatures: [],
		mockedCredentials: [],
	} satisfies InstanceAiEvalAgentExecutionResult;

	it('records the memory config and the stored memory of a memory run on the run row', () => {
		const memoryConfig = { enabled: true, storage: 'n8n' as const };
		const memory = {
			observations: [],
			episodicEntries: [{ content: 'Allergic to nuts', createdAt: '2026-11-27T00:00:00.000Z' }],
			pendingCandidates: 0,
			tasks: [{ taskKind: 'episodic' as const, outcome: 'completed' as const }],
		};

		const run = writeAgentRun({ ...agentResult, memoryConfig, memory });

		expect(run).toMatchObject({ memoryConfig, memoryState: memory });
	});

	it('leaves memoryConfig and memoryState off a run with memory off', () => {
		const run = writeAgentRun(agentResult);

		expect(run).not.toHaveProperty('memoryConfig');
		expect(run).not.toHaveProperty('memoryState');
	});

	it('records the clock a run pinned on the run row', () => {
		const pinnedClock = { now: '2027-09-13T09:00:00+02:00', timezone: 'Europe/Berlin' };

		expect(writeAgentRun({ ...agentResult, pinnedClock })).toMatchObject({ pinnedClock });
	});

	it('leaves pinnedClock off a run on the real clock', () => {
		expect(writeAgentRun(agentResult)).not.toHaveProperty('pinnedClock');
	});

	it('records the side-call usage of a run and its priced total', () => {
		const sideCallUsage = [
			{
				task: 'title' as const,
				model: 'anthropic/claude-haiku-5-5',
				inputTokens: 40,
				outputTokens: 6,
				cost: 0.0002,
			},
			{
				task: 'episodic' as const,
				model: 'openai/text-embedding-3-small',
				inputTokens: 12,
				outputTokens: 0,
				cost: 0.0001,
			},
			{ task: 'observer' as const, model: 'custom/unpriced', inputTokens: 900, outputTokens: 80 },
		];

		const run = writeAgentRun({ ...agentResult, sideCallUsage });

		expect(run).toMatchObject({ sideCallUsage, sideCallCostUsd: 0.0003, unpricedSideCalls: 1 });
	});

	it('leaves the side-call fields off a run without side calls', () => {
		const run = writeAgentRun(agentResult);

		expect(run).not.toHaveProperty('sideCallUsage');
		expect(run).not.toHaveProperty('sideCallCostUsd');
	});
});
