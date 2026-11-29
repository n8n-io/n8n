import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type {
	ExecutionActionContextV2,
	ExecutionActionDecisionV2,
	ExecutionActionHooksV2,
} from '@n8n/hooks-api';

type ActionDispatchHandler = (
	context: ExecutionActionContextV2,
) => Promise<ExecutionActionDecisionV2>;

const DEFAULT_ACTION_TIMEOUT_MS = 5_000;

/**
 * Control Plane registry and fail-closed runner for {@link ExecutionActionHooksV2}.
 *
 * Aligns with Engine v2 step kinds (`graph`, `spawned`, `recorded`) and `round` numbers so
 * guardrails, held-action approvals, and simulation intercept declared actions without
 * leaking AI-library types into `packages/@n8n/engine/`.
 */
@Service()
export class PublicExecutionActionHooksService implements ExecutionActionHooksV2 {
	readonly version = 2;

	private readonly handlers: ActionDispatchHandler[] = [];

	constructor(
		private readonly logger: Logger,
		private readonly handlerTimeoutMs = DEFAULT_ACTION_TIMEOUT_MS,
	) {}

	onBeforeActionDispatch(handler: ActionDispatchHandler): void {
		this.handlers.push(handler);
	}

	async runBeforeActionDispatch(
		context: ExecutionActionContextV2,
	): Promise<ExecutionActionDecisionV2> {
		for (const handler of this.handlers) {
			try {
				const decision = await this.withTimeout(handler(context));
				if (decision.action !== 'allow') {
					return decision;
				}
			} catch (error) {
				const reason = error instanceof Error ? error.message : 'Action hook failed';
				this.logger.error('Pre-action hook failed; failing closed', {
					executionId: context.executionId,
					stepId: context.stepId,
					stepKind: context.stepKind,
					round: context.round,
					error,
				});
				return { action: 'deny', code: 'ACTION_HOOK_ERROR', reason };
			}
		}

		return { action: 'allow' };
	}

	private async withTimeout<T>(promise: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				promise,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error(`Action hook timed out after ${this.handlerTimeoutMs}ms`)),
						this.handlerTimeoutMs,
					);
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
}
