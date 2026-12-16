import { describe, expect, it, vi } from 'vitest';

import {
	noopLifecycleEventPublisher,
	type LifecycleEventPublisher,
} from '../lifecycle-event-publisher';
import { LifecycleEventPublisherFactory } from '../lifecycle-event-publisher-factory';
import type { LifecycleEvent } from '../lifecycle-event.types';

describe('LifecycleEventPublisherFactory', () => {
	const publisher: LifecycleEventPublisher = { publish: vi.fn(), stop: vi.fn() };
	const factory = new LifecycleEventPublisherFactory(publisher);

	it('returns the host publisher for an execution that subscribes to all events', () => {
		expect(factory.create({ lifecycleEventSubscription: { kind: 'all' } })).toBe(publisher);
	});

	it.each([
		['is missing', {}],
		['is null', { lifecycleEventSubscription: null }],
		['is none', { lifecycleEventSubscription: { kind: 'none' as const } }],
	])('returns the no-op publisher when the subscription %s', (_name, execution) => {
		expect(factory.create(execution)).toBe(noopLifecycleEventPublisher);
	});

	describe('with a local publisher', () => {
		const event: LifecycleEvent = {
			type: 'execution:completed',
			executionId: 'exec-1',
			workflowId: 'wf-1',
			at: '2026-01-01T00:00:00.000Z',
		};

		const createPublishers = () => {
			const hostPublisher = { publish: vi.fn(), stop: vi.fn() };
			const localPublisher = { publish: vi.fn(), stop: vi.fn() };
			const withLocalPublisher = new LifecycleEventPublisherFactory(hostPublisher, localPublisher);
			return { hostPublisher, localPublisher, withLocalPublisher };
		};

		it('publishes to the host publisher and to the local publisher for an execution that subscribes to all events', () => {
			const { hostPublisher, localPublisher, withLocalPublisher } = createPublishers();

			withLocalPublisher.create({ lifecycleEventSubscription: { kind: 'all' } }).publish(event);

			expect(hostPublisher.publish).toHaveBeenCalledExactlyOnceWith(event);
			expect(localPublisher.publish).toHaveBeenCalledExactlyOnceWith(event);
		});

		it.each([
			['is missing', {}],
			['is null', { lifecycleEventSubscription: null }],
			['is none', { lifecycleEventSubscription: { kind: 'none' as const } }],
		])('publishes only to the local publisher when the subscription %s', (_name, execution) => {
			const { hostPublisher, localPublisher, withLocalPublisher } = createPublishers();

			withLocalPublisher.create(execution).publish(event);

			expect(localPublisher.publish).toHaveBeenCalledExactlyOnceWith(event);
			expect(hostPublisher.publish).not.toHaveBeenCalled();
		});
	});
});
