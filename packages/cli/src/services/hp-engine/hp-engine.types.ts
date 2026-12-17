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
