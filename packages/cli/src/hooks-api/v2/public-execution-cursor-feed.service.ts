import { createHash } from 'node:crypto';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type {
	BlobRefV2,
	BoundedPayloadV2,
	ExecutionCursorFeedBatchV2,
	ExecutionCursorFeedQueryV2,
	ExecutionCursorFeedV2,
	ExecutionEventEnvelopeV2,
	ExecutionKindV2,
	ExecutionSecurityContextV2,
	StepKindV2,
} from '@n8n/hooks-api';

import { deepCloneAndFreeze, isPlainRecord } from './hook-security.utils';

export interface RawExecutionCursorRecord {
	readonly eventId: string;
	readonly executionId: string;
	readonly executionKind: ExecutionKindV2;
	readonly stepKind?: StepKindV2;
	readonly round?: number;
	readonly status: string;
	readonly timestamp: string;
	readonly securityContext: ExecutionSecurityContextV2;
	readonly rawPayload: Record<string, unknown>;
}

export interface ExecutionCursorFeedSource {
	fetchAfter(params: {
		afterTimestamp?: string;
		afterEventId?: string;
		limit: number;
		executionKinds?: readonly ExecutionKindV2[];
	}): Promise<readonly RawExecutionCursorRecord[]>;
}

export interface ExecutionCursorBlobWriter {
	writeRedacted(params: {
		executionId: string;
		eventId: string;
		bytes: Buffer;
		contentType: string;
		sha256: string;
	}): Promise<BlobRefV2>;
}

export type ExecutionCursorRedactor = (
	payload: Record<string, unknown>,
	securityContext: ExecutionSecurityContextV2,
) => Promise<Record<string, unknown>>;

const DEFAULT_INLINE_PAYLOAD_MAX_BYTES = 64 * 1024;
const DEFAULT_BLOB_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function encodeExecutionCursor(timestamp: string, eventId: string): string {
	return Buffer.from(JSON.stringify({ t: timestamp, id: eventId }), 'utf8').toString('base64url');
}

export function decodeExecutionCursor(cursor: string): { timestamp: string; eventId: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
	} catch {
		throw new Error('Invalid execution cursor');
	}
	if (
		!isPlainRecord(parsed) ||
		typeof parsed.t !== 'string' ||
		parsed.t.length === 0 ||
		typeof parsed.id !== 'string' ||
		parsed.id.length === 0
	) {
		throw new Error('Invalid execution cursor');
	}
	return { timestamp: parsed.t, eventId: parsed.id };
}

/**
 * Durable cursor-pull feed over persisted Engine v2 execution tables (`workflow_execution`,
 * `workflow_step_execution`, `workflow_step_round`).
 *
 * Redaction runs BEFORE any payload is serialized inline or written to a {@link BlobRefV2},
 * and every batch enforces strict `limit` and `maxBytes` budgets.
 */
@Service()
export class PublicExecutionCursorFeedService implements ExecutionCursorFeedV2 {
	readonly version = 2;

	private source?: ExecutionCursorFeedSource;

	// Fail closed by default: never pass raw payloads through unredacted when no redactor is configured.
	private redactor: ExecutionCursorRedactor = async () => ({ redacted: true });

	private blobWriter: ExecutionCursorBlobWriter = {
		writeRedacted: async ({ executionId, eventId, bytes, contentType, sha256 }) => ({
			uri: `blob://executions/${executionId}/events/${eventId}`,
			sha256,
			bytes: bytes.byteLength,
			contentType,
			expiresAt: new Date(Date.now() + DEFAULT_BLOB_TTL_MS).toISOString(),
			redacted: true,
		}),
	};

	private inlinePayloadMaxBytes = DEFAULT_INLINE_PAYLOAD_MAX_BYTES;

	configure(options: {
		source?: ExecutionCursorFeedSource;
		redactor?: ExecutionCursorRedactor;
		blobWriter?: ExecutionCursorBlobWriter;
		inlinePayloadMaxBytes?: number;
	}): void {
		if (options.source) this.source = options.source;
		if (options.redactor) this.redactor = options.redactor;
		if (options.blobWriter) this.blobWriter = options.blobWriter;
		if (options.inlinePayloadMaxBytes !== undefined) {
			this.inlinePayloadMaxBytes = options.inlinePayloadMaxBytes;
		}
	}

