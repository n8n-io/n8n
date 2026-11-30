import { createHash } from 'node:crypto';
import type { RoundModelDriver, SettledActionResult } from '@n8n/agents';
import {
	AgentRoundLedger,
	executionSecurityContextSchema,
	executionSignalSchema,
	isAgentStepConfig,
	type AgentStepConfig,
	type AgentStepRoundState,
	type BlobRef,
	type EnqueueSignalInput,
	type ExecutionSecurityContext,
	type ExecutionSignal,
	type ExecutionSignalInbox,
	type IStepExecutor,
	type JsonValue,
	type LifecycleEvent,
	type StepExecutionRequest,
	type StepExecutionResult,
	type StepSlots,
} from '@n8n/engine';
import { OperationalError, UserError } from '@n8n/errors';
import { redactDeep } from '@n8n/utils/redaction/redact-text';
import { FileLocation, type BinaryDataService } from 'n8n-core';
import type { IBinaryData } from 'n8n-workflow';

import { DataPlaneAgentStepExecutor } from './dp-agent-step-executor';
import type { AgentLedgerCursorStore, AgentLedgerSink } from './cp-agent-ledger-bridge';
import {
	DEFAULT_SNAPSHOT_TTL_MS,
	type RedactionGuard,
	type SnapshotBlobStore,
} from './engine-v2-durable-agent-host';

/**
 * Production fail-closed redaction guard backed by `@n8n/utils` `redactDeep`.
 * Validates the security context and scrubs secrets, credentials, sensitive keys,
 * and PII from every snapshot, bounded payload, and ephemeral stream chunk.
 */
export class DefaultAgentRedactionGuard implements RedactionGuard {
	redact<T>(value: T, securityContext: ExecutionSecurityContext): T {
		executionSecurityContextSchema.parse(securityContext);
		return redactDeep(value, { redactSensitiveKeys: true }).value as T;
	}
}

export interface BinaryDataSnapshotBlobStoreOptions {
	readonly ttlMs?: number;
	readonly clock?: () => number;
	readonly workflowId?: string;
	readonly executionId?: string;
}

/**
 * Production snapshot blob store backed by `BinaryDataService`.
 * Persists redacted checkpoints via n8n's configured binary-data backend and
 * computes dynamic expiration timestamps rather than hardcoded dates.
 */
export class BinaryDataSnapshotBlobStore implements SnapshotBlobStore {
	private readonly handles = new Map<string, IBinaryData>();
	private readonly ttlMs: number;
	private readonly clock: () => number;
	private readonly defaultWorkflowId: string;
	private readonly defaultExecutionId: string;
	private counter = 0;

	constructor(
		private readonly binaryDataService: BinaryDataService,
		options: BinaryDataSnapshotBlobStoreOptions = {},
	) {
		this.ttlMs = options.ttlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
		this.clock = options.clock ?? (() => Date.now());
		this.defaultWorkflowId = options.workflowId ?? 'engine-v2-agent';
		this.defaultExecutionId = options.executionId ?? 'snapshots';
	}

	async offload(payload: string, contentType: string): Promise<BlobRef> {
		this.counter += 1;
		const buffer = Buffer.from(payload, 'utf8');
		const sha256 = createHash('sha256').update(buffer).digest('hex');
		const fileName = `agent-snapshot-${this.counter}-${sha256.slice(0, 12)}.json`;
		const location = FileLocation.ofExecution(this.defaultWorkflowId, this.defaultExecutionId);

		const stored = await this.binaryDataService.store(location, buffer, {
			data: '',
			mimeType: contentType,
			fileName,
		});

		const uri = stored.id
			? `binary-data://${stored.id}`
			: `binary-data://inline/${this.counter}-${sha256.slice(0, 16)}`;
		this.handles.set(uri, stored);

		return {
			uri,
			sha256,
			bytes: buffer.byteLength,
			contentType,
			expiresAt: new Date(this.clock() + this.ttlMs).toISOString(),
			redacted: true,
		};
	}

