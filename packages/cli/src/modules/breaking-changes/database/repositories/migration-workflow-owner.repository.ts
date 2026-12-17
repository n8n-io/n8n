import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { MigrationWorkflowOwner } from '../entities/migration-workflow-owner.entity';

/** The owner the heuristic proposes for one workflow. */
export interface OwnerSuggestion {
	workflowId: string;
	userId: string;
}

// File-private. Never exported, never registered with DI.
class MigrationWorkflowOwnerTable extends BaseRepository<MigrationWorkflowOwner> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(MigrationWorkflowOwner, dataSource.manager, transactionRunner);
	}
}

@Service()
export class MigrationWorkflowOwnerRepository {
	private readonly table: MigrationWorkflowOwnerTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new MigrationWorkflowOwnerTable(dataSource, transactionRunner);
	}

	async findByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<MigrationWorkflowOwner[]> {
		if (workflowIds.length === 0) return [];
		return await this.table.managerFor(ctx).find(MigrationWorkflowOwner, {
			where: { workflowId: In(workflowIds) },
		});
	}

	/**
	 * Sets the owner a person chose, over a suggestion or an earlier assignment.
	 * One statement, so a sync that writes a suggestion at the same time cannot
	 * slip a row in between and fail the assignment.
	 */
	async assign(
		workflowId: string,
		userId: string,
		assignedById: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.upsert(
				MigrationWorkflowOwner,
				{ workflowId, userId, source: 'assigned', assignedById, assignedAt: new Date() },
				['workflowId'],
			);
	}

	/**
	 * Replaces whatever owner the workflow has with the heuristic's suggestion,
	 * or leaves it without one. Both steps succeed or fail together.
	 */
	async resetToSuggestion(
		workflowId: string,
		suggestedUserId: string | undefined,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager) => {
			await manager.delete(MigrationWorkflowOwner, { workflowId });
			if (!suggestedUserId) return;
			await manager.insert(MigrationWorkflowOwner, {
				workflowId,
				userId: suggestedUserId,
				source: 'suggested',
				assignedById: null,
				assignedAt: null,
			});
		});
	}

	/**
	 * Writes the heuristic's suggestions for a batch of workflows. A workflow in
	 * `workflowIds` without a suggestion loses any earlier suggestion. A workflow a
	 * person assigned keeps its owner: an assignment is never overwritten here.
	 */
	async replaceSuggestions(
		workflowIds: string[],
		suggestions: OwnerSuggestion[],
		ctx: OperationContext,
	): Promise<void> {
		if (workflowIds.length === 0) return;

		// Both writes succeed or fail together, so a failed insert cannot leave the
		// batch without the suggestions it had before.
		await this.table.runInTransaction(ctx, async (manager) => {
			// Earlier suggestions for the batch go first, so each workflow ends with at most
			// one row. The insert then ignores every workflow that still has a row, which is
			// exactly the assigned ones.
			await manager.delete(MigrationWorkflowOwner, {
				workflowId: In(workflowIds),
				source: 'suggested',
			});

			const batch = new Set(workflowIds);
			const rows = suggestions
				.filter((suggestion) => batch.has(suggestion.workflowId))
				.map((suggestion) => ({
					...suggestion,
					source: 'suggested' as const,
					assignedById: null,
					assignedAt: null,
				}));
			if (rows.length === 0) return;

			await manager
				.createQueryBuilder()
				.insert()
				.into(MigrationWorkflowOwner)
				.values(rows)
				.orIgnore()
				.execute();
		});
	}
}
