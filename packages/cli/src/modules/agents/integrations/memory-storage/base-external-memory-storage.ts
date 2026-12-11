import {
	activeLifecycleState,
	droppedLifecycleState,
	estimateObservationTokens,
	hashEpisodicMemoryContent,
	hashEpisodicMemoryEvidence,
	normalizeFlatReflectionActions,
	normalizeObservationLogReflection,
	rankEpisodicMemoryEntries,
	supersededLifecycleState,
	type AgentDbMessage,
	type EpisodicMemoryCaptureCandidate,
	type EpisodicMemoryCaptureKind,
	type EpisodicMemoryCaptureStatus,
	type EpisodicMemoryEntry,
	type EpisodicMemoryEntrySource,
	type EpisodicMemoryReflectionApply,
	type EpisodicMemoryReflectionResult,
	type EpisodicMemoryScope,
	type EpisodicMemorySearchOptions,
	type EpisodicMemoryStatus,
	type EpisodicMemoryTaskLockHandle,
	type JSONObject,
	type MemoryDescriptor,
	type NewEpisodicMemoryCaptureCandidate,
	type NewEpisodicMemoryEntry,
	type NewEpisodicMemoryEntrySourceForEntry,
	type NewObservationLogEntry,
	type ObservationCursor,
	type ObservationLogBatch,
	type ObservationLogBatchCommitResult,
	type ObservationLogEntry,
	type ObservationLogMarker,
	type ObservationLogReadOptions,
	type ObservationLogReflection,
	type ObservationLogReflectionResult,
	type ObservationLogScope,
	type ObservationLogStatus,
	type ObservationLogTaskKind,
	type ObservationLogTaskLockHandle,
	type ObservationResumeState,
	type RetrievedEpisodicMemoryEntry,
	type Thread,
} from '@n8n/agents';
import { UnexpectedError } from '@n8n/errors';
import { nanoid } from 'nanoid';

import type {
	MemoryEntrySourceFilter,
	MemorySourceFacetRow,
} from '../../repositories/agent-memory-entry.repository';
import { isIntegrationMemoryResourceId } from '../../utils/agent-memory-scope';
import {
	decodeEmbedding,
	encodeEmbedding,
	type AgentMemoryEntriesListResult,
	type AgentMemoryStorage,
	type EpisodicMemorySourceWithMessageContext,
	type ExternalMemoryRecordStore,
	type MemoryRecord,
} from './agent-memory-storage.interface';

interface StoredThreadPayload extends Record<string, unknown> {
	resourceId: string;
	title?: string;
	metadata?: Record<string, unknown>;
}

interface StoredMessagePayload extends Record<string, unknown> {
	threadId: string;
	resourceId: string;
	message: AgentDbMessage;
}

interface StoredObservationPayload extends Record<string, unknown> {
	observationScopeId: string;
	marker: ObservationLogMarker;
	text: string;
	parentId: string | null;
	tokenCount: number;
	status: ObservationLogStatus;
	supersededBy: string | null;
}

interface StoredCursorPayload extends Record<string, unknown> {
	observationScopeId: string;
	lastObservedMessageId: string;
	lastObservedAt: string;
	updatedAt: string;
	workingSet?: string | null;
	resumeFromMessageId?: string | null;
	resumeFromAt?: string | null;
	resumeNotes?: string | null;
	lastRequestTokens?: number | null;
	lastModelId?: string | null;
}

interface StoredEpisodicEntryPayload extends Record<string, unknown> {
	resourceId: string;
	content: string;
	contentHash: string;
	status: EpisodicMemoryStatus;
	supersededBy: string | null;
	embeddingBase64?: string;
	embeddingModel?: string;
	metadata?: JSONObject | null;
	lastSeenAt: string;
}

interface StoredEpisodicCandidatePayload extends Record<string, unknown> {
	resourceId: string;
	threadId: string;
	sourceMessageId: string | null;
	runId: string;
	toolCallId: string;
	content: string;
	evidenceText: string;
	kind: EpisodicMemoryCaptureKind;
	status: EpisodicMemoryCaptureStatus;
	attemptCount: number;
}

interface StoredEpisodicSourcePayload extends Record<string, unknown> {
	memoryEntryId: string;
	threadId: string;
	observationId: string | null;
	candidateId: string | null;
	evidenceHash: string;
	evidenceText: string;
}

function episodicWriteScopeId(scope: Pick<EpisodicMemoryScope, 'resourceId' | 'episodic'>): string {
	if (scope.episodic) return scope.episodic.writeScopeId;
	if (isIntegrationMemoryResourceId(scope.resourceId)) {
		throw new UnexpectedError('An integration turn needs a resolved episodic memory scope');
	}
	return scope.resourceId;
}

function episodicWriteScopeIds(scope: EpisodicMemoryScope): string[] {
	const hasOwner = scope.episodic !== undefined || !isIntegrationMemoryResourceId(scope.resourceId);
	return hasOwner ? [episodicWriteScopeId(scope)] : [];
}

function episodicReadScopeIds(scope: EpisodicMemoryScope): string[] {
	if (scope.episodic) return scope.episodic.readScopeIds;
	return isIntegrationMemoryResourceId(scope.resourceId) ? [] : [scope.resourceId];
}

function compareDatesAsc(a: Date, b: Date): number {
	return a.getTime() - b.getTime();
}

function compareEntriesDesc(
	a: { createdAt: Date; id: string },
	b: { createdAt: Date; id: string },
): number {
	const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
	if (timeDiff !== 0) return timeDiff;
	return b.id.localeCompare(a.id);
}

/**
 * Shared implementation of `AgentMemoryStorage` backed by an `ExternalMemoryRecordStore`.
 * Concrete external backends (Postgres, MongoDB, Redis) only implement `ExternalMemoryRecordStore`
 * and connection lifecycle; all three memory layers share the same domain behavior here.
 */
