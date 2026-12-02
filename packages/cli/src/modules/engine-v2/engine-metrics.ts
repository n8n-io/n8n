import type { DbPoolStats } from '@n8n/db';
import type {
	EngineStores,
	ExecutionStore,
	IStepExecutor,
	WorkQueueFactory,
	WorkQueuePublisher,
} from '@n8n/engine';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Counter, Gauge, Histogram, type CollectFunction, type Registry } from 'prom-client';

import { DURATION_BUCKETS_SECONDS } from '@/metrics/prometheus/constant';

export interface EngineMetricsOptions {
	/** Where the data plane series register. */
	registry: Registry;
	/** `N8N_METRICS_PREFIX`. Every series is named `<prefix>engine_<name>`. */
	prefix: string;
	/** The clock for the engine time, in milliseconds. */
	now?: () => number;
}

/** Most orchestration handlers take a few milliseconds, so the buckets start at 1 ms. */
const ENGINE_TIME_BUCKETS_SECONDS = [0.001, 0.0025, ...DURATION_BUCKETS_SECONDS];

const FINISHED_STATUSES = ['completed', 'failed', 'cancelled'] as const;

/**
 * Longest wait for one read on a scrape. Prometheus scrapes every series in one
 * call, so a read that hangs, as an LLEN does while Redis is unreachable,
 * would take every other series with it.
 */
const SCRAPE_READ_TIMEOUT_MS = 1000;

