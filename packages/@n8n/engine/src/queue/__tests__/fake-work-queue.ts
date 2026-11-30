import { vi, type Mocked } from 'vitest';

import type { WorkQueueConsumer, WorkQueuePublisher } from '../work-queue.types';

export function fakeWorkQueuePublisher<TMessage>(): Mocked<WorkQueuePublisher<TMessage>> {
	return { publish: vi.fn(async () => {}) };
}

/** A `WorkQueueConsumer` that dispatches nothing. */
export function fakeWorkQueueConsumer<TMessage>(): Mocked<WorkQueueConsumer<TMessage>> {
	return {
		start: vi.fn(),
		stop: vi.fn(async () => {}),
		size: vi.fn(async () => 0),
	};
}
