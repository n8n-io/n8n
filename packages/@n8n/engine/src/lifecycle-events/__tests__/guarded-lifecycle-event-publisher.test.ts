import { describe, expect, it, vi } from 'vitest';

import { GuardedLifecycleEventPublisher } from '../guarded-lifecycle-event-publisher';
import type { LifecycleEvent } from '../lifecycle-event.types';

describe('GuardedLifecycleEventPublisher', () => {
	const event: LifecycleEvent = {
		type: 'execution:completed',
		executionId: 'exec-1',
		workflowId: 'wf-1',
		at: '2026-01-01T00:00:00.000Z',
	};
	const failure = new Error('The host failed');

	const createLogger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

	it('passes the event to the publisher', () => {
		const publisher = { publish: vi.fn(), stop: vi.fn() };
		const logger = createLogger();

		new GuardedLifecycleEventPublisher(publisher, logger).publish(event);

		expect(publisher.publish).toHaveBeenCalledExactlyOnceWith(event);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('logs a publish that throws, and does not throw', () => {
		const publisher = {
			publish: vi.fn(() => {
				throw failure;
			}),
			stop: vi.fn(),
		};
		const logger = createLogger();

		new GuardedLifecycleEventPublisher(publisher, logger).publish(event);

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'The local lifecycle event publisher failed',
			{ executionId: 'exec-1', type: 'execution:completed', error: failure },
		);
	});

	it('logs a publish that returns a promise that rejects', async () => {
		const publisher = { publish: vi.fn().mockRejectedValue(failure), stop: vi.fn() };
		const logger = createLogger();

		new GuardedLifecycleEventPublisher(publisher, logger).publish(event);

		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'The local lifecycle event publisher failed',
				{ executionId: 'exec-1', type: 'execution:completed', error: failure },
			),
		);
	});

	it('stops the publisher', async () => {
		const publisher = { publish: vi.fn(), stop: vi.fn(async () => {}) };

		await new GuardedLifecycleEventPublisher(publisher, createLogger()).stop();

		expect(publisher.stop).toHaveBeenCalledTimes(1);
	});

	it('logs a stop that rejects, and does not reject', async () => {
		const publisher = { publish: vi.fn(), stop: vi.fn().mockRejectedValue(failure) };
		const logger = createLogger();

		await new GuardedLifecycleEventPublisher(publisher, logger).stop();

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'The local lifecycle event publisher failed to stop',
			{ error: failure },
		);
	});
});
