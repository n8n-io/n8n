import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import chunk from 'lodash/chunk';

import { WorkflowTriggerRegistration } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { BaseRepository } from './base-repository';

class WorkflowTriggerRegistrationTable extends BaseRepository<WorkflowTriggerRegistration> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowTriggerRegistration, dataSource.manager, transactionRunner);
	}
}

export interface WorkflowTriggerRegistrationRow {
	workflowId: string;
	nodeId: string;
	registrationId: string;
	versionId: string;
	replicaCount: number;
}

export interface WorkflowTriggerRegistrationPosition {
	workflowId: string;
	nodeId: string;
}

const UPSERT_CHUNK_SIZE = 100;

const QUERY_CHUNK_SIZE = 500;

const toRow = (entity: WorkflowTriggerRegistration): WorkflowTriggerRegistrationRow => ({
	workflowId: entity.workflowId,
	nodeId: entity.nodeId,
	registrationId: entity.registrationId,
	versionId: entity.versionId,
	replicaCount: entity.replicaCount,
});

@Service()
export class WorkflowTriggerRegistrationRepository {
	private readonly table: WorkflowTriggerRegistrationTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowTriggerRegistrationTable(dataSource, transactionRunner);
	}

	/** Inserts or replaces the registration of each node and returns the stored rows; a replaced row keeps its replica count. */
	async upsertRegistrations(
		workflowId: string,
		versionId: string,
		registrations: ReadonlyArray<{ nodeId: string; registrationId: string }>,
		ctx: OperationContext,
	): Promise<WorkflowTriggerRegistrationRow[]> {
		const manager = this.table.managerFor(ctx);
		const rows: WorkflowTriggerRegistrationRow[] = [];
		for (const batch of chunk(registrations, UPSERT_CHUNK_SIZE)) {
			await manager.upsert(
				WorkflowTriggerRegistration,
				batch.map(({ nodeId, registrationId }) => ({
					workflowId,
					nodeId,
					registrationId,
					versionId,
					updatedAt: new Date(),
				})),
				['workflowId', 'nodeId'],
			);
			const stored = await manager
				.createQueryBuilder(WorkflowTriggerRegistration, 'r')
				.where('r.workflowId = :workflowId', { workflowId })
				.andWhere('r.nodeId IN (:...nodeIds)', { nodeIds: batch.map(({ nodeId }) => nodeId) })
				.getMany();
			rows.push(...stored.map(toRow));
		}
		return rows;
	}

	/** Deletes the registrations of the nodes and returns the rows it removed; unknown node ids are ignored. */
	async deleteRegistrations(
		workflowId: string,
		nodeIds: readonly string[],
		ctx: OperationContext,
	): Promise<WorkflowTriggerRegistrationRow[]> {
		const manager = this.table.managerFor(ctx);
		const removed: WorkflowTriggerRegistrationRow[] = [];
		for (const batch of chunk(nodeIds, QUERY_CHUNK_SIZE)) {
			const existing = await manager
				.createQueryBuilder(WorkflowTriggerRegistration, 'r')
				.where('r.workflowId = :workflowId', { workflowId })
				.andWhere('r.nodeId IN (:...nodeIds)', { nodeIds: batch })
				.getMany();
			if (existing.length === 0) continue;
			await manager
				.createQueryBuilder()
				.delete()
				.from(WorkflowTriggerRegistration)
				.where('"workflowId" = :workflowId AND "nodeId" IN (:...nodeIds)', {
					workflowId,
					nodeIds: existing.map((row) => row.nodeId),
				})
				.execute();
			removed.push(...existing.map(toRow));
		}
		return removed;
	}

	/** Returns the node ids that have a registration in the workflow. */
	async findNodeIds(workflowId: string, ctx: OperationContext = {}): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(WorkflowTriggerRegistration, 'r')
			.select('r.nodeId')
			.where('r.workflowId = :workflowId', { workflowId })
			.getMany();
		return rows.map((row) => row.nodeId);
	}

	/** Returns the registrations of the workflows. */
	async findByWorkflowIds(
		workflowIds: readonly string[],
		ctx: OperationContext = {},
	): Promise<WorkflowTriggerRegistrationRow[]> {
		const manager = this.table.managerFor(ctx);
		const rows: WorkflowTriggerRegistrationRow[] = [];
		for (const batch of chunk(workflowIds, QUERY_CHUNK_SIZE)) {
			const found = await manager
				.createQueryBuilder(WorkflowTriggerRegistration, 'r')
				.where('r.workflowId IN (:...workflowIds)', { workflowIds: batch })
				.getMany();
			rows.push(...found.map(toRow));
		}
		return rows;
	}

	/** Returns up to `limit` registrations ordered by workflow and node, starting after the position. */
	async pageAfter(
		after: WorkflowTriggerRegistrationPosition | undefined,
		limit: number,
		ctx: OperationContext = {},
	): Promise<WorkflowTriggerRegistrationRow[]> {
		const query = this.table.managerFor(ctx).createQueryBuilder(WorkflowTriggerRegistration, 'r');
		if (after !== undefined) {
			query.where(
				'(r.workflowId > :workflowId OR (r.workflowId = :workflowId AND r.nodeId > :nodeId))',
				after,
			);
		}
		const rows = await query
			.orderBy('r.workflowId', 'ASC')
			.addOrderBy('r.nodeId', 'ASC')
			.limit(limit)
			.getMany();
		return rows.map(toRow);
	}
}
