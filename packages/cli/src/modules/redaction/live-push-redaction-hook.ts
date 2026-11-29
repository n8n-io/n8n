import { Service } from '@n8n/di';
import type { ExecutionSecurityContext, WorkflowExecuteMode } from 'n8n-workflow';

export interface NodeAfterPushPayload {
	readonly nodeName: string;
	readonly executionId: string;
	readonly data: Record<string, unknown>;
}

export interface StreamChunkPushPayload {
	readonly nodeName: string;
	readonly executionId: string;
	readonly content: string;
	readonly metadata?: Record<string, unknown>;
}

/**
 * Canonical context shape aligned with `packages/@n8n/hooks-api/src/v2/push-hooks.ts`.
 * `viewerUserId` is intentionally separate from `securityContext` (the execution's
 * actor/OBO) because the user viewing a live push stream may differ from the
 * principal that triggered the execution.
 */
export interface ExecutionPushHookContextV2 {
	readonly executionId: string;
	readonly workflowId: string;
	readonly mode: WorkflowExecuteMode;
	readonly securityContext: ExecutionSecurityContext;
	readonly viewerUserId?: string;
}

export interface ExecutionPushHooksV2 {
	onBeforeNodeAfterPush(
		ctx: ExecutionPushHookContextV2,
		payload: NodeAfterPushPayload,
	): Promise<NodeAfterPushPayload>;
	onBeforeStreamChunkPush(
		ctx: ExecutionPushHookContextV2,
		payload: StreamChunkPushPayload,
	): Promise<StreamChunkPushPayload>;
}

export type ViewerRevealChecker = (params: {
	viewerUserId: string;
	workflowId: string;
	projectId: string;
}) => Promise<boolean>;

export const REDACTED_STREAM_PLACEHOLDER = '[REDACTED]';

function requiresRedactionForMode(
	securityContext: ExecutionSecurityContext | undefined,
	mode: WorkflowExecuteMode,
): boolean {
	// Fail closed when securityContext is missing.
	if (!securityContext) return true;
	return mode === 'manual'
		? securityContext.redactionFloor.manual
		: securityContext.redactionFloor.production;
}

/**
 * Fail-closed live-push redaction hook (`CET-295`) implementing the canonical
 * `ExecutionPushHooksV2` contract, ready to wire into `PublicExecutionPushHooksService`.
 */
@Service()
export class LivePushRedactionHook implements ExecutionPushHooksV2 {
	private revealChecker: ViewerRevealChecker = async () => false;

	/**
	 * Injects the viewer reveal-permission check (e.g., RBAC `execution:readUnredacted`).
	 * Defaults to fail-closed (`false`) until wired.
	 */
	setRevealChecker(checker: ViewerRevealChecker): void {
		this.revealChecker = checker;
	}

	async onBeforeNodeAfterPush(
		ctx: ExecutionPushHookContextV2,
		payload: NodeAfterPushPayload,
	): Promise<NodeAfterPushPayload> {
		if (!requiresRedactionForMode(ctx.securityContext, ctx.mode)) {
			return payload;
		}

		if (await this.canViewerReveal(ctx)) {
			return payload;
		}

		const safeMetadata: Record<string, unknown> = { redacted: true };
		for (const key of [
			'startTime',
			'executionTime',
			'executionIndex',
			'executionStatus',
		] as const) {
			if (key in payload.data) {
				safeMetadata[key] = payload.data[key];
			}
		}

		return {
			...payload,
			data: safeMetadata,
		};
	}

	async onBeforeStreamChunkPush(
		ctx: ExecutionPushHookContextV2,
		payload: StreamChunkPushPayload,
	): Promise<StreamChunkPushPayload> {
		if (!requiresRedactionForMode(ctx.securityContext, ctx.mode)) {
			return payload;
		}

		if (await this.canViewerReveal(ctx)) {
			return payload;
		}

		return {
			...payload,
			content: REDACTED_STREAM_PLACEHOLDER,
			metadata: { redacted: true },
		};
	}

	private async canViewerReveal(ctx: ExecutionPushHookContextV2): Promise<boolean> {
		if (!ctx.viewerUserId || !ctx.securityContext) {
			return false;
		}
		try {
			return await this.revealChecker({
				viewerUserId: ctx.viewerUserId,
				workflowId: ctx.workflowId,
				projectId: ctx.securityContext.projectId,
			});
		} catch {
			// Fail closed on permission-service error or timeout.
			return false;
		}
	}
}
