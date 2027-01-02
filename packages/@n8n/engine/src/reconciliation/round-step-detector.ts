import type { StepStore } from '../execution';
import type { Detector, Finding } from './reconciliation.types';

/**
 * Finds the steps that still wait on a round with no spawned steps after the
 * `stale_after` time of the round. The `round:recorded` message of such a step
 * was lost, or the orchestration worker has not handled it yet.
 */
export class RoundStepDetector implements Detector {
	readonly name = 'round-step';

	constructor(
		private readonly stepStore: StepStore,
		readonly intervalMs: number,
		private readonly batchSize: number,
	) {}

	async detect(at: Date): Promise<Finding[]> {
		const steps = await this.stepStore.findStaleRoundSteps(at, this.batchSize);
		return steps.map(({ id, executionId, staleAfter }) => ({
			kind: 'round-not-started',
			stepId: id,
			executionId,
			staleAfter,
		}));
	}
}
