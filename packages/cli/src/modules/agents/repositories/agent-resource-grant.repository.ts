import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import {
	AgentResourceGrant,
	type AgentGrantAccess,
	type AgentGrantResourceType,
} from '../entities/agent-resource-grant.entity';

export interface AgentResourceUsage {
	resourceType: AgentGrantResourceType;
	resourceId: string;
	usageKey: string;
	access: AgentGrantAccess;
}

export type AgentResourceGrantRecord = AgentResourceUsage & {
	grantedById: string | null;
	createdAt: Date;
};

const grantKey = (usage: Omit<AgentResourceUsage, 'access'>) =>
	`${usage.resourceType}\u0000${usage.resourceId}\u0000${usage.usageKey}`;

class AgentResourceGrantTable extends BaseRepository<AgentResourceGrant> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentResourceGrant, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentResourceGrantRepository {
	private readonly table: AgentResourceGrantTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentResourceGrantTable(dataSource, transactionRunner);
	}

	async findForAgent(
		agentId: string,
		ctx: OperationContext = {},
	): Promise<AgentResourceGrantRecord[]> {
		const rows = await this.table.managerFor(ctx).find(AgentResourceGrant, {
			where: { agentId },
			order: { resourceType: 'ASC', resourceId: 'ASC', usageKey: 'ASC' },
		});
		return rows.map(({ resourceType, resourceId, usageKey, access, grantedById, createdAt }) => ({
			resourceType,
			resourceId,
			usageKey,
			access,
			grantedById,
			createdAt,
		}));
	}

	/**
	 * Make the grants of the agent equal `wanted`. Rows that stay keep their
	 * grantor and date. Returns the number of rows added and removed.
	 */
	async replaceForAgent(
		agentId: string,
		wanted: AgentResourceUsage[],
		grantedById: string | null,
		ctx: OperationContext = {},
	): Promise<{ added: AgentResourceUsage[]; removed: AgentResourceUsage[] }> {
		const manager = this.table.managerFor(ctx);
		const existing = await manager.find(AgentResourceGrant, { where: { agentId } });
		const wantedByKey = new Map(wanted.map((usage) => [grantKey(usage), usage]));
		const existingKeys = new Set(existing.map(grantKey));

		const removed = existing.filter((row) => !wantedByKey.has(grantKey(row)));
		const added = [...wantedByKey.values()].filter((usage) => !existingKeys.has(grantKey(usage)));

		for (const row of removed) {
			await manager.delete(AgentResourceGrant, {
				agentId,
				resourceType: row.resourceType,
				resourceId: row.resourceId,
				usageKey: row.usageKey,
			});
		}
		if (added.length > 0) {
			await manager.insert(
				AgentResourceGrant,
				added.map((usage) => ({ ...usage, agentId, grantedById })),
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

	/** The ids among `resourceIds` that the agent can use, through any config entry. */
	async findGrantedResourceIds(
		agentId: string,
		resourceType: AgentGrantResourceType,
		resourceIds?: string[],
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		if (resourceIds?.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentResourceGrant, {
			select: ['resourceId'],
			where: {
				agentId,
				resourceType,
				...(resourceIds ? { resourceId: In(resourceIds) } : {}),
			},
		});
		return new Set(rows.map((row) => row.resourceId));
	}

	/** The ids among `resourceIds` that one config entry of the agent can use. */
	async findGrantedIdsForUsage(
		agentId: string,
		resourceType: AgentGrantResourceType,
		resourceIds: string[],
		usageKey: string,
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		if (resourceIds.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(AgentResourceGrant, {
			select: ['resourceId'],
			where: { agentId, resourceType, usageKey, resourceId: In(resourceIds) },
		});
		return new Set(rows.map((row) => row.resourceId));
	}

	async countForAgent(agentId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(AgentResourceGrant, { agentId });
	}

	async removeForAgent(agentId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentResourceGrant, { agentId });
	}
}
