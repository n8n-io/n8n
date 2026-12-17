import type { LifecycleEventPublisher } from './lifecycle-event-publisher';
import type { LifecycleEvent } from './lifecycle-event.types';

/** Passes each event to all its publishers, in their order, and stops them together. */
export class CompositeLifecycleEventPublisher implements LifecycleEventPublisher {
	constructor(private readonly publishers: readonly LifecycleEventPublisher[]) {}

	publish(event: LifecycleEvent): void {
		this.publishers.forEach((publisher) => publisher.publish(event));
	}

	async stop(): Promise<void> {
		await Promise.all(this.publishers.map(async (publisher) => await publisher.stop()));
	}
}
