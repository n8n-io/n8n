import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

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
		if (registrations.length === 0) return [];
		const manager = this.table.managerFor(ctx);
		await manager.upsert(
			WorkflowTriggerRegistration,
			registrations.map(({ nodeId, registrationId }) => ({
				workflowId,
				nodeId,
				registrationId,
				versionId,
				// Upsert skips `@BeforeUpdate`.
				updatedAt: new Date(),
			})),
			['workflowId', 'nodeId'],
		);
		const stored = await manager
			.createQueryBuilder(WorkflowTriggerRegistration, 'r')
			.where('r.workflowId = :workflowId', { workflowId })
			.andWhere('r.nodeId IN (:...nodeIds)', { nodeIds: registrations.map(({ nodeId }) => nodeId) })
			.getMany();
		return stored.map(toRow);
	}

	/** Deletes the registrations of the nodes and returns the rows it removed; unknown node ids are ignored. */
	async deleteRegistrations(
		workflowId: string,
		nodeIds: readonly string[],
		ctx: OperationContext,
	): Promise<WorkflowTriggerRegistrationRow[]> {
		if (nodeIds.length === 0) return [];
		const manager = this.table.managerFor(ctx);
		// Select first: SQLite has no `RETURNING` through TypeORM.
		const existing = await manager
			.createQueryBuilder(WorkflowTriggerRegistration, 'r')
			.where('r.workflowId = :workflowId', { workflowId })
			.andWhere('r.nodeId IN (:...nodeIds)', { nodeIds })
			.getMany();
		if (existing.length === 0) return [];
		await manager
			.createQueryBuilder()
			.delete()
			.from(WorkflowTriggerRegistration)
			.where('"workflowId" = :workflowId AND "nodeId" IN (:...nodeIds)', {
				workflowId,
				nodeIds: existing.map((row) => row.nodeId),
			})
			.execute();
		return existing.map(toRow);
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
		if (workflowIds.length === 0) return [];
		const found = await this.table
			.managerFor(ctx)
			.createQueryBuilder(WorkflowTriggerRegistration, 'r')
			.where('r.workflowId IN (:...workflowIds)', { workflowIds })
			.getMany();
		return found.map(toRow);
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
