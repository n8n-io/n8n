import { toGaugeValue } from '@n8n/backend-common';
import { CachedMetricQueryFactory, EventService, ExecutionLedger } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type {
	PrometheusClient,
	PrometheusMetricsCollector,
	PrometheusMetricsCollectorOptions,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

/** Matches the publication outbox gauges. */
const BACKLOG_CACHE_TTL_MS = 60 * Time.seconds.toMilliseconds;

/** Metrics for the execution ledger fold. Main only, because only mains fold. */
@Service()
export class PrometheusExecutionLedgerMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly executionLedger: ExecutionLedger,
		private readonly eventService: EventService,
		private readonly cachedQueries: CachedMetricQueryFactory,
	) {}

	get enabled(): boolean {
		return (
			this.config.includeExecutionLedgerMetrics &&
			this.instanceSettings.instanceType === 'main' &&
			this.executionLedger.isEnabled
		);
	}

	init({ promClient }: PrometheusMetricsCollectorOptions) {
		this.initBacklogGauges(promClient);
		this.initFoldMetrics(promClient);
	}

	private initBacklogGauges(promClient: PrometheusClient) {
		const prefix = this.config.prefix;
		const query = this.cachedQueries.create({
			cacheKey: 'metrics:execution-ledger:backlog:v2',
			ttlMs: BACKLOG_CACHE_TTL_MS,
			query: async () => {
				const takenAtMs = Date.now();
				const { rows, oldestOccurredAt } = await this.executionLedger.getBacklogStats();
				return { rows, oldestMs: oldestOccurredAt?.getTime() ?? null, takenAtMs };
			},
		});
		const parkedQuery = this.cachedQueries.create({
			cacheKey: 'metrics:execution-ledger:parked-rows:v1',
			ttlMs: BACKLOG_CACHE_TTL_MS,
			query: async () => await this.executionLedger.getParkedRowCounts(),
		});

		new promClient.Gauge({
			name: `${prefix}execution_ledger_backlog_rows`,
			help: 'Upper-bound estimate, at the last refresh, of execution ledger rows that no fold has claimed yet.',
			async collect() {
				this.set(toGaugeValue(await query.get(), (backlog) => backlog.rows));
			},
		});

		new promClient.Gauge({
			name: `${prefix}execution_ledger_backlog_oldest_row_age_seconds`,
			help: 'Age in seconds, at the last refresh, of the oldest execution ledger row that no fold has claimed yet. 0 when the ledger is empty.',
			async collect() {
				// Measured at query time, so the cache TTL does not add to the age.
				this.set(
					toGaugeValue(await query.get(), ({ oldestMs, takenAtMs }) =>
						oldestMs === null ? 0 : Math.max(0, takenAtMs - oldestMs) * Time.milliseconds.toSeconds,
					),
				);
			},
		});

		let lastParkedSteps: string[] = [];
		new promClient.Gauge({
			name: `${prefix}execution_ledger_parked_rows`,
			help: 'Number of parked execution ledger rows by fold step, including _unreadable and unregistered steps.',
			labelNames: ['step'],
			async collect() {
				const counts = await parkedQuery.get();
				if (counts === undefined) {
					// NaN marks the count as unknown, so alerts do not act on old counts.
					for (const step of lastParkedSteps) this.set({ step }, NaN);
					return;
				}

				this.reset();
				lastParkedSteps = Object.keys(counts);
				for (const [step, rows] of Object.entries(counts)) {
					this.set({ step }, rows);
				}
			},
		});
	}

	private initFoldMetrics(promClient: PrometheusClient) {
		const prefix = this.config.prefix;

		const lastSuccess = new promClient.Gauge({
			name: `${prefix}execution_ledger_fold_last_success_timestamp_seconds`,
			help: 'Unix time in seconds of the last fold that held the lock and committed, including folds that found the ledger empty.',
		});

		const foldedRows = new promClient.Counter({
			name: `${prefix}execution_ledger_fold_rows_total`,
			help: 'Total number of execution ledger rows claimed by the fold.',
		});

		const stepFailures = new promClient.Counter({
			name: `${prefix}execution_ledger_fold_step_failures_total`,
			help: 'Total number of failed fold attempts by fold step.',
			labelNames: ['step'],
		});

		this.eventService.on('execution-ledger-fold-succeeded', ({ rows }) => {
			lastSuccess.set(Date.now() * Time.milliseconds.toSeconds);
			foldedRows.inc(rows);
		});

		this.eventService.on('execution-ledger-fold-step-failed', ({ step }) => {
			stepFailures.inc({ step });
		});
	}
}
