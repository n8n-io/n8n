/**
 * Portable, engine-agnostic DurableAgentHost contract for running a single
 * bounded agent round on Local, Engine v2, or HP Engine (`wfc`).
 *
 * Field shapes are structurally locked to the Stage 2 cross-track contract
 * (`BlobRef`, `BoundedPayload`, `ExecutionSecurityContext`).
 */

export interface HostPrincipalRef {
	readonly kind:
		| 'user'
		| 'agent'
		| 'workflow'
		| 'service'
		| 'external'
		| 'api-key'
		| 'system'
		| 'anonymous';
	readonly id: string;
	readonly tenantId?: string;
	readonly issuer?: string;
}

export type HostRedactionPolicyRef =
	| {
			readonly version: 2;
			readonly production: boolean;
			readonly manual: boolean;
			readonly source: 'instance' | 'workflow' | 'inherited';
	  }
	| {
			readonly policyId: string;
			readonly version: string;
	  };

export interface HostExecutionSecurityContext {
	readonly actor: HostPrincipalRef;
	readonly onBehalfOf?: HostPrincipalRef;
	readonly authMethod:
		| 'session'
		| 'oauth2'
		| 'api-key'
		| 'service-account'
		| 'trusted-source'
		| 'external-broker'
		| 'system'
		| 'jwt'
		| 'mtls'
		| 'webhook-secret'
		| 'internal-sts'
		| 'none';
	readonly projectId: string;
	readonly redactionFloor: HostRedactionPolicyRef;
	readonly trustSource: 'cp-sts' | 'local' | 'external-broker';
}

export interface HostBlobRef {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly expiresAt: string;
	readonly redacted: true;
}

export type HostBoundedPayload<T = unknown> =
	| {
			readonly kind: 'inline';
			readonly value: T;
			readonly bytes: number;
			readonly redacted: true;
	  }
	| {
			readonly kind: 'blob_ref';
			readonly ref: HostBlobRef;
	  };

export type HostActionTarget =
	| {
			readonly kind: 'attached';
			readonly nodeId: string;
			readonly connectionType: string;
	  }
	| {
			readonly kind: 'tool';
			readonly toolName: string;
			readonly backend: 'node' | 'workflow' | 'sandbox' | 'mcp' | 'code';
			readonly toolCallId: string;
	  }
	| {
			readonly kind: 'sub-agent';
			readonly agentId: string;
			readonly projectId: string;
			readonly toolCallId: string;
	  };

export interface HostSpawnedAction {
	readonly actionId: string;
	readonly round: number;
	readonly target: HostActionTarget;
	readonly input: HostBoundedPayload<unknown>;
	readonly requiresApproval?: boolean;
}

export type HostExecutionSignalKind = 'approval' | 'prompt' | 'abort' | 'pause';

export interface HostExecutionSignal {
	readonly signalId: string;
	readonly executionId: string;
	readonly stepId: string;
	readonly signalSeq: number;
	readonly kind: HostExecutionSignalKind;
	readonly idempotencyKey: string;
	readonly securityContext: HostExecutionSecurityContext;
	readonly payload: HostBoundedPayload<unknown>;
	readonly createdAt: string;
	readonly consumedAt?: string;
}

export type HostStreamChunkType =
	| 'text-delta'
	| 'reasoning-delta'
	| 'tool-call'
	| 'tool-result'
	| 'approval-requested'
	| 'round-started'
	| 'round-completed';

export interface HostStreamChunk {
	readonly round: number;
	readonly sequence: number;
	readonly chunkType: HostStreamChunkType;
	readonly payload: unknown;
	readonly at: string;
}

export interface AgentRoundMessage {
	readonly role: 'user' | 'assistant' | 'tool';
	readonly content: string;
	readonly toolCallId?: string;
	readonly toolName?: string;
}

export interface AgentTurnDelta {
	readonly round: number;
	readonly addedMessages: readonly AgentRoundMessage[];
	readonly consumedSignalIds: readonly string[];
	readonly finishReason: 'stop' | 'tool-calls' | 'waiting-approval' | 'paused' | 'aborted';
}

export interface AgentRoundCheckpoint {
	readonly executionId: string;
	readonly stepId: string;
	readonly round: number;
	readonly messages: readonly AgentRoundMessage[];
	readonly pendingApprovalActionIds: readonly string[];
	readonly pendingActionIds?: readonly string[];
}

export interface SettledActionResult {
	readonly actionId: string;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly output: string;
}

export interface AgentRoundInput {
	readonly executionId: string;
	readonly stepId: string;
	readonly agentId: string;
	readonly round: number;
	readonly initialSequence: number;
	readonly securityContext: HostExecutionSecurityContext;
	readonly priorSnapshotRef?: HostBlobRef;
	readonly incomingPrompt?: string;
	readonly settledActions?: readonly SettledActionResult[];
	/** When true, caller acknowledges `consumedSignalIds` after durable ledger commit. */
	readonly deferSignalAck?: boolean;
}

export interface PlannedActionCall {
	readonly actionId: string;
	readonly target: HostActionTarget;
	readonly input: unknown;
	readonly requiresApproval?: boolean;
}

export interface RoundModelOutput {
	readonly textChunks: readonly string[];
	readonly reasoningChunks?: readonly string[];
	readonly plannedActions: readonly PlannedActionCall[];
}

export interface RoundModelDriver {
	generateRound(params: {
		readonly round: number;
		readonly messages: readonly AgentRoundMessage[];
		readonly securityContext: HostExecutionSecurityContext;
	}): Promise<RoundModelOutput>;
}

export interface AgentRoundOutcome {
	readonly executionId: string;
	readonly stepId: string;
	readonly round: number;
	readonly nextSequence: number;
	readonly status: 'completed' | 'waiting_actions' | 'waiting_signal' | 'failed';
	readonly snapshotRef: HostBlobRef;
	readonly turnDelta: HostBoundedPayload<AgentTurnDelta>;
	readonly spawnedActions: readonly HostSpawnedAction[];
	readonly consumedSignalIds?: readonly string[];
	readonly finalText?: string;
}

/**
 * Host capabilities required to run one durable agent round. Implemented
 * independently by Local, Engine v2 Data Plane, and HP Engine (`wfc`).
 */
export interface DurableAgentHost {
	readonly hostKind: 'local' | 'engine-v2' | 'hp-engine';
	nowIso(): string;
	readSnapshot(ref: HostBlobRef): Promise<AgentRoundCheckpoint>;
	writeSnapshot(checkpoint: AgentRoundCheckpoint): Promise<HostBlobRef>;
	readBlob?(ref: HostBlobRef): Promise<string>;
	redactAndBound<T>(value: T): Promise<HostBoundedPayload<T>>;
	drainSignals(executionId: string, stepId: string): Promise<readonly HostExecutionSignal[]>;
	peekSignals?(executionId: string, stepId: string): Promise<readonly HostExecutionSignal[]>;
	ackSignals?(executionId: string, stepId: string, signalIds: readonly string[]): Promise<void>;
	emitStreamChunk(chunk: HostStreamChunk): Promise<void>;
}