	async read(ref: BlobRef): Promise<string> {
		const stored = this.handles.get(ref.uri);
		if (stored) {
			const buffer = await this.binaryDataService.getAsBuffer(stored);
			return buffer.toString('utf8');
		}
		if (ref.uri.startsWith('binary-data://') && !ref.uri.startsWith('binary-data://inline/')) {
			const binaryDataId = ref.uri.slice('binary-data://'.length);
			const buffer = await this.binaryDataService.getAsBuffer({
				id: binaryDataId,
				data: '',
				mimeType: ref.contentType,
			});
			return buffer.toString('utf8');
		}
		throw new OperationalError(`Snapshot blob not found: ${ref.uri}`);
	}
}

export interface AgentRoundPersistenceStore {
	saveRound(entry: AgentStepRoundState): void;
}

/**
 * Production O(R) round ledger that enforces monotonic round invariants and
 * forwards every persisted round to an injectable durable persistence store.
 */
export class DurableAgentRoundLedger extends AgentRoundLedger {
	constructor(private readonly persistence?: AgentRoundPersistenceStore) {
		super();
	}

	override append(entry: AgentStepRoundState): void {
		super.append(entry);
		this.persistence?.saveRound(entry);
	}
}

export interface AgentSignalPersistenceStore {
	saveSignal(signal: ExecutionSignal): void;
	markConsumed(
		executionId: string,
		stepId: string,
		signalIds: readonly string[],
		consumedAt: string,
	): void;
}

/**
 * Production execution signal inbox supporting two-phase `peekPending` +
 * `ackSignals`, per-step monotonic `signalSeq` ordering, idempotency-key
 * deduplication, and injectable durable persistence.
 */
export class DurableExecutionSignalInbox implements ExecutionSignalInbox {
	private readonly queues = new Map<string, ExecutionSignal[]>();
	private readonly byIdempotency = new Map<string, ExecutionSignal>();

	constructor(private readonly persistence?: AgentSignalPersistenceStore) {}

	private key(executionId: string, stepId: string): string {
		return JSON.stringify([executionId, stepId]);
	}

	private dedupKey(executionId: string, stepId: string, idempotencyKey: string): string {
		return JSON.stringify([executionId, stepId, idempotencyKey]);
	}

	enqueue(input: EnqueueSignalInput): ExecutionSignal {
		const k = this.key(input.executionId, input.stepId);
		const dk = this.dedupKey(input.executionId, input.stepId, input.idempotencyKey);
		const existing = this.byIdempotency.get(dk);
		if (existing) {
			return existing;
		}

		const queue = this.queues.get(k) ?? [];
		const signal: ExecutionSignal = executionSignalSchema.parse({
			...input,
			signalSeq: queue.length,
		});
		queue.push(signal);
		this.queues.set(k, queue);
		this.byIdempotency.set(dk, signal);
		this.persistence?.saveSignal(signal);
		return signal;
	}

	peekPending(executionId: string, stepId: string): readonly ExecutionSignal[] {
		const queue = this.queues.get(this.key(executionId, stepId)) ?? [];
		return queue.filter((s) => s.consumedAt === undefined);
	}

	ackSignals(
		executionId: string,
		stepId: string,
		signalIds: readonly string[],
		consumedAt: string,
	): void {
		if (signalIds.length === 0) return;
		const idSet = new Set(signalIds);
		const k = this.key(executionId, stepId);
		const queue = this.queues.get(k) ?? [];
		const ackedIds: string[] = [];
		const updated = queue.map((signal) => {
			if (signal.consumedAt !== undefined || !idSet.has(signal.signalId)) return signal;
			const consumed: ExecutionSignal = { ...signal, consumedAt };
			this.byIdempotency.set(this.dedupKey(executionId, stepId, signal.idempotencyKey), consumed);
			ackedIds.push(signal.signalId);
			return consumed;
		});
		this.queues.set(k, updated);
		if (ackedIds.length > 0) {
			this.persistence?.markConsumed(executionId, stepId, ackedIds, consumedAt);
		}
	}

