import type { EngineLogger } from '../logging';
import type { LifecycleEventPublisher } from './lifecycle-event-publisher';
import type { LifecycleEvent } from './lifecycle-event.types';

const EXECUTION_STOPPED_EVENT_TYPES = [
	'execution:waiting',
	'execution:completed',
	'execution:failed',
	'execution:cancelled',
] as const;

/** An event that tells that an execution ended or started to wait. */
export type ExecutionStoppedEvent = Extract<
	LifecycleEvent,
	{ type: (typeof EXECUTION_STOPPED_EVENT_TYPES)[number] }
>;

/**
 * Tells the host that an execution stopped, in the process that recorded the
 * stop. The engine calls it before it passes the event on and does not wait
 * for a promise that it returns, so it must return at once. A callback that
 * throws or rejects is only logged.
 */
export type ExecutionStoppedCallback = (event: ExecutionStoppedEvent) => void | Promise<void>;

function isExecutionStoppedEvent(event: LifecycleEvent): event is ExecutionStoppedEvent {
	return EXECUTION_STOPPED_EVENT_TYPES.some((type) => type === event.type);
}

/**
 * Calls the host callback for each event that tells that an execution stopped,
 * then passes every event to the next publisher.
 */
class ExecutionStoppedPublisher implements LifecycleEventPublisher {
	constructor(
		private readonly next: LifecycleEventPublisher,
		private readonly executionStoppedCallback: ExecutionStoppedCallback,
		private readonly logger: EngineLogger,
	) {}

	publish(event: LifecycleEvent): void {
		if (isExecutionStoppedEvent(event)) {
			void this.tellHost(event);
		}
		this.next.publish(event);
	}

	async stop(): Promise<void> {
		await this.next.stop();
	}

	/** Never throws and never rejects. */
	private async tellHost(event: ExecutionStoppedEvent): Promise<void> {
		try {
			await this.executionStoppedCallback(event);
		} catch (error) {
			this.logger.warn('The execution stopped callback failed', {
				executionId: event.executionId,
				type: event.type,
				error,
			});
		}
	}
}

/**
 * Returns a publisher that also tells the host about each execution that
 * stopped. Without a callback, returns the publisher itself.
 */
export function withExecutionStoppedCallback(
	publisher: LifecycleEventPublisher,
	executionStoppedCallback: ExecutionStoppedCallback | undefined,
	logger: EngineLogger,
): LifecycleEventPublisher {
	return executionStoppedCallback
		? new ExecutionStoppedPublisher(publisher, executionStoppedCallback, logger)
		: publisher;
}
