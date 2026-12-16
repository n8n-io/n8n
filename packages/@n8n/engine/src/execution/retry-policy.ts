import type { RetryPolicy } from '../graph';
import type { StepRecord } from './step-store';

/** The facts of a failed step that decide if it runs again. */
export type FailedRun = Pick<StepRecord, 'attempt' | 'error' | 'resumeCause' | 'outputs'>;

/**
 * Whether a failed step runs again under the policy of its node. The step runs
 * again while its attempts are below the policy's limit. `attempt` counts every
 * run of the step, the first one included.
 *
 * A step that failed after its sub-execution failed runs again like any
 * failed step, and the new run starts the sub-execution again.
 *
 * Nothing runs again in these cases:
 * - The node has no policy.
 * - The engine wrote the error itself (`origin: 'engine'`), for example when
 *   a sub-execution could not start.
 * - The sub-execution was cancelled. A new run would restart work that was
 *   stopped on purpose.
 */
export function shouldRetry(policy: RetryPolicy | undefined, run: FailedRun): boolean {
	if (policy === undefined) return false;
	if (run.error?.origin === 'engine') return false;
	const { resumeCause } = run;
	if (resumeCause?.kind === 'subExecution' && resumeCause.status === 'cancelled') return false;
	if (!retries(policy, run)) return false;
	return run.attempt < policy.stopAfter.attempts;
}

/**
 * Whether the execution goes on past a failed step that does not run again.
 *
 * - An error that the engine wrote itself always ends the execution.
 * - A failure with no outputs to continue with ends the execution. The
 *   executor attaches them when the node ran, so their absence means the node
 *   never ran, for example because its type is not installed.
 * - A failure that the node returned, and did not throw, goes on past the last
 *   run, as v1 accepts the output of its last try.
 * - Otherwise the policy decides. A step whose sub-execution was cancelled does
 *   not run again, but the execution can go on past it.
 */
export function continuesPastFailure(policy: RetryPolicy | undefined, run: FailedRun): boolean {
	if (run.error?.origin === 'engine') return false;
	if (run.outputs === null) return false;
	if (run.error?.returnedOutputs) return true;
	return policy?.onExhausted === 'continue';
}

/** When the next run of a failed step starts, as ISO-8601. */
export function nextRunAt(policy: RetryPolicy, now = Date.now()): string {
	return new Date(now + (policy.initialDelayMs ?? 0)).toISOString();
}

function retries(policy: RetryPolicy, _run: FailedRun): boolean {
	switch (policy.retryOn) {
		case 'any-error':
			return true;
		default:
			// A stored record from a later engine version. Not running again is
			// the safe choice for an error class that this version cannot match.
			return false;
	}
}