	drainPending(
		executionId: string,
		stepId: string,
		consumedAt: string,
	): readonly ExecutionSignal[] {
		const k = this.key(executionId, stepId);
		const queue = this.queues.get(k) ?? [];
		const drained: ExecutionSignal[] = [];
		const updated = queue.map((signal) => {
			if (signal.consumedAt !== undefined) return signal;
			const consumed: ExecutionSignal = { ...signal, consumedAt };
			drained.push(consumed);
			this.byIdempotency.set(this.dedupKey(executionId, stepId, signal.idempotencyKey), consumed);
			return consumed;
		});
		this.queues.set(k, updated);
		if (drained.length > 0) {
			this.persistence?.markConsumed(
				executionId,
				stepId,
				drained.map((s) => s.signalId),
				consumedAt,
			);
		}
		return drained;
	}
}

export type AgentModelDriverResolver = (
	request: StepExecutionRequest,
	config: AgentStepConfig,
) => Promise<RoundModelDriver> | RoundModelDriver;

export interface AgentStepRuntimeProviders {
	readonly roundLedger?: AgentRoundLedger;
	readonly signalInbox?: ExecutionSignalInbox;
	readonly blobStore?: SnapshotBlobStore;
	readonly redactionGuard?: RedactionGuard;
	readonly snapshotTtlMs?: number;
	readonly resolveModelDriver?: AgentModelDriverResolver;
	readonly ledgerSink?: AgentLedgerSink;
	readonly ledgerCursorStore?: AgentLedgerCursorStore;
	readonly onRoundPersisted?: (
		roundState: AgentStepRoundState,
		securityContext: ExecutionSecurityContext,
	) => void;
	readonly clock?: () => string;
}

export interface EngineV2AgentStepExecutorAdapterDeps {
	readonly dpAgentExecutor: DataPlaneAgentStepExecutor;
	readonly resolveModelDriver?: AgentModelDriverResolver;
	readonly onRoundPersisted?: (
		roundState: AgentStepRoundState,
		securityContext: ExecutionSecurityContext,
	) => void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractIncomingPrompt(inputs: StepSlots): string | undefined {
	for (const slot of inputs) {
		if (typeof slot === 'string') return slot;
		if (Array.isArray(slot)) {
			for (const item of slot) {
				if (isPlainRecord(item) && isPlainRecord(item.json)) {
					const { prompt, chatInput, message, text } = item.json;
					for (const candidate of [prompt, chatInput, message, text]) {
						if (typeof candidate === 'string' && candidate.length > 0) {
							return candidate;
						}
					}
				}
			}
		}
	}
	return undefined;
}

function extractSettledActions(inputs: StepSlots): readonly SettledActionResult[] | undefined {
	for (const slot of inputs) {
		if (Array.isArray(slot)) {
			for (const item of slot) {
				if (
					isPlainRecord(item) &&
					isPlainRecord(item.json) &&
					Array.isArray(item.json.settledActions)
				) {
					return item.json.settledActions as unknown as readonly SettledActionResult[];
				}
			}
		}
	}
	return undefined;
}

function extractSecurityContext(request: StepExecutionRequest): ExecutionSecurityContext {
	const callerContext = request.context.callerContext as unknown;
	if (isPlainRecord(callerContext) && 'securityContext' in callerContext) {
		return executionSecurityContextSchema.parse(callerContext.securityContext);
	}
	throw new UserError(
		`Agent step ${request.context.stepId} requires a validated ExecutionSecurityContext in callerContext`,
	);
}

/**
 * Production `IStepExecutor` adapter wiring Engine v2 `type: 'agent'` step
 * dispatches directly into `DataPlaneAgentStepExecutor.executeRound(...)`.
 */
export class EngineV2AgentStepExecutorAdapter implements IStepExecutor {
	readonly dpAgentExecutor: DataPlaneAgentStepExecutor;
	private readonly nextSequenceByStep = new Map<string, number>();