export class BaseExternalMemoryStorage implements AgentMemoryStorage {
	constructor(
		protected readonly agentId: string,
		protected readonly store: ExternalMemoryRecordStore,
		private readonly connectionParams: JSONObject,
	) {}

	readonly episodic: AgentMemoryStorage['episodic'] = {
		getEntriesByContentHashes: async (scope, contentHashes) =>
			await this.getEpisodicEntriesByContentHashes(scope, contentHashes),
		saveEntryWithSources: async (entry, sources) =>
			await this.saveEpisodicEntryWithSources(entry, sources),
		searchEntries: async (scope, _query, opts) => await this.searchEpisodicEntries(scope, opts),
		getEntrySources: async (entryIds) => await this.getEpisodicEntrySources(entryIds),
		applyReflection: async (scope, reflection) =>
			await this.applyEpisodicReflection(scope, reflection),
		enqueueCaptureCandidate: async (candidate) =>
			await this.enqueueEpisodicCaptureCandidate(candidate),
		getPendingCaptureCandidates: async (scope, opts) =>
			await this.getPendingEpisodicCaptureCandidates(scope, opts),
		completeCaptureCandidates: async (ids) => await this.completeEpisodicCaptureCandidates(ids),
		recordCaptureCandidateFailure: async (ids, maxAttempts) =>
			await this.recordEpisodicCaptureCandidateFailure(ids, maxAttempts),
		findSimilarEntries: async (scope, embeddings, opts) =>
			await this.findSimilarEpisodicEntries(scope, embeddings, opts),
		addEntrySources: async (entryId, sources, lastSeenAt) =>
			await this.addEpisodicEntrySources(entryId, sources, lastSeenAt),
		taskLock: {
			acquire: async (scope, opts) => await this.acquireEpisodicTaskLock(scope, opts),
			release: async (handle) => await this.releaseEpisodicTaskLock(handle),
		},
	};

	// ── Thread management ────────────────────────────────────────────────

	async getThread(threadId: string): Promise<Thread | null> {
		const record = await this.store.get<StoredThreadPayload>(this.agentId, 'thread', threadId);
		return record ? this.toThread(record) : null;
	}

	async saveThread(thread: Omit<Thread, 'createdAt' | 'updatedAt'>): Promise<Thread> {
		const now = new Date();
		const existing = await this.store.get<StoredThreadPayload>(this.agentId, 'thread', thread.id);
		if (existing) {
			const mergedMetadata =
				thread.metadata === undefined
					? existing.payload.metadata
					: { ...(existing.payload.metadata ?? {}), ...thread.metadata };
			const updated: MemoryRecord<StoredThreadPayload> = {
				...existing,
				payload: {
					resourceId: existing.payload.resourceId,
					title: thread.title ?? existing.payload.title,
					metadata: mergedMetadata,
				},
				updatedAt: now,
			};
			await this.store.put(updated);
			return this.toThread(updated);
		}

		const created: MemoryRecord<StoredThreadPayload> = {
			agentId: this.agentId,
			recordType: 'thread',
			recordId: thread.id,
			scopeId: thread.resourceId,
			payload: {
				resourceId: thread.resourceId,
				...(thread.title !== undefined && { title: thread.title }),
				...(thread.metadata !== undefined && { metadata: thread.metadata }),
			},
			createdAt: now,
			updatedAt: now,
		};
		await this.store.put(created);
		return this.toThread(created);
	}

	async deleteThread(threadId: string): Promise<void> {
		// Remove messages, observations, cursor, and thread-linked episodic sources.
		const [messages, observations, allSources] = await Promise.all([
			this.store.query<StoredMessagePayload>({
				agentId: this.agentId,
				recordType: 'message',
				scopeId: threadId,
			}),
			this.store.query<StoredObservationPayload>({
				agentId: this.agentId,
				recordType: 'observation',
				scopeId: threadId,
			}),
			this.store.query<StoredEpisodicSourcePayload>({
				agentId: this.agentId,
				recordType: 'episodic_source',
			}),
		]);

		const threadSources = allSources.filter((s) => s.payload.threadId === threadId);
		const affectedEntryIds = [...new Set(threadSources.map((s) => s.payload.memoryEntryId))];

		if (threadSources.length > 0) {
			await this.store.deleteMany(
				this.agentId,
				'episodic_source',
				threadSources.map((s) => s.recordId),
			);
			const deletedSourceIds = new Set(threadSources.map((s) => s.recordId));
			const entriesWithRemainingSources = new Set(
				allSources
					.filter((s) => !deletedSourceIds.has(s.recordId))
					.map((s) => s.payload.memoryEntryId),
			);
			const orphanedEntryIds = affectedEntryIds.filter(
				(id) => !entriesWithRemainingSources.has(id),
			);
			if (orphanedEntryIds.length > 0) {
				await this.store.deleteMany(this.agentId, 'episodic_entry', orphanedEntryIds);
			}
		}

		await Promise.all([
			messages.length > 0
				? this.store.deleteMany(
						this.agentId,
						'message',
						messages.map((m) => m.recordId),
					)
				: Promise.resolve(),
			observations.length > 0
				? this.store.deleteMany(
						this.agentId,
						'observation',
						observations.map((o) => o.recordId),
					)
				: Promise.resolve(),
			this.store.delete(this.agentId, 'observation_cursor', threadId),
			this.store.delete(this.agentId, 'thread', threadId),
		]);
	}

	// ── Message persistence ──────────────────────────────────────────────

