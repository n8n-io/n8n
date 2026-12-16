import type { EmbeddingModel } from 'ai';

import type {
	AgentExecutionCounter,
	ModelConfig,
	SerializableAgentState,
	TokenUsage,
} from './agent';
import type { AgentDbMessage } from './message';
import type {
	BuiltObservationLogStore,
	ObservationLogObserveFn,
	ObservationLogReflectFn,
} from './observation-log';
import type { JSONObject } from '../utils/json';

/**
 * Serializable descriptor returned by BuiltMemory.describe().
 * Contains enough information to reconstruct the backend from a schema without exposing secrets.
 */
export interface MemoryDescriptor<TParams extends JSONObject = JSONObject> {
	/** Backend name (e.g. 'n8n', 'memory'). Used as key in memoryRegistry. */
	name: string;
	/** Constructor name (e.g. 'N8nMemory', 'InMemoryMemory'). Used to construct the backend. */
	constructorName: string;
	/** Non-secret, serializable connection parameters. CredentialConfig refs are safe to store. */
	connectionParams: TParams | null;
}

export interface Thread {
	id: string;
	resourceId: string; // The user/entity this thread belongs to
	title?: string;
	createdAt: Date;
	updatedAt: Date;
	metadata?: Record<string, unknown>;
}

export interface BuiltMemory {
	// --- Thread management ---
	getThread(threadId: string): Promise<Thread | null>;
	saveThread(thread: Omit<Thread, 'createdAt' | 'updatedAt'>): Promise<Thread>;
	deleteThread(threadId: string): Promise<void>;
	// --- Message persistence ---
	getMessages(
		threadId: string,
		opts?: {
			limit?: number; // last N messages
			before?: Date; // pagination cursor
			resourceId?: string; // per-resource isolation for shared threads
		},
	): Promise<AgentDbMessage[]>;
	/**
	 * Upsert messages into a thread by `id`: insert messages with a new `id`, and replace
	 * in place (preserving position) any whose `id` already exists. Implementations MUST be
	 * idempotent on `id` — the runtime persists a turn's input eagerly (so it survives an
	 * aborted or abandoned-HITL turn) and again at end of turn, so the same message id is
	 * saved more than once; an append-only backend would duplicate it. Each entry must be a
	 * full {@link AgentDbMessage}: stable string `id` and `createdAt` (the runtime sets both
	 * when messages pass through its internal list). Custom backends must persist and return
	 * those fields from `getMessages` so ordering, pagination (`before` / limit), and filters
	 * stay consistent; when both a column and serialized JSON exist, treat the stored sort
	 * key / column as authoritative for `createdAt` on load.
	 */
	saveMessages(args: {
		threadId: string;
		resourceId: string;
		messages: AgentDbMessage[];
		/** Host context for linking persisted messages to the current run. */
		hostMetadata?: JSONObject;
	}): Promise<void>;
	deleteMessages(messageIds: string[]): Promise<void>;
	// --- Episodic memory (optional — runtime handles extraction and embeddings) ---
	episodic?: EpisodicMemoryMethods;
	// --- Lifecycle (optional) ---
	/** Close the connection pool / release resources. No-op for in-memory backends. */
	close?(): Promise<void>;
	/** Return a serializable descriptor of this backend for schema persistence. */
	describe(): MemoryDescriptor;
}

/** `deleted` marks entries a user deleted; `dropped` marks entries the agent dropped. */
export type EpisodicMemoryStatus = 'active' | 'superseded' | 'dropped' | 'deleted';

/**
 * The host's decision on who owns a turn's episodic memories. Memories are
 * written to `writeScopeId` and recalled from `readScopeIds`.
 */
export interface ResolvedEpisodicScope {
	writeScopeId: string;
	readScopeIds: string[];
}

/** A turn's scope, or the host's decision to turn episodic memory off for it. */
export type EpisodicScopeDecision = ResolvedEpisodicScope | { disabled: true };

/**
 * Who asked and where. When `episodic` is set, the store uses it as given.
 * Without it, the resource is the scope. The host sets `episodic` for shared
 * conversations, where an unresolved scope means episodic memory stays off.
 */
export interface EpisodicMemoryScope {
	resourceId: string;
	threadId: string;
	episodic?: ResolvedEpisodicScope;
}

export type EpisodicMemoryCaptureKind =
	| 'explicit_remember'
	| 'preference'
	| 'decision'
	| 'fact'
	| 'correction'
	| 'resolution'
	| 'request';

