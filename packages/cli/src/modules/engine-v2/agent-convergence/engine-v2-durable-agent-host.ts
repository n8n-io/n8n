import { createHash } from 'node:crypto';
import type {
	AgentRoundCheckpoint,
	DurableAgentHost,
	HostBlobRef,
	HostBoundedPayload,
	HostExecutionSignal,
	HostStreamChunk,
} from '@n8n/agents';
import {
	toBoundedPayload,
	type BlobOffloader,
	type BlobRef,
	type ExecutionSecurityContext,
	type ExecutionSignalInbox,
	type JsonValue,
	type LifecycleEvent,
} from '@n8n/engine';

export interface RedactionGuard {
	/**
	 * Redacts any sensitive data in `value` according to `securityContext.redactionFloor`.
	 * Must throw (fail-closed) if redaction cannot be guaranteed.
	 */
	redact<T>(value: T, securityContext: ExecutionSecurityContext): T;
}

export interface SnapshotBlobStore extends BlobOffloader {
	read(ref: BlobRef): Promise<string>;
}

export const DEFAULT_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface InMemorySnapshotBlobStoreOptions {
	readonly ttlMs?: number;
	readonly clock?: () => number;
}

/**
 * Simple in-memory redacted blob store for local / unit / vertical-slice tests.
 */
export class InMemorySnapshotBlobStore implements SnapshotBlobStore {
	private readonly blobs = new Map<string, string>();
	private readonly ttlMs: number;
	private readonly clock: () => number;
	private counter = 0;

	constructor(options: InMemorySnapshotBlobStoreOptions = {}) {
		this.ttlMs = options.ttlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
		this.clock = options.clock ?? (() => Date.now());
	}

	async offload(payload: string, contentType: string): Promise<BlobRef> {
		this.counter += 1;
		const sha256 = createHash('sha256').update(payload).digest('hex');
		const uri = `abs://engine-v2/blob-${this.counter}-${sha256.slice(0, 12)}.json`;
		this.blobs.set(uri, payload);
		return {
			uri,
			sha256,
			bytes: Buffer.byteLength(payload, 'utf8'),
			contentType,
			expiresAt: new Date(this.clock() + this.ttlMs).toISOString(),
			redacted: true,
		};
	}

	async read(ref: BlobRef): Promise<string> {
		const raw = this.blobs.get(ref.uri);
		if (raw === undefined) {
			throw new Error(`Snapshot blob not found: ${ref.uri}`);
		}
		return raw;
	}
}

export interface EngineV2DurableAgentHostOptions {
	readonly executionId: string;
	readonly stepId: string;
	readonly nodeId: string;
	readonly nodeName: string;
	readonly iteration: number;
	readonly securityContext: ExecutionSecurityContext;
	readonly inlinePayloadLimitBytes: number;
	readonly blobStore: SnapshotBlobStore;
	readonly signalInbox: ExecutionSignalInbox;
	readonly redactionGuard: RedactionGuard;
	readonly emitLifecycleEvent: (event: LifecycleEvent) => void;
	readonly clock?: () => string;
}

/**
 * Data-plane implementation of `DurableAgentHost` backed by Engine v2 primitives.
 * Enforces fail-closed redaction BEFORE every blob write, bounded payload wrap,
 * and ephemeral `step:stream-chunk` emission.
 */
export class EngineV2DurableAgentHost implements DurableAgentHost {
	readonly hostKind = 'engine-v2' as const;
	private readonly fallbackAckedSignalKeys = new Set<string>();

	constructor(private readonly options: EngineV2DurableAgentHostOptions) {}

	private fallbackSignalKey(executionId: string, stepId: string, signalId: string): string {
		return JSON.stringify([executionId, stepId, signalId]);
	}

	nowIso(): string {
		return this.options.clock ? this.options.clock() : new Date().toISOString();
	}

