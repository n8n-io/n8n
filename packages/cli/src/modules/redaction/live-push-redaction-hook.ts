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

const SAFE_EXECUTION_STATUSES = new Set([
	'canceled',
	'crashed',
	'error',
	'new',
	'running',
	'success',
	'unknown',
	'waiting',
]);

function requiresRedactionForMode(
	securityContext: ExecutionSecurityContext | undefined,
	mode: WorkflowExecuteMode,
): boolean {
	// Fail closed when securityContext or its redactionFloor/redactionPolicy is missing or partial.
	if (!securityContext || typeof securityContext !== 'object') return true;
	const candidate = securityContext as unknown as Record<string, unknown>;
	const rawFloor =
		candidate.redactionFloor !== undefined ? candidate.redactionFloor : candidate.redactionPolicy;
	if (!rawFloor || typeof rawFloor !== 'object') return true;
	const floor = rawFloor as Record<string, unknown>;
	if (typeof floor.production === 'boolean' && typeof floor.manual === 'boolean') {
		return mode === 'manual' ? floor.manual : floor.production || floor.manual;
	}
	if (floor.enforcedByLicense === true || floor.policy === 'all') {
		return true;
	}
	if (floor.policy === 'production') {
		return mode !== 'manual';
	}
	if (floor.policy === 'off' || floor.policy === 'none') {
		return false;
	}
	if (typeof floor.policyId === 'string') {
		const normalized = floor.policyId.trim().toLowerCase();
		return normalized !== 'off' && normalized !== 'none';
	}
	return true;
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
		if (payload.data && typeof payload.data === 'object') {
			for (const key of ['startTime', 'executionTime', 'executionIndex'] as const) {
				const value = payload.data[key];
				if (typeof value === 'number' && Number.isFinite(value)) {
					safeMetadata[key] = value;
				}
			}
			const status = payload.data.executionStatus;
			if (typeof status === 'string' && SAFE_EXECUTION_STATUSES.has(status)) {
				safeMetadata.executionStatus = status;
			}
		}

		return {
			nodeName: payload.nodeName,
			executionId: payload.executionId,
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
			nodeName: payload.nodeName,
			executionId: payload.executionId,
			content: REDACTED_STREAM_PLACEHOLDER,
			metadata: { redacted: true },
		};
	}

	private async canViewerReveal(ctx: ExecutionPushHookContextV2): Promise<boolean> {
		if (
			!ctx.viewerUserId ||
			!ctx.securityContext ||
			typeof ctx.securityContext.projectId !== 'string' ||
			ctx.securityContext.projectId.trim().length === 0
		) {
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
