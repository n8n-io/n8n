import {
	BaseRepository,
	isUniqueConstraintError,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { MessageEventBusDestinationOptions } from 'n8n-workflow';

import { EventDestinations } from '../entities';

class EventDestinationsTable extends BaseRepository<EventDestinations> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(EventDestinations, dataSource.manager, transactionRunner);
	}
}

@Service()
export class EventDestinationsRepository {
	private readonly table: EventDestinationsTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new EventDestinationsTable(dataSource, transactionRunner);
	}

	async findAll(ctx: OperationContext): Promise<EventDestinations[]> {
		return await this.table.managerFor(ctx).find(EventDestinations, {});
	}

	async upsertDestination(
		id: string,
		destination: MessageEventBusDestinationOptions,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.upsert(
				EventDestinations,
				{ id, destination },
				{ skipUpdateIfNoValuesChanged: true, conflictPaths: ['id'] },
			);
	}

	async deleteById(id: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(EventDestinations, { id });
	}

	async createIfNew(
		id: string,
		destination: MessageEventBusDestinationOptions,
		ctx: OperationContext,
	): Promise<boolean> {
		try {
			await this.table.managerFor(ctx).insert(EventDestinations, { id, destination });
			return true;
		} catch (error) {
			if (isUniqueConstraintError(error)) return false;
			throw error;
		}
	}

	async replaceAll(
		rows: Array<Pick<EventDestinations, 'id' | 'destination'>>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (tx) => {
			await tx.delete(EventDestinations, {});
			if (rows.length === 0) return;
			await tx.insert(EventDestinations, rows);
		});
	}
}
