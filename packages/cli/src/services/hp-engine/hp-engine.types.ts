import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

export type HpCompatibilityMode = 'native' | 'fallback' | 'unsupported';

export type HpNodeCompatibilityStatus = 'native' | 'fallback' | 'unknown_custom_node' | 'error';

export interface HpNodeCompatibilityReport {
	name: string;
	type: string;
	typeVersion: number | null;
	status: HpNodeCompatibilityStatus;
	reason: string | null;
	details: string | null;
}

export interface HpWorkflowCompatibilityReport {
	compilable: boolean;
	native: boolean;
	mode: HpCompatibilityMode;
	fallbackNodes: string[];
	nodes: HpNodeCompatibilityReport[];
	error?: string;
}

export type HpCustomNodeStyle = 'built-in' | 'declarative' | 'imperative' | 'trigger' | 'unknown';

export interface HpCustomNodeCompatibilityReport {
	nodeType: string;
	compilable: boolean;
	native: boolean;
	mode: HpCompatibilityMode;
	style: HpCustomNodeStyle;
	reasons: string[];
	details: string;
}

export type HpCustomNodeInput = INodeType | INodeTypeDescription;

export type HpExecutionStatus = 'running' | 'success' | 'error' | 'canceled' | 'crashed';

export type HpExecutionMode =
	| 'webhook'
	| 'schedule'
	| 'trigger'
	| 'manual'
	| 'sub_workflow'
	| 'test'
	| 'error';

export interface HpNodeStepResult {
	nodeName: string;
	status: 'success' | 'error';
	itemCount: number;
	error: string | null;
	outputs: unknown;
}

export interface HpExecutionRecord {
	executionId: string;
	workflowId: string;
	workflowVersion: string;
	tenantId: string;
	mode: HpExecutionMode | (string & {});
	billable: boolean;
	status: HpExecutionStatus;
	startedAtMs: number;
	stoppedAtMs: number | null;
	retryOf: string | null;
	parentExecutionId: string | null;
	isSubWorkflow: boolean;
	fuelUsed: number;
	error: string | null;
	steps: HpNodeStepResult[];
}

export interface HpDeployWorkflowResult {
	status: string;
	workflowId: string;
	versionHash: string;
	versionCount: number;
}

export interface HpStartExecutionInput {
	workflowId: string;
	executionId?: string;
	mode?: HpExecutionMode;
	input?: unknown;
}

export interface HpStartExecutionResult {
	created: boolean;
	alreadyExists: boolean;
	execution: HpExecutionRecord | null;
}

export interface HpCompletionOutcome {
	executionId: string;
	cursor: number;
	status: HpExecutionStatus;
	endedAtMs: number | null;
	errorMessage: string | null;
}

export interface HpWaitExecutionResult {
	timedOut: boolean;
	outcome: HpCompletionOutcome | null;
}

export type HpTriggerBrokerProtocol =
	| 'kafka'
	| 'rabbitmq'
	| 'mqtt'
	| 'redis'
	| 'redis-streams'
	| 'amqp'
	| (string & {});

export type HpTriggerAckMode = 'ack_on_durable_accept' | 'ack_on_completion';

export interface HpTriggerConfigInput {
	workflowId: string;
	protocol: HpTriggerBrokerProtocol;
	ackMode?: HpTriggerAckMode;
	enabled?: boolean;
	dedupTtlMs?: number;
	maxInflight?: number;
	rateLimitPerSec?: number;
	filter?: Record<string, unknown>;
}

export interface HpTriggerLease {
	tenantId: string;
	triggerId: string;
	ownerId: string;
	fencingToken: number;
	acquiredAtMs: number;
	expiresAtMs: number;
}

export interface HpTriggerIngestEvent {
	dedupKey: string;
	payload: unknown;
	executionId?: string;
}

export interface HpTriggerIngestOutcome {
	dedupKey: string;
	status: 'accepted' | 'duplicate' | 'filtered' | 'backpressured';
	executionId: string | null;
}

export interface HpTriggerIngestResult {
	status: string;
	tenantId: string;
	triggerId: string;
	accepted: number;
	duplicate: number;
	filtered: number;
	results: HpTriggerIngestOutcome[];
}

export interface HpTriggerHeartbeatInput {
	triggerId: string;
	ownerId: string;
	fencingToken: number;
	lag?: number;
	inflight?: number;
	connected?: boolean;
	lastEventAtMs?: number;
	error?: string;
}

export interface HpTriggerHeartbeatResult {
	action: 'continue' | 'recycle' | 'reload_config' | 'stop';
	health?: string;
	reason?: string;
}

/** Where a workflow would run, as shown on the editor canvas. */
export interface HpRoutingExplanation {
	/** Whether this instance routes to an HP Engine at all. */
	enabled: boolean;
	/** True when the next manual, webhook or trigger run would go to the HP Engine. */
	route: boolean;
	/** Why the workflow stays on n8n: `disabled`, `engine_v2`, `fallback_nodes` or a check error. */
	reason: string | null;
	nodes: HpNodeCompatibilityReport[];
}

/** One entry of the wfrt-rs lifecycle feed (`GET /_admin/events`), scoped to this tenant. */
export interface HpLifecycleEvent {
	cursor: number;
	kind:
		| 'started'
		| 'step_completed'
		| 'ended'
		| 'reconciled'
		| 'workflow_auto_deactivated'
		| (string & {});
	executionId: string;
	workflowId: string;
	tenantId: string;
	mode: string;
	status: string;
	startedAtMs: number;
	endedAtMs: number | null;
	isSubWorkflow: boolean;
}

export interface HpLifecycleBatch {
	events: HpLifecycleEvent[];
	nextCursor: number;
	gapDetected: boolean;
}
