import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { ExecutionStoppedEvent } from '@n8n/engine';

export type ExecutionStoppedListener = (event: ExecutionStoppedEvent) => void | Promise<void>;

/**
 * Holds the listeners for the engine v2 executions that end or start to wait.
 * A listener gets only the events that the engine of this process recorded.
 */
@Service()
export class EngineV2ExecutionStoppedListeners {
	private readonly listeners = new Set<ExecutionStoppedListener>();

	constructor(private readonly logger: Logger) {
		this.logger = this.logger.scoped('engine-v2');
	}

	add(listener: ExecutionStoppedListener): void {
		this.listeners.add(listener);
	}

	/**
	 * Passes the event to each listener and resolves when all of them settled.
	 * A listener that throws or rejects is only logged.
	 */
	async notify(event: ExecutionStoppedEvent): Promise<void> {
		await Promise.all(
			[...this.listeners].map(async (listener) => await this.callListener(listener, event)),
		);
	}

	/** Never rejects. */
	private async callListener(
		listener: ExecutionStoppedListener,
		event: ExecutionStoppedEvent,
	): Promise<void> {
		try {
			await listener(event);
		} catch (error) {
			this.logger.error('An engine v2 execution stopped listener failed', {
				executionId: event.executionId,
				type: event.type,
				error,
			});
		}
	}
}
