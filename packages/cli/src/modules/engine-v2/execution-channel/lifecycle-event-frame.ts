import type { Logger } from '@n8n/backend-common';
import {
	lifecycleEventSchema,
	MAX_FRAME_BYTES,
	type ExecutionChannelCodec,
	type FrameResult,
	type LifecycleEvent,
} from '@n8n/engine';
import { createResultError, createResultOk, toResult, type Result } from '@n8n/utils/result';
import { UnexpectedError } from '@n8n/errors';

/**
 * The codec of the `lifecycle` topic. Each frame holds one event.
 *
 * Lifecycle events are delivered at most once, so an event that the codec
 * cannot encode has no replacement frame. The sender then publishes nothing.
 */
export function createLifecycleEventCodec(
	logger: Logger,
	maxFrameBytes: number = MAX_FRAME_BYTES,
): ExecutionChannelCodec<LifecycleEvent> {
	return {
		topic: 'lifecycle',
		executionIdOf: (event) => event.executionId,
		serialize: (event) => serializeLifecycleEvent(event, logger, maxFrameBytes),
		deserialize: (frame) => deserializeLifecycleEvent(frame, logger),
	};
}

function serializeLifecycleEvent(
	event: LifecycleEvent,
	logger: Logger,
	maxFrameBytes: number,
): FrameResult {
	const serialized = toResult(() => JSON.stringify(event));
	if (!serialized.ok) {
		return failure(logger, 'Dropped a lifecycle event that could not be serialized', event, {
			error: serialized.error,
		});
	}

	const bytes = Buffer.byteLength(serialized.result);
	if (bytes <= maxFrameBytes) return { ok: true, frame: serialized.result };

	// An event over the limit sheds what the host can read from the data plane
	// instead: a spawned step's action, a completed step's outputs, or a failed
	// step's details, then its stack. An event that is still over the limit
	// without them is dropped.
	for (const slimmer of slimmerForms(event)) {
		const frame = JSON.stringify(slimmer);
		if (Buffer.byteLength(frame) > maxFrameBytes) continue;
		logger.debug(
			'Sent a lifecycle event without its largest part: it exceeds the frame size limit',
			{
				executionId: event.executionId,
				stepId: slimmer.stepId,
				type: event.type,
				bytes,
			},
		);
		return { ok: true, frame };
	}

	return failure(logger, 'Dropped a lifecycle event that exceeds the frame size limit', event, {
		bytes,
	});
}

/** A step's event without its largest part, then without the next one. Other events have none. */
function* slimmerForms(
	event: LifecycleEvent,
): Generator<Extract<LifecycleEvent, { stepId: string }>> {
	if (event.type === 'step:started') {
		if (event.actionContext === undefined) return;
		const { actionContext: _actionContext, ...withoutAction } = event;
		yield withoutAction;
		return;
	}
	if (event.type === 'step:completed') {
		if (event.outputs === undefined) return;
		const { outputs: _outputs, ...withoutOutputs } = event;
		yield withoutOutputs;
		return;
	}
	if (event.type !== 'step:failed') return;
	const { details: _details, ...withoutDetails } = event.error;
	yield { ...event, error: withoutDetails };
	const { stack: _stack, ...messageOnly } = withoutDetails;
	yield { ...event, error: messageOnly };
}

function deserializeLifecycleEvent(frame: string, logger: Logger): Result<LifecycleEvent, Error> {
	const deserialized = toResult<unknown>(() => JSON.parse(frame));
	if (!deserialized.ok) {
		logger.error('Discarding an unreadable lifecycle event', { error: deserialized.error });
		return deserialized;
	}

	const parsed = lifecycleEventSchema.safeParse(deserialized.result);
	if (!parsed.success) {
		logger.error('Discarding a malformed lifecycle event', { details: parsed.error.flatten() });
		return createResultError(parsed.error);
	}

	return createResultOk(parsed.data);
}

function failure(
	logger: Logger,
	message: string,
	event: LifecycleEvent,
	extra: Record<string, unknown>,
): FrameResult {
	const context = { executionId: event.executionId, type: event.type, ...extra };
	logger.warn(message, context);
	return { ok: false, error: new UnexpectedError(message, { extra: context }) };
}