	async getMessages(
		threadId: string,
		opts?: { limit?: number; before?: Date; resourceId?: string },
	): Promise<AgentDbMessage[]> {
		const records = await this.store.query<StoredMessagePayload>({
			agentId: this.agentId,
			recordType: 'message',
			scopeId: threadId,
		});

		const filterByResource =
			opts?.resourceId !== undefined && !isIntegrationMemoryResourceId(opts.resourceId);

		let filtered = records.filter((record) => {
			if (filterByResource && record.payload.resourceId !== opts?.resourceId) return false;
			if (opts?.before && record.createdAt >= opts.before) return false;
			return true;
		});

		filtered.sort((a, b) => {
			const diff = compareDatesAsc(a.createdAt, b.createdAt);
			return diff !== 0 ? diff : a.recordId.localeCompare(b.recordId);
		});

		if (opts?.limit !== undefined && filtered.length > opts.limit) {
			filtered = filtered.slice(filtered.length - opts.limit);
		}

		return filtered.map((r) => this.toAgentDbMessage(r));
	}

	async saveMessages(args: Parameters<AgentMemoryStorage['saveMessages']>[0]): Promise<void> {
		if (args.messages.length === 0) return;
		const now = new Date();
		const records: Array<MemoryRecord<StoredMessagePayload>> = args.messages.map((message) => {
			const createdAt =
				message.createdAt instanceof Date ? message.createdAt : new Date(message.createdAt);
			return {
				agentId: this.agentId,
				recordType: 'message',
				recordId: message.id,
				scopeId: args.threadId,
				payload: {
					threadId: args.threadId,
					resourceId: args.resourceId,
					message: { ...message, createdAt },
				},
				createdAt,
				updatedAt: now,
			};
		});
		await this.store.putMany(records);
	}

	async deleteMessages(messageIds: string[]): Promise<void> {
		if (messageIds.length === 0) return;
		await this.store.deleteMany(this.agentId, 'message', messageIds);
	}

	// ── Observation log ──────────────────────────────────────────────────

	async commitObservationLogBatch(
		batch: ObservationLogBatch,
	): Promise<ObservationLogBatchCommitResult> {
		const existingCursor = await this.getCursor(batch.observationScopeId);
		const expectedId = batch.expectedCursor?.lastObservedMessageId ?? null;
		const existingId = existingCursor?.lastObservedMessageId ?? null;
		const expectedUpdated = batch.expectedCursor?.updatedAt.getTime() ?? null;
		const existingUpdated = existingCursor?.updatedAt.getTime() ?? null;

		if (expectedId !== existingId || expectedUpdated !== existingUpdated) {
			return 'stale';
		}

		const now = new Date();
		const generatedIds: string[] = batch.entries.map(() => nanoid());
		const obsRecords: Array<MemoryRecord<StoredObservationPayload>> = batch.entries.map(
			(entry, index) => {
				const parentId =
					entry.parentIndex !== null && entry.parentIndex >= 0
						? (generatedIds[entry.parentIndex] ?? null)
						: null;
				return {
					agentId: this.agentId,
					recordType: 'observation',
					recordId: generatedIds[index],
					scopeId: batch.observationScopeId,
					status: 'active',
					payload: {
						observationScopeId: batch.observationScopeId,
						marker: entry.marker,
						text: entry.text,
						parentId,
						tokenCount: entry.tokenCount,
						...activeLifecycleState(),
					},
					createdAt: entry.createdAt,
					updatedAt: now,
				};
			},
		);

		if (obsRecords.length > 0) {
			await this.store.putMany(obsRecords);
		}
		await this.setCursor(batch.nextCursor);
		return 'committed';
	}

	async appendObservationLogEntries(
		rows: NewObservationLogEntry[],
	): Promise<ObservationLogEntry[]> {
		if (rows.length === 0) return [];
		const now = new Date();
		const records: Array<MemoryRecord<StoredObservationPayload>> = await Promise.all(
			rows.map(async (row) => {
				const id = nanoid();
				const createdAt = row.createdAt ?? now;
				const tokenCount = row.tokenCount ?? (await estimateObservationTokens(row.text));
				return {
					agentId: this.agentId,
					recordType: 'observation',
					recordId: id,
					scopeId: row.observationScopeId,
					status: 'active',
					payload: {
						observationScopeId: row.observationScopeId,
						marker: row.marker,
						text: row.text,
						parentId: row.parentId ?? null,
						tokenCount,
						...activeLifecycleState(),
					},
					createdAt,
					updatedAt: now,
				};
			}),
		);
		await this.store.putMany(records);
		return records.map((r) => this.toObservationLogEntry(r));
	}

	async getActiveObservationLog(
		scope: ObservationLogScope & { limit?: number; order?: 'asc' | 'desc' },
	): Promise<ObservationLogEntry[]> {
		return await this.getObservationLog({ ...scope, status: 'active' });
	}

	async getObservationLog(opts: ObservationLogReadOptions): Promise<ObservationLogEntry[]> {
		const records = await this.store.query<StoredObservationPayload>({
			agentId: this.agentId,
			recordType: 'observation',
			scopeId: opts.observationScopeId,
			...(opts.status !== undefined && { status: opts.status }),
		});

		let filtered = records;
		if (opts.parentId !== undefined) {
			filtered = filtered.filter((r) => r.payload.parentId === opts.parentId);
		}

		filtered.sort((a, b) => {
			const diff = compareDatesAsc(a.createdAt, b.createdAt);
			const cmp = diff !== 0 ? diff : a.recordId.localeCompare(b.recordId);
			return opts.order === 'desc' ? -cmp : cmp;
		});

		if (opts.limit !== undefined) {
			filtered = filtered.slice(0, opts.limit);
		}

		return filtered.map((r) => this.toObservationLogEntry(r));
	}

	async getMessagesForObservationScope(
		observationScopeId: string,
		opts?: { since?: { sinceCreatedAt: Date; sinceMessageId: string } },
	): Promise<AgentDbMessage[]> {
		const messages = await this.getMessages(observationScopeId);
		if (!opts?.since) return messages;
		const { sinceCreatedAt, sinceMessageId } = opts.since;
		const sinceTime = sinceCreatedAt.getTime();
		return messages.filter((msg) => {
			const msgTime = msg.createdAt.getTime();
			if (msgTime > sinceTime) return true;
			if (msgTime === sinceTime && msg.id > sinceMessageId) return true;
			return false;
		});
	}

