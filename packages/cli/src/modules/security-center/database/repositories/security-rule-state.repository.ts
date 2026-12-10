import { BaseRepository, OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { SecurityRuleAffectedWorkflow } from '../entities/security-rule-affected-workflow.entity';
import { SecurityRuleState } from '../entities/security-rule-state.entity';

class SecurityRuleStateTable extends BaseRepository<SecurityRuleState> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SecurityRuleState, dataSource.manager, transactionRunner);
	}
}

export type NewSecurityRuleStateRow = Pick<SecurityRuleState, 'ruleId' | 'ranAt' | 'decision'> & {
	affectedWorkflowIds: string[];
};

@Service()
export class SecurityRuleStateRepository {
	private readonly table: SecurityRuleStateTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new SecurityRuleStateTable(dataSource, transactionRunner);
	}

	async findAll(ctx: OperationContext = {}): Promise<SecurityRuleState[]> {
		return await this.table.managerFor(ctx).find(SecurityRuleState);
	}

	async findByRuleId(ruleId: string, ctx: OperationContext = {}) {
		return await this.table.managerFor(ctx).findOneBy(SecurityRuleState, { ruleId });
	}

	/** The number of affected workflows of each rule. A rule without any is absent. */
	async countAffectedWorkflows(ctx: OperationContext = {}): Promise<Map<string, number>> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(SecurityRuleAffectedWorkflow, 'affected')
			.select('affected.ruleId', 'ruleId')
			.addSelect('COUNT(*)', 'count')
			.groupBy('affected.ruleId')
			.getRawMany<{ ruleId: string; count: string | number }>();
		return new Map(rows.map(({ ruleId, count }) => [ruleId, Number(count)]));
	}

	/** The workflows that the last scan, or the save listener since then, found for the rule. */
	async findAffectedWorkflowIds(ruleId: string, ctx: OperationContext = {}): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.find(SecurityRuleAffectedWorkflow, { select: { workflowId: true }, where: { ruleId } });
		return rows.map(({ workflowId }) => workflowId);
	}

	/**
	 * Inserts the results of a run with their affected workflows, in one transaction. A rule row
	 * that another instance already wrote stays as it is.
	 */
	async insertResults(rows: NewSecurityRuleStateRow[], ctx: OperationContext = {}) {
		if (rows.length === 0) return;

		await this.table.runInTransaction(ctx, async (manager) => {
			await manager
				.createQueryBuilder()
				.insert()
				.into(SecurityRuleState)
				.values(
					rows.map(({ ruleId, ranAt, decision }) => ({
						ruleId,
						ranAt,
						scannedAt: ranAt,
						decision,
						override: null,
						overriddenById: null,
						overriddenAt: null,
					})),
				)
				.orIgnore()
				.execute();

			const affected = rows.flatMap(({ ruleId, affectedWorkflowIds }) =>
				affectedWorkflowIds.map((workflowId) => ({ ruleId, workflowId })),
			);
			if (affected.length === 0) return;

			await manager
				.createQueryBuilder()
				.insert()
				.into(SecurityRuleAffectedWorkflow)
				.values(affected)
				.orIgnore()
				.execute();
		});
	}

	/**
	 * Replaces the affected workflows of rules that already have a decision with the result of a
	 * new scan, in one transaction. The decisions stay as they are.
	 */
	async replaceAffectedWorkflows(
		results: Array<{ ruleId: string; affectedWorkflowIds: string[] }>,
		scannedAt: Date,
		ctx: OperationContext = {},
	) {
		if (results.length === 0) return;

		await this.table.runInTransaction(ctx, async (manager) => {
			for (const { ruleId, affectedWorkflowIds } of results) {
				await manager.delete(SecurityRuleAffectedWorkflow, { ruleId });
				if (affectedWorkflowIds.length > 0) {
					await manager
						.createQueryBuilder()
						.insert()
						.into(SecurityRuleAffectedWorkflow)
						.values(affectedWorkflowIds.map((workflowId) => ({ ruleId, workflowId })))
						.orIgnore()
						.execute();
				}
				await manager.update(SecurityRuleState, { ruleId }, { scannedAt });
			}
		});
	}

	/** Adds or removes one workflow of one rule. Each call writes one row, so saves cannot race. */
	async setWorkflowAffected(
		ruleId: string,
		workflowId: string,
		affected: boolean,
		ctx: OperationContext = {},
	) {
		const manager = this.table.managerFor(ctx);
		if (!affected) {
			await manager.delete(SecurityRuleAffectedWorkflow, { ruleId, workflowId });
			return;
		}

		await manager
			.createQueryBuilder()
			.insert()
			.into(SecurityRuleAffectedWorkflow)
			.values({ ruleId, workflowId })
			.orIgnore()
			.execute();
	}

	async markResolvedByOwner(ruleId: string, userId: string, ctx: OperationContext = {}) {
		await this.table
			.managerFor(ctx)
			.update(
				SecurityRuleState,
				{ ruleId },
				{ override: 'resolved', overriddenById: userId, overriddenAt: new Date() },
			);
	}
}
