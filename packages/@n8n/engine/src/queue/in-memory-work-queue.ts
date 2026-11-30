import { createConsoleLogger, type EngineLogger } from '../logging';
import { checkWorkQueueConcurrency } from './work-queue-concurrency';
import type {
	WorkQueueConsumer,
	WorkQueueConsumerOptions,
	WorkQueueFactory,
	WorkQueuePublisher,
} from './work-queue.types';

/** Makes a synchronous throw a rejection, so `run()` cannot recurse on one stack. */
async function callAsync<TMessage>(
	handler: (message: TMessage) => Promise<void>,
	message: TMessage,
): Promise<void> {
	await handler(message);
}

/**
 * In-memory work queue. One object is the publisher and the consumer. When a
 * handler is registered, it runs up to `concurrency` messages at once and
 * starts them in the order they were published.
 */
export class InMemoryWorkQueue<TMessage>
	implements WorkQueuePublisher<TMessage>, WorkQueueConsumer<TMessage>
{
	private concurrency: number;

	constructor(
		private logger: EngineLogger = createConsoleLogger(),
		{ concurrency = 1 }: { concurrency?: number } = {},
	) {
		this.concurrency = checkWorkQueueConcurrency(concurrency);
	}

	/** For a consumer that is created after the publisher of the same queue. */
	setConsumerOptions({ concurrency, logger }: { concurrency: number; logger: EngineLogger }): void {
		this.concurrency = checkWorkQueueConcurrency(concurrency);
		this.logger = logger;
		this.fillSlots();
	}

	private pending: TMessage[] = [];

	private handler: ((message: TMessage) => Promise<void>) | undefined;

	private inFlight = 0;

	private idleWaiters: Array<() => void> = [];

	async publish(message: TMessage): Promise<void> {
		this.pending.push(message);
		this.fillSlots();
	}

	start(handler: (message: TMessage) => Promise<void>): void {
		this.handler = handler;
		this.fillSlots();
	}

	async stop(): Promise<void> {
		this.handler = undefined;
		// Only in-flight work is awaited; anything still queued has no consumer to
		// dispatch it, so waiting on it would never return.
		if (this.inFlight === 0) return;
		await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
	}

	async size(): Promise<number> {
		return this.pending.length;
	}

	/** Starts queued messages until every slot is busy. Safe to call on every publish. */
	private fillSlots(): void {
		while (this.handler && this.inFlight < this.concurrency && this.pending.length > 0) {
			const [message] = this.pending.splice(0, 1);
			this.inFlight += 1;
			void this.run(this.handler, message);
		}
	}

	private async run(handler: (message: TMessage) => Promise<void>, message: TMessage) {
		try {
			await callAsync(handler, message);
		} catch (error) {
			// Contained per message: a failed one must not strand those behind it.
			this.logger.error('work queue handler failed', { error });
		} finally {
			this.inFlight -= 1;
			this.fillSlots();
			if (this.inFlight === 0) this.resolveIdleWaiters();
		}
	}

	private resolveIdleWaiters(): void {
		const waiters = this.idleWaiters;
		this.idleWaiters = [];
		for (const resolve of waiters) resolve();
	}
}

/**
 * Creates work queues in the memory of this process. Only this process
 * consumes them, and queued messages are lost when it ends. Create one factory
 * for each engine runtime: the publisher and the consumer of a name share one
 * queue only within the same factory.
 */
export function createInMemoryWorkQueueFactory(): WorkQueueFactory {
	const queues = new Map<string, InMemoryWorkQueue<unknown>>();
	const queueFor = (name: string): InMemoryWorkQueue<unknown> => {
		let queue = queues.get(name);
		if (!queue) {
			queue = new InMemoryWorkQueue<unknown>();
			queues.set(name, queue);
		}
		return queue;
	};

	return {
		createPublisher: <TMessage>(name: string): WorkQueuePublisher<TMessage> => queueFor(name),
		createConsumer: <TMessage>(
			name: string,
			{ concurrency, parse, logger }: WorkQueueConsumerOptions<TMessage>,
		): WorkQueueConsumer<TMessage> => {
			const queue = queueFor(name);
			queue.setConsumerOptions({ concurrency, logger });
			return {
				start: (handler) => queue.start(async (message) => await handler(parse(message))),
				stop: async () => await queue.stop(),
				size: async () => await queue.size(),
			};
		},
	};
}
