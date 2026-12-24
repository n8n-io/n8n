import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { AnnotationVote } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import { ExecutionAnnotation } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class ExecutionAnnotationTable extends BaseRepository<ExecutionAnnotation> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionAnnotation, dataSource.manager, transactionRunner);
	}
}

@Service()
export class ExecutionAnnotationRepository {
	private readonly table: ExecutionAnnotationTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ExecutionAnnotationTable(dataSource, transactionRunner);
	}

	async upsertVoteByExecutionId(
		executionId: string,
		vote: AnnotationVote | null | undefined,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.upsert(ExecutionAnnotation, { execution: { id: executionId }, vote }, ['execution']);
	}

	async upsertForTagUpdate(executionId: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.upsert(ExecutionAnnotation, { execution: { id: executionId } }, ['execution']);
	}

	async findByExecutionIdOrFail(
		executionId: string,
		ctx: OperationContext,
	): Promise<ExecutionAnnotation> {
		return await this.table.managerFor(ctx).findOneOrFail(ExecutionAnnotation, {
			where: { execution: { id: executionId } },
		});
	}

	async findWithTagsByExecutionId(
		executionId: string,
		ctx: OperationContext,
	): Promise<ExecutionAnnotation | null> {
		return await this.table.managerFor(ctx).findOne(ExecutionAnnotation, {
			where: { execution: { id: executionId } },
			relations: ['tags'],
		});
	}

	async findWithTagsByExecutionIdOrFail(
		executionId: string,
		ctx: OperationContext,
	): Promise<ExecutionAnnotation> {
		return await this.table.managerFor(ctx).findOneOrFail(ExecutionAnnotation, {
			where: { execution: { id: executionId } },
			relations: ['tags'],
		});
	}
}
