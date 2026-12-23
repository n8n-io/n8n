import { BaseRepository, OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { HardeningRuleState } from '../entities/hardening-rule-state.entity';

class HardeningRuleStateTable extends BaseRepository<HardeningRuleState> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(HardeningRuleState, dataSource.manager, transactionRunner);
	}
}

export type NewHardeningRuleStateRow = Pick<HardeningRuleState, 'ruleId' | 'ranAt' | 'scanResult'>;

@Service()
export class HardeningRuleStateRepository {
	private readonly table: HardeningRuleStateTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new HardeningRuleStateTable(dataSource, transactionRunner);
	}

	async findAll(ctx: OperationContext = {}): Promise<HardeningRuleState[]> {
		return await this.table.managerFor(ctx).find(HardeningRuleState);
	}

	/** Inserts the scan results of a run. A row that another instance already wrote stays as it is. */
	async insertResults(rows: NewHardeningRuleStateRow[], ctx: OperationContext = {}) {
		if (rows.length === 0) return;

		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(HardeningRuleState)
			.values(rows.map(({ ruleId, ranAt, scanResult }) => ({ ruleId, ranAt, scanResult })))
			.orIgnore()
			.execute();
	}
}
