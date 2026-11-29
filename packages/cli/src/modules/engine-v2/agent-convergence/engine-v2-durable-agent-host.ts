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

/**
 * Simple in-memory redacted blob store for local / unit / vertical-slice tests.
 */
export class InMemorySnapshotBlobStore implements SnapshotBlobStore {
	private readonly blobs = new Map<string, string>();
	private counter = 0;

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
			expiresAt: '2026-12-06T00:00:00.000Z',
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

	constructor(private readonly options: EngineV2DurableAgentHostOptions) {}

	nowIso(): string {
		return this.options.clock ? this.options.clock() : new Date().toISOString();
	}

	async readSnapshot(ref: HostBlobRef): Promise<AgentRoundCheckpoint> {
		const raw = await this.options.blobStore.read(ref);
		return JSON.parse(raw) as AgentRoundCheckpoint;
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

	async drainSignals(executionId: string, stepId: string): Promise<readonly HostExecutionSignal[]> {
		return this.options.signalInbox.drainPending(executionId, stepId, this.nowIso());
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
		this.options.emitLifecycleEvent(event);
	}
}
