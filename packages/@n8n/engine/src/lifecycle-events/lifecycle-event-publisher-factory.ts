import { CompositeLifecycleEventPublisher } from './composite-lifecycle-event-publisher';
import {
	noopLifecycleEventPublisher,
	type LifecycleEventPublisher,
} from './lifecycle-event-publisher';
import type { LifecycleEventSubscription } from './lifecycle-event-subscription.schema';

/**
 * Hands each execution the publisher its subscription calls for: the host's
 * publisher when the caller subscribed, and a no-op publisher otherwise. A
 * missing or `null` subscription means `none`.
 *
 * The local publisher does not follow the subscription: with one, every
 * execution also publishes to it.
 */
export class LifecycleEventPublisherFactory {
	private readonly subscribedPublisher: LifecycleEventPublisher;

	private readonly unsubscribedPublisher: LifecycleEventPublisher;

	constructor(publisher: LifecycleEventPublisher, localPublisher?: LifecycleEventPublisher) {
		this.subscribedPublisher = localPublisher
			? new CompositeLifecycleEventPublisher([publisher, localPublisher])
			: publisher;
		this.unsubscribedPublisher = localPublisher ?? noopLifecycleEventPublisher;
	}

	create(execution: {
		lifecycleEventSubscription?: LifecycleEventSubscription | null;
	}): LifecycleEventPublisher {
		const kind = execution.lifecycleEventSubscription?.kind ?? 'none';
		return kind === 'none' ? this.unsubscribedPublisher : this.subscribedPublisher;
	}
}
