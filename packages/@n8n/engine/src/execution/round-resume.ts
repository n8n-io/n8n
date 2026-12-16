import type { StepMessage, WorkQueuePublisher } from '../queue';
import type { ExecutionRecord } from './execution-store';
import { StepInvariantError } from './step-invariant.error';
import type { StepRecord, StepStore } from './step-store';

export interface RoundResumeDeps {
	stepStore: StepStore;
	stepQueue: WorkQueuePublisher<StepMessage>;
}

/**
 * Wake `declaringStep` when every action of `round` has settled. Does nothing
 * when the step does not wait on `round`.
 */
export async function resumeAfterSettledRound(
	deps: RoundResumeDeps,
	execution: ExecutionRecord,
	declaringStep: StepRecord,
	round: number,
): Promise<void> {
	// If the declaring step no longer waits on this round, it was woken, failed or cancelled.
	if (waitedRound(declaringStep) !== round) return;

	const progress = await deps.stepStore.loadRoundProgress(declaringStep.id, round);
	if (!progress) throw missingRoundError(execution, declaringStep, round);
	if (progress.settledCount < progress.actionCount) return;

	await resumeDeclaringStep(deps, execution, declaringStep, round);
}

/**
 * Wake `declaringStep` from its wait on `round`, and announce it with
 * `step:ready`. The caller checked that every action of the round has settled.
 *
 * Safe to repeat: the wake is a compare-and-set, so only one caller announces
 * the step.
 */
export async function resumeDeclaringStep(
	deps: RoundResumeDeps,
	execution: ExecutionRecord,
	declaringStep: StepRecord,
	round: number,
): Promise<void> {
	if (await deps.stepStore.resumeAfterRound(declaringStep.id, round)) {
		await deps.stepQueue.publish({
			type: 'step:ready',
			executionId: execution.id,
			stepId: declaringStep.id,
		});
	}
}

/** The round that `step` waits on, or `null` when it waits on no round. */
export function waitedRound(step: StepRecord): number | null {
	const wait = step.status === 'waiting' ? step.waitDeclaration : null;
	return (wait && 'round' in wait ? wait.round : undefined) ?? null;
}

export function missingRoundError(
	execution: ExecutionRecord,
	step: StepRecord,
	round: number,
): StepInvariantError {
	return new StepInvariantError(execution, step, `waits on round ${round}, which does not exist`);
}