	async dropObservationLogEntries(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const records = await this.store.query<StoredObservationPayload>({
			agentId: this.agentId,
			recordType: 'observation',
			recordIds: ids,
		});
		if (records.length === 0) return;
		const now = new Date();
		const dropped = droppedLifecycleState();
		await this.store.putMany(
			records.map((r) => ({
				...r,
				status: dropped.status,
				payload: { ...r.payload, ...dropped },
				updatedAt: now,
			})),
		);
	}

	async supersedeObservationLogEntries(ids: string[], supersededBy: string): Promise<void> {
		if (ids.length === 0) return;
		const records = await this.store.query<StoredObservationPayload>({
			agentId: this.agentId,
			recordType: 'observation',
			recordIds: ids,
		});
		if (records.length === 0) return;
		const now = new Date();
		const superseded = supersededLifecycleState(supersededBy);
		await this.store.putMany(
			records.map((r) => ({
				...r,
				status: superseded.status,
				payload: { ...r.payload, ...superseded },
				updatedAt: now,
			})),
		);
	}

	async applyObservationLogReflection(
		scope: ObservationLogScope,
		reflection: ObservationLogReflection,
	): Promise<ObservationLogReflectionResult> {
		const activeEntries = await this.getActiveObservationLog({
			observationScopeId: scope.observationScopeId,
			order: 'asc',
		});
		const normalized = normalizeObservationLogReflection(activeEntries, reflection);

		const inserted = normalized.merge.length
			? await this.appendObservationLogEntries(
					normalized.merge.map((entry) => ({
						observationScopeId: scope.observationScopeId,
						marker: entry.marker,
						text: entry.text,
						parentId: entry.parentId ?? null,
						tokenCount: entry.tokenCount,
						createdAt: entry.createdAt,
					})),
				)
			: [];

		if (normalized.drop.length > 0) {
			await this.dropObservationLogEntries(normalized.drop);
		}

		for (const [index, merge] of normalized.merge.entries()) {
			const replacement = inserted[index];
			if (replacement && merge.supersedes.length > 0) {
				await this.supersedeObservationLogEntries(merge.supersedes, replacement.id);
			}
		}

		return {
			droppedIds: [...normalized.drop],
			supersededIds: normalized.merge.flatMap((entry) => entry.supersedes),
			inserted,
		};
	}

	// ── Observational memory: cursors & resume state ─────────────────────

	async getCursor(observationScopeId: string): Promise<ObservationCursor | null> {
		const record = await this.store.get<StoredCursorPayload>(
			this.agentId,
			'observation_cursor',
			observationScopeId,
		);
		if (!record) return null;
		return {
			observationScopeId: record.payload.observationScopeId,
			lastObservedMessageId: record.payload.lastObservedMessageId,
			lastObservedAt: new Date(record.payload.lastObservedAt),
			updatedAt: new Date(record.payload.updatedAt),
			...(record.payload.workingSet !== undefined &&
				record.payload.workingSet !== null && { workingSet: record.payload.workingSet }),
		};
	}

	async setCursor(cursor: ObservationCursor): Promise<void> {
		const existing = await this.store.get<StoredCursorPayload>(
			this.agentId,
			'observation_cursor',
			cursor.observationScopeId,
		);
		const now = new Date();
		const payload: StoredCursorPayload = {
			...(existing?.payload ?? {}),
			observationScopeId: cursor.observationScopeId,
			lastObservedMessageId: cursor.lastObservedMessageId,
			lastObservedAt: cursor.lastObservedAt.toISOString(),
			updatedAt: cursor.updatedAt.toISOString(),
			...(cursor.workingSet !== undefined && { workingSet: cursor.workingSet }),
		};
		await this.store.put({
			agentId: this.agentId,
			recordType: 'observation_cursor',
			recordId: cursor.observationScopeId,
			scopeId: cursor.observationScopeId,
			payload,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		});
	}

	async getResumeState(observationScopeId: string): Promise<ObservationResumeState | null> {
		const record = await this.store.get<StoredCursorPayload>(
			this.agentId,
			'observation_cursor',
			observationScopeId,
		);
		if (!record) return null;
		const { resumeFromMessageId, resumeFromAt, resumeNotes, lastRequestTokens, lastModelId } =
			record.payload;
		const resumeFrom =
			resumeFromMessageId && resumeFromAt
				? { lastObservedMessageId: resumeFromMessageId, lastObservedAt: new Date(resumeFromAt) }
				: null;
		return {
			observationScopeId,
			resumeFrom,
			resumeNotes: resumeNotes ?? null,
			lastRequestTokens: lastRequestTokens ?? null,
			lastModelId: lastModelId ?? null,
		};
	}

	async saveResumeState(state: ObservationResumeState): Promise<void> {
		const existing = await this.store.get<StoredCursorPayload>(
			this.agentId,
			'observation_cursor',
			state.observationScopeId,
		);
		if (!existing) return;
		await this.store.put({
			...existing,
			payload: {
				...existing.payload,
				resumeFromMessageId: state.resumeFrom?.lastObservedMessageId ?? null,
				resumeFromAt: state.resumeFrom?.lastObservedAt.toISOString() ?? null,
				resumeNotes: state.resumeNotes,
				lastRequestTokens: state.lastRequestTokens,
				lastModelId: state.lastModelId,
			},
			// Preserve payload.updatedAt so Observer CAS check stays consistent.
			updatedAt: existing.updatedAt,
		});
	}

	// ── Observation log: locks ───────────────────────────────────────────

