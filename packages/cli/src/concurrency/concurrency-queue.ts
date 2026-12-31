import { TypedEmitter } from '@n8n/backend-common';
import { Service } from '@n8n/di';

type ConcurrencyEvents = {
	'execution-throttled': { executionId: string };
	'execution-released': string;
	'concurrency-check': { capacity: number };
};

@Service()
export class ConcurrencyQueue extends TypedEmitter<ConcurrencyEvents> {
	private readonly queue: Array<{
		executionId: string;
		resolve: () => void;
		/** How many callers block the execution. It can start only at zero. */
		blocks: number;
	}> = [];

	constructor(private capacity: number) {
		super();
	}

	async enqueue(executionId: string) {
		this.capacity--;

		this.debouncedEmit('concurrency-check', { capacity: this.capacity });

		if (this.capacity < 0) {
			this.emit('execution-throttled', { executionId });

			// eslint-disable-next-line @typescript-eslint/return-await
			return new Promise<void>((resolve) => this.queue.push({ executionId, resolve, blocks: 0 }));
		}
	}

	get currentCapacity() {
		return this.capacity;
	}

	dequeue() {
		this.capacity++;

		this.resolveNext();
	}

	remove(executionId: string) {
		const index = this.queue.findIndex((item) => item.executionId === executionId);

		if (index > -1) {
			this.queue.splice(index, 1);

			this.capacity++;

			this.resolveNext();
		}
	}

	/** Keep an execution in the queue, but do not let it start until `unblock()`. */
	block(executionId: string) {
		const item = this.queue.find((queued) => queued.executionId === executionId);
		if (item) item.blocks++;
	}

	/** End one block. The execution starts now if a place became free while it was blocked. */
	unblock(executionId: string) {
		const item = this.queue.find((queued) => queued.executionId === executionId);
		if (!item || item.blocks === 0) return;

		item.blocks--;

		// Each queued execution already took one from the capacity, so add them back.
		const freePlaces = this.capacity + this.queue.length;
		if (item.blocks === 0 && freePlaces > 0) this.resolveNext();
	}

	getAll() {
		return new Set(this.queue.map((item) => item.executionId));
	}

	has(executionId: string) {
		return this.queue.some((item) => item.executionId === executionId);
	}

	private resolveNext() {
		const index = this.queue.findIndex((item) => item.blocks === 0);

		if (index === -1) return;

		const [{ resolve, executionId }] = this.queue.splice(index, 1);

		this.emit('execution-released', executionId);

		resolve();
	}
}
