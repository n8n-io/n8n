import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type {
	ExecutionAdmissionContextV2,
	ExecutionAdmissionDecisionV2,
	ExecutionAdmissionHooksV2,
} from '@n8n/hooks-api';

import { ExternalHooks } from '@/external-hooks';

type AdmissionHandler = (
	context: ExecutionAdmissionContextV2,
) => Promise<ExecutionAdmissionDecisionV2>;

const DEFAULT_ADMISSION_TIMEOUT_MS = 5_000;

/**
 * Control Plane registry and fail-closed runner for {@link ExecutionAdmissionHooksV2}.
 *
 * Runs as Step 4 of `ExecutionAdmissionService` (after Execution Security, Scale & Backpressure,
 * and Flags & Telemetry). Also bridges frozen v1 `workflow.preExecute` hooks so existing
 * extensions enforce admission on Engine v2 and agent runs without modification.
 */
@Service()
export class PublicExecutionAdmissionHooksService implements ExecutionAdmissionHooksV2 {
	readonly version = 2;

	private readonly handlers: AdmissionHandler[] = [];

	constructor(
		private readonly externalHooks: ExternalHooks,
		private readonly logger: Logger,
		private readonly handlerTimeoutMs = DEFAULT_ADMISSION_TIMEOUT_MS,
	) {}

	onPreExecute(handler: AdmissionHandler): void {
		this.handlers.push(handler);
	}

	async runPreExecute(context: ExecutionAdmissionContextV2): Promise<ExecutionAdmissionDecisionV2> {
		// Bridge frozen v1 workflow.preExecute hooks first so existing cloud hooks apply to v2.
		try {
			await this.withTimeout(
				this.externalHooks.run('workflow.preExecute', [
					{
						id: context.workflowId,
						name: context.workflowName,
						active: context.workflowActive,
					},
					context.mode,
					undefined,
					undefined,
				]),
			);
		} catch (error) {
			const reason = error instanceof Error ? error.message : 'Blocked by v1 pre-execute hook';
			this.logger.warn('Execution denied by v1 workflow.preExecute bridge', {
				executionId: context.executionId,
				workflowId: context.workflowId,
				reason,
			});
			return { action: 'deny', code: 'V1_PRE_EXECUTE_DENIED', reason };
		}

		for (const handler of this.handlers) {
			try {
				const decision = await this.withTimeout(handler(context));
				if (decision.action === 'deny') {
					return decision;
				}
			} catch (error) {
				const reason = error instanceof Error ? error.message : 'Admission hook failed';
				this.logger.error('Admission hook failed; failing closed', {
					executionId: context.executionId,
					workflowId: context.workflowId,
					error,
				});
				return { action: 'deny', code: 'ADMISSION_HOOK_ERROR', reason };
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
						() => reject(new Error(`Admission hook timed out after ${this.handlerTimeoutMs}ms`)),
						this.handlerTimeoutMs,
					);
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
}
