import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import type { WorkflowIdsQuery } from '@n8n/db';
import { Service } from '@n8n/di';

/** Subqueries of workflow ids for the "Won't execute" filter. `null` means that no workflow matches. */
export type ExecutionBlockedWorkflowIds = {
	/** The workflows that match any of the causes. */
	anyCause: WorkflowIdsQuery | null;
	/** The workflows that match each cause. */
	byCause: Partial<Record<WorkflowExecutionBlockCause, WorkflowIdsQuery | null>>;
};

export interface ExecutionBlockedWorkflowsProvider {
	findExecutionBlockedWorkflowIds(
		causes: readonly WorkflowExecutionBlockCause[],
	): Promise<ExecutionBlockedWorkflowIds>;
}

@Service()
export class ExecutionBlockedWorkflowsProviderProxy implements ExecutionBlockedWorkflowsProvider {
	private provider: ExecutionBlockedWorkflowsProvider | null = null;

	registerProvider(provider: ExecutionBlockedWorkflowsProvider): void {
		this.provider = provider;
	}

	async findExecutionBlockedWorkflowIds(
		causes: readonly WorkflowExecutionBlockCause[],
	): Promise<ExecutionBlockedWorkflowIds> {
		return (
			(await this.provider?.findExecutionBlockedWorkflowIds(causes)) ?? {
				anyCause: null,
				byCause: {},
			}
		);
	}
}
