import { isMissingExecution, type ExecutionRecord, type ExecutionStore } from './execution-store';
import { StepNotFoundError, type StepRecord, type StepStore } from './step-store';

/**
 * Loads the step and the execution that an orchestration message names.
 * Returns `undefined` when a deletion of the execution removed both, so the
 * message has nothing left to act on.
 */
export async function loadStepAndExecution(
	executionStore: ExecutionStore,
	stepStore: StepStore,
	{ executionId, stepId }: { executionId: string; stepId: string },
): Promise<{ step: StepRecord; execution: ExecutionRecord } | undefined> {
	const [stepLoad, executionLoad] = await Promise.allSettled([
		stepStore.loadStep(stepId),
		executionStore.loadExecution(executionId),
	]);
	// Test the execution first: its deletion also deletes the step row.
	if (executionLoad.status === 'rejected') {
		if (isMissingExecution(executionLoad.reason, executionId)) {
			if (stepLoad.status === 'rejected') {
				if (stepLoad.reason instanceof StepNotFoundError) return undefined;
				throw stepLoad.reason;
			}
			// A step of another execution means a wrong message, which must still fail.
			if (stepLoad.value.executionId === executionId) return undefined;
		}
		throw executionLoad.reason;
	}
	if (stepLoad.status === 'rejected') {
		// A deletion that commits between the two reads removes the step row after the
		// execution was read.
		if (
			stepLoad.reason instanceof StepNotFoundError &&
			(await executionIsGone(executionStore, executionId))
		) {
			return undefined;
		}
		throw stepLoad.reason;
	}
	return { step: stepLoad.value, execution: executionLoad.value };
}

async function executionIsGone(
	executionStore: ExecutionStore,
	executionId: string,
): Promise<boolean> {
	return await executionStore.loadExecution(executionId).then(
		() => false,
		(error: unknown) => isMissingExecution(error, executionId),
	);
}
