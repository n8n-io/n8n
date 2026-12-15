import { BaseRepository, type OperationContext, SharedWorkflow, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { InsightsMetadata } from './insights-metadata.entity';
import { FOLD_ROWS_PER_STATEMENT } from './insights-shared';

type WorkflowOwner = Pick<
	InsightsMetadata,
	'workflowId' | 'workflowName' | 'projectId' | 'projectName'
>;

// File-private. Never exported, never registered with DI.
class InsightsMetadataTable extends BaseRepository<InsightsMetadata> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InsightsMetadata, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InsightsMetadataRepository {
	private readonly table: InsightsMetadataTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InsightsMetadataTable(dataSource, transactionRunner);
	}

	/** The current owner and names apply to the full history, including a replay after a move. */
	async resolveFoldMetadata(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, number>> {
		const manager = this.table.managerFor(ctx);
		const metaIds = new Map<string, number>();
		for (let start = 0; start < workflowIds.length; start += FOLD_ROWS_PER_STATEMENT) {
			const ids = workflowIds.slice(start, start + FOLD_ROWS_PER_STATEMENT);
			const query = manager
				.createQueryBuilder(SharedWorkflow, 'sw')
				.innerJoin('sw.workflow', 'workflow')
				.innerJoin('sw.project', 'project')
				.leftJoin(
					InsightsMetadata,
					'm',
					`m.workflowId = workflow.id AND m.projectId = project.id
					AND m.workflowName = workflow.name AND m.projectName = project.name`,
				)
				.select('workflow.id', 'workflowId')
				.addSelect('workflow.name', 'workflowName')
				.addSelect('project.id', 'projectId')
				.addSelect('project.name', 'projectName')
				.addSelect('m.metaId', 'metaId')
				.where('sw.workflowId IN (:...ids)', { ids })
				.andWhere('sw.role = :role', { role: 'workflow:owner' })
				.orderBy('sw.workflowId')
				.addOrderBy('sw.projectId');

			// Keep names and the owner role stable until commit without blocking other shared readers.
			if (manager.connection.options.type === 'postgres') {
				query.setLock('pessimistic_read', undefined, ['sw', 'workflow', 'project']);
			}
			const owners = await query.getRawMany<WorkflowOwner & { metaId: number | null }>();
			const changed: InsightsMetadata[] = [];
			for (const [i, { metaId, ...owner }] of owners.entries()) {
				// A workflow with more than one owner cannot be attributed to a single project.
				if (
					owners[i - 1]?.workflowId === owner.workflowId ||
					owners[i + 1]?.workflowId === owner.workflowId
				) {
					continue;
				}
				if (metaId === null) changed.push(manager.create(InsightsMetadata, owner));
				else metaIds.set(owner.workflowId, metaId);
			}
			if (changed.length === 0) continue;

			await this.upsertWorkflowMetadata(changed, ctx);
			const saved = await this.findByWorkflowIds(
				changed.map((row) => row.workflowId),
				ctx,
			);
			for (const row of saved) metaIds.set(row.workflowId, row.metaId);
		}
		return metaIds;
	}

	async upsertWorkflowMetadata(metadata: InsightsMetadata[], ctx: OperationContext): Promise<void> {
		if (metadata.length === 0) return;

		await this.table.managerFor(ctx).upsert(InsightsMetadata, metadata, ['workflowId']);
	}

	async findByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<InsightsMetadata[]> {
		if (workflowIds.length === 0) return [];

		return await this.table
			.managerFor(ctx)
			.findBy(InsightsMetadata, { workflowId: In(workflowIds) });
	}

	async findByWorkflowId(
		workflowId: string,
		ctx: OperationContext,
	): Promise<InsightsMetadata | null> {
		return await this.table.managerFor(ctx).findOneBy(InsightsMetadata, { workflowId });
	}

	/** Persists an insights metadata row and returns it with its generated id. For test fixtures. */
	async saveFixtureMetadata(
		metadata: InsightsMetadata,
		ctx: OperationContext,
	): Promise<InsightsMetadata> {
		return await this.table.managerFor(ctx).save(InsightsMetadata, metadata);
	}
}
