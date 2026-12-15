import { ensureError } from '@n8n/utils/errors/ensure-error';
import { raceAbort } from '@n8n/utils/race-abort';
import { sleep } from '@n8n/utils/sleep';
import type {
	EmitDeduplication,
	ExecutionStatus,
	INodeExecutionData,
	IRun,
	ITriggerFunctions,
	TriggerEventDuplicate,
} from 'n8n-workflow';
import { ExecutionStatusList, isTerminalExecutionStatus, NodeOperationError } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';

import { buildDeduplicationKey } from './DeduplicationKey';
import type { DeduplicationScope, KafkaMessageCoordinates } from './DeduplicationKey';
import { MAX_TIMER_DELAY_MS, resolveRetryDelay } from '../../utils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** When a message's read position is recorded as done. Mirrors v1.3's option. */
export type ResolveOffsetMode = 'immediately' | 'onCompletion' | 'onSuccess' | 'onStatus';

/** Whether the caller may advance past the chunk it just handed over. */
export interface OffsetVerdict {
	readonly mayAdvance: boolean;
	/** Set when another execution is still running the same message. */
	readonly heldBackInProgress?: boolean;
}

export type DataEmitter = (
	items: INodeExecutionData[],
	coordinates?: KafkaMessageCoordinates,
) => Promise<OffsetVerdict>;

/**
 * The slice of the trigger context the emitter needs, so it can be exercised
 * without a node.
 */
export type DataEmitterContext = Pick<ITriggerFunctions, 'emit' | 'logger' | 'getNode'> & {
	helpers: Pick<ITriggerFunctions['helpers'], 'createDeferredPromise'>;
};

