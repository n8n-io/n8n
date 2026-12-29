import {
	type ExecutionLedgerBacklogStats,
	type ExecutionLedgerEndedFacts,
	type ExecutionLedgerParkedRowCounts,
	type ExecutionLedgerStartedFacts,
	type ExecutionLedgerWriter,
	type ExecutionLedgerWriteResult,
	WorkflowProjectService,
} from '@n8n/backend-services';
import { isEntityNotFoundError, type OperationContext, SharedWorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';

import { ExecutionLedgerRepository } from './database/repositories/execution-ledger.repository';
import { toEndedRow, toStartedRow } from './ledger-row.mapper';
import { ExecutionLedgerParkedStatsService } from './parked/execution-ledger-parked-stats.service';

/** Bound to the core `ExecutionLedger` service by the module. */
@Service()
export class ExecutionLedgerRowWriter implements ExecutionLedgerWriter {
	constructor(
		private readonly repository: ExecutionLedgerRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowProjectService: WorkflowProjectService,
		private readonly parkedStats: ExecutionLedgerParkedStatsService,
	) {}

	async writeStarted(
		facts: ExecutionLedgerStartedFacts,
		ctx: OperationContext,
	): Promise<ExecutionLedgerWriteResult> {
		const projectId = await this.resolveProjectId(facts, ctx);
		await this.repository.append(toStartedRow(facts, projectId, uuidv7()), ctx);
		return { hasOwnerProject: projectId !== null };
	}

	async writeEnded(
		facts: ExecutionLedgerEndedFacts,
		ctx: OperationContext,
	): Promise<ExecutionLedgerWriteResult> {
		const projectId = await this.resolveProjectId(facts, ctx);
		await this.repository.append(toEndedRow(facts, projectId, uuidv7()), ctx);
		return { hasOwnerProject: projectId !== null };
	}

	async getBacklogStats(): Promise<ExecutionLedgerBacklogStats> {
		return await this.repository.getBacklogStats();
	}

	async getParkedRowCounts(): Promise<ExecutionLedgerParkedRowCounts> {
		return await this.parkedStats.getParkedRowCounts();
	}

	/** Null when the workflow has no owner project. An empty ID from a caller counts as none. */
	private async resolveProjectId(
		{ projectId, workflowId }: ExecutionLedgerStartedFacts,
		ctx: OperationContext,
	): Promise<string | null> {
		const known = projectId === '' ? undefined : projectId;
		return known ?? (await this.findProjectId(workflowId, ctx)) ?? null;
	}

	/**
	 * Reads on the transaction connection when there is one. A cache miss reads on a second
	 * connection, which deadlocks a single-connection pool inside a transaction.
	 */
	private async findProjectId(workflowId: string, ctx: OperationContext) {
		if (ctx.trx) {
			return await this.sharedWorkflowRepository.getWorkflowOwningProjectId(workflowId, ctx);
		}

		try {
			return (await this.workflowProjectService.getWorkflowProjectCached(workflowId)).id;
		} catch (error) {
			if (isEntityNotFoundError(error)) return undefined;
			throw error;
		}
	}
}
