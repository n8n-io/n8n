import {
	migrationFindingListedStatusSchema,
	type BreakingChangeVersion,
	type MigrationFindingListedStatus,
	type MigrationFindingStatus,
	type MigrationFindingTriageStatus,
} from '@n8n/api-types';
import {
	BaseRepository,
	chunkIds,
	type OperationContext,
	TransactionRunner,
	type WorkflowEntity,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, Not, type EntityManager } from '@n8n/typeorm';

import { MigrationFinding, type MigrationFindingId } from '../entities/migration-finding.entity';

/**
 * A finding the scan detected. It starts as `open`, or as `fixed_unpublished`
 * when only the published version has the issue.
 */
export type NewMigrationFinding = Pick<
	MigrationFinding,
	'targetVersion' | 'ruleId' | 'workflowId'
> & {
	status?: Extract<MigrationFindingStatus, 'open' | 'fixed_unpublished'>;
};

/** A finding the rule detail lists, with the workflow columns the report shows. */
export type TriageableMigrationFinding = Pick<
	MigrationFinding,
	'id' | 'ruleId' | 'workflowId' | 'notifiedAt'
> & {
	status: MigrationFindingListedStatus;
	workflow: Pick<WorkflowEntity, 'id' | 'name' | 'activeVersionId' | 'updatedAt' | 'isArchived'>;
};

const LISTED_STATUSES = migrationFindingListedStatusSchema.options;
/**
 * The statuses that still need a fix. A notification does not resolve a finding,
 * and a fix that is not published does not either.
 */
const UNRESOLVED_STATUSES: MigrationFindingStatus[] = ['open', 'notified', 'fixed_unpublished'];

function hasListedStatus(
	finding: MigrationFinding,
): finding is MigrationFinding & { status: MigrationFindingListedStatus } {
	return migrationFindingListedStatusSchema.safeParse(finding.status).success;
}

export interface RuleFindingCount {
	ruleId: string;
	count: number;
}

/** The columns a triage change writes. Reopening also drops the notified mark. */
function triagePatch(status: MigrationFindingTriageStatus) {
	return {
		status,
		statusChangedAt: new Date(),
		...(status === 'open' ? { notifiedAt: null } : {}),
	};
}

/** The id lists to query one by one. No filter means one unfiltered query; an empty filter, none. */
function chunksOrAll(workflowIds: string[] | undefined): Array<string[] | undefined> {
	return workflowIds === undefined ? [undefined] : chunkIds(workflowIds);
}

// File-private. Never exported, never registered with DI.
class MigrationFindingTable extends BaseRepository<MigrationFinding> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(MigrationFinding, dataSource.manager, transactionRunner);
	}
}

