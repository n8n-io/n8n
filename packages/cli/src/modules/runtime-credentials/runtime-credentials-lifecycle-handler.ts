import { OnLifecycleEvent } from '@n8n/decorators';
import type { WorkflowExecuteBeforeContext } from '@n8n/decorators';
import { Service } from '@n8n/di';

import { ExternalHooks } from '@/external-hooks';

import { RuntimeCredentialsAccessService } from './runtime-credentials-access.service';

/**
 * Runs the `workflow.atExecutionStart` external hook before the first node of each
 * workflow and sub-workflow execution. The hook can read and write the runtime
 * credentials of the execution, and a throw fails the execution.
 */
@Service()
export class RuntimeCredentialsLifecycleHandler {
	constructor(
		private readonly externalHooks: ExternalHooks,
		private readonly accessService: RuntimeCredentialsAccessService,
	) {}

	@OnLifecycleEvent('workflowExecuteBefore')
	async onWorkflowExecuteBefore(ctx: WorkflowExecuteBeforeContext): Promise<void> {
		// Only the engine's own call runs nodes. Queue mode also fires this on main once the
		// job is enqueued (the worker fires it again), and the failed-run recorders fire it
		// for a run that never started.
		if (!ctx.workflowInstance) return;
		if (!this.externalHooks.hasHook('workflow.atExecutionStart')) return;

		const runExecutionData = ctx.executionData;
		const runtimeData = runExecutionData?.executionData?.runtimeData;

		await this.externalHooks.run('workflow.atExecutionStart', [
			{
				workflowId: ctx.workflow.id,
				executionId: ctx.executionId,
				parentExecutionId: runtimeData?.parentExecutionId,
				mode: ctx.mode,
				getRuntimeCredential: async (alias) =>
					runExecutionData
						? await this.accessService.getRuntimeCredential(runExecutionData, alias)
						: undefined,
				setRuntimeCredential: async (alias, value) => {
					if (!runExecutionData) return;
					await this.accessService.setRuntimeCredential(runExecutionData, alias, value);
				},
			},
		]);
	}
}
