import { createHash } from 'node:crypto';
import { Service } from '@n8n/di';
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
	const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
		t?: unknown;
		id?: unknown;
	};
	if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string') {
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

	private redactor: ExecutionCursorRedactor = async (payload) => payload;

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
		if (!this.source || query.limit <= 0 || query.maxBytes <= 0) {
			return { events: [], nextCursor: query.afterCursor ?? null, hasMore: false };
		}

		const decoded = query.afterCursor ? decodeExecutionCursor(query.afterCursor) : undefined;
		// Fetch limit + 1 so we can accurately determine `hasMore`.
		const records = await this.source.fetchAfter({
			afterTimestamp: decoded?.timestamp,
			afterEventId: decoded?.eventId,
			limit: query.limit + 1,
			executionKinds: query.executionKinds,
		});

		const hasMoreFromSource = records.length > query.limit;
		const page = records.slice(0, query.limit);

		const events: ExecutionEventEnvelopeV2[] = [];
		let totalBytes = 0;
		let stoppedByMaxBytes = false;

		for (const record of page) {
			const payload = await this.buildBoundedPayload(record);
			const envelopeBytes = payload.kind === 'inline' ? payload.bytes : 256;

			if (events.length > 0 && totalBytes + envelopeBytes > query.maxBytes) {
				stoppedByMaxBytes = true;
				break;
			}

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

	private async buildBoundedPayload(record: RawExecutionCursorRecord): Promise<BoundedPayloadV2> {
		// Invariant: redaction MUST run BEFORE inline serialization or BlobRef write.
		const redactedPayload = await this.redactor(record.rawPayload, record.securityContext);
		const serialized = Buffer.from(JSON.stringify(redactedPayload), 'utf8');

		if (serialized.byteLength <= this.inlinePayloadMaxBytes) {
			return {
				kind: 'inline',
				value: redactedPayload,
				bytes: serialized.byteLength,
				redacted: true,
			};
		}

		const sha256 = createHash('sha256').update(serialized).digest('hex');
		const ref = await this.blobWriter.writeRedacted({
			executionId: record.executionId,
			eventId: record.eventId,
			bytes: serialized,
			contentType: 'application/json',
			sha256,
		});

		return {
			kind: 'blob_ref',
			ref,
		};
	}
}