	private async verifyAndReadBlob(ref: HostBlobRef): Promise<string> {
		const expiresMs = Date.parse(ref.expiresAt);
		const nowMs = Date.parse(this.nowIso());
		if (Number.isNaN(expiresMs) || (!Number.isNaN(nowMs) && expiresMs <= nowMs)) {
			throw new Error(`Snapshot blob expired: ${ref.uri}`);
		}
		const raw = await this.options.blobStore.read(ref);
		const actualSha256 = createHash('sha256').update(raw).digest('hex');
		if (actualSha256 !== ref.sha256) {
			throw new Error(
				`Snapshot blob integrity mismatch for ${ref.uri}: expected ${ref.sha256}, got ${actualSha256}`,
			);
		}
		return raw;
	}

	async readSnapshot(ref: HostBlobRef): Promise<AgentRoundCheckpoint> {
		const raw = await this.verifyAndReadBlob(ref);
		return JSON.parse(raw) as AgentRoundCheckpoint;
	}

	async readBlob(ref: HostBlobRef): Promise<string> {
		return await this.verifyAndReadBlob(ref);
	}

	async writeSnapshot(checkpoint: AgentRoundCheckpoint): Promise<HostBlobRef> {
		const redacted = this.options.redactionGuard.redact(checkpoint, this.options.securityContext);
		const serialized = JSON.stringify(redacted);
		return await this.options.blobStore.offload(serialized, 'application/json');
	}

	async redactAndBound<T>(value: T): Promise<HostBoundedPayload<T>> {
		const redacted = this.options.redactionGuard.redact(value, this.options.securityContext);
		return await toBoundedPayload(
			redacted,
			this.options.inlinePayloadLimitBytes,
			this.options.blobStore,
		);
	}

	async peekSignals(executionId: string, stepId: string): Promise<readonly HostExecutionSignal[]> {
		const pending = this.options.signalInbox.peekPending(executionId, stepId);
		if (this.fallbackAckedSignalKeys.size === 0) return pending;
		return pending.filter(
			(signal) =>
				!this.fallbackAckedSignalKeys.has(
					this.fallbackSignalKey(executionId, stepId, signal.signalId),
				),
		);
	}

	async ackSignals(
		executionId: string,
		stepId: string,
		signalIds: readonly string[],
	): Promise<void> {
		if (signalIds.length === 0) return;
		if (this.options.signalInbox.ackSignals) {
			this.options.signalInbox.ackSignals(executionId, stepId, signalIds, this.nowIso());
			return;
		}
		// Legacy inbox fallback: track acknowledged signal IDs individually and only drain
		// the underlying inbox once every pending signal has been acknowledged, so concurrent
		// unacknowledged signals are never dropped.
		for (const signalId of signalIds) {
			this.fallbackAckedSignalKeys.add(this.fallbackSignalKey(executionId, stepId, signalId));
		}
		const pending = this.options.signalInbox.peekPending(executionId, stepId);
		if (
			pending.length > 0 &&
			pending.every((signal) =>
				this.fallbackAckedSignalKeys.has(
					this.fallbackSignalKey(executionId, stepId, signal.signalId),
				),
			)
		) {
			this.options.signalInbox.drainPending(executionId, stepId, this.nowIso());
		}
	}

	async drainSignals(executionId: string, stepId: string): Promise<readonly HostExecutionSignal[]> {
		const drained = this.options.signalInbox.drainPending(executionId, stepId, this.nowIso());
		if (this.fallbackAckedSignalKeys.size === 0) return drained;
		return drained.filter(
			(signal) =>
				!this.fallbackAckedSignalKeys.has(
					this.fallbackSignalKey(executionId, stepId, signal.signalId),
				),
		);
	}

	async emitStreamChunk(chunk: HostStreamChunk): Promise<void> {
		const redactedPayload = this.options.redactionGuard.redact(
			chunk.payload as JsonValue,
			this.options.securityContext,
		);
		const event: LifecycleEvent = {
			type: 'step:stream-chunk',
			executionId: this.options.executionId,
			stepId: this.options.stepId,
			nodeId: this.options.nodeId,
			nodeName: this.options.nodeName,
			iteration: this.options.iteration,
			at: chunk.at,
			ephemeral: true,
			round: chunk.round,
			sequence: chunk.sequence,
			chunkType: chunk.chunkType,
			payload: redactedPayload,
		};
		try {
			this.options.emitLifecycleEvent(event);
		} catch {
			// Ephemeral stream chunk delivery is best-effort and must not abort a durable round.
		}
	}
}
