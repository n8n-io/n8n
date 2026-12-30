import {
	agentToolReferenceWhere,
	BaseRepository,
	type OperationContext,
	TransactionRunner,
	WorkflowEntity,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, type EntityManager } from '@n8n/typeorm';

import { AgentHistory } from '../entities/agent-history.entity';
import { AgentWorkflowDependency } from '../entities/agent-workflow-dependency.entity';
import { Agent, isProjectAgent } from '../entities/agent.entity';
import {
	extractAgentWorkflowRefs,
	extractErrorHandlingWorkflowId,
	extractGuardrailCheckWorkflowIds,
} from '../utils/extract-agent-workflow-refs';

export type AgentWorkflowDependencyReference = Pick<
	AgentWorkflowDependency,
	'agentId' | 'workflowId'
>;

class AgentWorkflowDependencyTable extends BaseRepository<AgentWorkflowDependency> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentWorkflowDependency, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentWorkflowDependencyRepository {
	private readonly table: AgentWorkflowDependencyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentWorkflowDependencyTable(dataSource, transactionRunner);
	}

	async refreshForAgent(agentId: string, ctx: OperationContext): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager) => {
			const isPostgres = manager.connection.options.type === 'postgres';

			// Starting with a write serializes the authoritative re-read on SQLite.
			if (!isPostgres) {
				await manager.delete(AgentWorkflowDependency, { agentId });
			}

			const agent = isPostgres
				? await manager.findOne(Agent, {
						where: { id: agentId },
						lock: { mode: 'pessimistic_write' },
					})
				: await manager.findOne(Agent, { where: { id: agentId } });

			// An instance agent has no project, so it has no project workflows to depend on.
			if (agent === null || !isProjectAgent(agent)) {
				if (isPostgres) await manager.delete(AgentWorkflowDependency, { agentId });
				return;
			}

			const publishedVersion =
				agent.activeVersionId === null
					? null
					: await manager.findOne(AgentHistory, {
							where: { versionId: agent.activeVersionId, agentId },
						});
			const refs = [
				...extractAgentWorkflowRefs(agent.schema),
				...extractAgentWorkflowRefs(publishedVersion?.schema),
			];
			const decisions = [agent.schema, publishedVersion?.schema].flatMap((config) =>
				(config?.hitlConfigurations ?? []).flatMap((interaction) =>
					interaction.method === 'workflow' ? [interaction.workflowId] : [],
				),
			);
			const workflowIds = [
				...new Set([
					...refs.flatMap((ref) => (ref.workflowId === undefined ? [] : [ref.workflowId])),
					...extractGuardrailCheckWorkflowIds(agent.schema),
					...extractGuardrailCheckWorkflowIds(publishedVersion?.schema),
					...[agent.schema, publishedVersion?.schema].flatMap((schema) => {
						const id = extractErrorHandlingWorkflowId(schema);
						return id ? [id] : [];
					}),
					...decisions,
				]),
			];
			const legacyWorkflowNames = [
				...new Set(refs.flatMap((ref) => (ref.workflowId === undefined ? [ref.workflow] : []))),
			];

			const resolvedWorkflowIds = await this.resolveWorkflowIds(
				manager,
				agent.projectId,
				workflowIds,
				legacyWorkflowNames,
			);
			const existingWorkflowIds = isPostgres
				? await this.lockWorkflows(manager, resolvedWorkflowIds)
				: resolvedWorkflowIds;

			if (isPostgres) {
				await manager.delete(AgentWorkflowDependency, { agentId });
			}

			const rows = [...existingWorkflowIds].map((workflowId) => ({ agentId, workflowId }));

			if (rows.length > 0) {
				await manager.insert(AgentWorkflowDependency, rows);
			}
		});
	}

	async removeForAgent(agentId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentWorkflowDependency, { agentId });
	}

	async findByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<AgentWorkflowDependencyReference[]> {
		if (workflowIds.length === 0) return [];

		return await this.table.managerFor(ctx).find(AgentWorkflowDependency, {
			select: ['agentId', 'workflowId'],
			where: { workflowId: In(workflowIds) },
		});
	}

	private async resolveWorkflowIds(
		manager: EntityManager,
		projectId: string,
		workflowIds: string[],
		legacyWorkflowNames: string[],
	): Promise<Set<string>> {
		const where = agentToolReferenceWhere(projectId, workflowIds, legacyWorkflowNames);
		if (where.length === 0) return new Set();

		const workflows = await manager.find(WorkflowEntity, { where, select: ['id'] });
		return new Set(workflows.map(({ id }) => id));
	}

	private async lockWorkflows(
		manager: EntityManager,
		workflowIds: ReadonlySet<string>,
	): Promise<Set<string>> {
		if (workflowIds.size === 0) return new Set();

		const query = manager
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.select(['workflow.id'])
			.where('workflow.id IN (:...workflowIds)', { workflowIds: [...workflowIds] })
			.orderBy('workflow.id', 'ASC')
			.setLock('pessimistic_write');

		return new Set((await query.getMany()).map(({ id }) => id));
	}
}
