import type { Repository, SelectQueryBuilder } from '@n8n/typeorm';

import type { WorkflowExecution, WorkflowStepExecution } from './entities';
import { errorSourceSql } from './error-source-columns';
import { parentLinkSql } from './parent-link-columns';
import { UnexpectedError } from '../common';
import { ExecutionNotFoundError } from '../execution/execution-store';
import type {
	ExecutionViewStore,
	ExecutionView,
	ExecutionWithStepsView,
	ExecutionListFilter,
	ExecutionListQuery,
	ExecutionListItemView,
	ExecutionProgressView,
	StepJournalEntryView,
	StepJournalFilter,
} from '../execution/execution-view-store';
import { LIVE_EXECUTION_STATUSES, type LiveExecutionStatus } from '../execution/execution.types';

const hostMode = (alias: string) => `${alias}.caller_context->>'hostMode'`;

/**
 * The progress read reports graph steps only. A spawned step has no node in
 * the graph, and the progress read has no workflow to name it from.
 */
const GRAPH_STEPS_OF_EXECUTION = "step.execution_id = execution.id AND step.kind = 'graph'";

const STEPS_OF_EXECUTION = 'step.execution_id = execution.id';

/**
 * The context of the action that a spawned step runs, from the round row of its
 * declaring step. A lookup by primary key. `NULL` for a graph step.
 */
const ACTION_CONTEXT_OF_STEP = `(
	SELECT step_round.actions -> step.position -> 'context'
	FROM workflow_step_round step_round
	WHERE step_round.step_id = step.declaring_step_id AND step_round.round = step.round
)`;

/**
 * True when the step waits for the actions of its round, such as the tool calls
 * of an agent. Such a step still runs. A step with `wait_declaration.round`
 * waits only for its actions, while other waits declare no round.
 */
const AWAITS_ACTIONS = "(step.status = 'waiting' AND step.wait_declaration -> 'round' IS NOT NULL)";

/** One row of `entry` in `workflow_step_journal` as a `StepJournalEntryView`. */
const JOURNAL_ENTRY_VIEW = `json_build_object(
	'id', entry.id,
	'stepId', entry.step_id,
	'attempt', entry.attempt,
	'round', entry.round,
	'payload', entry.payload,
	'createdAt', entry.created_at
)`;

/**
 * The journal entries of `execution`, in the order of `id`. The ids are
 * uuidv7, so this is the order of the writes. Served by the index on
 * `(execution_id, id)`.
 */
const JOURNAL_OF_EXECUTION = `COALESCE(
	(
		SELECT json_agg(
			${JOURNAL_ENTRY_VIEW}
			ORDER BY entry.id ASC
		)
		FROM workflow_step_journal entry
		WHERE entry.execution_id = execution.id
	),
	'[]'
)`;

/** The executions that the steps of `execution` started, oldest first. */
const subExecutionsSql = (executions: string) => `COALESCE(
	(
		SELECT json_agg(
			json_build_object(
				'executionId', sub.id,
				'workflowId', sub.workflow_id,
				'stepId', sub.parent_step_id
			)
			ORDER BY sub.created_at ASC, sub.id ASC
		)
		FROM ${executions} sub
		WHERE sub.parent_execution_id = execution.id
	),
	'[]'
)`;

/**
 * The cursor compares `(created_at, id)`, so it only walks that order. A
 * status-bucket sort puts newer rows behind the top bucket, and the next page
 * drops every one of them: they sort after the cursor row but were never
 * reported. Callers pick one or the other. The API rejects the pair with a 400;
 * this holds the rule for every other caller.
 */
function assertPageableOrder(query: ExecutionListQuery): void {
	if (query.before && query.order?.top) {
		throw new UnexpectedError('An execution cursor cannot page a status-first sort');
	}
}