@Service()
export class MigrationFindingRepository {
	private readonly table: MigrationFindingTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new MigrationFindingTable(dataSource, transactionRunner);
	}

	/**
	 * All findings for the given workflows and target version. The sync loads
	 * workflows in batches, so this takes the batch of ids rather than one id.
	 */
	async listForWorkflows(
		targetVersion: BreakingChangeVersion,
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<MigrationFinding[]> {
		if (workflowIds.length === 0) return [];

		return await this.table.managerFor(ctx).find(MigrationFinding, {
			where: { targetVersion, workflowId: In(workflowIds) },
			order: { id: 'ASC' },
		});
	}

	/**
	 * Number of unresolved findings per rule for the version. Rules without
	 * them are absent. `workflowIds` limits the count to those workflows; `undefined` counts all.
	 * Findings of archived workflows are not counted.
	 */
	async countUnresolvedByRule(
		targetVersion: BreakingChangeVersion,
		workflowIds: string[] | undefined,
		ctx: OperationContext,
	): Promise<RuleFindingCount[]> {
		return await this.countByRuleWithStatus(targetVersion, UNRESOLVED_STATUSES, workflowIds, ctx);
	}

	/**
	 * Number of won't fix findings per rule for the version. Rules without them
	 * are absent. `workflowIds` limits the count to those workflows; `undefined` counts all.
	 * Findings of archived workflows are not counted.
	 */
	async countWontFixByRule(
		targetVersion: BreakingChangeVersion,
		workflowIds: string[] | undefined,
		ctx: OperationContext,
	): Promise<RuleFindingCount[]> {
		return await this.countByRuleWithStatus(targetVersion, ['wont_fix'], workflowIds, ctx);
	}

	/**
	 * Number of distinct workflows with at least one unresolved finding for
	 * the version. `workflowIds` limits the count to those workflows; `undefined` counts all.
	 * Archived workflows are not counted.
	 */
	async countDistinctUnresolvedWorkflows(
		targetVersion: BreakingChangeVersion,
		workflowIds: string[] | undefined,
		ctx: OperationContext,
	): Promise<number> {
		let total = 0;
		for (const chunk of chunksOrAll(workflowIds)) {
			const query = this.table
				.managerFor(ctx)
				.createQueryBuilder(MigrationFinding, 'finding')
				.select('COUNT(DISTINCT finding.workflowId)', 'count')
				.innerJoin('finding.workflow', 'workflow', 'workflow.isArchived = :isArchived', {
					isArchived: false,
				})
				.where('finding.targetVersion = :targetVersion', { targetVersion })
				.andWhere('finding.status IN (:...statuses)', { statuses: UNRESOLVED_STATUSES });
			if (chunk) query.andWhere('finding.workflowId IN (:...workflowIds)', { workflowIds: chunk });
			const row = await query.getRawOne<{ count: number | string }>();

			// Postgres returns COUNT as a bigint string, SQLite as a number.
			// Chunks hold distinct ids, so their counts add up.
			total += Number(row?.count ?? 0);
		}
		return total;
	}

	/** The given workflows that have at least one unresolved finding for the version. */
	async listWorkflowIdsWithUnresolvedFindings(
		targetVersion: BreakingChangeVersion,
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<string[]> {
		if (workflowIds.length === 0) return [];
		const rows = await this.table.managerFor(ctx).find(MigrationFinding, {
			select: { workflowId: true },
			where: { targetVersion, status: In(UNRESOLVED_STATUSES), workflowId: In(workflowIds) },
		});
		return [...new Set(rows.map((row) => row.workflowId))];
	}

	/**
	 * Findings of one rule for the version that the rule detail lists (open,
	 * notified and won't fix), each with its workflow's report columns.
	 * `workflowIds` limits the list to those workflows; `undefined` lists all.
	 */
	async listTriageableForRule(
		targetVersion: BreakingChangeVersion,
		ruleId: string,
		workflowIds: string[] | undefined,
		ctx: OperationContext,
	): Promise<TriageableMigrationFinding[]> {
		const findings: MigrationFinding[] = [];
		for (const chunk of chunksOrAll(workflowIds)) {
			const rows = await this.table.managerFor(ctx).find(MigrationFinding, {
				select: {
					id: true,
					ruleId: true,
					workflowId: true,
					status: true,
					notifiedAt: true,
					workflow: {
						id: true,
						name: true,
						activeVersionId: true,
						updatedAt: true,
						isArchived: true,
					},
				},
				where: {
					targetVersion,
					ruleId,
					status: In(LISTED_STATUSES),
					...(chunk ? { workflowId: In(chunk) } : {}),
				},
				relations: { workflow: true },
			});
			findings.push(...rows);
		}
		// The query already filters by status. The guard only narrows the type.
		return findings.sort((a, b) => a.id - b.id).filter(hasListedStatus);
	}

	/**
	 * Sets the status a user picked on one finding. Returns `false` when the finding
	 * does not exist or is in a status only the scan sets, for example `fixed`.
	 * A notified finding can be set like an open one; setting it to `open` drops
	 * the notified mark and its date. `statusChangedAt` moves only when the status actually changes.
	 */
	async setTriageStatus(
		targetVersion: BreakingChangeVersion,
		ruleId: string,
		workflowId: string,
		status: MigrationFindingTriageStatus,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		const finding = await manager.findOne(MigrationFinding, {
			select: { id: true, status: true },
			where: { targetVersion, ruleId, workflowId, status: In(LISTED_STATUSES) },
		});
		if (!finding) return false;
		if (finding.status === status) return true;

		// The update matches only the statuses a user can set, so a sync that marks
		// the finding fixed in the meantime is not overwritten. Then no row changes
		// and the caller gets `false`.
		const result = await manager.update(
			MigrationFinding,
			{ id: finding.id, status: In(LISTED_STATUSES) },
			triagePatch(status),
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Sets the status a user picked on the findings of one rule on many workflows.
	 * Findings in a status only the scan sets, for example `fixed`, stay as they are.
	 * `statusChangedAt` moves only on the findings whose status changes.
	 */
	async setTriageStatusForWorkflows(
		targetVersion: BreakingChangeVersion,
		ruleId: string,
		workflowIds: string[],
		status: MigrationFindingTriageStatus,
		ctx: OperationContext,
	): Promise<void> {
		const otherListedStatuses = LISTED_STATUSES.filter((listed) => listed !== status);
		// One transaction, so a failed chunk does not leave the earlier chunks changed.
		await this.table.runInTransaction(ctx, async (manager) => {
			for (const chunk of chunkIds(workflowIds)) {
				await manager.update(
					MigrationFinding,
					{ targetVersion, ruleId, workflowId: In(chunk), status: In(otherListedStatuses) },
					triagePatch(status),
				);
			}
		});
	}

	/**
	 * Inserts each finding with its `status`, or as `open` when it has none. A
	 * finding that exists for the same workflow, rule and target version is left
	 * as it is, so two syncs that run at the same time on different mains do not
	 * fail each other's batches.
	 */
	async insertMany(findings: NewMigrationFinding[], ctx: OperationContext): Promise<void> {
		if (findings.length === 0) return;

		const statusChangedAt = new Date();
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(MigrationFinding)
			.values(findings.map((finding) => ({ status: 'open' as const, ...finding, statusChangedAt })))
			.orIgnore()
			.execute();
	}

	/**
	 * Sets the triage status. Pass `note` to replace the note; leave it `undefined` to keep it.
	 * `statusChangedAt` moves only for rows whose status actually changes, so a note edit
	 * or a repeated sync does not falsify it.
	 */
	async updateStatusForIds(
		ids: MigrationFindingId[],
		status: MigrationFindingStatus,
		note: string | undefined,
		ctx: OperationContext,
	): Promise<void> {
		if (ids.length === 0) return;

		const manager = this.table.managerFor(ctx);
		await this.transitionStatus(manager, ids, status);
		if (note !== undefined) {
			await manager.update(MigrationFinding, { id: In(ids) }, { note });
		}
	}

	private async countByRuleWithStatus(
		targetVersion: BreakingChangeVersion,
		statuses: MigrationFindingStatus[],
		workflowIds: string[] | undefined,
		ctx: OperationContext,
	): Promise<RuleFindingCount[]> {
		const countByRule = new Map<string, number>();
		for (const chunk of chunksOrAll(workflowIds)) {
			const query = this.table
				.managerFor(ctx)
				.createQueryBuilder(MigrationFinding, 'finding')
				.select('finding.ruleId', 'ruleId')
				.addSelect('COUNT(finding.id)', 'count')
				.innerJoin('finding.workflow', 'workflow', 'workflow.isArchived = :isArchived', {
					isArchived: false,
				})
				.where('finding.targetVersion = :targetVersion', { targetVersion })
				.andWhere('finding.status IN (:...statuses)', { statuses })
				.groupBy('finding.ruleId');
			if (chunk) query.andWhere('finding.workflowId IN (:...workflowIds)', { workflowIds: chunk });
			const rows = await query.getRawMany<{ ruleId: string; count: number | string }>();

			// Postgres returns COUNT as a bigint string, SQLite as a number.
			for (const row of rows) {
				countByRule.set(row.ruleId, (countByRule.get(row.ruleId) ?? 0) + Number(row.count));
			}
		}
		return [...countByRule].map(([ruleId, count]) => ({ ruleId, count }));
	}

	/** Updates only the rows not already in `status`, so `statusChangedAt` marks a real transition. */
	private async transitionStatus(
		manager: EntityManager,
		ids: MigrationFindingId[],
		status: MigrationFindingStatus,
	): Promise<void> {
		await manager.update(
			MigrationFinding,
			{ id: In(ids), status: Not(status) },
			{ status, statusChangedAt: new Date() },
		);
	}

	/** Called by the sync when a re-scan no longer detects the finding. */
	async markFixedForIds(ids: MigrationFindingId[], ctx: OperationContext): Promise<void> {
		await this.updateStatusForIds(ids, 'fixed', undefined, ctx);
	}

	/**
	 * Records a notification on the given findings. Only an open finding becomes
	 * notified, and only a notified one gets the date, so a finding that a sync or
	 * a user resolved after the caller read it stays resolved. `notifiedAt` is
	 * bumped on every call, so a reminder updates it, while `statusChangedAt`
	 * moves only on the first transition.
	 */
	async markNotifiedForIds(ids: MigrationFindingId[], ctx: OperationContext): Promise<void> {
		if (ids.length === 0) return;

		// One transaction, so a row never carries a new `notifiedAt` without the status.
		await this.table.runInTransaction(ctx, async (manager) => {
			await manager.update(
				MigrationFinding,
				{ id: In(ids), status: 'open' },
				{ status: 'notified', statusChangedAt: new Date() },
			);
			await manager.update(
				MigrationFinding,
				{ id: In(ids), status: 'notified' },
				{ notifiedAt: new Date() },
			);
		});
	}
}
