import type { ExecutionModeV1 } from '../v1/hooks';
import type { ExecutionKindV2, ExecutionSecurityContextV2 } from './shared';

export interface ExecutionAdmissionContextV2 {
	readonly executionId: string;
	readonly workflowId: string;
	readonly workflowName: string;
	readonly workflowActive: boolean;
	readonly executionKind: ExecutionKindV2;
	readonly mode: ExecutionModeV1;
	readonly securityContext: ExecutionSecurityContextV2;
}

export type ExecutionAdmissionDecisionV2 =
	| { readonly action: 'allow' }
	| { readonly action: 'deny'; readonly code: string; readonly reason: string };

export interface ExecutionAdmissionHooksV2 {
	readonly version: 2;

	/**
	 * Runs as Step 4 of `ExecutionAdmissionService` before an execution starts.
	 * Returning `{ action: 'deny' }` or throwing blocks the execution fail-closed.
	 */
	onPreExecute(
		handler: (context: ExecutionAdmissionContextV2) => Promise<ExecutionAdmissionDecisionV2>,
	): void;
}
