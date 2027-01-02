import type { StepStore } from '../execution';
import type { OrchestrationMessage, WorkQueuePublisher } from '../queue';
import type { Finding, Repair } from './reconciliation.types';

type Kind = 'round-not-started';

/**
 * Publishes `round:recorded` to the orchestration queue again for a step whose
 * round has not started.
 *
 * `RoundRecordedHandler` is safe to repeat: it creates only the spawned steps
 * that are missing, and it wakes the step of a round without actions with a
 * compare-and-set.
 */
export class RoundStepRepair implements Repair<Kind> {
	readonly kind = 'round-not-started';

	constructor(
		private readonly stepStore: StepStore,
		private readonly orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
	) {}

	async apply({
		stepId,
		executionId,
		staleAfter,
	}: Extract<Finding, { kind: Kind }>): Promise<boolean> {
		// The renewal moves `stale_after` forward, so the detector does not return
		// this step again before the new message had time to be handled.
		const renewed = await this.stepStore.renewRoundStep(stepId, staleAfter);
		if (!renewed) return false;

		await this.orchestrationQueue.publish({ type: 'round:recorded', executionId, stepId });
		return true;
	}
}
