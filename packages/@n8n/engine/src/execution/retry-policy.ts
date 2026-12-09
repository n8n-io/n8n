import type { GraphNode, RetryMatcher, RetryRule } from '../graph';
import type { StepError } from './execution.types';
import type { StepRecord } from './step-store';

/** What the orchestrator does with a failed step. */
export type FailureDecision = { kind: 'retry'; resumeAt: string } | { kind: 'fail' };

/**
 * Applies the node's retry rules to a failed step. The first rule that matches
 * the step's error applies. The step runs again while its attempts are below
 * the rule's `maxAttempts`.
 *
 * Nothing retries in these cases:
 * - The engine wrote the error itself (`origin: 'engine'`).
 * - The step failed after it resumed with the end of a sub-execution. A new
 *   run would start the sub-execution again. v1 does not retry this either.
 */
export function decideFailure(
	node: GraphNode,
	step: StepRecord,
	now = Date.now(),
): FailureDecision {
	if (step.error?.origin === 'engine') return { kind: 'fail' };
	if (step.resumeCause?.kind === 'subExecution') return { kind: 'fail' };

	const rule = findRetryRule(node.retry, step.error);
	if (!rule) return { kind: 'fail' };

	// `attempt` counts every run of the step, the first one included.
	if (step.attempt >= (rule.maxAttempts ?? 1)) return { kind: 'fail' };

	return { kind: 'retry', resumeAt: new Date(now + (rule.initialDelayMs ?? 0)).toISOString() };
}

function findRetryRule(
	rules: RetryRule[] | undefined,
	error: StepError | null | undefined,
): RetryRule | undefined {
	return rules?.find((rule) => matches(rule.match, error));
}

function matches(matcher: RetryMatcher, _error: StepError | null | undefined): boolean {
	switch (matcher.kind) {
		case 'everything':
			return true;
	}
}
