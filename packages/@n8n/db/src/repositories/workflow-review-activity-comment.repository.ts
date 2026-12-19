import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { WorkflowReviewActivityComment } from '../entities/workflow-review-activity-comment.ee';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class WorkflowReviewActivityCommentTable extends BaseRepository<WorkflowReviewActivityComment> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowReviewActivityComment, dataSource.manager, transactionRunner);
	}
}

@Service()
export class WorkflowReviewActivityCommentRepository {
	private readonly table: WorkflowReviewActivityCommentTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowReviewActivityCommentTable(dataSource, transactionRunner);
	}

	async createComment(
		input: {
			activityId: number;
			createdById: string | null;
			body: string;
		},
		ctx: OperationContext,
	): Promise<WorkflowReviewActivityComment> {
		const entity = this.table.create(input);
		return await this.table.managerFor(ctx).save(WorkflowReviewActivityComment, entity);
	}
}
