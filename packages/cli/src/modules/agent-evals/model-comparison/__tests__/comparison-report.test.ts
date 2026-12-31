import type { ComparisonRow } from '../../repositories/model-comparison.repository';
import type { RunRow } from '../../repositories/model-comparison-run.repository';
import { buildReport } from '../comparison-report';

const BASELINE = { model: 'openai/gpt-4o-mini', credential: 'c1' };
const CANDIDATE = { model: 'openai/gpt-4o', credential: 'c1' };
const BASELINE_KEY = 'openai/gpt-4o-mini@c1';
const CANDIDATE_KEY = 'openai/gpt-4o@c1';

const comparison = (overrides: Partial<ComparisonRow> = {}): ComparisonRow =>
	({
		id: 'cmp-1',
		agentId: 'agent-1',
		createdBy: 'user-1',
		status: 'completed',
		baseline: BASELINE,
		models: [CANDIDATE],
		repeats: 2,
		skipped: [],
		error: null,
		startedAt: new Date('2026-12-04T10:00:00.000Z'),
		finishedAt: new Date('2026-12-04T10:05:00.000Z'),
		createdAt: new Date('2026-12-04T09:59:00.000Z'),
		updatedAt: new Date('2026-12-04T10:05:00.000Z'),
		...overrides,
	}) as ComparisonRow;

let counter = 0;
const run = (overrides: Partial<RunRow> = {}): RunRow => {
	counter += 1;
	return {
		id: `run-${counter}`,
		comparisonId: 'cmp-1',
		goldCaseId: 'case-1',
		originalThreadId: 'thread-1',
		caseTitle: 'Where is my order?',
		goal: null,
		modelKey: CANDIDATE_KEY,
		model: CANDIDATE.model,
		isBaseline: false,
		repeatIndex: 0,
		status: 'completed',
		stopReason: 'goal_reached',
		sessionId: `session-${counter}`,
		verdict: 'achieved',
		verdictReason: null,
		costUsd: 0.1,
		promptTokens: 100,
		completionTokens: 20,
		totalTokens: 120,
		latencyMs: 1000,
		turns: 2,
		readsRecorded: 0,
		readsServed: 0,
		deviations: 0,
		judgeCostUsd: 0.01,
		error: null,
		startedAt: null,
		finishedAt: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
		...overrides,
	} as RunRow;
};

const baselineRun = (overrides: Partial<RunRow> = {}) =>
	run({ modelKey: BASELINE_KEY, model: BASELINE.model, isBaseline: true, ...overrides });

const aggregate = (report: ReturnType<typeof buildReport>, key: string) => {
	const found = report.models.find((model) => model.modelKey === key);
	if (!found) throw new Error(`no aggregate for ${key}`);
	return found;
};