/** `deleted` marks candidates a user deleted, before or after they were stored. */
export type EpisodicMemoryCaptureStatus = 'pending' | 'completed' | 'failed' | 'deleted';

export interface EpisodicMemoryCaptureCandidate {
	id: string;
	resourceId: string;
	threadId: string;
	sourceMessageId: string | null;
	runId: string;
	toolCallId: string;
	content: string;
	evidenceText: string;
	/** New flags store `fact`; older rows keep their original kind. */
	kind: EpisodicMemoryCaptureKind;
	status: EpisodicMemoryCaptureStatus;
	attemptCount: number;
	createdAt: Date;
	updatedAt: Date;
}

export type NewEpisodicMemoryCaptureCandidate = Omit<
	EpisodicMemoryCaptureCandidate,
	'id' | 'status' | 'attemptCount' | 'createdAt' | 'updatedAt'
> & {
	/** The turn's resolved scope. The store uses it to pick the storage scope. */
	episodic?: ResolvedEpisodicScope;
};

export interface EpisodicMemoryEntry {
	id: string;
	resourceId: string;
	content: string;
	contentHash: string;
	status: EpisodicMemoryStatus;
	supersededBy: string | null;
	/** float32 values, so a store can keep them as bytes without converting them. */
	embedding?: Float32Array;
	embeddingModel?: string;
	metadata?: JSONObject | null;
	createdAt: Date;
	updatedAt: Date;
	lastSeenAt: Date;
}

export type NewEpisodicMemoryEntry = Omit<
	EpisodicMemoryEntry,
	'id' | 'contentHash' | 'status' | 'supersededBy' | 'createdAt' | 'updatedAt' | 'lastSeenAt'
> & {
	contentHash?: string;
	createdAt?: Date;
	lastSeenAt?: Date;
	/** The turn's resolved scope. The store uses it to pick the storage scope. */
	episodic?: ResolvedEpisodicScope;
};

interface EpisodicMemoryEntrySourceBase {
	id: string;
	memoryEntryId: string;
	threadId: string;
	evidenceText: string;
	createdAt: Date;
}

export type EpisodicMemoryEntrySource = EpisodicMemoryEntrySourceBase &
	({ observationId: string; candidateId?: null } | { observationId?: null; candidateId: string });

type NewEpisodicMemoryEntrySourceBase = Omit<EpisodicMemoryEntrySourceBase, 'id' | 'createdAt'> & {
	createdAt?: Date;
};

export type NewEpisodicMemoryEntrySource = NewEpisodicMemoryEntrySourceBase &
	({ observationId: string; candidateId?: null } | { observationId?: null; candidateId: string });

type NewEpisodicMemoryEntrySourceForEntryBase = Omit<
	NewEpisodicMemoryEntrySourceBase,
	'memoryEntryId'
>;

export type NewEpisodicMemoryEntrySourceForEntry = NewEpisodicMemoryEntrySourceForEntryBase &
	({ observationId: string; candidateId?: null } | { observationId?: null; candidateId: string });

export interface RetrievedEpisodicMemoryEntry extends EpisodicMemoryEntry {
	vectorScore: number;
	finalScore: number;
}

export interface EpisodicMemorySearchOptions {
	topK?: number;
	queryEmbedding?: ArrayLike<number>;
	includeStatuses?: EpisodicMemoryStatus[];
	/** Search only entries a write from this scope would supersede or merge. Shared backends must not widen this search. */
	writeScopeOnly?: boolean;
	/** Lowest cosine similarity to the query an entry needs. Without it, topK alone bounds the result. */
	minSimilarity?: number;
}

export interface EpisodicMemoryTaskLockHandle {
	resourceId: string;
	holderId: string;
	heldUntil: Date;
}

export interface EpisodicMemoryTaskLockMethods {
	acquire(
		scope: EpisodicMemoryScope,
		opts: { ttlMs: number; holderId: string },
	): Promise<EpisodicMemoryTaskLockHandle | null>;
	release(handle: EpisodicMemoryTaskLockHandle): Promise<void>;
}

