import type { JsonValue } from '../common';
import type { StepSlots } from './execution.types';

/**
 * How a step executor hands structured failure detail across the seam.
 *
 * The engine records a thrown error's name, message and stack, and persists
 * the details without inspecting them: what they mean belongs to the step
 * type. The details ride on the error itself, so the executor's callers still
 * see the error class the node threw.
 */
const STEP_ERROR_DETAILS = Symbol('stepErrorDetails');

interface WithStepErrorDetails {
	[STEP_ERROR_DETAILS]?: JsonValue;
}

export function attachStepErrorDetails<E extends Error>(error: E, details: JsonValue): E {
	const carrier: E & WithStepErrorDetails = error;
	carrier[STEP_ERROR_DETAILS] = details;
	return error;
}

export function stepErrorDetails(error: Error): JsonValue | undefined {
	const carrier: Error & WithStepErrorDetails = error;
	return carrier[STEP_ERROR_DETAILS];
}

interface ContinueOutputs {
	outputs: StepSlots;
	/** The node returned these outputs, and did not throw. */
	returned: boolean;
}

/** Kept apart from the error, so a frozen error can still carry its outputs. */
const continueOutputsByError = new WeakMap<Error, ContinueOutputs>();

/**
 * Attaches the outputs that the step emits if the engine continues past this
 * error. The executor knows them, for example the input items that a v1 node
 * passes through. The node's retry policy decides if the engine uses them.
 *
 * `returned` says that the node returned the outputs and did not throw: the
 * executor treats an output as a failure so that the engine can run the node
 * again. If the engine continues past it, the step completes as a success.
 */
export function attachContinueOutputs<E extends Error>(
	error: E,
	outputs: StepSlots,
	{ returned = false }: { returned?: boolean } = {},
): E {
	continueOutputsByError.set(error, { outputs, returned });
	return error;
}

export function continueOutputsOf(error: unknown): ContinueOutputs | undefined {
	if (!(error instanceof Error)) return undefined;
	return continueOutputsByError.get(error);
}
