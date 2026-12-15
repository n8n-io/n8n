import type { AgentTaskConfig } from '@n8n/api-types';
import { BaseRepository, chunkIds, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import isEqual from 'lodash/isEqual';

import { AgentTaskClaim } from '../entities/agent-task-claim.entity';
import { AgentTask } from '../entities/agent-task.entity';
import { Agent } from '../entities/agent.entity';
import { getAgentTaskBody } from '../utils/agent-definition';

@Service()
export class AgentTaskRepository extends BaseRepository<AgentTask> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentTask, dataSource.manager, transactionRunner);
	}

	/** Check the active version and task ownership in the same statement that claims the run.
	 * The published schedule can differ from the current draft. */
	async claimOneTime(
		agentId: string,
		taskId: string,
		runAt: string,
		versionId: string,
	): Promise<boolean> {
		const connection = this.manager.connection;
		const { driver } = connection;
		const table = (entity: typeof AgentTaskClaim | typeof AgentTask | typeof Agent) => {
			const { schema, tableName } = connection.getMetadata(entity);
			return schema
				? `${driver.escape(schema)}.${driver.escape(tableName)}`
				: driver.escape(tableName);
		};
		const claims = table(AgentTaskClaim);
		const tasks = table(AgentTask);
		const agents = table(Agent);
		const claimMetadata = connection.getMetadata(AgentTaskClaim);
		const runAtColumn = claimMetadata.findColumnWithPropertyName('runAt')!;
		const lastRunAtColumn = claimMetadata.findColumnWithPropertyName('lastRunAt')!;
		const [query, parameters] = driver.escapeQueryWithParameters(
			`INSERT INTO ${claims} ("agentId", "taskId", "runAt", "lastRunAt")
			 SELECT t."agentId", t."id", :runAt, :lastRunAt
			 FROM ${tasks} t JOIN ${agents} a ON a."id" = t."agentId"
			 WHERE t."agentId" = :agentId AND t."id" = :taskId AND a."activeVersionId" = :versionId
			 ON CONFLICT ("agentId", "taskId", "runAt") DO NOTHING`,
			{
				agentId,
				taskId,
				versionId,
				runAt: driver.preparePersistentValue(new Date(runAt), runAtColumn),
				lastRunAt: driver.preparePersistentValue(new Date(), lastRunAtColumn),
			},
			{},
		);
		// Both drivers report affected rows, but SQLite discards INSERT RETURNING rows.
		const runner = connection.createQueryRunner();
		try {
			const result = await runner.query(query, parameters, true);
			return result.affected === 1;
		} finally {
			await runner.release();
		}
	}

	async findLastRuns(agentId: string): Promise<Map<string, string>> {
		const { driver } = this.manager.connection;
		const lastRunAtColumn = this.manager.connection
			.getMetadata(AgentTaskClaim)
			.findColumnWithPropertyName('lastRunAt')!;
		const rows = await this.manager
			.createQueryBuilder(AgentTaskClaim, 'claim')
			.select('claim.taskId', 'taskId')
			.addSelect('MAX(claim.lastRunAt)', 'lastRunAt')
			.where('claim.agentId = :agentId', { agentId })
			.groupBy('claim.taskId')
			.getRawMany<{ taskId: string; lastRunAt: Date | string }>();
		return new Map(
			rows.map(({ taskId, lastRunAt }) => {
				const hydrated = driver.prepareHydratedValue(lastRunAt, lastRunAtColumn) as Date;
				return [taskId, hydrated.toISOString()];
			}),
		);
	}

	async findByAgentId(agentId: string, ctx: OperationContext = {}): Promise<AgentTask[]> {
		return await this.managerFor(ctx).find(AgentTask, {
			where: { agentId },
			order: { createdAt: 'ASC' },
		});
	}

	async findByIdAndAgentId(id: string, agentId: string): Promise<AgentTask | null> {
		return await this.findOne({ where: { id, agentId } });
	}

	async findImportIdOwners(taskIds: string[]): Promise<Array<Pick<AgentTask, 'id' | 'agentId'>>> {
		const tasks: Array<Pick<AgentTask, 'id' | 'agentId'>> = [];
		for (const ids of chunkIds([...new Set(taskIds)])) {
			tasks.push(...(await this.find({ select: ['id', 'agentId'], where: { id: In(ids) } })));
		}
		return tasks;
	}

	async saveDefinitions(tasks: AgentTask[], ctx: OperationContext): Promise<AgentTask[]> {
		return await this.managerFor(ctx).save(AgentTask, tasks);
	}

	async deleteForAgent(agentId: string, ids: string[], ctx: OperationContext): Promise<void> {
		if (ids.length === 0) return;
		await this.managerFor(ctx).delete(AgentTask, { agentId, id: In(ids) });
	}

	/** Restore task bodies without changing their owner or creation time. */
	async replaceForAgent(
		agentId: string,
		definitions: ReadonlyMap<string, AgentTaskConfig>,
		ctx: OperationContext,
	): Promise<boolean> {
		const repo = this.managerFor(ctx).getRepository(AgentTask);
		const existing = await this.findByAgentId(agentId, ctx);
		const existingBodies = new Map(existing.map((task) => [task.id, getAgentTaskBody(task)]));
		const nextBodies = new Map([...definitions].map(([id, task]) => [id, getAgentTaskBody(task)]));
		const changed = !isEqual(existingBodies, nextBodies);

		await this.deleteForAgent(
			agentId,
			existing.filter((task) => !definitions.has(task.id)).map((task) => task.id),
			ctx,
		);
		for (const [id, body] of nextBodies) {
			const entityBody = {
				...body,
				runAt: body.runAt !== undefined ? new Date(body.runAt) : null,
			};
			if (existingBodies.has(id)) {
				await repo.update({ id, agentId }, entityBody);
			} else {
				// A task ID owned by another agent must fail, not move to this agent.
				await repo.insert({ id, agentId, ...entityBody });
			}
		}
		return changed;
	}
}