describe('buildReport', () => {
	it('counts the verdicts of the finished runs and the achieved rate', () => {
		const report = buildReport(comparison(), [
			run({ verdict: 'achieved' }),
			run({ verdict: 'achieved' }),
			run({ verdict: 'not_achieved' }),
			run({ verdict: 'inconclusive' }),
			run({ status: 'failed', stopReason: 'agent_error', verdict: null, costUsd: null }),
		]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({
			runs: 5,
			achieved: 2,
			notAchieved: 1,
			inconclusive: 1,
			failed: 1,
			graded: 4,
			achievedRate: 0.5,
		});
	});

	it('leaves a failure of the setup, the simulated user or the replay out of the achieved rate', () => {
		const report = buildReport(comparison(), [
			run({ verdict: 'achieved' }),
			run({ verdict: 'not_achieved' }),
			run({ status: 'failed', stopReason: 'user_error', verdict: null }),
			run({ status: 'failed', stopReason: 'setup_error', verdict: null }),
			run({ status: 'failed', stopReason: null, verdict: null }),
		]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({
			failed: 3,
			graded: 2,
			achievedRate: 0.5,
		});
	});

	it('gives no rate, not zero, when no run of a model could be measured', () => {
		const report = buildReport(comparison(), [
			run({ status: 'failed', stopReason: 'setup_error', verdict: null }),
		]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({
			runs: 1,
			graded: 0,
			achievedRate: null,
		});
	});

	it('counts a completed run with no verdict as inconclusive, not in the rate', () => {
		const report = buildReport(comparison(), [run({ verdict: null })]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({
			inconclusive: 1,
			achievedRate: null,
		});
	});

	it('counts the recording run in the baseline latency, since it holds the time of the model only', () => {
		const report = buildReport(comparison(), [
			baselineRun({ repeatIndex: 0, latencyMs: 1000 }),
			baselineRun({ repeatIndex: 0, latencyMs: 3000, originalThreadId: 'thread-2' }),
		]);

		expect(aggregate(report, BASELINE_KEY).meanLatencyMs).toBe(2000);
	});

	it('gives null for the rate and the means of a model with no finished run', () => {
		const report = buildReport(comparison({ status: 'running' }), [
			run({ status: 'queued', verdict: null }),
			run({ status: 'running', verdict: null }),
		]);

		const candidate = aggregate(report, CANDIDATE_KEY);
		expect(candidate).toMatchObject({
			runs: 0,
			achievedRate: null,
			meanCostUsd: null,
			meanLatencyMs: null,
			meanTotalTokens: null,
			meanDeviations: null,
			meanJudgeCostUsd: null,
			costRuns: 0,
			totalDeviations: 0,
		});
		expect(JSON.stringify(report)).not.toMatch(/NaN|Infinity/);
	});

	it('lists a model that has no run at all', () => {
		const report = buildReport(comparison(), [baselineRun()]);

		expect(report.models.map((model) => model.modelKey)).toEqual([BASELINE_KEY, CANDIDATE_KEY]);
		expect(aggregate(report, CANDIDATE_KEY).runs).toBe(0);
	});

	it('leaves failed runs out of the means', () => {
		const report = buildReport(comparison(), [
			run({ costUsd: 0.2, latencyMs: 2000, totalTokens: 200, deviations: 4 }),
			run({
				status: 'failed',
				verdict: null,
				costUsd: 9,
				latencyMs: 99999,
				totalTokens: 9999,
				deviations: 50,
			}),
		]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({
			meanCostUsd: 0.2,
			meanLatencyMs: 2000,
			meanTotalTokens: 200,
			meanDeviations: 4,
			totalDeviations: 4,
		});
	});

	it('leaves runs with an unknown cost out of the cost mean and says how many it uses', () => {
		const report = buildReport(comparison(), [
			run({ costUsd: 0.1 }),
			run({ costUsd: 0.3 }),
			run({ costUsd: null }),
		]);

		const candidate = aggregate(report, CANDIDATE_KEY);
		expect(candidate.runs).toBe(3);
		expect(candidate.costRuns).toBe(2);
		expect(candidate.meanCostUsd).toBeCloseTo(0.2, 10);
	});

	it('gives a null cost mean when no run has a known cost', () => {
		const report = buildReport(comparison(), [run({ costUsd: null }), run({ costUsd: null })]);

		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({ costRuns: 0, meanCostUsd: null });
	});

	it('gives no delta for the baseline and the difference from the baseline for a candidate', () => {
		const report = buildReport(comparison(), [
			baselineRun({ repeatIndex: 1, costUsd: 0.4, latencyMs: 2000, verdict: 'achieved' }),
			baselineRun({ repeatIndex: 2, costUsd: 0.4, latencyMs: 2000, verdict: 'not_achieved' }),
			run({ costUsd: 0.1, latencyMs: 3000, verdict: 'achieved' }),
			run({ costUsd: 0.1, latencyMs: 3000, verdict: 'achieved' }),
		]);

		expect(aggregate(report, BASELINE_KEY).delta).toBeNull();
		const delta = aggregate(report, CANDIDATE_KEY).delta;
		expect(delta?.achievedRate).toBeCloseTo(0.5, 10);
		expect(delta?.meanCostUsd).toBeCloseTo(-0.3, 10);
		expect(delta?.meanCostPercent).toBeCloseTo(-75, 10);
		expect(delta?.meanLatencyMs).toBeCloseTo(1000, 10);
		expect(delta?.meanLatencyPercent).toBeCloseTo(50, 10);
	});

	it('gives a null percent when the baseline mean is zero or unknown', () => {
		const zero = buildReport(comparison(), [
			baselineRun({ costUsd: 0, latencyMs: 0 }),
			run({ costUsd: 0.1, latencyMs: 10 }),
		]);
		const unknown = buildReport(comparison(), [
			baselineRun({ costUsd: null }),
			run({ costUsd: 0.1 }),
		]);

		expect(aggregate(zero, CANDIDATE_KEY).delta).toMatchObject({
			meanCostUsd: 0.1,
			meanCostPercent: null,
			meanLatencyPercent: null,
		});
		expect(aggregate(unknown, CANDIDATE_KEY).delta).toMatchObject({
			meanCostUsd: null,
			meanCostPercent: null,
		});
	});

	it('groups the runs by case, with the repeats in order, the cases by title and the baseline first', () => {
		const report = buildReport(comparison(), [
			run({ originalThreadId: 'thread-b', caseTitle: 'Beta', repeatIndex: 1, id: 'b1' }),
			run({ originalThreadId: 'thread-b', caseTitle: 'Beta', repeatIndex: 0, id: 'b0' }),
			baselineRun({ originalThreadId: 'thread-a', caseTitle: 'Alpha', id: 'a0' }),
			run({ originalThreadId: 'thread-a', caseTitle: 'Alpha', id: 'a1' }),
		]);

		expect(report.cases.map((row) => row.caseTitle)).toEqual(['Alpha', 'Beta']);
		const beta = report.cases[1];
		expect(beta.originalThreadId).toBe('thread-b');
		expect(beta.byModel[CANDIDATE_KEY].map((item) => item.runId)).toEqual(['b0', 'b1']);
		expect(report.cases[0].byModel[BASELINE_KEY][0]).toMatchObject({
			runId: 'a0',
			status: 'completed',
			verdict: 'achieved',
		});
		expect(report.cases[0].byModel[BASELINE_KEY][0].sessionId).toEqual(expect.any(String));
	});

	it('shows the goal saved on the runs, not the current goal of the gold case', () => {
		const report = buildReport(
			comparison(),
			[
				baselineRun({ originalThreadId: 'thread-a', caseTitle: 'Alpha', goal: 'Goal A' }),
				run({ originalThreadId: 'thread-a', caseTitle: 'Alpha', goal: 'Goal A' }),
				// A comparison from before the goal was saved on the runs.
				run({ originalThreadId: 'thread-b', caseTitle: 'Beta', goal: null }),
			],
			new Map([
				['thread-a', 'Goal B'],
				['thread-b', 'Current goal'],
			]),
		);

		const [alpha, beta] = report.cases;
		expect(alpha.goal).toBe('Goal A');
		expect(beta.goal).toBe('Current goal');
	});

	it('carries the verdict reason of each run and the goal of each case', () => {
		const report = buildReport(
			comparison(),
			[
				run({
					originalThreadId: 'thread-a',
					caseTitle: 'Alpha',
					verdictReason: 'It found the order.',
				}),
				run({ originalThreadId: 'thread-b', caseTitle: 'Beta', verdictReason: null }),
			],
			new Map([['thread-a', 'Find the order']]),
		);

		const [alpha, beta] = report.cases;
		expect(alpha.goal).toBe('Find the order');
		expect(alpha.byModel[CANDIDATE_KEY][0].verdictReason).toBe('It found the order.');
		expect(beta.goal).toBeNull();
		expect(beta.byModel[CANDIDATE_KEY][0].verdictReason).toBeNull();
	});

	it('carries the cost and the time of each run', () => {
		const report = buildReport(comparison(), [
			run({ originalThreadId: 'thread-a', costUsd: 0.25, latencyMs: 4200 }),
			run({ originalThreadId: 'thread-b', costUsd: null, latencyMs: null }),
		]);

		const [alpha, beta] = report.cases;
		expect(alpha.byModel[CANDIDATE_KEY][0]).toMatchObject({ costUsd: 0.25, latencyMs: 4200 });
		expect(beta.byModel[CANDIDATE_KEY][0]).toMatchObject({ costUsd: null, latencyMs: null });
	});

	it('counts cancelled runs in the finished runs of the report and not in the rate', () => {
		const report = buildReport(comparison({ status: 'cancelled' }), [
			run({ verdict: 'achieved' }),
			run({ status: 'cancelled', verdict: null }),
			run({ status: 'queued', verdict: null }),
		]);

		expect(report.totalRuns).toBe(3);
		expect(report.finishedRuns).toBe(2);
		expect(aggregate(report, CANDIDATE_KEY)).toMatchObject({ runs: 1, achievedRate: 1 });
	});

	it('copies the comparison fields with ISO dates', () => {
		const report = buildReport(comparison({ error: 'It failed.' }), []);

		expect(report).toMatchObject({
			id: 'cmp-1',
			agentId: 'agent-1',
			status: 'completed',
			baselineModelKey: BASELINE_KEY,
			repeats: 2,
			totalRuns: 0,
			finishedRuns: 0,
			createdAt: '2026-12-04T09:59:00.000Z',
			startedAt: '2026-12-04T10:00:00.000Z',
			finishedAt: '2026-12-04T10:05:00.000Z',
			error: 'It failed.',
		});
	});

	it('lists the cases that were skipped, with their reason', () => {
		const skipped = [
			{ goldCaseId: 'c9', threadId: 't9', caseTitle: 'Where is my order?', reason: 'No goal.' },
		];

		const report = buildReport(comparison({ skipped }), []);

		expect(report.skipped).toEqual(skipped);
	});

	it('gives an empty list for a comparison that has no skipped cases stored', () => {
		const report = buildReport(comparison({ skipped: null }), []);

		expect(report.skipped).toEqual([]);
	});
});
