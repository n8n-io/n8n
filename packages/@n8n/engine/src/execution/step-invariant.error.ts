import { UnexpectedError } from '../common';
import { labelNode } from '../graph';
import type { ExecutionRecord } from './execution-store';
import type { StepRecord } from './step-store';

/**
 * Thrown when a step breaks an invariant of the engine, such as stored rounds
 * that disagree with the step. The message names the step and its node, for
 * example `step s1 of node "A" continues after round 1, but has 3 rounds`.
 */
export class StepInvariantError extends UnexpectedError {
	constructor(execution: ExecutionRecord, step: StepRecord, problem: string) {
		const kind = step.kind === 'spawned' ? 'spawned step' : 'step';
		super(`${kind} ${step.id} of node ${labelNode(execution.graph, step.nodeId)} ${problem}`, {
			extra: { executionId: execution.id, stepId: step.id, nodeId: step.nodeId },
		});
	}
}
