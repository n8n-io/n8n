import { describe, expect, it } from 'vitest';

import type { GraphNode, RetryRule } from '../../graph';
import { decideFailure } from '../retry-policy';
import type { GraphStepRecord } from '../step-store';

const NOW = Date.parse('2026-12-09T10:00:00.000Z');

function node(retry?: RetryRule[]): GraphNode {
	return { id: 'a', name: 'A', type: 'v1-node', retry };
}

function failedStep(overrides: Partial<GraphStepRecord> = {}): GraphStepRecord {
	return {
		kind: 'graph',
		id: 'step-a',
		executionId: 'exec-1',
		nodeId: 'a',
		iteration: 0,
		status: 'failed',
		outputs: null,
		outputSources: null,
		waitDeclaration: null,
		resumeCause: null,
		attempt: 1,
		error: { name: 'NodeApiError', message: 'service unavailable' },
		...overrides,
	};
}

const everything = { kind: 'everything' } as const;

describe('decideFailure', () => {
	it('retries after the delay of the first matching rule', () => {
		const rules: RetryRule[] = [
			{ match: everything, maxAttempts: 3, initialDelayMs: 2_000 },
			{ match: everything, maxAttempts: 5, initialDelayMs: 9_000 },
		];

		expect(decideFailure(node(rules), failedStep(), NOW)).toEqual({
			kind: 'retry',
			resumeAt: '2026-12-09T10:00:02.000Z',
		});
	});

	it('retries at once when the rule has no delay', () => {
		expect(decideFailure(node([{ match: everything, maxAttempts: 2 }]), failedStep(), NOW)).toEqual(
			{ kind: 'retry', resumeAt: '2026-12-09T10:00:00.000Z' },
		);
	});

	it('fails once the step has used every attempt, the first run included', () => {
		const rules: RetryRule[] = [{ match: everything, maxAttempts: 3 }];

		expect(decideFailure(node(rules), failedStep({ attempt: 2 }), NOW).kind).toBe('retry');
		expect(decideFailure(node(rules), failedStep({ attempt: 3 }), NOW).kind).toBe('fail');
	});

	it.each<[string, RetryRule[] | undefined]>([
		['no rules', undefined],
		['an empty rule list', []],
		['a rule without maxAttempts', [{ match: everything, initialDelayMs: 1_000 }]],
	])('fails a node with %s', (_, rules) => {
		expect(decideFailure(node(rules), failedStep(), NOW)).toEqual({ kind: 'fail' });
	});

	it('fails an error that the engine wrote itself', () => {
		const step = failedStep({
			error: { name: 'StaleRunningStepError', message: 'did not finish', origin: 'engine' },
		});

		expect(decideFailure(node([{ match: everything, maxAttempts: 3 }]), step, NOW)).toEqual({
			kind: 'fail',
		});
	});

	it('fails a step that failed after it resumed with the end of a sub-execution', () => {
		const step = failedStep({
			resumeCause: {
				kind: 'subExecution',
				executionId: 'exec-child',
				status: 'failed',
				error: { name: 'Error', message: 'child failed' },
			},
		});

		expect(decideFailure(node([{ match: everything, maxAttempts: 3 }]), step, NOW)).toEqual({
			kind: 'fail',
		});
	});

	it('goes on past the step after the last run when the rule says so', () => {
		const rules: RetryRule[] = [
			{ match: everything, maxAttempts: 2, afterLastAttempt: 'continue' },
		];

		expect(decideFailure(node(rules), failedStep({ attempt: 1 }), NOW).kind).toBe('retry');
		expect(decideFailure(node(rules), failedStep({ attempt: 2 }), NOW)).toEqual({
			kind: 'continue',
		});
		expect(
			decideFailure(node([{ match: everything, afterLastAttempt: 'continue' }]), failedStep(), NOW),
		).toEqual({ kind: 'continue' });
	});

	it('goes on past a failed sub-execution resume without running the node again', () => {
		const step = failedStep({
			resumeCause: {
				kind: 'subExecution',
				executionId: 'exec-child',
				status: 'failed',
				error: { name: 'Error', message: 'child failed' },
			},
		});
		const rules: RetryRule[] = [
			{ match: everything, maxAttempts: 3, afterLastAttempt: 'continue' },
		];

		expect(decideFailure(node(rules), step, NOW)).toEqual({ kind: 'continue' });
	});

	it('does not go on past an error that the engine wrote itself', () => {
		const step = failedStep({
			error: { name: 'StaleRunningStepError', message: 'did not finish', origin: 'engine' },
		});

		expect(
			decideFailure(node([{ match: everything, afterLastAttempt: 'continue' }]), step, NOW),
		).toEqual({ kind: 'fail' });
	});
});
