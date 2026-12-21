import {
	type ExecutionLedgerBacklogStats,
	type ExecutionLedgerEndedFacts,
	type ExecutionLedgerParkedRowCounts,
	type ExecutionLedgerStartedFacts,
	type ExecutionLedgerWriter,
	type ExecutionLedgerWriteResult,
	WorkflowProjectService,
} from '@n8n/backend-services';
import { isEntityNotFoundError, type OperationContext } from '@n8n/db';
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

	async writeEndedBatch(
		facts: readonly ExecutionLedgerEndedFacts[],
		ctx: OperationContext,
	): Promise<ExecutionLedgerWriteResult[]> {
		if (facts.length === 0) return [];

		const resolvedProjects = new Map<string, string | null>();
		const rows = [];
		const results: ExecutionLedgerWriteResult[] = [];
		for (const item of facts) {
			const projectId = await this.resolveProjectId(item, ctx, resolvedProjects);
			rows.push(toEndedRow(item, projectId, uuidv7()));
			results.push({ hasOwnerProject: projectId !== null });
		}
		await this.repository.appendMany(rows, ctx);
		return results;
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
		cache?: Map<string, string | null>,
	): Promise<string | null> {
		const known = projectId === '' ? undefined : projectId;
		if (known !== undefined) return known;

		if (cache?.has(workflowId)) return cache.get(workflowId) ?? null;

		const resolved = (await this.findProjectId(workflowId, ctx)) ?? null;
		cache?.set(workflowId, resolved);
		return resolved;
	}

	/**
	 * Reads on the transaction connection when there is one. A cache miss reads on a second
	 * connection, which deadlocks a single-connection pool inside a transaction.
	 */
	private async findProjectId(workflowId: string, ctx: OperationContext) {
		if (ctx.trx) {
			return await this.workflowProjectService.findWorkflowProjectId(workflowId, ctx);
		}

		try {
			return (await this.workflowProjectService.getWorkflowProjectCached(workflowId)).id;
		} catch (error) {
			if (isEntityNotFoundError(error)) return undefined;
			throw error;
		}
	}
}
