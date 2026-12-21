import type { GraphNode } from '../graph';
import type { StepRecord } from './step-store';

/**
 * Decides if a failed step runs again, and when. Returns the time of the next
 * run, ISO-8601, or `undefined` when the step does not run again.
 *
 * The orchestrator asks it only for a failure that may run again: the engine
 * never runs a step again after its own error (`origin: 'engine'`), after a
 * cancelled sub-execution, or when the step declared actions.
 */
export type RetryDecision = (node: GraphNode, step: StepRecord) => string | undefined;

/** No step runs again. */
export const neverRetry: RetryDecision = () => undefined;