	constructor(private readonly deps: EngineV2AgentStepExecutorAdapterDeps) {
		this.dpAgentExecutor = deps.dpAgentExecutor;
	}

	async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
		if (!isAgentStepConfig(request.node.config)) {
			throw new UserError(`Invalid AgentStepConfig for step ${request.context.stepId}`);
		}

		const securityContext = extractSecurityContext(request);
		if (!this.deps.resolveModelDriver) {
			throw new OperationalError(
				`No model driver provider registered for agent step ${request.context.stepId} (agentId: ${request.node.config.agentId})`,
			);
		}

		const modelDriver = await this.deps.resolveModelDriver(request, request.node.config);
		const stepKey = JSON.stringify([request.context.executionId, request.context.stepId]);
		const initialSequence = this.nextSequenceByStep.get(stepKey) ?? 0;

		const result = await this.dpAgentExecutor.executeRound({
			executionId: request.context.executionId,
			stepId: request.context.stepId,
			nodeId: request.node.id,
			nodeName: request.node.name,
			iteration: request.context.iteration,
			config: request.node.config,
			securityContext,
			initialSequence,
			incomingPrompt: extractIncomingPrompt(request.inputs),
			settledActions: extractSettledActions(request.inputs),
			modelDriver,
		});

		this.nextSequenceByStep.set(stepKey, result.nextSequence);
		this.deps.onRoundPersisted?.(result.roundState, securityContext);

		if (result.status === 'waiting_actions' || result.status === 'waiting_signal') {
			return {
				wait: {
					resumeBinding: 'step',
				},
			};
		}

		if (result.status === 'failed') {
			throw new OperationalError(
				`Agent step ${request.context.stepId} failed at round ${result.roundState.round}`,
			);
		}

		const outputPayload: JsonValue = {
			status: result.status,
			round: result.roundState.round,
			nextSequence: result.nextSequence,
			finalText: result.finalText ?? null,
			snapshotRef: {
				uri: result.roundState.snapshotRef.uri,
				sha256: result.roundState.snapshotRef.sha256,
				bytes: result.roundState.snapshotRef.bytes,
				contentType: result.roundState.snapshotRef.contentType,
				expiresAt: result.roundState.snapshotRef.expiresAt,
				redacted: result.roundState.snapshotRef.redacted,
			},
		};

		return {
			outputs: [[{ json: outputPayload }]],
		};
	}
}

export function createProductionAgentStepExecutorAdapter(params: {
	readonly binaryDataService: BinaryDataService;
	readonly emitLifecycleEvent: (event: LifecycleEvent) => void;
	readonly providers?: AgentStepRuntimeProviders;
}): EngineV2AgentStepExecutorAdapter {
	const providers = params.providers;
	const dpAgentExecutor = new DataPlaneAgentStepExecutor({
		roundLedger: providers?.roundLedger ?? new DurableAgentRoundLedger(),
		signalInbox: providers?.signalInbox ?? new DurableExecutionSignalInbox(),
		blobStore:
			providers?.blobStore ??
			new BinaryDataSnapshotBlobStore(params.binaryDataService, {
				ttlMs: providers?.snapshotTtlMs,
			}),
		redactionGuard: providers?.redactionGuard ?? new DefaultAgentRedactionGuard(),
		emitLifecycleEvent: params.emitLifecycleEvent,
		clock: providers?.clock,
	});

	return new EngineV2AgentStepExecutorAdapter({
		dpAgentExecutor,
		resolveModelDriver: providers?.resolveModelDriver,
		onRoundPersisted: providers?.onRoundPersisted,
	});
}
