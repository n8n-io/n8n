import { OperationalError } from '@n8n/errors';

/**
 * One piece of work that parallel callers share, for example a model call. Each caller waits with a
 * signal of its own. The work stops only when the last caller gave up, so one caller that stops or
 * times out does not fail the others, and nothing runs that nobody waits for.
 */
export class SharedWork<T> {
	/** The result, for a reader that does not keep the work alive. */
	readonly result: Promise<T>;

	private readonly controller = new AbortController();

	private waiting = 0;

	private settled = false;

	/**
	 * `start` gets the signal of the work. `forget` takes the work out of the cache of its owner when
	 * it stopped or failed, so that a later caller starts new work.
	 */
	constructor(
		start: (signal: AbortSignal) => Promise<T>,
		private readonly forget: (work: SharedWork<T>) => void,
	) {
		this.result = start(this.controller.signal);
		void this.result.then(
			() => {
				this.settled = true;
			},
			() => {
				this.settled = true;
				this.forget(this);
			},
		);
	}

	/** Rejects when `signal` aborts. A caller without a signal keeps the work alive to its end. */
	async wait(signal?: AbortSignal): Promise<T> {
		this.waiting++;
		if (!signal) return await this.result;
		return await new Promise<T>((resolve, reject) => {
			const leave = () => {
				signal.removeEventListener('abort', onAbort);
				this.waiting--;
				if (this.waiting > 0 || this.settled) return;
				this.forget(this);
				this.controller.abort();
			};
			const onAbort = () => {
				leave();
				reject(new OperationalError('The wait for shared work was stopped.'));
			};
			if (signal.aborted) return onAbort();
			signal.addEventListener('abort', onAbort, { once: true });
			this.result.then(resolve, reject).finally(() => {
				if (!signal.aborted) leave();
			});
		});
	}
}
