import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { WorkflowReviewRequestAuthor } from '../entities/workflow-review-request-author.ee';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class WorkflowReviewRequestAuthorTable extends BaseRepository<WorkflowReviewRequestAuthor> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowReviewRequestAuthor, dataSource.manager, transactionRunner);
	}
}

@Service()
export class WorkflowReviewRequestAuthorRepository {
	private readonly table: WorkflowReviewRequestAuthorTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowReviewRequestAuthorTable(dataSource, transactionRunner);
	}

	async addAuthor(
		input: {
			workflowReviewRequestId: string;
			userId: string;
		},
		ctx: OperationContext,
	): Promise<WorkflowReviewRequestAuthor> {
		const entity = this.table.create({
			workflowReviewRequestId: input.workflowReviewRequestId,
			userId: input.userId,
		});

		return await this.table.managerFor(ctx).save(WorkflowReviewRequestAuthor, entity);
	}

	/** Idempotent: checks the composite PK explicitly instead of relying on `save` upsert semantics. */
	async addAuthorIfMissing(
		input: {
			workflowReviewRequestId: string;
			userId: string;
		},
		ctx: OperationContext,
	): Promise<void> {
		if (await this.isAuthor(input, ctx)) return;

		await this.addAuthor(input, ctx);
	}

	async isAuthor(
		input: {
			workflowReviewRequestId: string;
			userId: string;
		},
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(WorkflowReviewRequestAuthor, {
			workflowReviewRequestId: input.workflowReviewRequestId,
			userId: input.userId,
		});
	}

	async findByRequestIds(
		requestIds: string[],
		ctx: OperationContext,
	): Promise<WorkflowReviewRequestAuthor[]> {
		if (requestIds.length === 0) {
			return [];
		}

		return await this.table.managerFor(ctx).find(WorkflowReviewRequestAuthor, {
			where: { workflowReviewRequestId: In(requestIds) },
			order: { userId: 'ASC' },
		});
	}

	/** Of the given requests, the ones this user authored — batched `isAuthor`. */
	async findRequestIdsForUser(
		requestIds: string[],
		userId: string,
		ctx: OperationContext,
	): Promise<Set<string>> {
		if (requestIds.length === 0) {
			return new Set();
		}

		const rows = await this.table.managerFor(ctx).find(WorkflowReviewRequestAuthor, {
			select: { workflowReviewRequestId: true },
			where: { workflowReviewRequestId: In(requestIds), userId },
		});

		return new Set(rows.map((row) => row.workflowReviewRequestId));
	}
}
