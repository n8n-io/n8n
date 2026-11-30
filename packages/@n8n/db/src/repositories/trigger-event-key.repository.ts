import { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { TerminalExecutionStatus } from 'n8n-workflow';

import { TriggerEventKey, type TriggerEventKeyClaim } from '../entities/trigger-event-key';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { BaseRepository } from './base-repository';

export const TRIGGER_EVENT_KEY_PRUNE_GRACE_MS = 10 * Time.minutes.toMilliseconds;

type TriggerEventDuplicateOutcome = 'succeeded' | 'in-progress';

export type ClaimResult =
	| { kind: 'claimed' }
	| { kind: 'duplicate'; outcome: TriggerEventDuplicateOutcome };

class TriggerEventKeyTable extends BaseRepository<TriggerEventKey> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(TriggerEventKey, dataSource.manager, transactionRunner);
	}
}

@Service()
export class TriggerEventKeyRepository {
	private readonly table: TriggerEventKeyTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new TriggerEventKeyTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
	}

	async claim(_input: TriggerEventKeyClaim, _ctx: OperationContext): Promise<ClaimResult> {
		throw new Error('not implemented');
	}

	async setOwner(_key: string, _executionId: string, _ctx: OperationContext): Promise<void> {
		throw new Error('not implemented');
	}

	async setOutcome(
		_executionId: string,
		_status: TerminalExecutionStatus,
		_ctx: OperationContext,
	): Promise<void> {
		throw new Error('not implemented');
	}

	async deleteExpired(_batchSize: number, _ctx: OperationContext): Promise<number> {
		throw new Error('not implemented');
	}
}