export interface DataEmitterOptions {
	resolveOffsetMode: ResolveOffsetMode;
	/** Required when the mode is `onStatus`. */
	allowedStatuses?: string[];
	/** Seconds an execution may run before the wait is abandoned. */
	executionTimeoutSeconds?: number;
	errorRetryDelay?: number;
	deduplication?: DeduplicationScope;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The wait an absent workflow execution timeout falls back to. Exported because
 * the consumer's processing deadline has to agree with it: if the emitter waits
 * an hour for an execution the broker fenced ten minutes in, the message is
 * redelivered while n8n still thinks the run owns it.
 */
export const DEFAULT_EXECUTION_TIMEOUT_SECONDS = 3600;

// Every hand-off returns one of these two, so they are shared rather than
// rebuilt. Frozen because a caller mutating the one it was handed would change
// the verdict every later hand-off gets. `readonly` on the field catches that
// at compile time; the freeze covers callers outside this package's types.
const ADVANCE: OffsetVerdict = Object.freeze({ mayAdvance: true });
const HOLD_BACK: OffsetVerdict = Object.freeze({ mayAdvance: false });
const HOLD_BACK_IN_PROGRESS: OffsetVerdict = Object.freeze({
	mayAdvance: false,
	heldBackInProgress: true,
});

const TERMINAL_STATUSES = ExecutionStatusList.filter(isTerminalExecutionStatus);

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Builds the function that starts an execution for a chunk of items and decides
 * whether its offsets may advance. `mayAdvance: false` means the caller must not
 * record the chunk as done, so Kafka delivers it again.
 *
 * `immediately` never waits, which is at-most-once. The other three wait for the
 * execution and are at-least-once. This mirrors v1's `configureDataEmitter`,
 * with the mode and its inputs resolved by the caller rather than read from node
 * parameters here.
 * @param ctx - Trigger context used to emit and log
 * @param options - Resolved offset mode and its inputs
 * @param closeSignal - Aborted on teardown, so a wait never outlives the trigger
 */
export function createDataEmitter(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
	closeSignal: AbortSignal,
): DataEmitter {
	return options.resolveOffsetMode === 'immediately'
		? createImmediateEmitter(ctx, options, closeSignal)
		: createAwaitingEmitter(ctx, options, closeSignal);
}

// ---------------------------------------------------------------------------
// The two emitter shapes
// ---------------------------------------------------------------------------

/** Hands the chunk over and advances at once, without waiting for the run. */
function createImmediateEmitter(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
	closeSignal: AbortSignal,
): DataEmitter {
	return async (items, coordinates) => {
		// Never start an execution once the trigger is closing.
		if (closeSignal.aborted) return HOLD_BACK;
		const deduplication = resolveDeduplication(options, coordinates);
		if (deduplication) ctx.emit([items], undefined, undefined, deduplication);
		else ctx.emit([items]);
		return ADVANCE;
	};
}

/** Waits for the execution and advances only if its status is allowed. */
function createAwaitingEmitter(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
	closeSignal: AbortSignal,
): DataEmitter {
	const allowedStatuses = resolveAllowedStatuses(ctx, options);
	const deadlineSeconds = options.executionTimeoutSeconds ?? DEFAULT_EXECUTION_TIMEOUT_SECONDS;
	const errorRetryDelay = resolveRetryDelay(options.errorRetryDelay, ctx.logger);

	const closedError = () =>
		new OperationalError('Trigger closed before the execution finished, offsets not resolved.');

	const pauseBeforeRetry = async () => {
		// The retry backoff must not delay teardown.
		if (!closeSignal.aborted) await sleep(errorRetryDelay, closeSignal).catch(() => undefined);
	};

	return async (items, coordinates) => {
		if (closeSignal.aborted) return HOLD_BACK;

		try {
			const deduplication = resolveDeduplication(options, coordinates);
			const run = await awaitExecution(
				ctx,
				items,
				deadlineSeconds,
				closeSignal,
				closedError,
				deduplication,
			);

			if (isTriggerEventDuplicate(run)) {
				// A succeeded duplicate is already processed; an in-progress one is retried after the pause.
				if (run.outcome === 'succeeded') return ADVANCE;

				await pauseBeforeRetry();
				ctx.logger.debug('Kafka message is already being processed by another execution');
				return HOLD_BACK_IN_PROGRESS;
			}

			if (allowedStatuses && (!run || !allowedStatuses.includes(run.status))) {
				throw new NodeOperationError(
					ctx.getNode(),
					`Execution status is not allowed for resolving offsets, current status: ${run?.status}`,
				);
			}

			return ADVANCE;
		} catch (caught) {
			await pauseBeforeRetry();

			const error = ensureError(caught);
			// Teardown cancelling an in-flight execution is expected, not a failure,
			// so it must not surface as an error in the log.
			if (closeSignal.aborted) ctx.logger.debug(error.message, { error });
			else ctx.logger.error(error.message, { error });

			return HOLD_BACK;
		}
	};
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The statuses that let the offset advance, or undefined when any status does. */
function resolveAllowedStatuses(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
): string[] | undefined {
	if (options.resolveOffsetMode === 'onCompletion') return undefined;
	if (options.resolveOffsetMode === 'onSuccess') return ['success'];

	if (!options.allowedStatuses?.length) {
		throw new NodeOperationError(
			ctx.getNode(),
			'At least one execution status must be selected to resolve offsets on selected statuses.',
		);
	}
	return options.allowedStatuses;
}

function isTriggerEventDuplicate(
	value: IRun | TriggerEventDuplicate | undefined,
): value is TriggerEventDuplicate {
	return value !== undefined && 'kind' in value && value.kind === 'duplicate';
}

/** The deduplication argument for one emit, or undefined when it has no scope or coordinates. */
function resolveDeduplication(
	options: DataEmitterOptions,
	coordinates: KafkaMessageCoordinates | undefined,
): EmitDeduplication | undefined {
	if (!options.deduplication || !coordinates) return undefined;

	return {
		key: buildDeduplicationKey(options.deduplication, coordinates),
		windowSeconds: resolveWindowSeconds(options.executionTimeoutSeconds),
		acceptedStatuses: resolveAcceptedStatuses(options),
	};
}

/** The execution timeout in whole seconds, or the default when it is unset or too long for a timer. */
function resolveWindowSeconds(executionTimeoutSeconds: number | undefined): number {
	const usable =
		executionTimeoutSeconds !== undefined &&
		Number.isFinite(executionTimeoutSeconds) &&
		executionTimeoutSeconds > 0 &&
		executionTimeoutSeconds * 1000 <= MAX_TIMER_DELAY_MS;
	return usable ? Math.ceil(executionTimeoutSeconds) : DEFAULT_EXECUTION_TIMEOUT_SECONDS;
}

/** The final run statuses after which a repeat of the message is skipped, taken from the offset resolve mode. */
function resolveAcceptedStatuses(options: DataEmitterOptions): ExecutionStatus[] {
	if (options.resolveOffsetMode === 'onSuccess') return ['success'];
	if (options.resolveOffsetMode === 'onStatus') {
		const selected = options.allowedStatuses ?? [];
		return selected.filter((status): status is ExecutionStatus =>
			ExecutionStatusList.some((known) => known === status),
		);
	}
	return [...TERMINAL_STATUSES];
}

/**
 * Starts one execution and waits for it, bounded by the workflow's timeout and
 * by close.
 * @param deadlineSeconds - Zero or less means unbounded. n8n treats a workflow
 * timeout of <= 0 that way (workflow-execute-additional-data.ts:255), and handing
 * it to setTimeout would fire on the next tick and fail every hand-off. A
 * deadline too large for a timer is treated the same way, for the same reason.
 */
async function awaitExecution(
	ctx: DataEmitterContext,
	items: INodeExecutionData[],
	deadlineSeconds: number,
	closeSignal: AbortSignal,
	closedError: () => Error,
	deduplication?: EmitDeduplication,
): Promise<IRun | TriggerEventDuplicate | undefined> {
	const response = ctx.helpers.createDeferredPromise<IRun | TriggerEventDuplicate | undefined>();
	if (deduplication) ctx.emit([items], undefined, response, deduplication);
	else ctx.emit([items], undefined, response);

	const finished = raceAbort(response.promise, closeSignal, closedError);
	if (deadlineSeconds <= 0) return await finished;

	// Past the 32-bit timer limit setTimeout fires after 1ms instead of waiting,
	// which would fail every hand-off rather than time out a slow one. A deadline
	// of 24 days or more is unbounded in practice, so treat it as such.
	const deadlineMs = deadlineSeconds * 1000;
	if (deadlineMs > MAX_TIMER_DELAY_MS) return await finished;

	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			finished,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new NodeOperationError(
								ctx.getNode(),
								`Execution took longer than the configured workflow timeout of ${deadlineSeconds} seconds to complete, offsets not resolved.`,
							),
						),
					deadlineMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
