import { ensureError } from '@n8n/utils/errors/ensure-error';
import { raceAbort } from '@n8n/utils/race-abort';
import { sleep } from '@n8n/utils/sleep';
import type { INodeExecutionData, IRun, ITriggerFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';

import { MAX_TIMER_DELAY_MS, resolveRetryDelay } from '../../utils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** When a message's read position is recorded as done. Mirrors v1.3's option. */
export type ResolveOffsetMode = 'immediately' | 'onCompletion' | 'onSuccess' | 'onStatus';

/** Whether the caller may advance past the chunk it just handed over. */
export interface OffsetVerdict {
	readonly mayAdvance: boolean;
}

export type DataEmitter = (items: INodeExecutionData[]) => Promise<OffsetVerdict>;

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
	/** Seconds the emitter waits for the start or the end of an execution. */
	executionTimeoutSeconds?: number;
	errorRetryDelay?: number;
	/** In `immediately` mode, advance only after the execution starts. */
	waitForStart?: boolean;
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

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Builds the function that starts an execution for a chunk of items and decides
 * whether its offsets may advance. `mayAdvance: false` means the caller must not
 * record the chunk as done, so Kafka delivers it again.
 *
 * `immediately` resolves at the hand-off, or at the start with `waitForStart`, and
 * does not wait for the execution to finish. The other three wait for the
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
	return options.resolveOffsetMode !== 'immediately'
		? createAwaitingEmitter(ctx, options, closeSignal)
		: options.waitForStart
			? createStartAwaitingEmitter(ctx, options, closeSignal)
			: createImmediateEmitter(ctx, closeSignal);
}

// ---------------------------------------------------------------------------
// The emitter shapes
// ---------------------------------------------------------------------------

/** Hands the chunk over and advances at once, without waiting for the run. */
function createImmediateEmitter(ctx: DataEmitterContext, closeSignal: AbortSignal): DataEmitter {
	return async (items) => {
		// Never start an execution once the trigger is closing.
		if (closeSignal.aborted) return HOLD_BACK;
		ctx.emit([items]);
		return ADVANCE;
	};
}

/** Waits for the execution to start, and advances only if it does. */
function createStartAwaitingEmitter(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
	closeSignal: AbortSignal,
): DataEmitter {
	const deadlineSeconds = options.executionTimeoutSeconds ?? DEFAULT_EXECUTION_TIMEOUT_SECONDS;

	const closedError = () =>
		new OperationalError('Trigger closed before the execution started, offsets not resolved.');

	return createHoldingEmitter(ctx, options.errorRetryDelay, closeSignal, async (items) => {
		const start = ctx.helpers.createDeferredPromise();
		ctx.emit([items], undefined, undefined, undefined, start);

		const started = raceAbort(start.promise, closeSignal, closedError);
		await withinDeadline(
			ctx,
			started,
			deadlineSeconds,
			`Execution did not start within ${deadlineSeconds} seconds, offsets not resolved.`,
		);
	});
}

/** Waits for the execution and advances only if its status is allowed. */
function createAwaitingEmitter(
	ctx: DataEmitterContext,
	options: DataEmitterOptions,
	closeSignal: AbortSignal,
): DataEmitter {
	const allowedStatuses = resolveAllowedStatuses(ctx, options);
	const deadlineSeconds = options.executionTimeoutSeconds ?? DEFAULT_EXECUTION_TIMEOUT_SECONDS;

	const closedError = () =>
		new OperationalError('Trigger closed before the execution finished, offsets not resolved.');

	return createHoldingEmitter(ctx, options.errorRetryDelay, closeSignal, async (items) => {
		const run = await awaitExecution(ctx, items, deadlineSeconds, closeSignal, closedError);

		if (allowedStatuses && !allowedStatuses.includes(run.status)) {
			throw new NodeOperationError(
				ctx.getNode(),
				`Execution status is not allowed for resolving offsets, current status: ${run.status}`,
			);
		}
	});
}

/** Advances when `handOff` resolves. A rejection pauses, logs and holds the offset back. */
function createHoldingEmitter(
	ctx: DataEmitterContext,
	configuredRetryDelay: number | undefined,
	closeSignal: AbortSignal,
	handOff: (items: INodeExecutionData[]) => Promise<void>,
): DataEmitter {
	const errorRetryDelay = resolveRetryDelay(configuredRetryDelay, ctx.logger);

	return async (items) => {
		if (closeSignal.aborted) return HOLD_BACK;

		try {
			await handOff(items);
			return ADVANCE;
		} catch (caught) {
			// The retry backoff must not delay teardown.
			if (!closeSignal.aborted) await sleep(errorRetryDelay, closeSignal).catch(() => undefined);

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

/** Starts one execution and waits for it, bounded by the workflow's timeout and by close. */
async function awaitExecution(
	ctx: DataEmitterContext,
	items: INodeExecutionData[],
	deadlineSeconds: number,
	closeSignal: AbortSignal,
	closedError: () => Error,
): Promise<IRun> {
	const response = ctx.helpers.createDeferredPromise<IRun>();
	ctx.emit([items], undefined, response);

	const finished = raceAbort(response.promise, closeSignal, closedError);
	return await withinDeadline(
		ctx,
		finished,
		deadlineSeconds,
		`Execution took longer than the configured workflow timeout of ${deadlineSeconds} seconds to complete, offsets not resolved.`,
	);
}

/**
 * Rejects with `overrunMessage` if `pending` does not settle in time.
 * @param deadlineSeconds - Zero or less means unbounded. n8n treats a workflow
 * timeout of <= 0 that way (workflow-execute-additional-data.ts:255), and handing
 * it to setTimeout would fire on the next tick and fail every hand-off. A
 * deadline too large for a timer is treated the same way, for the same reason.
 */
async function withinDeadline<T>(
	ctx: DataEmitterContext,
	pending: Promise<T>,
	deadlineSeconds: number,
	overrunMessage: string,
): Promise<T> {
	if (deadlineSeconds <= 0) return await pending;

	// Past the 32-bit timer limit setTimeout fires after 1ms instead of waiting,
	// which would fail every hand-off rather than time out a slow one. A deadline
	// of 24 days or more is unbounded in practice, so treat it as such.
	const deadlineMs = deadlineSeconds * 1000;
	if (deadlineMs > MAX_TIMER_DELAY_MS) return await pending;

	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			pending,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new NodeOperationError(ctx.getNode(), overrunMessage)),
					deadlineMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
