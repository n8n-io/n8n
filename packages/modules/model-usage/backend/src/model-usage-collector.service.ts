import type { ModelUsageRecord, ModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { OnLifecycleEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { QueryFailedError } from '@n8n/typeorm';

import {
	ModelUsageRepository,
	type NewModelUsageRow,
} from './database/repositories/model-usage.repository';
import { ExecutionPublishers } from './execution-publishers.service';

/** How often the buffer is written, and the first retry delay after a failed write. */
const FLUSH_INTERVAL_MS = 5 * Time.seconds.toMilliseconds;

/** Records in one write. A full batch is written at once, without waiting for the timer. */
const FLUSH_SIZE = 500;

/** The longest delay between the retries of a failed write. */
const MAX_BACKOFF_MS = Time.minutes.toMilliseconds;

/**
 * The most records that wait for the database, plus the batch that is written, about 10 to
 * 20 MB. While the database is down, new records above it are dropped and counted, so that
 * memory stays bounded.
 */
const MAX_BUFFERED_RECORDS = 20_000;

/** How often each warning about dropped records is logged at most. */
const DROP_WARNING_INTERVAL_MS = Time.minutes.toMilliseconds;

type DropReason = 'dropped' | 'malformed';

/** A date of a record. A record that traveled as JSON holds its dates as text. */
function dateOf(value: Date | string | undefined) {
	if (value === undefined) return undefined;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) throw new Error('A model usage record has an invalid date');
	return date;
}

/** The row of a record. Throws for a record that cannot be stored, such as one with an invalid date. */
function toRow(record: ModelUsageRecord): NewModelUsageRow {
	const { context, credential } = record;
	const startedAt = dateOf(record.startedAt);
	const finishedAt = dateOf(record.finishedAt) ?? new Date();
	return {
		callId: record.id,
		startedAt: startedAt ?? null,
		finishedAt,
		durationMs: startedAt ? finishedAt.getTime() - startedAt.getTime() : null,
		callerType: context.callerType,
		capturedBy: record.capturedBy ?? null,
		workflowId: context.workflowId ?? null,
		executionId: context.executionId ?? null,
		executionMode: context.executionMode ?? null,
		nodeName: context.nodeName ?? null,
		nodeType: context.nodeType ?? null,
		agentId: context.agentId ?? null,
		threadId: context.threadId ?? null,
		projectId: context.projectId ?? null,
		userId: context.userId ?? null,
		// A call without a user, such as one of a production execution on a worker, gets the
		// publisher of its execution when it is written.
		accountableUserId: context.userId ?? null,
		credentialId: credential && 'id' in credential ? credential.id : null,
		managedBy: credential && 'managedBy' in credential ? credential.managedBy : null,
		provider: record.provider,
		model: record.model,
		providerResponseId: record.providerResponseId ?? null,
		inputTokens: record.inputTokens,
		outputTokens: record.outputTokens,
		cacheReadTokens: record.cacheReadTokens ?? 0,
		cacheWriteTokens: record.cacheWriteTokens ?? 0,
		units: record.units ?? null,
		// Pricing is a later step: until then, every call is stored without a price.
		estimatedCostUsd: null,
	};
}

/**
 * Whether the database refuses a row for good, such as a value too long for its column. Writing
 * it again fails again, so the row is dropped instead.
 */
function isRefusedRow(error: unknown) {
	if (!(error instanceof QueryFailedError)) return false;
	const driverError: unknown = error.driverError;
	if (typeof driverError !== 'object' || driverError === null || !('code' in driverError)) {
		return false;
	}
	const { code } = driverError;
	if (typeof code !== 'string') return false;
	// Postgres: data exceptions (class 22) and constraint violations (class 23). SQLite: constraints.
	return code.startsWith('22') || code.startsWith('23') || code.startsWith('SQLITE_CONSTRAINT');
}

/**
 * The sink of model calls in this process. `write` only adds the record to a buffer, and a timer
 * writes the buffer in batches, so a model call never waits for the database. A failed batch is
 * kept and written again later. Each process (main and workers) writes its own records.
 */
@Service()
export class ModelUsageCollector implements ModelUsageSink {
	/** Rows, not records: a record that cannot become a row is dropped when it is written. */
	private buffer: NewModelUsageRow[] = [];

	private flushing: Promise<void> | undefined;

	private timer: NodeJS.Timeout | undefined;

	private retryAt = 0;

	private backoffMs = FLUSH_INTERVAL_MS;

	/** After shutdown starts, each record is written at once: executions can still finish. */
	private writeAtOnce = false;

	private dropped = 0;

	private malformed = 0;

	private readonly lastWarningAt: Record<DropReason, number> = { dropped: 0, malformed: 0 };

	constructor(
		private readonly repository: ModelUsageRepository,
		private readonly executionPublishers: ExecutionPublishers,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	/** Records dropped because the buffer was full, since the process started. */
	get droppedRecords() {
		return this.dropped;
	}

	/** Records dropped because they cannot be stored, since the process started. */
	get malformedRecords() {
		return this.malformed;
	}

	start() {
		this.timer ??= setInterval(() => {
			void this.flush();
		}, FLUSH_INTERVAL_MS);
		this.timer.unref();
	}

	write(record: ModelUsageRecord) {
		if (this.buffer.length >= MAX_BUFFERED_RECORDS) return this.drop();
		let row: NewModelUsageRow;
		try {
			row = toRow(record);
		} catch (error) {
			this.dropMalformed(error);
			return;
		}
		this.buffer.push(row);
		if (this.writeAtOnce || this.buffer.length >= FLUSH_SIZE) void this.flush();
	}

	/** Writes the buffer. A call while a write runs waits for it, then writes what is left. */
	async flush() {
		if (this.flushing) await this.flushing;
		this.flushing ??= this.writeBuffer().finally(() => {
			this.flushing = undefined;
		});
		await this.flushing;
	}

	/**
	 * Writes what is buffered and then writes each new record at once. When the database fails,
	 * the records wait for the next retry: the timer keeps running while executions finish.
	 */
	async shutdown() {
		this.writeAtOnce = true;
		// A write that runs now can fail and set a retry delay: wait for it, then skip the delay.
		if (this.flushing) await this.flushing;
		this.retryAt = 0;
		await this.flush();
		if (this.buffer.length > 0) {
			this.logger.warn('Model usage records are not saved yet at shutdown', {
				count: this.buffer.length,
			});
		}
	}

	private drop() {
		this.dropped++;
		this.warnAtMostEveryMinute(
			'dropped',
			'Model usage records are dropped: too many wait for the database',
			{ buffered: this.buffer.length, dropped: this.dropped },
		);
	}

	/**
	 * After shutdown starts, an execution finishes only after its records are written: n8n waits
	 * for the running executions before it closes the database.
	 */
	@OnLifecycleEvent('workflowExecuteAfter')
	async writeBeforeExecutionEndsAtShutdown() {
		if (this.writeAtOnce) await this.flush();
	}

	private async writeBuffer() {
		// Records that arrive during a write join a later batch of this loop.
		while (this.buffer.length > 0 && Date.now() >= this.retryAt) {
			const batch = this.buffer.splice(0, FLUSH_SIZE);
			try {
				await this.addPublishers(batch);
				await this.repository.insertIgnoringDuplicates(batch, {});
				this.retryAt = 0;
				this.backoffMs = FLUSH_INTERVAL_MS;
			} catch (error) {
				if (isRefusedRow(error)) await this.writeRowByRow(batch);
				else this.retryLater(batch, error);
			}
		}
	}

	/** Writes each row on its own, so that a row the database refuses does not hold back the others. */
	private async writeRowByRow(rows: NewModelUsageRow[]) {
		for (const [index, row] of rows.entries()) {
			try {
				await this.repository.insertIgnoringDuplicates([row], {});
			} catch (error) {
				if (!isRefusedRow(error)) {
					this.retryLater(rows.slice(index), error);
					return;
				}
				this.dropMalformed(error);
			}
		}
	}

	private retryLater(rows: NewModelUsageRow[], error: unknown) {
		// The insert skips stored call IDs, so writing a partly written batch again is safe.
		this.buffer.unshift(...rows);
		this.retryAt = Date.now() + this.backoffMs;
		this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
		this.logger.error('Could not save model usage records, retrying later', {
			error,
			count: rows.length,
		});
	}

	/** Makes the publisher of its execution accountable for each call without a user. */
	private async addPublishers(rows: NewModelUsageRow[]) {
		const executionIds = new Set<string>();
		for (const row of rows) {
			if (!row.accountableUserId && row.executionId) executionIds.add(row.executionId);
		}
		if (executionIds.size === 0) return;

		const publishers = await this.executionPublishers.publishersOf(executionIds);
		for (const row of rows) {
			if (!row.accountableUserId && row.executionId) {
				row.accountableUserId = publishers.get(row.executionId) ?? null;
			}
		}
	}

	private dropMalformed(error: unknown) {
		this.malformed++;
		this.warnAtMostEveryMinute(
			'malformed',
			'Model usage records cannot be stored, so they are dropped',
			{
				error,
				malformed: this.malformed,
			},
		);
	}

	private warnAtMostEveryMinute(
		reason: DropReason,
		message: string,
		metadata: Record<string, unknown>,
	) {
		if (Date.now() - this.lastWarningAt[reason] < DROP_WARNING_INTERVAL_MS) return;
		this.lastWarningAt[reason] = Date.now();
		this.logger.warn(message, metadata);
	}
}
