import type { ExecutionModeV1 } from '../v1/hooks';
import type { ExecutionKindV2, ExecutionSecurityContextV2, StepKindV2 } from './shared';

export interface LivePushWorkflowNodeV2 {
	readonly name: string;
	readonly type: string;
	readonly credentials?: Record<string, unknown>;
}

export interface LivePushNodeAfterContextV2 {
	readonly executionId: string;
	readonly workflowId: string;
	readonly executionKind: ExecutionKindV2;
	readonly mode: ExecutionModeV1;
	readonly nodeName: string;
	readonly stepKind: StepKindV2;
	readonly round?: number;
	/** Kept separate from `securityContext` because multiple viewers can watch one execution. */
	readonly viewerUserId?: string;
	readonly securityContext?: ExecutionSecurityContextV2;
	readonly workflowSettings?: Record<string, unknown>;
	readonly workflowNodes?: readonly LivePushWorkflowNodeV2[];
}

export type LivePushNodeAfterDecisionV2<TTaskData = Record<string, unknown>> =
	| { readonly action: 'allow'; readonly taskData: TTaskData }
	| { readonly action: 'redact'; readonly taskData: TTaskData; readonly sendDataFrame: boolean };

export interface LivePushStreamChunkContextV2 {
	readonly executionId: string;
	readonly workflowId: string;
	readonly stepId: string;
	readonly nodeName: string;
	readonly round?: number;
	/** Kept separate from `securityContext` because multiple viewers can watch one execution. */
	readonly viewerUserId?: string;
	readonly securityContext?: ExecutionSecurityContextV2;
}

export type LivePushStreamChunkDecisionV2 =
	| { readonly action: 'allow'; readonly chunk: string }
	| { readonly action: 'redact'; readonly chunk: string }
	| { readonly action: 'drop' };

export interface ExecutionPushHooksV2 {
	readonly version: 2;

	/**
	 * Runs on the Control Plane before sending `nodeExecuteAfter` / `nodeExecuteAfterData`
	 * to an editor session. Errors or timeouts fail closed (strip data and suppress data frame).
	 */
	onBeforeNodeAfterPush(
		handler: (
			context: LivePushNodeAfterContextV2,
			taskData: Record<string, unknown>,
		) => Promise<LivePushNodeAfterDecisionV2>,
	): void;

	/**
	 * Runs on the Control Plane before sending an ephemeral `step:stream-chunk` frame
	 * to an editor session. Errors or timeouts fail closed (drop chunk).
	 */
	onBeforeStreamChunkPush(
		handler: (
			context: LivePushStreamChunkContextV2,
			chunk: string,
		) => Promise<LivePushStreamChunkDecisionV2>,
	): void;
}
