import type { McpServerEventLogEntry } from '@n8n/api-types';
import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	DataSource,
	type FindOptionsWhere,
	In,
	LessThan,
	LessThanOrEqual,
	MoreThan,
} from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';

import { McpServerEvent } from '../entities/mcp-server-event.entity';

const RETENTION_MS = 24 * 60 * 60 * 1000;
const SERVER_LIMIT = 10_000;
const BATCH_SIZE = 500;

function cutoff() {
	return new Date(Date.now() - RETENTION_MS);
}

class McpServerEventTable extends BaseRepository<McpServerEvent> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerEvent, dataSource.manager, transactionRunner);
	}
}

type NewEvent = Pick<
	McpServerEvent,
	'serverId' | 'eventTypeId' | 'name' | 'data' | 'workflowId' | 'executionId'
>;

@Service()
export class McpServerEventRepository {
	private readonly table: McpServerEventTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerEventTable(dataSource, transactionRunner);
	}

	/** The caller holds the event lock of this server so that cursors commit in order. */
	async append(input: NewEvent, ctx: OperationContext): Promise<number> {
		// QueryDeepPartialEntity cannot express arbitrary JSON in `data`.
		const result = await this.table
			.managerFor(ctx)
			.insert(McpServerEvent, { ...input } as QueryDeepPartialEntity<McpServerEvent>);
		return Number(result.identifiers[0].id);
	}

	async latest(serverId: string, eventTypeId: string): Promise<number> {
		const row = await this.table.findOne({
			select: { id: true },
			where: { serverId, eventTypeId, createdAt: MoreThan(cutoff()) },
			order: { id: 'DESC' },
		});
		return row?.id ?? 0;
	}

	/** Check an issued cursor directly. Gaps can belong to other servers or event types. */
	async hasCursor(serverId: string, eventTypeId: string, cursor: number): Promise<boolean> {
		if (cursor === 0) return true;
		return await this.table.existsBy({
			serverId,
			eventTypeId,
			id: cursor,
			createdAt: MoreThan(cutoff()),
		});
	}

	async readAfter(
		serverId: string,
		eventTypeId: string,
		cursor: number,
		limit: number,
	): Promise<McpServerEvent[]> {
		return await this.table.find({
			where: { serverId, eventTypeId, id: MoreThan(cursor), createdAt: MoreThan(cutoff()) },
			order: { id: 'ASC' },
			take: limit,
		});
	}

	async recent(serverId: string): Promise<McpServerEventLogEntry[]> {
		const rows = await this.table.find({
			select: { id: true, name: true, createdAt: true, workflowId: true, executionId: true },
			where: { serverId, createdAt: MoreThan(cutoff()) },
			order: { id: 'DESC' },
			take: 50,
		});
		return rows.map(({ id, name, createdAt, workflowId, executionId }) => ({
			eventId: String(id),
			name,
			createdAt: createdAt.toISOString(),
			workflowId,
			executionId,
		}));
	}

	/** Enforce the volume limit off the write path. Only count IDs, not payloads. */
	async prune(signal: AbortSignal): Promise<void> {
		await this.deleteBatches({ createdAt: LessThanOrEqual(cutoff()) }, signal);
		if (signal.aborted) return;

		const servers = await this.table
			.createQueryBuilder('event')
			.select('event.serverId', 'serverId')
			.groupBy('event.serverId')
			.having('COUNT(*) > :limit', { limit: SERVER_LIMIT })
			.getRawMany<{ serverId: string }>();

		for (const { serverId } of servers) {
			if (signal.aborted) return;
			// Fix the boundary once per server. New events cannot move it between batches.
			const [oldest] = await this.table.find({
				select: { id: true },
				where: { serverId },
				order: { id: 'DESC' },
				skip: SERVER_LIMIT - 1,
				take: 1,
			});
			if (oldest) await this.deleteBatches({ serverId, id: LessThan(oldest.id) }, signal);
		}
	}

	private async deleteBatches(where: FindOptionsWhere<McpServerEvent>, signal: AbortSignal) {
		while (!signal.aborted) {
			const rows = await this.table.find({
				select: { id: true },
				where,
				order: where.createdAt ? { createdAt: 'ASC', id: 'ASC' } : { id: 'ASC' },
				take: BATCH_SIZE,
			});
			if (rows.length === 0 || signal.aborted) return;
			await this.table.delete({ id: In(rows.map(({ id }) => id)) });
			if (rows.length < BATCH_SIZE) return;
		}
	}
}
