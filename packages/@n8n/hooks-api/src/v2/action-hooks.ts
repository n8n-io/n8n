import type { ExecutionSecurityContextV2, StepKindV2 } from './shared';

export interface ExecutionActionContextV2 {
	readonly executionId: string;
	readonly workflowId: string;
	readonly stepId: string;
	readonly stepKind: StepKindV2;
	readonly round: number;
	readonly targetNodeName: string;
	readonly targetType: 'attached' | 'tool' | 'sub-agent';
	readonly arguments: Record<string, unknown>;
	readonly securityContext: ExecutionSecurityContextV2;
}

export type ExecutionActionDecisionV2 =
	| { readonly action: 'allow' }
	| { readonly action: 'simulate'; readonly syntheticOutput: Record<string, unknown> }
	| { readonly action: 'hold'; readonly holdReason: string }
	| { readonly action: 'deny'; readonly code: string; readonly reason: string };

export interface ExecutionActionHooksV2 {
	readonly version: 2;

	/**
	 * Runs on the Control Plane before dispatching a declared action (`graph`, `spawned`, or
	 * `recorded` step). Errors or timeouts fail closed (`deny`).
	 */
	onBeforeActionDispatch(
		handler: (context: ExecutionActionContextV2) => Promise<ExecutionActionDecisionV2>,
	): void;
}
