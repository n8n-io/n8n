import type { EngineLogger } from '../logging';
import type { LifecycleEventPublisher } from './lifecycle-event-publisher';
import type { LifecycleEvent } from './lifecycle-event.types';

/**
 * Makes a publisher that the host wrote keep the contract of a publisher: a
 * `publish` that throws or returns a promise that rejects, and a `stop` that
 * rejects, are only logged.
 */
export class GuardedLifecycleEventPublisher implements LifecycleEventPublisher {
	constructor(
		private readonly publisher: LifecycleEventPublisher,
		private readonly logger: EngineLogger,
	) {}

	publish(event: LifecycleEvent): void {
		try {
			this.logRejection(this.publisher.publish(event), event);
		} catch (error) {
			this.warnAboutFailedPublish(event, error);
		}
	}

	/** Logs the rejection of the result of a `publish` that the host wrote as an async function. */
	private logRejection(published: unknown, event: LifecycleEvent): void {
		if (published instanceof Promise) {
			published.catch((error: unknown) => this.warnAboutFailedPublish(event, error));
		}
	}

	private warnAboutFailedPublish(event: LifecycleEvent, error: unknown): void {
		this.logger.warn('The local lifecycle event publisher failed', {
			executionId: event.executionId,
			type: event.type,
			error,
		});
	}

	async stop(): Promise<void> {
		try {
			await this.publisher.stop();
		} catch (error) {
			this.logger.warn('The local lifecycle event publisher failed to stop', { error });
		}
	}
}
