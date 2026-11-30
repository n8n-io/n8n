import type { ExecutionLedgerOutcome, OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import type { WorkflowExecuteMode } from 'n8n-workflow';

import type {
	ExecutionLedgerBlockedReason,
	ExecutionLedgerWriter,
} from '../executions/execution-ledger-writer';
import type {
	CursorCheckpointStore,
	ExecutionCursorFeedV2,
	ExecutionEventEnvelope,
	ExecutionLedgerEventPayload,
} from './execution-event-envelope.types';

export interface CursorConsumerBatchResult {
	readonly processed: number;
	readonly skippedDuplicates: number;
	readonly lastCursor: string | null;
	readonly hasMore: boolean;
}

export interface CursorConsumerOptions {
	readonly consumerId?: string;
	readonly limit?: number;
	readonly maxBytes?: number;
	readonly maxSeenEventIds?: number;
}

const DEFAULT_CONSUMER_ID = 'execution-ledger-v2';
const DEFAULT_BATCH_LIMIT = 100;
const DEFAULT_BATCH_MAX_BYTES = 1_048_576; // 1 MiB
const DEFAULT_MAX_SEEN_IDS = 10_000;

/**
 * Tracks event IDs already projected to a given writer so a consumer restart
 * after a crash before cursor commit does not duplicate writes against it.
 */
const WRITTEN_EVENTS_BY_WRITER = new WeakMap<ExecutionLedgerWriter, Set<string>>();

interface DecodedExecutionCursor {
	readonly timestampMs: number;
	readonly timestampRaw: string;
	readonly id: string;
}

function tryDecodeExecutionCursor(cursor: string): DecodedExecutionCursor | null {
	if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
	try {
		const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
		const parsed: unknown = JSON.parse(decoded);
		if (
			typeof parsed !== 'object' ||
			parsed === null ||
			Array.isArray(parsed) ||
			typeof (parsed as Record<string, unknown>).t !== 'string' ||
			typeof (parsed as Record<string, unknown>).id !== 'string'
		) {
			return null;
		}
		const timestampRaw = (parsed as { t: string }).t;
		const id = (parsed as { id: string }).id;
		const timestampMs = Date.parse(timestampRaw);
		if (Number.isNaN(timestampMs)) return null;
		return { timestampMs, timestampRaw, id };
	} catch {
		return null;
	}
}

function compareCursors(a: string, b: string): number {
	if (a === b) return 0;

	const decodedA = tryDecodeExecutionCursor(a);
	const decodedB = tryDecodeExecutionCursor(b);
	if (decodedA && decodedB) {
		if (decodedA.timestampMs !== decodedB.timestampMs) {
			return decodedA.timestampMs - decodedB.timestampMs;
		}
		if (decodedA.timestampRaw !== decodedB.timestampRaw) {
			return decodedA.timestampRaw < decodedB.timestampRaw ? -1 : 1;
		}
		if (decodedA.id === decodedB.id) return 0;
		return decodedA.id.localeCompare(decodedB.id, undefined, { numeric: true });
	}

	return a.localeCompare(b, undefined, { numeric: true });
}

function getWriterSeenSet(writer: ExecutionLedgerWriter): Set<string> {
	let seen = WRITTEN_EVENTS_BY_WRITER.get(writer);
	if (!seen) {
		seen = new Set<string>();
		WRITTEN_EVENTS_BY_WRITER.set(writer, seen);
	}
	return seen;
}

function mapStatusToLedgerOutcome(
	status: string,
): Exclude<ExecutionLedgerOutcome, 'none' | 'blocked'> | null {
	switch (status) {
		case 'success':
		case 'completed':
			return 'success';
		case 'error':
		case 'failed':
		case 'crashed':
			return 'error';
		case 'canceled':
		case 'cancelled':
			return 'canceled';
		default:
			return null;
	}
}

/**
 * Durable-plane consumer that projects `ExecutionCursorFeedV2` envelopes
 * (`workflow_v1`, `workflow_v2`, `agent_run`) into `execution_ledger` with
 * at-least-once idempotency and monotonic cursor checkpoints.
 */
@Service()
export class ExecutionLedgerCursorConsumer {
	private readonly seenEventIds = new Set<string>();
	private pollQueue: Promise<unknown> = Promise.resolve();

	async pollOnce(
		feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		checkpoints: CursorCheckpointStore,
		ctx: OperationContext = {},
		options: CursorConsumerOptions = {},
	): Promise<CursorConsumerBatchResult> {
		const run = this.pollQueue.then(
			async () => await this.executePollOnce(feed, writer, checkpoints, ctx, options),
			async () => await this.executePollOnce(feed, writer, checkpoints, ctx, options),
		);
		this.pollQueue = run.catch(() => {});
		return await run;
	}

	private async executePollOnce(
		feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		checkpoints: CursorCheckpointStore,
		ctx: OperationContext,
		options: CursorConsumerOptions,
	): Promise<CursorConsumerBatchResult> {
		const consumerId = options.consumerId ?? DEFAULT_CONSUMER_ID;
		const limit = options.limit ?? DEFAULT_BATCH_LIMIT;
		const maxBytes = options.maxBytes ?? DEFAULT_BATCH_MAX_BYTES;
		const maxSeenEventIds = options.maxSeenEventIds ?? DEFAULT_MAX_SEEN_IDS;

		const startCursor = await checkpoints.getCursor(consumerId);
		const page = await feed.fetchAfter(startCursor, { limit, maxBytes });
		const writerSeen = getWriterSeenSet(writer);

		let processed = 0;
		let skippedDuplicates = 0;
		let lastCursor = startCursor;

		for (const envelope of page.events) {
			if (this.seenEventIds.has(envelope.eventId) || writerSeen.has(envelope.eventId)) {
				skippedDuplicates += 1;
				lastCursor = envelope.cursor;
				continue;
			}

			const wrote = await this.projectEnvelope(envelope, writer, ctx);
			this.rememberEventId(this.seenEventIds, envelope.eventId, maxSeenEventIds);
			if (wrote) {
				this.rememberEventId(writerSeen, envelope.eventId, maxSeenEventIds);
				processed += 1;
			}
			lastCursor = envelope.cursor;
		}

		const candidateCursor = page.nextCursor ?? lastCursor;
		let committedCursor = startCursor;
		if (candidateCursor !== null) {
			const latestCursor = await checkpoints.getCursor(consumerId);
			if (latestCursor === null || compareCursors(candidateCursor, latestCursor) > 0) {
				await checkpoints.commitCursor(consumerId, candidateCursor);
				committedCursor = candidateCursor;
			} else {
				committedCursor = latestCursor;
			}
		}

		return {
			processed,
			skippedDuplicates,
			lastCursor: committedCursor,
			hasMore: page.hasMore,
		};
	}

	private async projectEnvelope(
		envelope: ExecutionEventEnvelope<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		ctx: OperationContext,
	): Promise<boolean> {
		// Step-level or round-level events do not create top-level execution ledger rows.
		if (envelope.stepKind !== undefined || envelope.round !== undefined) {
			return false;
		}

		// Do not synthesize corrupted ledger rows from unresolved blob_ref payloads.
		if (envelope.payload.kind !== 'inline') {
			return false;
		}

		const occurredAt = new Date(envelope.timestamp);
		if (Number.isNaN(occurredAt.getTime())) {
			return false;
		}

		const inlinePayload = envelope.payload.value;
		const workflowId = inlinePayload?.workflowId ?? envelope.executionId;
		const workflowName = inlinePayload?.workflowName ?? envelope.executionKind;
		const mode: WorkflowExecuteMode = inlinePayload?.mode ?? 'internal';

		const baseFacts = {
			executionId: envelope.executionId,
			workflowId,
			workflowName,
			mode,
			...(inlinePayload?.source ? { source: inlinePayload.source } : {}),
			projectId: envelope.securityContext.projectId,
			occurredAt,
		};

		if (envelope.status === 'running' || envelope.status === 'started') {
			await writer.writeStarted(baseFacts, ctx);
			return true;
		}

		if (envelope.status === 'blocked') {
			const blockedBy: ExecutionLedgerBlockedReason = inlinePayload?.blockedBy ?? 'startFailed';
			await writer.writeEnded(
				{
					...baseFacts,
					outcome: 'blocked',
					blockedBy,
				},
				ctx,
			);
			return true;
		}

		const outcome = mapStatusToLedgerOutcome(envelope.status);
		if (outcome) {
			await writer.writeEnded(
				{
					...baseFacts,
					outcome,
					runtimeMs: inlinePayload?.runtimeMs ?? 0,
					timeSavedMin: inlinePayload?.timeSavedMin ?? 0,
				},
				ctx,
			);
			return true;
		}

		return false;
	}

	private rememberEventId(target: Set<string>, eventId: string, maxSeenEventIds: number): void {
		target.add(eventId);
		if (target.size > maxSeenEventIds) {
			const oldest = target.values().next().value;
			if (oldest !== undefined) {
				target.delete(oldest);
			}
		}
	}
}
