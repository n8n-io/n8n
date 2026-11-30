import { Logger } from '@n8n/backend-common';
import {
	type BoundedExporterQueue,
	type BoundedQueueConfig,
	type BoundedTelemetryExporter,
	type CursorCheckpointStore,
	type CursorConsumerBatchResult,
	type CursorConsumerOptions,
	type DispatchSummary,
	type ExecutionCursorFeedV2,
	type ExecutionEventEnvelope,
	ExecutionLedgerCursorConsumer,
	type ExecutionLedgerEventPayload,
	type ExecutionLedgerWriter,
	TelemetrySpineDispatcher,
} from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { type OperationContext, SettingsRepository } from '@n8n/db';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';

const CURSOR_SETTING_KEY_PREFIX = 'telemetry.cursor.';
const SHUTDOWN_FLUSH_TIMEOUT_MS = 5_000;

/**
 * Durable DB-backed cursor checkpoint store persisted in the `settings` table.
 */
export class DbCursorCheckpointStore implements CursorCheckpointStore {
	constructor(private readonly settingsRepository: SettingsRepository) {}

	async getCursor(consumerId: string): Promise<string | null> {
		const setting = await this.settingsRepository.findByKeyInContext(
			`${CURSOR_SETTING_KEY_PREFIX}${consumerId}`,
			{},
		);
		return setting?.value ? setting.value : null;
	}

	async commitCursor(consumerId: string, cursor: string): Promise<void> {
		await this.settingsRepository.upsertByKey(
			`${CURSOR_SETTING_KEY_PREFIX}${consumerId}`,
			cursor,
			false,
			{},
		);
	}
}

/**
 * Production runtime owner for the unified telemetry spine:
 * - Durable DB-backed `CursorCheckpointStore` for `ExecutionLedgerCursorConsumer`
 * - Bounded exporter registration and graceful shutdown flushing via `TelemetrySpineDispatcher`
 */
@Service()
export class TelemetrySpineService {
	readonly checkpoints: CursorCheckpointStore;
	private initialized = false;

	constructor(
		private readonly cursorConsumer: ExecutionLedgerCursorConsumer,
		private readonly dispatcher: TelemetrySpineDispatcher,
		settingsRepository: SettingsRepository,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
	) {
		this.checkpoints = new DbCursorCheckpointStore(settingsRepository);
	}

	init(options?: { exporter?: BoundedTelemetryExporter; queueConfig?: BoundedQueueConfig }): void {
		if (this.initialized) return;
		this.initialized = true;

		const defaultExporter: BoundedTelemetryExporter = options?.exporter ?? {
			name: 'cli-telemetry-spine',
			kind: 'otel',
			requiresDiagnostics: true,
			exportBatch: async (events) => {
				this.logger.debug('Flushed bounded telemetry spine batch', { count: events.length });
			},
		};

		this.dispatcher.registerExporter(defaultExporter, options?.queueConfig);
	}

	registerExporter(
		exporter: BoundedTelemetryExporter,
		config?: BoundedQueueConfig,
	): BoundedExporterQueue {
		return this.dispatcher.registerExporter(exporter, config);
	}

	dispatchEnvelopes(envelopes: ReadonlyArray<ExecutionEventEnvelope>): DispatchSummary {
		return this.dispatcher.dispatch(envelopes, {
			diagnosticsEnabled: this.globalConfig.diagnostics.enabled,
		});
	}

	async pollExecutionLedger(
		feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		ctx: OperationContext = {},
		options: CursorConsumerOptions = {},
	): Promise<CursorConsumerBatchResult> {
		return await this.cursorConsumer.pollOnce(feed, writer, this.checkpoints, ctx, options);
	}

	async flush(timeoutMs?: number): Promise<Record<string, number>> {
		return await this.dispatcher.flushAll(timeoutMs !== undefined ? { timeoutMs } : undefined);
	}

	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	async shutdown(): Promise<void> {
		if (!this.initialized) return;
		await this.dispatcher.flushAll({ timeoutMs: SHUTDOWN_FLUSH_TIMEOUT_MS });
	}
}
