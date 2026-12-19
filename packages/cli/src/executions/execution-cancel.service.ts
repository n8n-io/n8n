import {
	ExecutionLedger,
	toEndedFactsFromCancel,
	type ExecutionLedgerEndedFacts,
} from '@n8n/backend-services';
import type { CanceledExecution, OperationContext } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { ExecutionStatus } from 'n8n-workflow';

import { readOwnerProjectId } from './owner-project-for-ledger';

/**
 * Marks executions as `canceled`. A cancel write runs no execution lifecycle hooks,
 * so it also inserts the ledger `ended` rows, in the same transaction as the status.
 */
@Service()
export class ExecutionCancelService {
	constructor(
		private readonly executionRepository: ExecutionRepository,
		private readonly executionLedger: ExecutionLedger,
	) {}

	/**
	 * The `ended` facts of a run that a cancel write ends, or undefined when the ledger is
	 * off. Reads the owner project before the write transaction, so the ledger insert needs
	 * no second connection.
	 */
	async endedFacts(execution: CanceledExecution): Promise<ExecutionLedgerEndedFacts | undefined> {
		if (!this.executionLedger.isEnabled) return undefined;

		const projectId = execution.project?.id ?? (await readOwnerProjectId(execution.workflowId));
		return toEndedFactsFromCancel(execution, projectId);
	}

	async markAsCanceled(
		executionIds: string[],
		fromStatuses?: readonly ExecutionStatus[],
	): Promise<{ canceled: CanceledExecution[] }> {
		const inTransaction = this.executionLedger.isEnabled
			? async (rows: CanceledExecution[], ctx: OperationContext) => {
					if (rows.length === 0) return;

					await this.executionLedger.recordEndedBatchInTransaction(
						rows.map((row) => toEndedFactsFromCancel(row)),
						ctx,
					);
				}
			: undefined;

		const canceled = await this.executionRepository.markAsCanceled(
			executionIds,
			fromStatuses,
			inTransaction,
		);
		return { canceled };
	}
}