	async readBatch(query: ExecutionCursorFeedQueryV2): Promise<ExecutionCursorFeedBatchV2> {
		if (!this.source) {
			throw new UnexpectedError('Execution cursor feed source is not configured');
		}

		if (
			!Number.isFinite(query.limit) ||
			!Number.isFinite(query.maxBytes) ||
			query.limit <= 0 ||
			query.maxBytes <= 0
		) {
			return { events: [], nextCursor: query.afterCursor ?? null, hasMore: false };
		}

		const limit = Math.floor(query.limit);
		const decoded = query.afterCursor ? decodeExecutionCursor(query.afterCursor) : undefined;
		// Fetch limit + 1 so we can accurately determine `hasMore`.
		const records = await this.source.fetchAfter({
			afterTimestamp: decoded?.timestamp,
			afterEventId: decoded?.eventId,
			limit: limit + 1,
			executionKinds: query.executionKinds,
		});

		const hasMoreFromSource = records.length > limit;
		const page = records.slice(0, limit);

		const events: ExecutionEventEnvelopeV2[] = [];
		let totalBytes = 0;
		let stoppedByMaxBytes = false;

		for (const record of page) {
			const prepared = await this.prepareSerializedPayload(record);
			const isInline = prepared.serialized.byteLength <= this.inlinePayloadMaxBytes;
			const envelopeBytes = isInline ? prepared.serialized.byteLength : 256;

			if (events.length > 0 && totalBytes + envelopeBytes > query.maxBytes) {
				stoppedByMaxBytes = true;
				break;
			}

			// Write blob only after the event is accepted into the batch to avoid orphan blobs.
			const payload: BoundedPayloadV2 = isInline
				? {
						kind: 'inline',
						value: prepared.value,
						bytes: prepared.serialized.byteLength,
						redacted: true,
					}
				: {
						kind: 'blob_ref',
						ref: await this.blobWriter.writeRedacted({
							executionId: record.executionId,
							eventId: record.eventId,
							bytes: prepared.serialized,
							contentType: 'application/json',
							sha256: createHash('sha256').update(prepared.serialized).digest('hex'),
						}),
					};

			const cursor = encodeExecutionCursor(record.timestamp, record.eventId);
			events.push({
				eventId: record.eventId,
				cursor,
				executionId: record.executionId,
				executionKind: record.executionKind,
				stepKind: record.stepKind,
				round: record.round,
				status: record.status,
				timestamp: record.timestamp,
				securityContext: record.securityContext,
				payload,
			});
			totalBytes += envelopeBytes;
		}

		const lastEvent = events.at(-1);
		return {
			events,
			nextCursor: lastEvent ? lastEvent.cursor : (query.afterCursor ?? null),
			hasMore: stoppedByMaxBytes || hasMoreFromSource,
		};
	}

	private async prepareSerializedPayload(
		record: RawExecutionCursorRecord,
	): Promise<{ value: Record<string, unknown>; serialized: Buffer }> {
		// Invariant: redaction MUST run BEFORE inline serialization or BlobRef write.
		const frozenSecurityContext = deepCloneAndFreeze(record.securityContext);
		const redactedPayload = await this.redactor(record.rawPayload, frozenSecurityContext);

		try {
			const json = JSON.stringify(redactedPayload);
			if (typeof json !== 'string') {
				throw new Error('Non-serializable redacted payload');
			}
			return {
				value: redactedPayload,
				serialized: Buffer.from(json, 'utf8'),
			};
		} catch {
			// Isolate circular or non-serializable payloads so a single poison record cannot stall the cursor.
			const fallback: Record<string, unknown> = { redacted: true, serializationError: true };
			return {
				value: fallback,
				serialized: Buffer.from(JSON.stringify(fallback), 'utf8'),
			};
		}
	}
}
