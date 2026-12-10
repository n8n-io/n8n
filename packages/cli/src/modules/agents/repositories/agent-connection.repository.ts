import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import {
	AgentConnection,
	type AgentConnectionAccess,
	type AgentConnectionResourceType,
} from '../entities/agent-connection.entity';

export interface AgentResourceUsage {
	resourceType: AgentConnectionResourceType;
	resourceId: string;
	usageKey: string;
	access: AgentConnectionAccess;
}

export type AgentConnectionRecord = AgentResourceUsage & {
	createdById: string | null;
	createdAt: Date;
};

const connectionKey = (usage: Omit<AgentResourceUsage, 'access'>) =>
	`${usage.resourceType}\u0000${usage.resourceId}\u0000${usage.usageKey}`;

class AgentConnectionTable extends BaseRepository<AgentConnection> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentConnection, dataSource.manager, transactionRunner);
	}
}

/**
 * The connections that a project owns. The project is the personal project
 * of an agent's account, so every method is keyed on the account, never on
 * the agent definition.
 */
@Service()
export class AgentConnectionRepository {
	private readonly table: AgentConnectionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentConnectionTable(dataSource, transactionRunner);
	}

	async findForProject(
		projectId: string,
		ctx: OperationContext = {},
	): Promise<AgentConnectionRecord[]> {
		const rows = await this.table.managerFor(ctx).find(AgentConnection, {
			where: { projectId },
			order: { resourceType: 'ASC', resourceId: 'ASC', usageKey: 'ASC' },
		});
		return rows.map(({ resourceType, resourceId, usageKey, access, createdById, createdAt }) => ({
			resourceType,
			resourceId,
			usageKey,
			access,
			createdById,
			createdAt,
		}));
	}

	/**
	 * Make the connections of the project equal `wanted`. Rows that stay keep
	 * their author and date. Returns the rows added and removed.
	 */
	async replaceForProject(
		projectId: string,
		wanted: AgentResourceUsage[],
		createdById: string | null,
		ctx: OperationContext = {},
	): Promise<{ added: AgentResourceUsage[]; removed: AgentResourceUsage[] }> {
		const manager = this.table.managerFor(ctx);
		const existing = await manager.find(AgentConnection, { where: { projectId } });
		const wantedByKey = new Map(wanted.map((usage) => [connectionKey(usage), usage]));
		const existingKeys = new Set(existing.map(connectionKey));

		const removed = existing.filter((row) => !wantedByKey.has(connectionKey(row)));
		const added = [...wantedByKey.values()].filter(
			(usage) => !existingKeys.has(connectionKey(usage)),
		);

		for (const row of removed) {
			await manager.delete(AgentConnection, {
				projectId,
				resourceType: row.resourceType,
				resourceId: row.resourceId,
				usageKey: row.usageKey,
			});
		}
		if (added.length > 0) {
			await manager.insert(
				AgentConnection,
				added.map((usage) => ({ ...usage, projectId, createdById })),
			);
		}

		return {
			added,
			removed: removed.map(({ resourceType, resourceId, usageKey, access }) => ({
				resourceType,
				resourceId,
				usageKey,
				access,
			})),
		};
	}

	/** The ids among `resourceIds` that the project can use, through any config entry. */
	async findConnectedResourceIds(
		projectId: string,
		resourceType: AgentConnectionResourceType,
		resourceIds?: string[],
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		if (resourceIds?.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentConnection, {
			select: ['resourceId'],
			where: {
				projectId,
				resourceType,
				...(resourceIds ? { resourceId: In(resourceIds) } : {}),
			},
		});
		return new Set(rows.map((row) => row.resourceId));
	}

	/** The ids among `resourceIds` that one config entry can use. */
	async findConnectedIdsForUsage(
		projectId: string,
		resourceType: AgentConnectionResourceType,
		resourceIds: string[],
		usageKey: string,
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		if (resourceIds.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentConnection, {
			select: ['resourceId'],
			where: { projectId, resourceType, usageKey, resourceId: In(resourceIds) },
		});
		return new Set(rows.map((row) => row.resourceId));
	}

	async countForProject(projectId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(AgentConnection, { projectId });
	}

	async removeForProject(projectId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentConnection, { projectId });
	}
}