/** What `read` returns, or `undefined` when it fails or takes too long. */
async function readOnScrape<T>(read: () => Promise<T>): Promise<T | undefined> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), SCRAPE_READ_TIMEOUT_MS);
	});
	try {
		return await Promise.race([read(), timeout]);
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Returns a reader that runs `read` one call at a time. A caller that arrives
 * while a read runs waits for that read. A scrape that times out leaves its
 * read running, so without this every later scrape would start one more.
 */
function shareInFlight<T>(read: () => Promise<T>): () => Promise<T> {
	let pending: Promise<T> | undefined;
	return async () => {
		pending ??= read().finally(() => {
			pending = undefined;
		});
		return await pending;
	};
}

const engineSeconds = (handlerMs: number, shimMs: number) => Math.max(0, handlerMs - shimMs) / 1000;

function messageType(message: unknown): string {
	if (typeof message === 'object' && message !== null && 'type' in message) {
		if (typeof message.type === 'string') return message.type;
	}
	return 'unknown';
}

/**
 * The data plane series of one runtime. `registerPool`, `wrapWorkQueueFactory` and
 * `wrapStores` register series, so call each one time only.
 */
export type EngineMetrics = ReturnType<typeof createEngineMetrics>;

/**
 * The data plane's Prometheus series. The `engine_` part keeps them apart from
 * main's series when both planes share one process and one registry.
 */
export function createEngineMetrics({
	registry,
	prefix,
	now = () => performance.now(),
}: EngineMetricsOptions) {
	const names: string[] = [];
	const name = (suffix: string) => {
		const metricName = `${prefix}engine_${suffix}`;
		names.push(metricName);
		return metricName;
	};

	/** The v1 shim time of the current queue message. */
	const shimTime = new AsyncLocalStorage<{ ms: number }>();

	return {
		/** Reports the data plane's own database pool, read on every scrape. */
		registerPool(readStats: () => DbPoolStats | undefined, max: number): void {
			const gauge = (suffix: string, help: string, collect?: CollectFunction<Gauge>) =>
				new Gauge({ name: name(`db_pool_${suffix}`), help, registers: [registry], collect });
			const poolGauge = (suffix: string, help: string, value: (stats: DbPoolStats) => number) =>
				gauge(suffix, help, function () {
					const stats = readStats();
					if (stats) this.set(value(stats));
				});

			gauge('connections_max', 'Max size of the engine database connection pool.').set(max);
			poolGauge(
				'connections_active',
				'Number of in-use connections in the engine database connection pool.',
				(stats) => stats.active,
			);
			poolGauge(
				'connections_idle',
				'Number of not-in-use connections in the engine database connection pool.',
				(stats) => stats.idle,
			);
			poolGauge(
				'requests_pending',
				'Number of requests waiting for an available engine database connection.',
				(stats) => stats.waiting,
			);
		},

		/**
		 * Returns a factory whose queues behave the same and report the queue
		 * depth, the messages in flight and the engine time of each message.
		 */
		wrapWorkQueueFactory(factory: WorkQueueFactory): WorkQueueFactory {
			const publishers = new Map<string, WorkQueuePublisher<unknown>>();
			new Gauge({
				name: name('queue_depth'),
				help: 'Messages on an engine work queue that no data plane has taken yet. Every data plane reads the same queue, so aggregate with max.',
				labelNames: ['queue'],
				registers: [registry],
				async collect() {
					await Promise.all(
						[...publishers].map(async ([queue, publisher]) => {
							const depth = await readOnScrape(async () => await publisher.size());
							// No value rather than a stale one.
							if (depth === undefined) this.remove({ queue });
							else this.set({ queue }, depth);
						}),
					);
				},
			});
			const inFlight = new Gauge({
				name: name('queue_in_flight'),
				help: 'Queue messages whose handler runs in this data plane process now. Aggregate with sum.',
				labelNames: ['queue'],
				registers: [registry],
			});
			const engineTime = new Histogram({
				name: name('handler_engine_time_seconds'),
				help: 'Time a data plane spends on one queue message, without the time in the v1 shim. Reading the step data inside the shim counts.',
				labelNames: ['queue', 'type'],
				buckets: ENGINE_TIME_BUCKETS_SECONDS,
				registers: [registry],
			});

			return {
				createPublisher: (queue) => {
					const publisher = factory.createPublisher(queue);
					publishers.set(queue, publisher);
					inFlight.set({ queue }, 0);
					return publisher;
				},
				createConsumer: (queue, options) => {
					const consumer = factory.createConsumer(queue, options);
					inFlight.set({ queue }, 0);
					return {
						stop: async () => await consumer.stop(),
						start: (handler) =>
							consumer.start(async (message) => {
								const shim = { ms: 0 };
								const started = now();
								inFlight.inc({ queue });
								try {
									await shimTime.run(shim, async () => await handler(message));
								} finally {
									inFlight.dec({ queue });
									engineTime.observe(
										{ queue, type: messageType(message) },
										engineSeconds(now() - started, shim.ms),
									);
								}
							}),
					};
				},
			};
		},

		/** Returns a v1 step executor whose time does not count as engine time. */
		wrapStepExecutor(executor: IStepExecutor): IStepExecutor {
			return {
				execute: async (request) => {
					const started = now();
					try {
						return await executor.execute(request);
					} finally {
						const shim = shimTime.getStore();
						if (shim) shim.ms += now() - started;
					}
				},
			};
		},

		/**
		 * Returns a function whose time counts as engine time also when the v1 shim
		 * calls it, for engine work that runs inside the shim. Its one caller is
		 * the step data loader. A call outside a shim call but inside a queue message
		 * would make the engine time longer than the handler time.
		 */
		countAsEngineTime<TArgs extends unknown[], TResult>(
			work: (...args: TArgs) => Promise<TResult>,
		): (...args: TArgs) => Promise<TResult> {
			return async (...args) => {
				const started = now();
				try {
					return await work(...args);
				} finally {
					const shim = shimTime.getStore();
					if (shim) shim.ms -= now() - started;
				}
			};
		},

		/**
		 * Returns stores whose execution store counts each execution it ends, and
		 * registers a gauge that reads the live executions from the view store on
		 * every scrape. Only the write that wins
		 * the compare-and-set returns a result, so every finished execution counts
		 * once. It relies on the `ExecutionStore` contract that only
		 * `finishExecution` and `cancelExecution` end an execution.
		 */
		wrapStores(stores: EngineStores): EngineStores {
			const store = stores.executionStore;
			const countLive = shareInFlight(
				async () => await stores.executionViewStore.countLiveExecutions(),
			);
			new Gauge({
				name: name('executions_live'),
				help: 'Executions in a live status in the engine database, by status. Every data plane reads the same database, so aggregate with max.',
				labelNames: ['status'],
				registers: [registry],
				async collect() {
					const counts = await readOnScrape(countLive);
					// No value rather than a stale one.
					if (counts === undefined) this.reset();
					else for (const [status, count] of Object.entries(counts)) this.set({ status }, count);
				},
			});
			const finished = new Counter({
				name: name('executions_finished_total'),
				help: 'Executions that this data plane process ended, by terminal status.',
				labelNames: ['status'],
				registers: [registry],
			});
			for (const status of FINISHED_STATUSES) finished.inc({ status }, 0);

			const finishExecution: ExecutionStore['finishExecution'] = async (id, status) => {
				const result = await store.finishExecution(id, status);
				if (result) finished.inc({ status });
				return result;
			};
			const cancelExecution: ExecutionStore['cancelExecution'] = async (id) => {
				const result = await store.cancelExecution(id);
				if (result) finished.inc({ status: 'cancelled' });
				return result;
			};
			const executionStore = new Proxy(store, {
				get(target, property) {
					if (property === 'finishExecution') return finishExecution;
					if (property === 'cancelExecution') return cancelExecution;
					const value: unknown = Reflect.get(target, property);
					return typeof value === 'function' ? value.bind(target) : value;
				},
			});

			return { ...stores, executionStore };
		},

		/** Removes every series it registered, so a later runtime can register them again. */
		unregister(): void {
			for (const metricName of names) registry.removeSingleMetric(metricName);
		},
	};
}
