import type {
	ExecutionSelfHealingStatus,
	InboxCounts,
	InboxState,
	SelfHealingFixTarget,
	SelfHealingReviewState,
} from '@n8n/api-types';
import {
	BaseRepository,
	chunkIds,
	SharedWorkflow,
	SharedWorkflowRepository,
	TransactionRunner,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { hasGlobalScope, type Scope } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';

import { WorkflowSuggestion } from '../../workflow-suggestions/database/workflow-suggestion.entity';
import { whereReviewer } from './self-healing-configuration.repository';
import { SelfHealingInvestigation } from './self-healing-investigation.entity';
import { SelfHealingResult } from './self-healing-result.entity';

export type CreateSelfHealingResult = Pick<
	SelfHealingResult,
	| 'configurationId'
	| 'workflowId'
	| 'projectId'
	| 'backgroundUserId'
	| 'outcome'
	| 'summary'
	| 'report'
	| 'completedAt'
	| 'executionId'
	| 'usage'
>;

export type SelfHealingInboxAccess = {
	user: User;
	globalScopes: Scope[];
	projectRoles: string[];
	workflowRoles: string[];
};

type SelfHealingInboxBoundary =
	| { mode: 'beforeTime'; updatedAt: Date }
	| { mode: 'beforeOrAtTime'; updatedAt: Date }
	| { mode: 'afterItem'; updatedAt: Date; id: string };

type SelfHealingInboxQuery = {
	state: InboxState;
	limit: number;
	boundary?: SelfHealingInboxBoundary;
};

const INBOX_STATE = "CASE WHEN result.reviewState = 'open' THEN 'open' ELSE 'closed' END";

type CooldownQuery = {
	workflowId: string;
	projectId: string;
	completedAfter: Date;
};

type WorkflowOpenFixSummary = {
	openFixCount: number;
	latestOpenFix: SelfHealingFixTarget;
};

@Service()
export class SelfHealingResultRepository extends BaseRepository<SelfHealingResult> {
	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly sharedWorkflows: SharedWorkflowRepository,
	) {
		super(SelfHealingResult, dataSource.manager, transactionRunner);
	}

	private inboxQuery({ user, ...roles }: SelfHealingInboxAccess) {
		const hasGlobalWorkflowAccess = hasGlobalScope(user, roles.globalScopes, { mode: 'allOf' });
		const accessible = hasGlobalWorkflowAccess
			? null
			: this.sharedWorkflows.buildSharedWorkflowIdsSubquery(user, roles);
		const query = this.createQueryBuilder('result')
			.innerJoin(
				SharedWorkflow,
				'owner',
				'owner.workflowId = result.workflowId AND owner.projectId = result.projectId AND owner.role = :resultOwnerRole',
				{ resultOwnerRole: 'workflow:owner' },
			)
			.innerJoin('result.configuration', 'configuration');
		if (accessible) {
			query
				.where(`result.workflowId IN (${accessible.getQuery()})`)
				.setParameters(accessible.getParameters());
		}
		const inaccessibleSuggestion = query
			.subQuery()
			.select('1')
			.from(WorkflowSuggestion, 'target')
			.leftJoin(
				SharedWorkflow,
				'targetOwner',
				'targetOwner.workflowId = target.workflowId AND targetOwner.projectId = result.projectId AND targetOwner.role = :resultOwnerRole',
			)
			.where('target.selfHealingResultId = result.id')
			.andWhere(
				accessible
					? `(target.workflowId NOT IN (${accessible.getQuery()}) OR targetOwner.workflowId IS NULL)`
					: 'targetOwner.workflowId IS NULL',
			)
			.getQuery();
		query.andWhere(`NOT EXISTS ${inaccessibleSuggestion}`).setParameter('reviewerId', user.id);
		return whereReviewer(query, 'configuration', ':reviewerId');
	}

	private openResultsForWorkflowQuery(
		workflowId: string,
		projectId: string | undefined,
		ctx: OperationContext,
	) {
		const manager = this.managerFor(ctx);
		const triggered = manager
			.createQueryBuilder(SelfHealingResult, 'result')
			.select('result.id', 'id')
			.where('result.workflowId = :workflowId')
			.andWhere("result.reviewState = 'open'");
		const targeted = manager
			.createQueryBuilder(WorkflowSuggestion, 'suggestion')
			.select('suggestion.selfHealingResultId', 'id')
			.innerJoin('suggestion.selfHealingResult', 'result')
			.where('suggestion.workflowId = :workflowId')
			.andWhere("suggestion.state = 'pending'")
			.andWhere("result.reviewState = 'open'");
		if (projectId !== undefined) {
			triggered.andWhere('result.projectId = :projectId');
			targeted.andWhere('result.projectId = :projectId');
		}
		return manager
			.createQueryBuilder()
			.select('open_result.id', 'id')
			.from(`(${triggered.getQuery()} UNION ${targeted.getQuery()})`, 'open_result')
			.setParameters({ workflowId, projectId });
	}

	async getOpenForWorkflow(workflowId: string, projectId: string, ctx: OperationContext = {}) {
		return (
			(await this.openResultsForWorkflowQuery(workflowId, projectId, ctx)
				.limit(1)
				.getRawOne<{ id: string }>()) ?? null
		);
	}

	async getOpenResultIds(workflowId: string, ctx: OperationContext) {
		const results = await this.openResultsForWorkflowQuery(workflowId, undefined, ctx).getRawMany<{
			id: string;
		}>();
		return results.map(({ id }) => id);
	}

	async isInCooldown(
		{ workflowId, projectId, completedAfter }: CooldownQuery,
		ctx: OperationContext = {},
	): Promise<boolean> {
		return await this.managerFor(ctx)
			.createQueryBuilder(SelfHealingResult, 'result')
			.innerJoin(SelfHealingInvestigation, 'investigation', 'investigation.resultId = result.id')
			.innerJoin('result.workflow', 'workflow')
			.where({ workflowId, projectId, outcome: 'could_not_fix' })
			.andWhere('result.completedAt > :completedAfter', { completedAfter })
			.andWhere('investigation.publishedVersionId = workflow.activeVersionId')
			.getExists();
	}

	async listForInbox(
		access: SelfHealingInboxAccess,
		{ state, limit, boundary }: SelfHealingInboxQuery,
	) {
		const query = this.inboxQuery(access)
			.innerJoin('result.workflow', 'workflow')
			.select([
				'result.id',
				'result.projectId',
				'result.workflowId',
				'result.summary',
				'result.outcome',
				'result.createdAt',
				'result.updatedAt',
				'result.completedAt',
				'workflow.name',
			])
			.andWhere(`(${INBOX_STATE}) = :state`, { state })
			.orderBy('result.updatedAt', 'DESC')
			.addOrderBy('result.id', 'ASC');

		if (boundary?.mode === 'afterItem') {
			query.andWhere(
				'(result.updatedAt < :updatedAt OR (result.updatedAt = :updatedAt AND result.id > :id))',
				{ updatedAt: boundary.updatedAt, id: boundary.id },
			);
		} else if (boundary) {
			const operator = boundary.mode === 'beforeOrAtTime' ? '<=' : '<';
			query.andWhere(`result.updatedAt ${operator} :updatedAt`, { updatedAt: boundary.updatedAt });
		}

		const rows = await query.limit(limit).getMany();
		return rows.map((row) => ({
			id: row.id,
			state,
			projectId: row.projectId,
			workflowId: row.workflowId,
			workflowName: row.workflow.name,
			summary: row.summary,
			outcome: row.outcome,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
			completedAt: row.completedAt,
		}));
	}

	async countForInbox(access: SelfHealingInboxAccess): Promise<InboxCounts> {
		const counts = await this.inboxQuery(access)
			.select(INBOX_STATE, 'state')
			.addSelect('COUNT(*)', 'count')
			.groupBy(INBOX_STATE)
			.getRawMany<{ state: InboxState; count: number | string }>();
		return {
			open: Number(counts.find((row) => row.state === 'open')?.count ?? 0),
			closed: Number(counts.find((row) => row.state === 'closed')?.count ?? 0),
		};
	}

	/**
	 * Summarizes reviewer-visible open results per workflow (count and newest target). Like
	 * `openResultsForWorkflowQuery`, a result counts for its triggering workflow and for each
	 * workflow that a pending suggestion changes.
	 */
	async findOpenSummaryByWorkflowIds(
		access: SelfHealingInboxAccess,
		workflowIds: string[],
	): Promise<Map<string, WorkflowOpenFixSummary>> {
		if (workflowIds.length === 0) return new Map();

		// Look up candidate result-workflow pairs with separate indexed queries instead of an OR
		// across a LEFT JOIN, which would prevent index use on self_healing_result.workflowId.
		const [triggered, targeted] = await Promise.all([
			this.createQueryBuilder('result')
				.select('result.id', 'resultId')
				.addSelect('result.workflowId', 'workflowId')
				.where('result.workflowId IN (:...workflowIds)', { workflowIds })
				.andWhere("result.reviewState = 'open'")
				.getRawMany<{ resultId: string; workflowId: string }>(),
			this.manager
				.createQueryBuilder(WorkflowSuggestion, 'suggestion')
				.select('suggestion.selfHealingResultId', 'resultId')
				.addSelect('suggestion.workflowId', 'workflowId')
				.innerJoin('suggestion.selfHealingResult', 'result')
				.where('suggestion.workflowId IN (:...workflowIds)', { workflowIds })
				.andWhere("suggestion.state = 'pending'")
				.andWhere("result.reviewState = 'open'")
				.getRawMany<{ resultId: string; workflowId: string }>(),
		]);
		const candidates = [...triggered, ...targeted];
		if (candidates.length === 0) return new Map();

		const workflowIdsByResultId = new Map<string, Set<string>>();
		for (const { resultId, workflowId } of candidates) {
			const workflowIdsForResult = workflowIdsByResultId.get(resultId) ?? new Set<string>();
			workflowIdsByResultId.set(resultId, workflowIdsForResult.add(workflowId));
		}

		const visibleRows: SelfHealingResult[] = [];
		for (const chunk of chunkIds([...workflowIdsByResultId.keys()])) {
			const rows = await this.inboxQuery(access)
				.select(['result.id', 'result.projectId', 'result.workflowId', 'result.updatedAt'])
				.andWhere('result.id IN (:...candidateIds)', { candidateIds: chunk })
				.andWhere("result.reviewState = 'open'")
				.getMany();
			visibleRows.push(...rows);
		}
		if (visibleRows.length === 0) return new Map();

		// Match listForInbox ordering so the first row seen per workflow is its newest open fix.
		visibleRows.sort(
			(a, b) =>
				b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
		);

		const summaryByWorkflowId = new Map<string, WorkflowOpenFixSummary>();
		for (const row of visibleRows) {
			const target: SelfHealingFixTarget = {
				resultId: row.id,
				projectId: row.projectId,
				workflowId: row.workflowId,
			};
			for (const workflowId of workflowIdsByResultId.get(row.id) ?? []) {
				const existing = summaryByWorkflowId.get(workflowId);
				if (existing) {
					existing.openFixCount += 1;
				} else {
					summaryByWorkflowId.set(workflowId, {
						openFixCount: 1,
						latestOpenFix: target,
					});
				}
			}
		}
		return summaryByWorkflowId;
	}

	async findOpenByExecutionIds(
		access: SelfHealingInboxAccess,
		executionIds: string[],
	): Promise<Map<string, ExecutionSelfHealingStatus>> {
		if (executionIds.length === 0) return new Map();

		const rows = await this.inboxQuery(access)
			.select([
				'result.id',
				'result.executionId',
				'result.projectId',
				'result.workflowId',
				'result.outcome',
			])
			.andWhere('result.executionId IN (:...executionIds)', { executionIds })
			.andWhere("result.reviewState = 'open'")
			.orderBy('result.updatedAt', 'DESC')
			.addOrderBy('result.id', 'ASC')
			.getMany();

		const byExecutionId = new Map<string, ExecutionSelfHealingStatus>();
		for (const row of rows) {
			if (!byExecutionId.has(row.executionId)) {
				byExecutionId.set(row.executionId, {
					resultId: row.id,
					projectId: row.projectId,
					workflowId: row.workflowId,
					outcome: row.outcome,
				});
			}
		}
		return byExecutionId;
	}

	async getResult(
		id: string,
		scope: Pick<SelfHealingResult, 'workflowId' | 'projectId'>,
		ctx: OperationContext = {},
	) {
		const result = await this.managerFor(ctx).findOneBy(SelfHealingResult, {
			id,
			workflowId: scope.workflowId,
			projectId: scope.projectId,
		});
		if (!result) throw new NotFoundError('Self-healing result not found.');
		return result;
	}

	async findById(id: string) {
		return await this.findOneBy({ id });
	}

	async hasAnyResults(): Promise<boolean> {
		return await this.exists();
	}

	async createResult(input: CreateSelfHealingResult, ctx: OperationContext) {
		const manager = this.managerFor(ctx);
		return await manager.save(
			manager.create(SelfHealingResult, {
				...input,
				reviewState: input.outcome === 'could_not_fix' ? 'closed' : 'open',
			}),
		);
	}

	async closeResult(
		id: string,
		reviewState: Exclude<SelfHealingReviewState, 'open'>,
		ctx: OperationContext,
	) {
		const result = await this.managerFor(ctx).update(
			SelfHealingResult,
			{ id, reviewState: 'open' },
			{ reviewState },
		);
		return result.affected === 1;
	}
}
