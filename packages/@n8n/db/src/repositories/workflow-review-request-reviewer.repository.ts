import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { WorkflowReviewRequestReviewer } from '../entities/workflow-review-request-reviewer.ee';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class WorkflowReviewRequestReviewerTable extends BaseRepository<WorkflowReviewRequestReviewer> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowReviewRequestReviewer, dataSource.manager, transactionRunner);
	}
}

@Service()
export class WorkflowReviewRequestReviewerRepository {
	private readonly table: WorkflowReviewRequestReviewerTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowReviewRequestReviewerTable(dataSource, transactionRunner);
	}

	/** Runs in the caller's transaction and only appends rows. */
	async addReviewers(
		input: {
			workflowReviewRequestId: string;
			userIds: string[];
		},
		ctx: OperationContext,
	): Promise<WorkflowReviewRequestReviewer[]> {
		const uniqueUserIds = [...new Set(input.userIds)];
		if (uniqueUserIds.length === 0) {
			return [];
		}

		const entities = uniqueUserIds.map((userId) =>
			this.table.create({
				workflowReviewRequestId: input.workflowReviewRequestId,
				userId,
			}),
		);

		return await this.table.managerFor(ctx).save(WorkflowReviewRequestReviewer, entities);
	}

	async isReviewer(
		input: {
			workflowReviewRequestId: string;
			userId: string;
		},
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(WorkflowReviewRequestReviewer, {
			workflowReviewRequestId: input.workflowReviewRequestId,
			userId: input.userId,
		});
	}

	async findByRequestIds(
		requestIds: string[],
		ctx: OperationContext,
	): Promise<WorkflowReviewRequestReviewer[]> {
		if (requestIds.length === 0) {
			return [];
		}

		return await this.table.managerFor(ctx).find(WorkflowReviewRequestReviewer, {
			where: { workflowReviewRequestId: In(requestIds) },
			order: { userId: 'ASC' },
		});
	}

	/** Of the given requests, the ones this user is assigned to — batched `isReviewer`. */
	async findRequestIdsForUser(
		requestIds: string[],
		userId: string,
		ctx: OperationContext,
	): Promise<Set<string>> {
		if (requestIds.length === 0) {
			return new Set();
		}

		const rows = await this.table.managerFor(ctx).find(WorkflowReviewRequestReviewer, {
			select: { workflowReviewRequestId: true },
			where: { workflowReviewRequestId: In(requestIds), userId },
		});

		return new Set(rows.map((row) => row.workflowReviewRequestId));
	}
}