/**
 * TypeORM-backed `ExecutionViewStore` adapter. It spans both tables, since a
 * read of an execution and a read of its steps are one concern.
 *
 * Both queries name their columns rather than returning entities, so the read
 * path pulls no payload it doesn't report — `trigger_outputs` today, and
 * whatever the execution path adds later.
 */
export class TypeOrmExecutionViewStore implements ExecutionViewStore {
	constructor(
		private readonly executions: Repository<WorkflowExecution>,
		private readonly steps: Repository<WorkflowStepExecution>,
	) {}

	async listExecutionViews(query: ExecutionListQuery): Promise<ExecutionListItemView[]> {
		assertPageableOrder(query);

		const qb = this.buildListQuery(query)
			.select('execution.id', 'id')
			.addSelect('execution.workflow_id', 'workflowId')
			.addSelect('execution.status', 'status')
			.addSelect('execution.mode', 'mode')
			.addSelect(hostMode('execution'), 'hostMode')
			.addSelect(parentLinkSql('execution'), 'parent')
			.addSelect(errorSourceSql('execution'), 'errorSource')
			.addSelect('execution.created_at', 'createdAt')
			.addSelect('execution.updated_at', 'updatedAt')
			.addSelect('execution.finished_at', 'finishedAt');
		if (query.before) {
			qb.andWhere('(execution.created_at, execution.id) < (:createdAt, :id)', query.before);
		}
		if (query.order?.top) {
			qb.orderBy(`(CASE WHEN execution.status = '${query.order.top}' THEN 0 ELSE 1 END)`);
		}
		return await qb
			.addOrderBy('execution.created_at', 'DESC')
			.addOrderBy('execution.id', 'DESC')
			.limit(query.limit)
			.getRawMany<ExecutionListItemView>();
	}

	async countExecutionViews(query: ExecutionListQuery): Promise<number> {
		return await this.buildListQuery(query).getCount();
	}

	private buildListQuery(query: ExecutionListFilter): SelectQueryBuilder<WorkflowExecution> {
		return this.applyFilter(this.executions.createQueryBuilder('execution'), 'execution', query);
	}

	private applyFilter<T extends SelectQueryBuilder<WorkflowExecution>>(
		qb: T,
		alias: string,
		query: ExecutionListFilter,
	): T {
		if (query.workflowIds !== 'all') {
			// Plain equality for one id: the planner drops an equal leading column
			// and pages from `(workflow_id, created_at, id)` in order. `= ANY` is
			// not an equality to it, and forces a sort even for one element.
			if (query.workflowIds.length === 1) {
				qb.andWhere(`${alias}.workflow_id = :workflowId`, { workflowId: query.workflowIds[0] });
			} else {
				qb.andWhere(`${alias}.workflow_id = ANY(:workflowIds)`, { workflowIds: query.workflowIds });
			}
		}
		if (query.status) qb.andWhere(`${alias}.status = ANY(:statuses)`, { statuses: query.status });
		if (query.hostMode) {
			qb.andWhere(`${hostMode(alias)} = :hostMode`, { hostMode: query.hostMode });
		}
		if (query.parentExecutionId) {
			qb.andWhere(`${alias}.parent_execution_id = :parentExecutionId`, {
				parentExecutionId: query.parentExecutionId,
			});
		}
		if (query.hasParent !== undefined) {
			qb.andWhere(`${alias}.parent_execution_id IS ${query.hasParent ? 'NOT NULL' : 'NULL'}`);
		}
		if (query.createdAfter)
			qb.andWhere(`${alias}.created_at >= :createdAfter`, { createdAfter: query.createdAfter });
		if (query.createdBefore)
			qb.andWhere(`${alias}.created_at <= :createdBefore`, { createdBefore: query.createdBefore });
		return qb;
	}