	async acquireObservationLogTaskLock(
		observationScopeId: string,
		taskKind: ObservationLogTaskKind,
		opts: { ttlMs: number; holderId: string },
	): Promise<ObservationLogTaskLockHandle | null> {
		const result = await this.store.acquireLock({
			agentId: this.agentId,
			lockKey: `obs:${observationScopeId}:${taskKind}`,
			holderId: opts.holderId,
			ttlMs: opts.ttlMs,
		});
		if (!result) return null;
		return {
			observationScopeId,
			taskKind,
			holderId: opts.holderId,
			heldUntil: result.heldUntil,
		};
	}

	async releaseObservationLogTaskLock(handle: ObservationLogTaskLockHandle): Promise<void> {
		await this.store.releaseLock({
			agentId: this.agentId,
			lockKey: `obs:${handle.observationScopeId}:${handle.taskKind}`,
			holderId: handle.holderId,
		});
	}

	// ── Episodic memory ──────────────────────────────────────────────────

	private async acquireEpisodicTaskLock(
		scope: EpisodicMemoryScope,
		opts: { ttlMs: number; holderId: string },
	): Promise<EpisodicMemoryTaskLockHandle | null> {
		const resourceId = episodicWriteScopeId(scope);
		const result = await this.store.acquireLock({
			agentId: this.agentId,
			lockKey: `episodic:${resourceId}`,
			holderId: opts.holderId,
			ttlMs: opts.ttlMs,
		});
		if (!result) return null;
		return { resourceId, holderId: opts.holderId, heldUntil: result.heldUntil };
	}

	private async releaseEpisodicTaskLock(handle: EpisodicMemoryTaskLockHandle): Promise<void> {
		await this.store.releaseLock({
			agentId: this.agentId,
			lockKey: `episodic:${handle.resourceId}`,
			holderId: handle.holderId,
		});
	}

	private async enqueueEpisodicCaptureCandidate(
		candidate: NewEpisodicMemoryCaptureCandidate,
	): Promise<EpisodicMemoryCaptureCandidate> {
		const resourceId = episodicWriteScopeId(candidate);
		const existing = await this.store.query<StoredEpisodicCandidatePayload>({
			agentId: this.agentId,
			recordType: 'episodic_candidate',
			scopeId: resourceId,
		});
		const duplicate = existing.find(
			(r) => r.payload.runId === candidate.runId && r.payload.toolCallId === candidate.toolCallId,
		);
		if (duplicate) return this.toEpisodicCaptureCandidate(duplicate);

		const now = new Date();
		const id = nanoid();
		const record: MemoryRecord<StoredEpisodicCandidatePayload> = {
			agentId: this.agentId,
			recordType: 'episodic_candidate',
			recordId: id,
			scopeId: resourceId,
			status: 'pending',
			payload: {
				resourceId,
				threadId: candidate.threadId,
				sourceMessageId: candidate.sourceMessageId,
				runId: candidate.runId,
				toolCallId: candidate.toolCallId,
				content: candidate.content,
				evidenceText: candidate.evidenceText,
				kind: candidate.kind,
				status: 'pending',
				attemptCount: 0,
			},
			createdAt: now,
			updatedAt: now,
		};
		await this.store.put(record);
		return this.toEpisodicCaptureCandidate(record);
	}

	private async getPendingEpisodicCaptureCandidates(
		scope: EpisodicMemoryScope,
		opts?: { limit?: number },
	): Promise<EpisodicMemoryCaptureCandidate[]> {
		const resourceId = episodicWriteScopeId(scope);
		const records = await this.store.query<StoredEpisodicCandidatePayload>({
			agentId: this.agentId,
			recordType: 'episodic_candidate',
			scopeId: resourceId,
			status: 'pending',
		});
		records.sort((a, b) => {
			const diff = compareDatesAsc(a.createdAt, b.createdAt);
			return diff !== 0 ? diff : a.recordId.localeCompare(b.recordId);
		});
		const limit = opts?.limit ?? 100;
		return records.slice(0, limit).map((r) => this.toEpisodicCaptureCandidate(r));
	}

	private async completeEpisodicCaptureCandidates(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const records = await this.store.query<StoredEpisodicCandidatePayload>({
			agentId: this.agentId,
			recordType: 'episodic_candidate',
			recordIds: ids,
		});
		const now = new Date();
		const updates = records
			.filter((r) => r.payload.status === 'pending')
			.map((r) => ({
				...r,
				status: 'completed',
				payload: { ...r.payload, status: 'completed' as const },
				updatedAt: now,
			}));
		if (updates.length > 0) await this.store.putMany(updates);
	}

	private async recordEpisodicCaptureCandidateFailure(
		ids: string[],
		maxAttempts: number,
	): Promise<void> {
		if (ids.length === 0) return;
		const records = await this.store.query<StoredEpisodicCandidatePayload>({
			agentId: this.agentId,
			recordType: 'episodic_candidate',
			recordIds: ids,
		});
		const now = new Date();
		const updates = records
			.filter((r) => r.payload.status === 'pending')
			.map((r) => {
				const attemptCount = r.payload.attemptCount + 1;
				const status: EpisodicMemoryCaptureStatus =
					attemptCount >= maxAttempts ? 'failed' : 'pending';
				return {
					...r,
					status,
					payload: { ...r.payload, attemptCount, status },
					updatedAt: now,
				};
			});
		if (updates.length > 0) await this.store.putMany(updates);
	}

