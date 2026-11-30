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

	async pollOnce(
		feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		checkpoints: CursorCheckpointStore,
		ctx: OperationContext = {},
		options: CursorConsumerOptions = {},
	): Promise<CursorConsumerBatchResult> {
		const consumerId = options.consumerId ?? DEFAULT_CONSUMER_ID;
		const limit = options.limit ?? DEFAULT_BATCH_LIMIT;
		const maxBytes = options.maxBytes ?? DEFAULT_BATCH_MAX_BYTES;
		const maxSeenEventIds = options.maxSeenEventIds ?? DEFAULT_MAX_SEEN_IDS;

		const startCursor = await checkpoints.getCursor(consumerId);
		const page = await feed.fetchAfter(startCursor, { limit, maxBytes });

		let processed = 0;
		let skippedDuplicates = 0;
		let lastCursor = startCursor;

		for (const envelope of page.events) {
			if (this.seenEventIds.has(envelope.eventId)) {
				skippedDuplicates += 1;
				lastCursor = envelope.cursor;
				continue;
			}

			await this.projectEnvelope(envelope, writer, ctx);
			this.rememberEventId(envelope.eventId, maxSeenEventIds);
			processed += 1;
			lastCursor = envelope.cursor;
		}

		const cursorToCommit = page.nextCursor ?? lastCursor;
		if (cursorToCommit !== null && cursorToCommit !== startCursor) {
			await checkpoints.commitCursor(consumerId, cursorToCommit);
		}

		return {
			processed,
			skippedDuplicates,
			lastCursor: cursorToCommit,
			hasMore: page.hasMore,
		};
	}

	private async projectEnvelope(
		envelope: ExecutionEventEnvelope<ExecutionLedgerEventPayload>,
		writer: ExecutionLedgerWriter,
		ctx: OperationContext,
	): Promise<void> {
		// Step-level or round-level events do not create top-level execution ledger rows.
		if (envelope.stepKind !== undefined || envelope.round !== undefined) {
			return;
		}

		const inlinePayload = envelope.payload.kind === 'inline' ? envelope.payload.value : undefined;
		const workflowId = inlinePayload?.workflowId ?? envelope.executionId;
		const workflowName = inlinePayload?.workflowName ?? envelope.executionKind;
		const mode: WorkflowExecuteMode = inlinePayload?.mode ?? 'internal';
		const occurredAt = new Date(envelope.timestamp);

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
			return;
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
			return;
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
		}
	}

	private rememberEventId(eventId: string, maxSeenEventIds: number): void {
		this.seenEventIds.add(eventId);
		if (this.seenEventIds.size > maxSeenEventIds) {
			const oldest = this.seenEventIds.values().next().value;
			if (oldest !== undefined) {
				this.seenEventIds.delete(oldest);
			}
		}
	}
}