	async countLiveExecutions(): Promise<Record<LiveExecutionStatus, number>> {
		// Served by the index on `status`.
		const rows: Array<{ status: LiveExecutionStatus; count: string }> = await this.executions
			.createQueryBuilder('execution')
			.select('execution.status', 'status')
			.addSelect('COUNT(*)', 'count')
			.where('execution.status IN (:...statuses)', { statuses: [...LIVE_EXECUTION_STATUSES] })
			.groupBy('execution.status')
			.getRawMany();
		const counts: Record<LiveExecutionStatus, number> = { running: 0, waiting: 0 };
		for (const { status, count } of rows) counts[status] = Number(count);
		return counts;
	}

	async loadExecutionView(id: string): Promise<ExecutionView> {
		const row: ExecutionView | undefined = await this.selectExecution(id).getRawOne();
		if (!row) throw new ExecutionNotFoundError(id);
		return row;
	}

	async loadExecutionWithStepsView(id: string): Promise<ExecutionWithStepsView> {
		const row: ExecutionWithStepsView | undefined = await this.withSteps(
			this.selectExecution(id),
		).getRawOne();
		if (!row) throw new ExecutionNotFoundError(id);
		return row;
	}

	/**
	 * Picks the newest id in a subquery and aggregates only that execution's
	 * steps. Grouping every match and taking one afterwards would cost as much
	 * as the workflow's whole history.
	 */
	async loadLatestExecutionWithStepsView(
		filter: ExecutionListFilter,
	): Promise<ExecutionWithStepsView | undefined> {
		const qb = this.selectExecutionColumns(this.executions.createQueryBuilder('execution'));
		const newest = this.applyFilter(
			qb.subQuery().select('newest.id').from(this.executions.target, 'newest'),
			'newest',
			filter,
		)
			.orderBy('newest.created_at', 'DESC')
			.addOrderBy('newest.id', 'DESC')
			.limit(1);
		const row: ExecutionWithStepsView | undefined = await this.withSteps(
			qb.where(`execution.id = ${newest.getQuery()}`),
		).getRawOne();
		return row;
	}

	/**
	 * The status of the execution, and the status and the timing of each graph
	 * step, oldest first, with the sub-executions that the steps started. The
	 * query names its columns, so it reads no step payload, `graph` or
	 * `workflow`.
	 *
	 * @throws {ExecutionNotFoundError} if absent.
	 */
	async loadExecutionProgressView(id: string): Promise<ExecutionProgressView> {
		const executions = this.executions.metadata.tableName;

		const row: ExecutionProgressView | undefined = await this.executions
			.createQueryBuilder('execution')
			.select('execution.id', 'id')
			.addSelect('execution.workflow_id', 'workflowId')
			.addSelect('execution.status', 'status')
			.addSelect('execution.created_at', 'createdAt')
			.addSelect('execution.finished_at', 'finishedAt')
			.addSelect(subExecutionsSql(executions), 'subExecutions')
			.addSelect(
				`COALESCE(
					json_agg(
						json_build_object(
							'id', step.id,
							'nodeId', step.node_id,
							'iteration', step.iteration,
							'status', step.status,
							'hasError', step.error IS NOT NULL,
							'awaitsActions', ${AWAITS_ACTIONS},
							'createdAt', step.created_at,
							'updatedAt', step.updated_at
						)
						ORDER BY step.created_at ASC, step.node_id ASC, step.iteration ASC
					) FILTER (WHERE step.id IS NOT NULL),
					'[]'
				)`,
				'steps',
			)
			.leftJoin(this.steps.metadata.tableName, 'step', GRAPH_STEPS_OF_EXECUTION)
			.where('execution.id = :id', { id })
			.groupBy('execution.id')
			.getRawOne();
		if (!row) throw new ExecutionNotFoundError(id);
		return row;
	}

