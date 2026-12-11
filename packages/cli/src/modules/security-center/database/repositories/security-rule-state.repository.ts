import { BaseRepository, OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { SecurityRuleState } from '../entities/security-rule-state.entity';

class SecurityRuleStateTable extends BaseRepository<SecurityRuleState> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SecurityRuleState, dataSource.manager, transactionRunner);
	}
}

export type NewSecurityRuleStateRow = Pick<SecurityRuleState, 'ruleId' | 'ranAt' | 'decision'>;

@Service()
export class SecurityRuleStateRepository {
	private readonly table: SecurityRuleStateTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new SecurityRuleStateTable(dataSource, transactionRunner);
	}

	async findAll(ctx: OperationContext = {}): Promise<SecurityRuleState[]> {
		return await this.table.managerFor(ctx).find(SecurityRuleState);
	}

	/** Inserts the decisions of a run. A row that another instance already wrote stays as it is. */
	async insertResults(rows: NewSecurityRuleStateRow[], ctx: OperationContext = {}) {
		if (rows.length === 0) return;

		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(SecurityRuleState)
			.values(rows.map(({ ruleId, ranAt, decision }) => ({ ruleId, ranAt, decision })))
			.orIgnore()
			.execute();
	}
}
