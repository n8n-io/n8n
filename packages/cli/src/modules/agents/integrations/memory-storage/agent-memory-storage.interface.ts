import type {
	AgentDbMessage,
	BuiltEpisodicMemoryCaptureStore,
	BuiltMemory,
	BuiltObservationLogStore,
	BuiltObservationLogTaskLockStore,
	BuiltObservationResumeStore,
	EpisodicMemoryEntry,
	EpisodicMemoryEntrySource,
	ObservationCursor,
} from '@n8n/agents';
import type { AgentMessageAuthor } from '@n8n/api-types';

import type { AgentMessageOrigin } from '../../entities/agent-message.entity';
import type {
	MemoryEntrySourceFilter,
	MemorySourceFacetRow,
} from '../../repositories/agent-memory-entry.repository';

export type EpisodicMemorySourceWithMessageContext = EpisodicMemoryEntrySource & {
	author?: AgentMessageAuthor;
	origin?: AgentMessageOrigin;
};

export interface AgentMemoryEntriesListResult {
	entries: EpisodicMemoryEntry[];
	total: number;
	hasMore: boolean;
}

/**
 * Unified contract implemented by every Agent memory storage backend (built-in n8n DB,
 * Postgres, MongoDB, Redis, or future backends). Combines the `@n8n/agents` runtime
 * memory interfaces with the management operations used by the Knowledge tab API.
 */
export interface AgentMemoryStorage
	extends Omit<BuiltMemory, 'episodic'>,
		BuiltObservationLogStore,
		BuiltObservationLogTaskLockStore,
		BuiltObservationResumeStore,
		BuiltEpisodicMemoryCaptureStore {
	// --- Observation cursor & message helpers ---
	getCursor(observationScopeId: string): Promise<ObservationCursor | null>;
	setCursor(cursor: ObservationCursor): Promise<void>;
	getMessagesForObservationScope(
		observationScopeId: string,
		opts?: { since?: { sinceCreatedAt: Date; sinceMessageId: string } },
	): Promise<AgentDbMessage[]>;

	// --- Knowledge tab / management API ---
	listActiveEpisodicEntries(opts: {
		limit: number;
		cursor?: { createdAt: Date; id: string };
		filter?: MemoryEntrySourceFilter;
	}): Promise<AgentMemoryEntriesListResult>;
	getEpisodicSourceFacetRows(): Promise<MemorySourceFacetRow[]>;
	getEntrySourcesWithMessageContext(
		entryIds: string[],
	): Promise<EpisodicMemorySourceWithMessageContext[]>;
	markEpisodicEntryDeleted(entryId: string): Promise<boolean>;
	deleteEpisodicCaptureCandidate(captureId: string): Promise<boolean>;
}

/**
 * Record types persisted inside an external single-table / single-collection / key-prefix
 * memory store. Each record is scoped by `(agentId, recordType, recordId)`.
 */
export type MemoryRecordType =
	| 'thread'
	| 'message'
	| 'observation'
	| 'observation_cursor'
	| 'episodic_entry'
	| 'episodic_candidate'
	| 'episodic_source';

export interface MemoryRecord<TPayload extends Record<string, unknown> = Record<string, unknown>> {
	agentId: string;
	recordType: MemoryRecordType;
	recordId: string;
	scopeId: string;
	status?: string | null;
	payload: TPayload;
	createdAt: Date;
	updatedAt: Date;
}

export interface MemoryRecordQuery {
	agentId: string;
	recordType: MemoryRecordType;
	scopeId?: string;
	scopeIds?: string[];
	recordIds?: string[];
	status?: string;
	statuses?: string[];
}

export interface MemoryLockAcquireOptions {
	agentId: string;
	lockKey: string;
	holderId: string;
	ttlMs: number;
}

export interface MemoryLockReleaseOptions {
	agentId: string;
	lockKey: string;
	holderId: string;
}

/**
 * Low-level persistence primitive that external memory backends (Postgres, MongoDB, Redis)
 * implement. `BaseExternalMemoryStorage` builds the full `AgentMemoryStorage` semantics
 * (threads, messages, observational memory, episodic memory, Knowledge tab queries) on top.
 */
export interface ExternalMemoryRecordStore {
	readonly backendName: string;

	get<TPayload extends Record<string, unknown>>(
		agentId: string,
		recordType: MemoryRecordType,
		recordId: string,
	): Promise<MemoryRecord<TPayload> | null>;

	put<TPayload extends Record<string, unknown>>(record: MemoryRecord<TPayload>): Promise<void>;

	putMany<TPayload extends Record<string, unknown>>(
		records: Array<MemoryRecord<TPayload>>,
	): Promise<void>;

	delete(agentId: string, recordType: MemoryRecordType, recordId: string): Promise<boolean>;

	deleteMany(agentId: string, recordType: MemoryRecordType, recordIds: string[]): Promise<void>;

	query<TPayload extends Record<string, unknown>>(
		query: MemoryRecordQuery,
	): Promise<Array<MemoryRecord<TPayload>>>;

	acquireLock(opts: MemoryLockAcquireOptions): Promise<{ heldUntil: Date } | null>;

	releaseLock(opts: MemoryLockReleaseOptions): Promise<void>;

	close(): Promise<void>;
}

/** Encode a Float32Array embedding compactly for JSON/JSONB storage. */
export function encodeEmbedding(embedding: Float32Array | ArrayLike<number>): string {
	const float32 =
		embedding instanceof Float32Array ? embedding : new Float32Array(Array.from(embedding));
	return Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength).toString('base64');
}

/** Decode a base64 Float32Array embedding back to a Float32Array. */
export function decodeEmbedding(encoded: string): Float32Array {
	const buf = Buffer.from(encoded, 'base64');
	const copy = new Uint8Array(buf.byteLength);
	copy.set(buf);
	return new Float32Array(copy.buffer);
}
