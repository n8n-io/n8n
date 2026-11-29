import type { WorkflowExecuteMode, WorkflowExecutionSource } from 'n8n-workflow';

import type { ExecutionLedgerBlockedReason } from '../executions/execution-ledger-writer';

export type TrustSource = 'cp-sts' | 'local' | 'external-broker';

export type AuthMethod =
	| 'session'
	| 'api-key'
	| 'webhook'
	| 'mcp-oauth'
	| 'internal-sts'
	| 'system';

export interface PrincipalRef {
	readonly id: string;
	readonly kind: 'user' | 'service-account' | 'system';
}

export interface RedactionPolicyRef {
	readonly policyId: string;
	readonly version: string;
}

/**
 * Canonical locked ExecutionSecurityContext DTO (cross-track parity).
 */
export interface ExecutionSecurityContext {
	readonly actor: PrincipalRef;
	readonly onBehalfOf?: PrincipalRef;
	readonly authMethod: AuthMethod;
	readonly projectId: string;
	readonly redactionFloor: RedactionPolicyRef;
	readonly trustSource: TrustSource;
}

/**
 * Canonical locked BlobRef DTO (cross-track parity).
 */
export interface BlobRef {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly expiresAt: string;
	readonly redacted: true;
}

/**
 * Canonical locked BoundedPayload DTO (cross-track parity).
 */
export type BoundedPayload<T = Record<string, unknown>> =
	| {
			readonly kind: 'inline';
			readonly value: T;
			readonly bytes: number;
			readonly redacted: true;
	  }
	| {
			readonly kind: 'blob_ref';
			readonly ref: BlobRef;
	  };

export type ExecutionKind = 'workflow_v1' | 'workflow_v2' | 'agent_run';

export type StepKind = 'graph' | 'spawned' | 'recorded';

/**
 * Canonical locked ExecutionEventEnvelope emitted by ExecutionCursorFeedV2.
 */
export interface ExecutionEventEnvelope<T = Record<string, unknown>> {
	readonly eventId: string;
	readonly cursor: string;
	readonly executionId: string;
	readonly executionKind: ExecutionKind;
	readonly stepKind?: StepKind;
	readonly round?: number;
	readonly status: string;
	readonly timestamp: string;
	readonly securityContext: ExecutionSecurityContext;
	readonly payload: BoundedPayload<T>;
}

export interface ExecutionLedgerEventPayload {
	readonly workflowId: string;
	readonly workflowName: string;
	readonly mode: WorkflowExecuteMode;
	readonly source?: WorkflowExecutionSource;
	readonly runtimeMs?: number;
	readonly timeSavedMin?: number;
	readonly blockedBy?: ExecutionLedgerBlockedReason;
}

export interface CursorFetchOptions {
	readonly limit: number;
	readonly maxBytes: number;
}

export interface ExecutionCursorPage<T = Record<string, unknown>> {
	readonly events: ReadonlyArray<ExecutionEventEnvelope<T>>;
	readonly nextCursor: string | null;
	readonly hasMore: boolean;
}

export interface ExecutionCursorFeedV2<T = Record<string, unknown>> {
	fetchAfter(cursor: string | null, options: CursorFetchOptions): Promise<ExecutionCursorPage<T>>;
}

export interface CursorCheckpointStore {
	getCursor(consumerId: string): Promise<string | null>;
	commitCursor(consumerId: string, cursor: string): Promise<void>;
}
