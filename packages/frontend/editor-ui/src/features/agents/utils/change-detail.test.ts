import type { ModelComparisonCaseRun, ModelComparisonReport } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { detailCell, detailRows, resultOf } from './change-detail';

const run = (overrides: Partial<ModelComparisonCaseRun> = {}): ModelComparisonCaseRun => ({
	runId: 'r',
	repeatIndex: 0,
	status: 'completed',
	verdict: 'achieved',
	sessionId: 's1',
	verdictReason: null,
	costUsd: 0.1,
	latencyMs: 4000,
	...overrides,
});

describe('detailCell', () => {
	it('takes the result, the cost, the time and the session of one run', () => {
		expect(detailCell([run()])).toEqual({
			graded: 1,
			reached: 1,
			costUsd: 0.1,
			durationMs: 4000,
			sessionId: 's1',
		});
	});

	it('takes the mean of the runs, and counts the goals reached', () => {
		const cell = detailCell([
			run({ costUsd: 0.1, latencyMs: 2000 }),
			run({ verdict: 'not_achieved', costUsd: 0.3, latencyMs: 6000 }),
		]);
		expect(cell).toMatchObject({ graded: 2, reached: 1, durationMs: 4000 });
		expect(cell.costUsd).toBeCloseTo(0.2, 10);
	});

	it('has an unknown cost when one run has no price, and keeps the time of the others', () => {
		const cell = detailCell([run({ costUsd: null }), run({ latencyMs: null })]);
		expect(cell.costUsd).toBeNull();
		expect(cell.durationMs).toBe(4000);
	});

	it('leaves out runs that did not complete, and runs that the check did not grade', () => {
		const cell = detailCell([
			run({ status: 'failed', verdict: null, costUsd: null, latencyMs: null }),
			run({ verdict: 'inconclusive' }),
		]);
		expect(cell).toMatchObject({ graded: 0, reached: 0 });
	});

	it('is empty without runs', () => {
		expect(detailCell([])).toEqual({
			graded: 0,
			reached: 0,
			costUsd: null,
			durationMs: null,
			sessionId: null,
		});
	});
});

describe('resultOf', () => {
	const cell = (graded: number, reached: number) => ({
		graded,
		reached,
		costUsd: null,
		durationMs: null,
		sessionId: null,
	});

	it.each([
		[cell(0, 0), 'none'],
		[cell(2, 2), 'met'],
		[cell(2, 0), 'missed'],
		[cell(3, 2), 'mixed'],
	] as const)('reads %j as %s', (value, expected) => {
		expect(resultOf(value)).toBe(expected);
	});
});

describe('detailRows', () => {
	const report = (byModel: Record<string, ModelComparisonCaseRun[]>) =>
		({
			cases: [{ originalThreadId: 't1', caseTitle: 'Find the order.', goal: null, byModel }],
		}) as unknown as ModelComparisonReport;

	it('makes one row for each example, with a short title', () => {
		const rows = detailRows(report({ now: [run()], next: [run()] }), 'now', 'next');
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: 't1', title: 'Find the order' });
	});

	it('marks a row as changed when the result changes', () => {
		const rows = detailRows(
			report({ now: [run({ verdict: 'not_achieved' })], next: [run()] }),
			'now',
			'next',
		);
		expect(rows[0].changed).toBe(true);
	});

	it('marks a row as changed when the cost moves by 5% or more, and not by less', () => {
		const moved = detailRows(
			report({ now: [run({ costUsd: 0.1 })], next: [run({ costUsd: 0.2 })] }),
			'now',
			'next',
		);
		const same = detailRows(
			report({ now: [run({ costUsd: 0.1 })], next: [run({ costUsd: 0.102 })] }),
			'now',
			'next',
		);
		expect(moved[0].changed).toBe(true);
		expect(same[0].changed).toBe(false);
	});

	it('does not mark a row as changed for an unknown cost or time', () => {
		const rows = detailRows(
			report({ now: [run({ costUsd: null })], next: [run({ costUsd: 0.5, latencyMs: 4000 })] }),
			'now',
			'next',
		);
		expect(rows[0].changed).toBe(false);
	});
});
