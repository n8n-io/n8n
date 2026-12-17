import { describe, expect, it, vi } from 'vitest';

import { CompositeLifecycleEventPublisher } from '../composite-lifecycle-event-publisher';
import type { LifecycleEventPublisher } from '../lifecycle-event-publisher';
import type { LifecycleEvent } from '../lifecycle-event.types';

describe('CompositeLifecycleEventPublisher', () => {
	const event: LifecycleEvent = {
		type: 'execution:completed',
		executionId: 'exec-1',
		workflowId: 'wf-1',
		at: '2026-01-01T00:00:00.000Z',
	};

	const recordingPublisher = (calls: string[], name: string): LifecycleEventPublisher => ({
		publish: vi.fn(() => {
			calls.push(name);
		}),
		stop: vi.fn(async () => {}),
	});

	it('passes each event to all publishers, in their order', () => {
		const calls: string[] = [];
		const first = recordingPublisher(calls, 'first');
		const second = recordingPublisher(calls, 'second');

		new CompositeLifecycleEventPublisher([first, second]).publish(event);

		expect(first.publish).toHaveBeenCalledExactlyOnceWith(event);
		expect(second.publish).toHaveBeenCalledExactlyOnceWith(event);
		expect(calls).toEqual(['first', 'second']);
	});

	it('stops all publishers', async () => {
		const first = recordingPublisher([], 'first');
		const second = recordingPublisher([], 'second');

		await new CompositeLifecycleEventPublisher([first, second]).stop();

		expect(first.stop).toHaveBeenCalledTimes(1);
		expect(second.stop).toHaveBeenCalledTimes(1);
	});
});