export interface EpisodicMemoryMethods {
	saveEntryWithSources(
		entry: NewEpisodicMemoryEntry,
		sources: NewEpisodicMemoryEntrySourceForEntry[],
	): Promise<EpisodicMemoryEntry | null>;
	searchEntries(
		scope: EpisodicMemoryScope,
		query: string,
		opts?: EpisodicMemorySearchOptions,
	): Promise<RetrievedEpisodicMemoryEntry[]>;
	getEntrySources(entryIds: string[]): Promise<EpisodicMemoryEntrySource[]>;
	applyReflection(
		scope: EpisodicMemoryScope,
		reflection: EpisodicMemoryReflectionApply,
	): Promise<EpisodicMemoryReflectionResult>;
	taskLock?: EpisodicMemoryTaskLockMethods;
}

export interface BuiltEpisodicMemoryStore {
	episodic: EpisodicMemoryMethods;
}

export interface EpisodicMemoryCaptureMethods {
	getEntriesByContentHashes(
		scope: EpisodicMemoryScope,
		contentHashes: string[],
	): Promise<EpisodicMemoryEntry[]>;
	enqueueCaptureCandidate(
		candidate: NewEpisodicMemoryCaptureCandidate,
	): Promise<EpisodicMemoryCaptureCandidate>;
	getPendingCaptureCandidates(
		scope: EpisodicMemoryScope,
		opts?: { limit?: number },
	): Promise<EpisodicMemoryCaptureCandidate[]>;
	completeCaptureCandidates(ids: string[]): Promise<void>;
	recordCaptureCandidateFailure(ids: string[], maxAttempts: number): Promise<void>;
	/**
	 * Returns, for each embedding in order, the closest active entries of the
	 * write scope. Load the scope once for all embeddings.
	 */
	findSimilarEntries(
		scope: EpisodicMemoryScope,
		embeddings: Array<ArrayLike<number>>,
		opts: Pick<EpisodicMemorySearchOptions, 'topK' | 'minSimilarity'>,
	): Promise<RetrievedEpisodicMemoryEntry[][]>;
	/**
	 * Adds sources to an active entry and sets its `lastSeenAt`. Claims the
	 * capture candidates of the sources in the same write, like
	 * `saveEntryWithSources`. Returns null when a user deleted a candidate or
	 * the entry is not active.
	 */
	addEntrySources(
		entryId: string,
		sources: NewEpisodicMemoryEntrySourceForEntry[],
		lastSeenAt: Date,
	): Promise<EpisodicMemoryEntry | null>;
}

export interface BuiltEpisodicMemoryCaptureStore {
	episodic: EpisodicMemoryMethods & EpisodicMemoryCaptureMethods;
}

export type EpisodicMemoryFactRelation = 'duplicate' | 'update' | 'different';

/** A stored entry that is similar to a new fact. */
export interface EpisodicMemoryConsolidationNeighbour {
	id: string;
	content: string;
	createdAt: Date;
	lastSeenAt: Date;
	/** Evidence of the newest source of the entry, when it has one. */
	evidenceText?: string;
}

/** A new fact from a capture candidate, with the stored entries most similar to it. */
export interface EpisodicMemoryConsolidationFact {
	candidateId: string;
	content: string;
	evidenceText: string;
	createdAt: Date;
	neighbours: EpisodicMemoryConsolidationNeighbour[];
}

export interface EpisodicMemoryConsolidatorInput {
	scope: EpisodicMemoryScope;
	now: Date;
	facts: EpisodicMemoryConsolidationFact[];
	executionCounter?: AgentExecutionCounter;
	/** The agent's model transport (`AgentRuntimeConfig.modelFetch`), for the task's own model call. */
	modelFetch?: typeof globalThis.fetch;
	/** The agent's caller identity (`AgentRuntimeConfig.functionId`), for the task's request header. */
	functionId?: string;
}

export interface EpisodicMemoryConsolidation {
	facts: Array<{
		candidateId: string;
		relations: Array<{
			entryId: string;
			relation: EpisodicMemoryFactRelation;
			reason?: string;
		}>;
		/** The updated entry content. Required when a relation is `update`. */
		mergedContent?: string | null;
	}>;
}

export interface EpisodicMemoryConsolidateResult {
	consolidation: EpisodicMemoryConsolidation;
	/** Normalized token usage from the consolidation model call, when the provider reports it. */
	usage?: TokenUsage;
	/** Stable model id string of the model that produced the consolidation. */
	model: string;
}

/**
 * Compares new facts with similar stored entries. For each pair, returns
 * whether the new fact is a duplicate, an update, or a different fact.
 */
export type EpisodicMemoryConsolidateFn = (
	input: EpisodicMemoryConsolidatorInput,
) => Promise<EpisodicMemoryConsolidateResult>;