	/**
	 * Served by the index on `(execution_id, id)`. The other conditions filter
	 * the entries of the execution.
	 */
	async loadStepJournal(
		executionId: string,
		stepId: string,
		{ attempt, round }: StepJournalFilter,
	): Promise<StepJournalEntryView[]> {
		const qb = this.steps.manager
			.createQueryBuilder()
			.select(JOURNAL_ENTRY_VIEW, 'entry')
			.from('workflow_step_journal', 'entry')
			.where('entry.execution_id = :executionId', { executionId })
			.andWhere('entry.step_id = :stepId', { stepId })
			.andWhere('entry.attempt = :attempt', { attempt });
		if (round !== undefined) qb.andWhere('entry.round = :round', { round });
		const rows: Array<{ entry: StepJournalEntryView }> = await qb
			.orderBy('entry.id', 'ASC')
			.getRawMany();
		return rows.map(({ entry }) => entry);
	}

	private selectExecution(id: string): SelectQueryBuilder<WorkflowExecution> {
		return this.selectExecutionColumns(this.executions.createQueryBuilder('execution')).where(
			'execution.id = :id',
			{ id },
		);
	}

	private selectExecutionColumns(
		qb: SelectQueryBuilder<WorkflowExecution>,
	): SelectQueryBuilder<WorkflowExecution> {
		return qb
			.select('execution.id', 'id')
			.addSelect('execution.workflow_id', 'workflowId')
			.addSelect('execution.status', 'status')
			.addSelect('execution.mode', 'mode')
			.addSelect(hostMode('execution'), 'hostMode')
			.addSelect('execution.graph', 'graph')
			.addSelect('execution.workflow', 'workflow')
			.addSelect(parentLinkSql('execution'), 'parent')
			.addSelect(errorSourceSql('execution'), 'errorSource')
			.addSelect('execution.created_at', 'createdAt')
			.addSelect('execution.updated_at', 'updatedAt')
			.addSelect('execution.finished_at', 'finishedAt')
			.addSelect('execution.deadline', 'deadline');
	}

	/**
	 * One query, so the status a caller reports cannot predate the steps beside
	 * it. The steps are aggregated rather than joined row-per-step: a left join
	 * repeats every execution column once per step, and both `graph` and
	 * `workflow` are large enough that a long loop would ship them thousands of
	 * times. Grouping by the primary key is what lets the execution columns
	 * survive the aggregate.
	 *
	 * The parent's workflow and the sub-executions come along, so a reader can
	 * link to them without a second read. The journal comes along in the same
	 * query, so it cannot hold entries of a step that the read does not report.
	 */
	private withSteps(
		qb: SelectQueryBuilder<WorkflowExecution>,
	): SelectQueryBuilder<WorkflowExecution> {
		const executions = this.executions.metadata.tableName;

		return (
			qb
				.addSelect('parent_execution.workflow_id', 'parentWorkflowId')
				.addSelect(subExecutionsSql(executions), 'subExecutions')
				.addSelect(JOURNAL_OF_EXECUTION, 'journal')
				.addSelect(
					`COALESCE(
					json_agg(
						json_build_object(
							'id', step.id,
							'nodeId', step.node_id,
							'iteration', step.iteration,
							'kind', step.kind,
							'declaringStepId', step.declaring_step_id,
							'round', step.round,
							'position', step.position,
							'actionContext', ${ACTION_CONTEXT_OF_STEP},
							'status', step.status,
							'awaitsActions', ${AWAITS_ACTIONS},
							'outputs', step.outputs,
							'outputSources', step.output_sources,
							'error', step.error,
							'createdAt', step.created_at,
							'updatedAt', step.updated_at
						)
						ORDER BY step.created_at ASC, step.round ASC, step.position ASC, step.node_id ASC, step.iteration ASC
					) FILTER (WHERE step.id IS NOT NULL),
					'[]'
				)`,
					'steps',
				)
				.leftJoin(this.steps.metadata.tableName, 'step', STEPS_OF_EXECUTION)
				.leftJoin(
					executions,
					'parent_execution',
					'parent_execution.id = execution.parent_execution_id',
				)
				// The parent's primary key, so its workflow survives the aggregate too.
				.groupBy('execution.id')
				.addGroupBy('parent_execution.id')
		);
	}
}
