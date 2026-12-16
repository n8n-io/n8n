import { Service } from '@n8n/di';
import { EventEmitter } from 'node:events';

export type EventWaitOutcome = 'event' | 'timeout' | 'aborted';

/**
 * Wakes the open streams of a server when an occurrence is written in this process. A stream
 * also reads the log on a timer, so an occurrence that another process wrote arrives too.
 */
@Service()
export class McpServerEventHub {
	private readonly emitter = new EventEmitter().setMaxListeners(0);

	notify(serverId: string) {
		this.emitter.emit(serverId);
	}

	/** Settles when the server gets an occurrence, the time is over, or the signal aborts. */
	async waitForNext(
		serverId: string,
		signal: AbortSignal,
		timeoutMs: number,
	): Promise<EventWaitOutcome> {
		if (signal.aborted) return 'aborted';
		return await new Promise<EventWaitOutcome>((resolve) => {
			const settle = (outcome: EventWaitOutcome) => {
				clearTimeout(timer);
				this.emitter.off(serverId, onEvent);
				signal.removeEventListener('abort', onAbort);
				resolve(outcome);
			};
			const onEvent = () => settle('event');
			const onAbort = () => settle('aborted');
			const timer = setTimeout(() => settle('timeout'), timeoutMs);
			this.emitter.once(serverId, onEvent);
			signal.addEventListener('abort', onAbort, { once: true });
		});
	}
}