export interface EpisodicMemoryReflectionApplyMerge {
	supersedes: string[];
	entry: NewEpisodicMemoryEntry;
	/**
	 * Sources to add to the replacement. The store claims their capture
	 * candidates in the same write and skips the merge when a user deleted one.
	 */
	sources?: NewEpisodicMemoryEntrySourceForEntry[];
}

export interface EpisodicMemoryReflectionApply {
	drop: string[];
	merge: EpisodicMemoryReflectionApplyMerge[];
}

export interface EpisodicMemoryReflectionResult {
	droppedIds: string[];
	supersededIds: string[];
	inserted: EpisodicMemoryEntry[];
}

export interface EpisodicMemoryPrompts {
	consolidation?: string;
	recallToolInstruction?: string;
}

/** Builder-set topics that steer what the agent flags. Model instructions, not a filter. */
export interface EpisodicMemoryCaptureGuidance {
	/** Topics to prioritize. The agent still flags other useful details. */
	include?: string[];
	/** Topics the agent is told not to flag. */
	exclude?: string[];
}

export interface EpisodicMemoryEmbeddingProviderOptions {
	apiKey?: string;
	baseURL?: string;
	fetch?: typeof globalThis.fetch;
}

export interface EpisodicMemoryConfig {
	enabled?: boolean;
	topK?: number;
	maxEntriesPerRun?: number;
	embedder?: EmbeddingModel;
	embeddingModel?: string;
	embeddingProviderOptions?: string | EpisodicMemoryEmbeddingProviderOptions;
	consolidate?: EpisodicMemoryConsolidateFn;
	prompts?: EpisodicMemoryPrompts;
	guidance?: EpisodicMemoryCaptureGuidance;
}

export interface TitleGenerationConfig {
	/** Model to use for title generation (e.g. 'anthropic/claude-haiku-4-5'). Falls back to the agent's own model. */
	model?: ModelConfig;
	/** Custom instructions for the title generation prompt. Replaces the defaults entirely. */
	instructions?: string;
	/**
	 * The title call starts with each fresh run, beside the agent loop. When true,
	 * the run waits for that call before it completes or suspends, so the title is
	 * stored when the run ends. Default: false (the run does not wait).
	 */
	sync?: boolean;
}

export type ObservationCapableMemory = BuiltMemory & BuiltObservationLogStore;

export interface ObservationLogMemoryConfig {
	/** Maximum estimated tokens to render into the system prompt. */
	renderTokenBudget?: number;
}

export interface ObservationalMemoryConfig {
	/**
	 * Fixed token threshold for the Observer. When set, it replaces the default
	 * window shares. Window shares are used when this is unset.
	 */
	observerThresholdTokens?: number;
	/**
	 * Run the Observer at tool-loop boundaries inside a turn. Default `true`.
	 * When `false`, the Observer runs only after the turn completes.
	 */
	midRunObservation?: boolean;
	/** Estimated active observation-log tokens required before the Reflector runs. */
	reflectorThresholdTokens?: number;
	/** Maximum estimated tokens to render into the system prompt. */
	renderTokenBudget?: number;
	/** Number of recent observations sent to the Observer as log-tail context. */
	observationLogTailLimit?: number;
	/** Lease duration for scoped background memory task locks. */
	lockTtlMs?: number;
	/** Policy callback that turns transcript deltas into markdown observations. */
	observe?: ObservationLogObserveFn;
	/** Policy callback that returns drop/merge instructions for the active observation log. */
	reflect?: ObservationLogReflectFn;
	/**
	 * Derive thresholds from shares of the context window. Default when
	 * `observerThresholdTokens` is unset: the default shares with a 200k cap.
	 */
	windowShares?: ObservationWindowShares;
	/**
	 * Prompt-cache lifetime. A thread idle for longer resumes from its notes.
	 * Defaults to the provider cache retention from `promptCaching`.
	 */
	cacheTtlMs?: number;
	/**
	 * `message` (default) sends the observation log as the first conversation
	 * message, so log updates do not change the cached system prefix.
	 * `system` renders it into the system prompt.
	 */
	logPlacement?: ObservationLogPlacement;
	/**
	 * `retry` (default) tries a failed Observer call again at the next step,
	 * up to `maxConsecutiveObserverFailures` in a row.
	 * `disableForRun` stops observation for the rest of the run.
	 */
	failurePolicy?: ObservationFailurePolicy;
	/** Failures in a row after which `retry` stops observing for the run. Default 3. */
	maxConsecutiveObserverFailures?: number;
	/**
	 * Maximum Observer calls after one turn. Each call reads one batch. A
	 * blocking observation has no limit. `0` means no limit. Default 5.
	 */
	maxObserverBatchesAfterTurn?: number;
	/**
	 * `background` (default) queues the Reflector after every turn.
	 * `afterObserve` runs it only after an Observer call that advanced the cursor.
	 */
	reflectionMode?: ObservationReflectionMode;
	/** Give the agent a `read_history` tool to read messages the log replaced. Default `true`. */
	historyRecall?: boolean;
}

