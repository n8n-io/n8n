/**
 * Engine work queues.
 *
 * Two logical queues are used so a flood of step events can't starve
 * orchestration (or vice versa): an **orchestration queue** (execution/step
 * lifecycle planning) and a **step queue** (steps ready to execute). Each queue
 * has a publisher side and a consumer side, generic over its message type.
 */

import type { EngineLogger } from '../logging';

export interface ExecutionEnqueuedEvent {
	type: 'execution:enqueued';
	executionId: string;
}

/**
 * A step has reached a terminal state — completed, failed, or skipped.
 * Carries ids only, like `step:ready` — the consumer reads the step row
 * for the outcome.
 */
export interface StepSettledEvent {
	type: 'step:settled';
	executionId: string;
	stepId: string;
}

/**
 * A step has written a round and waits on it. Published after the write has
 * committed. Carries ids only: the consumer reads the round from the
 * `workflow_step_round` table.
 */
export interface RoundRecordedEvent {
	type: 'round:recorded';
	executionId: string;
	stepId: string;
}

/** Messages consumed by the orchestration worker. */
export type OrchestrationMessage = ExecutionEnqueuedEvent | StepSettledEvent | RoundRecordedEvent;

export interface StepReadyEvent {
	type: 'step:ready';
	executionId: string;
	stepId: string;
}

/** Messages consumed by the step worker. */
export type StepMessage = StepReadyEvent;

export interface WorkQueuePublisher<TMessage> {
	publish(message: TMessage): Promise<void>;
	/** The number of messages that wait for a handler. */
	size(): Promise<number>;
}

export interface WorkQueueConsumer<TMessage> {
	/**
	 * Register the single consumer; dispatch begins for queued and future
	 * messages. The adapter runs up to its concurrency limit of handlers at once
	 * and does not promise a delivery order. When a handler finishes, the adapter
	 * starts the next queued message. A handler that throws frees its slot. Its
	 * error affects only its own message.
	 */
	start(handler: (message: TMessage) => Promise<void>): void;
	/**
	 * Stop consuming. Starts no new message, waits for every in-flight handler
	 * and leaves queued messages unconsumed. Never blocks on work no longer
	 * being dispatched.
	 */
	stop(): Promise<void>;
}

/** What the engine asks of the consumer of one queue. */
export interface WorkQueueConsumerOptions<TMessage> {
	/** The maximum number of handlers that the consumer runs at once. */
	concurrency: number;
	/** Checks each message before the handler gets it. A throw drops the message. */
	parse: (value: unknown) => TMessage;
	logger: EngineLogger;
}

/**
 * Builds both sides of the work queues. The host chooses the adapter, and the
 * runtime decides which queues exist. A publisher and a consumer with the same
 * name use the same queue. The adapter derives its storage from the name, for
 * example the name of a Redis list.
 */
export interface WorkQueueFactory {
	createPublisher<TMessage>(name: string): WorkQueuePublisher<TMessage>;
	/** The runtime calls it only for the queues that the roles of its process consume. */
	createConsumer<TMessage>(
		name: string,
		options: WorkQueueConsumerOptions<TMessage>,
	): WorkQueueConsumer<TMessage>;
}