	private async getEpisodicEntriesByContentHashes(
		scope: EpisodicMemoryScope,
		contentHashes: string[],
	): Promise<EpisodicMemoryEntry[]> {
		if (contentHashes.length === 0) return [];
		const hashSet = new Set(contentHashes);
		const records = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			scopeId: episodicWriteScopeId(scope),
		});
		return records
			.filter((r) => hashSet.has(r.payload.contentHash))
			.map((r) => this.toEpisodicEntry(r));
	}

	private async saveEpisodicEntryWithSources(
		entry: NewEpisodicMemoryEntry,
		sources: NewEpisodicMemoryEntrySourceForEntry[],
	): Promise<EpisodicMemoryEntry | null> {
		const resourceId = episodicWriteScopeId(entry);
		const candidateIds = sources.flatMap((s) => (s.candidateId ? [s.candidateId] : []));
		if (candidateIds.length > 0) {
			const candidates = await this.store.query<StoredEpisodicCandidatePayload>({
				agentId: this.agentId,
				recordType: 'episodic_candidate',
				recordIds: candidateIds,
			});
			if (candidates.some((c) => c.payload.status === 'deleted')) {
				return null;
			}
		}

		const contentHash = entry.contentHash ?? hashEpisodicMemoryContent(entry.content);
		const now = new Date();
		const createdAt = entry.createdAt ?? now;
		const lastSeenAt = entry.lastSeenAt ?? createdAt;

		// Upsert by (resourceId, contentHash)
		const existingRecords = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			scopeId: resourceId,
		});
		const existing = existingRecords.find((r) => r.payload.contentHash === contentHash);

		let savedRecord: MemoryRecord<StoredEpisodicEntryPayload>;
		if (existing) {
			if (existing.payload.status === 'deleted') return null;
			savedRecord = {
				...existing,
				status: 'active',
				payload: {
					...existing.payload,
					content: entry.content,
					status: 'active',
					supersededBy: null,
					...(entry.embedding ? { embeddingBase64: encodeEmbedding(entry.embedding) } : {}),
					...(entry.embeddingModel ? { embeddingModel: entry.embeddingModel } : {}),
					...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
					lastSeenAt: lastSeenAt.toISOString(),
				},
				updatedAt: now,
			};
		} else {
			const id = nanoid();
			savedRecord = {
				agentId: this.agentId,
				recordType: 'episodic_entry',
				recordId: id,
				scopeId: resourceId,
				status: 'active',
				payload: {
					resourceId,
					content: entry.content,
					contentHash,
					status: 'active',
					supersededBy: null,
					...(entry.embedding ? { embeddingBase64: encodeEmbedding(entry.embedding) } : {}),
					...(entry.embeddingModel ? { embeddingModel: entry.embeddingModel } : {}),
					metadata: entry.metadata ?? null,
					lastSeenAt: lastSeenAt.toISOString(),
				},
				createdAt,
				updatedAt: now,
			};
		}

		await this.store.put(savedRecord);
		await this.persistEntrySources(savedRecord.recordId, sources);
		if (candidateIds.length > 0) {
			await this.completeEpisodicCaptureCandidates(candidateIds);
		}
		return this.toEpisodicEntry(savedRecord);
	}

	private async addEpisodicEntrySources(
		entryId: string,
		sources: NewEpisodicMemoryEntrySourceForEntry[],
		lastSeenAt: Date,
	): Promise<EpisodicMemoryEntry | null> {
		const existing = await this.store.get<StoredEpisodicEntryPayload>(
			this.agentId,
			'episodic_entry',
			entryId,
		);
		if (!existing || existing.payload.status !== 'active') return null;

		const candidateIds = sources.flatMap((s) => (s.candidateId ? [s.candidateId] : []));
		if (candidateIds.length > 0) {
			const candidates = await this.store.query<StoredEpisodicCandidatePayload>({
				agentId: this.agentId,
				recordType: 'episodic_candidate',
				recordIds: candidateIds,
			});
			if (candidates.some((c) => c.payload.status === 'deleted')) {
				return null;
			}
		}

		await this.persistEntrySources(entryId, sources);
		const now = new Date();
		const updated: MemoryRecord<StoredEpisodicEntryPayload> = {
			...existing,
			payload: { ...existing.payload, lastSeenAt: lastSeenAt.toISOString() },
			updatedAt: now,
		};
		await this.store.put(updated);
		if (candidateIds.length > 0) {
			await this.completeEpisodicCaptureCandidates(candidateIds);
		}
		return this.toEpisodicEntry(updated);
	}

	private async persistEntrySources(
		memoryEntryId: string,
		sources: NewEpisodicMemoryEntrySourceForEntry[],
	): Promise<void> {
		if (sources.length === 0) return;
		const existing = await this.store.query<StoredEpisodicSourcePayload>({
			agentId: this.agentId,
			recordType: 'episodic_source',
			scopeId: memoryEntryId,
		});
		const existingKeys = new Set(
			existing.map(
				(s) =>
					`${s.payload.observationId ?? ''}|${s.payload.candidateId ?? ''}|${s.payload.evidenceHash}`,
			),
		);
		const now = new Date();
		const toInsert: Array<MemoryRecord<StoredEpisodicSourcePayload>> = [];
		for (const source of sources) {
			const evidenceHash = hashEpisodicMemoryEvidence(source.evidenceText);
			const observationId = source.observationId ?? null;
			const candidateId = source.candidateId ?? null;
			const key = `${observationId ?? ''}|${candidateId ?? ''}|${evidenceHash}`;
			if (existingKeys.has(key)) continue;
			existingKeys.add(key);
			toInsert.push({
				agentId: this.agentId,
				recordType: 'episodic_source',
				recordId: nanoid(),
				scopeId: memoryEntryId,
				payload: {
					memoryEntryId,
					threadId: source.threadId,
					observationId,
					candidateId,
					evidenceHash,
					evidenceText: source.evidenceText,
				},
				createdAt: source.createdAt ?? now,
				updatedAt: now,
			});
		}
		if (toInsert.length > 0) {
			await this.store.putMany(toInsert);
		}
	}

	private async searchEpisodicEntries(
		scope: EpisodicMemoryScope,
		opts?: EpisodicMemorySearchOptions,
	): Promise<RetrievedEpisodicMemoryEntry[]> {
		const resourceIds = opts?.writeScopeOnly
			? episodicWriteScopeIds(scope)
			: episodicReadScopeIds(scope);
		const entries = await this.loadEpisodicEntriesForRanking(
			resourceIds,
			opts?.includeStatuses ?? ['active'],
		);
		return rankEpisodicMemoryEntries(entries, opts);
	}

	private async findSimilarEpisodicEntries(
		scope: EpisodicMemoryScope,
		embeddings: Array<ArrayLike<number>>,
		opts: Pick<EpisodicMemorySearchOptions, 'topK' | 'minSimilarity'>,
	): Promise<RetrievedEpisodicMemoryEntry[][]> {
		const entries = await this.loadEpisodicEntriesForRanking(episodicWriteScopeIds(scope), [
			'active',
		]);
		return embeddings.map((queryEmbedding) =>
			rankEpisodicMemoryEntries(entries, { ...opts, queryEmbedding }),
		);
	}

	private async loadEpisodicEntriesForRanking(
		resourceIds: string[],
		statuses: EpisodicMemoryStatus[],
	): Promise<EpisodicMemoryEntry[]> {
		if (resourceIds.length === 0 || statuses.length === 0) return [];
		const records = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			scopeIds: resourceIds,
			statuses,
		});
		const newestByContent = new Map<string, EpisodicMemoryEntry>();
		for (const record of records) {
			const entry = this.toEpisodicEntry(record);
			const key = `${entry.status}\n${entry.contentHash}`;
			const seen = newestByContent.get(key);
			if (!seen || entry.lastSeenAt > seen.lastSeenAt) {
				newestByContent.set(key, entry);
			}
		}
		return [...newestByContent.values()];
	}

	private async getEpisodicEntrySources(entryIds: string[]): Promise<EpisodicMemoryEntrySource[]> {
		if (entryIds.length === 0) return [];
		const records = await this.store.query<StoredEpisodicSourcePayload>({
			agentId: this.agentId,
			recordType: 'episodic_source',
			scopeIds: entryIds,
		});
		records.sort((a, b) => {
			const diff = compareDatesAsc(a.createdAt, b.createdAt);
			return diff !== 0 ? diff : a.recordId.localeCompare(b.recordId);
		});
		return records.map((r) => this.toEpisodicEntrySource(r));
	}

	private async applyEpisodicReflection(
		scope: EpisodicMemoryScope,
		reflection: EpisodicMemoryReflectionApply,
	): Promise<EpisodicMemoryReflectionResult> {
		const resourceId = episodicWriteScopeId(scope);
		const activeRecords = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			scopeId: resourceId,
			status: 'active',
		});
		const normalized = normalizeFlatReflectionActions({
			activeIds: activeRecords.map((r) => r.recordId),
			drop: reflection.drop,
			merge: reflection.merge,
			normalizeMerge: (merge, supersedes) => ({ ...merge, supersedes }),
		});
		const now = new Date();

		const inserted: EpisodicMemoryEntry[] = [];
		const supersededIds: string[] = [];

		for (const merge of normalized.merge) {
			const saved = await this.saveEpisodicEntryWithSources(
				{
					...merge.entry,
					resourceId,
					createdAt: merge.entry.createdAt ?? now,
					lastSeenAt: merge.entry.lastSeenAt ?? now,
				},
				merge.sources ?? [],
			);
			if (!saved) continue;
			inserted.push(saved);

			const toSupersede = merge.supersedes.filter((id) => id !== saved.id);
			if (toSupersede.length > 0) {
				const targets = activeRecords.filter((r) => toSupersede.includes(r.recordId));
				const state = supersededLifecycleState(saved.id);
				await this.store.putMany(
					targets.map((r) => ({
						...r,
						status: state.status,
						payload: { ...r.payload, ...state },
						updatedAt: now,
					})),
				);
				supersededIds.push(...targets.map((r) => r.recordId));
			}
		}

		const droppedIds: string[] = [];
		if (normalized.drop.length > 0) {
			const dropSet = new Set(normalized.drop);
			const targets = activeRecords.filter((r) => dropSet.has(r.recordId));
			const state = droppedLifecycleState();
			await this.store.putMany(
				targets.map((r) => ({
					...r,
					status: state.status,
					payload: { ...r.payload, ...state },
					updatedAt: now,
				})),
			);
			droppedIds.push(...targets.map((r) => r.recordId));
		}

		return { droppedIds, supersededIds, inserted };
	}

	// ── Knowledge tab / management API ───────────────────────────────────

	async listActiveEpisodicEntries(opts: {
		limit: number;
		cursor?: { createdAt: Date; id: string };
		filter?: MemoryEntrySourceFilter;
	}): Promise<AgentMemoryEntriesListResult> {
		const records = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			status: 'active',
		});

		let entries = records.map((r) => this.toEpisodicEntry(r));
		if (opts.filter) {
			entries = entries.filter((entry) => this.matchesSourceFilter(entry, opts.filter!));
		}

		entries.sort(compareEntriesDesc);
		const total = entries.length;

		let paged = entries;
		if (opts.cursor) {
			const cursorTime = opts.cursor.createdAt.getTime();
			const cursorId = opts.cursor.id;
			paged = entries.filter((e) => {
				const t = e.createdAt.getTime();
				return t < cursorTime || (t === cursorTime && e.id.localeCompare(cursorId) < 0);
			});
		}

		const hasMore = paged.length > opts.limit;
		return {
			entries: paged.slice(0, opts.limit),
			total,
			hasMore,
		};
	}

	async getEpisodicSourceFacetRows(): Promise<MemorySourceFacetRow[]> {
		const records = await this.store.query<StoredEpisodicEntryPayload>({
			agentId: this.agentId,
			recordType: 'episodic_entry',
			status: 'active',
		});
		const distinctResourceIds = [...new Set(records.map((r) => r.payload.resourceId))];
		return distinctResourceIds.map((resourceId) => ({
			resourceId,
			integrationType: null,
			conversationKind: null,
			channelId: null,
			channelName: null,
			teamId: null,
			teamName: null,
			authorId: null,
			authorName: null,
		}));
	}

	async getEntrySourcesWithMessageContext(
		entryIds: string[],
	): Promise<EpisodicMemorySourceWithMessageContext[]> {
		return await this.getEpisodicEntrySources(entryIds);
	}

	async markEpisodicEntryDeleted(entryId: string): Promise<boolean> {
		const existing = await this.store.get<StoredEpisodicEntryPayload>(
			this.agentId,
			'episodic_entry',
			entryId,
		);
		if (!existing || existing.payload.status === 'deleted') return false;
		await this.store.put({
			...existing,
			status: 'deleted',
			payload: { ...existing.payload, status: 'deleted', supersededBy: null },
			updatedAt: new Date(),
		});
		return true;
	}

	async deleteEpisodicCaptureCandidate(captureId: string): Promise<boolean> {
		const existing = await this.store.get<StoredEpisodicCandidatePayload>(
			this.agentId,
			'episodic_candidate',
			captureId,
		);
		if (!existing || existing.payload.status === 'deleted') return false;
		await this.store.put({
			...existing,
			status: 'deleted',
			payload: { ...existing.payload, status: 'deleted' },
			updatedAt: new Date(),
		});

		// Also mark any episodic entry sourced solely from this candidate as deleted.
		const allSources = await this.store.query<StoredEpisodicSourcePayload>({
			agentId: this.agentId,
			recordType: 'episodic_source',
		});
		const matchingSources = allSources.filter((s) => s.payload.candidateId === captureId);
		for (const source of matchingSources) {
			await this.markEpisodicEntryDeleted(source.payload.memoryEntryId);
		}
		return true;
	}

	// ── Lifecycle & descriptor ───────────────────────────────────────────

	async close(): Promise<void> {
		await this.store.close();
	}

	describe(): MemoryDescriptor {
		return {
			name: this.store.backendName,
			constructorName: this.constructor.name,
			connectionParams: this.connectionParams,
		};
	}

	// ── Converters & helpers ─────────────────────────────────────────────

	private matchesSourceFilter(
		entry: EpisodicMemoryEntry,
		filter: MemoryEntrySourceFilter,
	): boolean {
		if (filter.resourceIds && !filter.resourceIds.includes(entry.resourceId)) {
			return false;
		}
		if (
			filter.resourceIdPrefixes &&
			!filter.resourceIdPrefixes.some((prefix) => entry.resourceId.startsWith(prefix))
		) {
			return false;
		}
		if (
			filter.integration &&
			!filter.integration.resourceIdPrefixes.some((prefix) => entry.resourceId.startsWith(prefix))
		) {
			return false;
		}
		return true;
	}

	private toThread(record: MemoryRecord<StoredThreadPayload>): Thread {
		return {
			id: record.recordId,
			resourceId: record.payload.resourceId,
			title: record.payload.title,
			metadata: record.payload.metadata,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		};
	}

	private toAgentDbMessage(record: MemoryRecord<StoredMessagePayload>): AgentDbMessage {
		return {
			...record.payload.message,
			id: record.recordId,
			createdAt: record.createdAt,
		};
	}

	private toObservationLogEntry(
		record: MemoryRecord<StoredObservationPayload>,
	): ObservationLogEntry {
		return {
			id: record.recordId,
			observationScopeId: record.payload.observationScopeId,
			marker: record.payload.marker,
			text: record.payload.text,
			parentId: record.payload.parentId,
			tokenCount: record.payload.tokenCount,
			status: record.payload.status,
			supersededBy: record.payload.supersededBy,
			createdAt: record.createdAt,
		};
	}

	private toEpisodicEntry(record: MemoryRecord<StoredEpisodicEntryPayload>): EpisodicMemoryEntry {
		return {
			id: record.recordId,
			resourceId: record.payload.resourceId,
			content: record.payload.content,
			contentHash: record.payload.contentHash,
			status: record.payload.status,
			supersededBy: record.payload.supersededBy,
			...(record.payload.embeddingBase64
				? { embedding: decodeEmbedding(record.payload.embeddingBase64) }
				: {}),
			...(record.payload.embeddingModel ? { embeddingModel: record.payload.embeddingModel } : {}),
			metadata: record.payload.metadata ?? null,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
			lastSeenAt: new Date(record.payload.lastSeenAt),
		};
	}

	private toEpisodicCaptureCandidate(
		record: MemoryRecord<StoredEpisodicCandidatePayload>,
	): EpisodicMemoryCaptureCandidate {
		return {
			id: record.recordId,
			resourceId: record.payload.resourceId,
			threadId: record.payload.threadId,
			sourceMessageId: record.payload.sourceMessageId,
			runId: record.payload.runId,
			toolCallId: record.payload.toolCallId,
			content: record.payload.content,
			evidenceText: record.payload.evidenceText,
			kind: record.payload.kind,
			status: record.payload.status,
			attemptCount: record.payload.attemptCount,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		};
	}

	private toEpisodicEntrySource(
		record: MemoryRecord<StoredEpisodicSourcePayload>,
	): EpisodicMemoryEntrySource {
		const base = {
			id: record.recordId,
			memoryEntryId: record.payload.memoryEntryId,
			threadId: record.payload.threadId,
			evidenceText: record.payload.evidenceText,
			createdAt: record.createdAt,
		};
		if (record.payload.observationId) {
			return { ...base, observationId: record.payload.observationId };
		}
		if (record.payload.candidateId) {
			return { ...base, candidateId: record.payload.candidateId };
		}
		throw new UnexpectedError('Episodic memory entry source has no provenance');
	}
}