export type ObservationLogPlacement = 'system' | 'message';
export type ObservationFailurePolicy = 'disableForRun' | 'retry';
export type ObservationReflectionMode = 'background' | 'afterObserve';

/** Thresholds as shares (0–1) of the model's context window. */
export interface ObservationWindowShares {
	/** Context window size. Looked up in the model catalog when unset. */
	contextWindowTokens?: number;
	/**
	 * Upper limit for the window that the shares are taken from. The smaller of
	 * this and the model's window is used, so memory starts early on very large
	 * windows. Overrun checks still use the model's real window. No cap when unset.
	 */
	maxContextWindowTokens?: number;
	/** Unobserved size that triggers the first observation. Default 0.2. */
	observeAt?: number;
	/** New unobserved size that triggers later observations. Default 0.1. */
	observeNew?: number;
	/** Visible window size that starts a background mid-run observation. Default 0.6. */
	midRunAt?: number;
	/** Visible window size at which the loop waits for observation. Default 0.9. */
	waitAt?: number;
	/** Observation log size that triggers the Reflector. Default 0.15. */
	reflectAt?: number;
	/**
	 * Log size the Reflector rewrites to. Default 0.09. It is below `reflectAt`,
	 * so the log grows for several observations before the next rewrite.
	 */
	reflectTo?: number;
	/** Largest unobserved batch that one Observer call reads. Default 0.6. */
	batchAt?: number;
	/** Largest working set (plan and commands) the Observer can write. Default 0.01. */
	workingSetAt?: number;
}

/**
 * The clock that dates memory: message times, observation log entries and
 * episodic memory. Memory reads the same clock when it compares those dates
 * with now. The default is the real clock.
 */
export type MemoryClock = () => Date;

interface MemoryConfigBase {
	observationLog?: ObservationLogMemoryConfig;
	episodicMemory?: EpisodicMemoryConfig;
	titleGeneration?: TitleGenerationConfig;
	clock?: MemoryClock;
}

/** Full memory configuration bundle passed from builder to runtime. */
export type MemoryConfig =
	| (MemoryConfigBase & {
			memory: BuiltMemory;
			observationalMemory?: undefined;
	  })
	| (MemoryConfigBase & {
			memory: ObservationCapableMemory;
			observationalMemory: ObservationalMemoryConfig;
	  });

/**
 * Interface for persisting agent execution snapshots (used for tool approval / human-in-the-loop).
 *
 * The execution engine implements this backed by its own database.
 * The SDK uses it internally to provide durable snapshot storage that
 * survives process restarts. Transient execution state (step results,
 * workflow state) is handled in-memory by the runtime — only snapshots
 * need external persistence.
 *
 * Snapshot data is opaque and JSON-serializable. The engine stores and
 * retrieves it without inspecting the contents.
 *
 * The `key` parameter is a composite identifier (e.g. `workflowName:runId`)
 * that uniquely identifies a snapshot. The engine should treat it as an
 * opaque string key.
 */
export interface CheckpointStore {
	/** Persist a snapshot. Overwrites any existing snapshot for the same key. */
	save(key: string, state: SerializableAgentState): Promise<void>;
	/**
	 * Load a snapshot by key. Returns `undefined` if not found. This must be read-only:
	 * resume validation happens after load and before claimForResume.
	 */
	load(key: string): Promise<SerializableAgentState | undefined>;
	/**
	 * Atomically mark a suspended snapshot as running before a validated resume starts.
	 * Multi-process stores should compare against the loaded suspended state and return
	 * false when another process has already claimed or changed the snapshot.
	 */
	claimForResume?(key: string, state: SerializableAgentState): Promise<boolean>;
	/** Delete a snapshot. Hosts can use the finishing state to check ownership. */
	delete(key: string, state?: SerializableAgentState): Promise<void>;
}
