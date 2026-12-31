// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import {
	BaseRepository,
	ExecutionEntity,
	type ISimplifiedPinData,
	type OperationContext,
	Project,
	TransactionRunner,
	WorkflowEntity,
	WorkflowPublishHistory,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import type { ExecutionStatus, IConnections, INode, WorkflowExecuteMode } from 'n8n-workflow';

class WorkflowTable extends BaseRepository<WorkflowEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowEntity, dataSource.manager, transactionRunner);
	}
}

class ExecutionTable extends BaseRepository<ExecutionEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionEntity, dataSource.manager, transactionRunner);
	}
}

class ProjectTable extends BaseRepository<Project> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Project, dataSource.manager, transactionRunner);
	}
}

export type UnpublishedWorkflowRow = {
	id: string;
	name: string;
	nodes: INode[];
	connections: IConnections;
	updatedAt: Date;
	versionId: string;
	pinData?: ISimplifiedPinData | null;
};

export type TestRunRow = {
	id: string;
	status: ExecutionStatus;
	mode: WorkflowExecuteMode;
	workflowVersionId: string | null;
	createdAt: Date;
	stoppedAt: Date | null;
};

/** Statuses of a test run that finished: `crashed` counts as a failed run. */
const FINISHED_RUN_STATUSES: ExecutionStatus[] = ['success', 'error', 'crashed'];

/**
 * Modes of a test run. A click on Execute runs in `manual` mode. An Assistant test of a
 * webhook, chat, form or schedule workflow uses the mode of its trigger. The workflows here
 * were never published, so they have no production runs.
 */
const TEST_RUN_MODES: WorkflowExecuteMode[] = ['manual', 'webhook', 'trigger', 'chat'];

@Service()
export class UnpublishedWorkflowsReminderRepository {
	private readonly workflows: WorkflowTable;

	private readonly executions: ExecutionTable;

	private readonly projects: ProjectTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.workflows = new WorkflowTable(dataSource, transactionRunner);
		this.executions = new ExecutionTable(dataSource, transactionRunner);
		this.projects = new ProjectTable(dataSource, transactionRunner);
	}

	/** Whether the project is the personal project of the user. */
	async isPersonalProjectOf(
		projectId: string,
		userId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.projects.managerFor(ctx).exists(Project, {
			where: { id: projectId, type: 'personal', creatorId: userId },
		});
	}

	/**
	 * Workflows that the project owns, that were never published, are not archived and have a
	 * finished test run. The most recently tested come first: a test run shows more intent than
	 * an edit, and untested drafts do not push tested workflows out of the limit. A workflow
	 * that was published before is left out: the user turned it off on purpose, and its runs
	 * mix production runs with tests.
	 */
	async findNeverPublishedTestedWorkflows(
		projectId: string,
		limit: number,
		ctx: OperationContext,
		/** Only these workflows, when set. */
		workflowIds?: string[],
	): Promise<UnpublishedWorkflowRow[]> {
		const query = this.workflows
			.managerFor(ctx)
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.innerJoin('workflow.shared', 'shared')
			.innerJoin(
				ExecutionEntity,
				'execution',
				'execution.workflowId = workflow.id AND execution.mode IN (:...testModes) AND execution.status IN (:...finishedStatuses)',
				{ testModes: TEST_RUN_MODES, finishedStatuses: FINISHED_RUN_STATUSES },
			)
			.select([
				'workflow.id',
				'workflow.name',
				'workflow.nodes',
				// Stryker disable next-line StringLiteral: covered by the integration tests.
				'workflow.connections',
				'workflow.updatedAt',
				'workflow.versionId',
				'workflow.pinData',
			])
			.where('shared.projectId = :projectId', { projectId })
			.andWhere('shared.role = :role', { role: 'workflow:owner' })
			.andWhere('workflow.activeVersionId IS NULL')
			.andWhere((qb) => {
				const published = qb
					.subQuery()
					.select('1')
					.from(WorkflowPublishHistory, 'history')
					.where('history.workflowId = workflow.id')
					.andWhere('history.event = :activated')
					.getQuery();
				return `NOT EXISTS ${published}`;
			})
			.setParameter('activated', 'activated')
			.andWhere('workflow.isArchived = :isArchived', { isArchived: false });
		if (workflowIds) query.andWhere('workflow.id IN (:...workflowIds)', { workflowIds });
		return await query
			.groupBy('workflow.id')
			.orderBy('MAX(execution.id)', 'DESC')
			// `limit`, not `take`: the group by leaves one row per workflow.
			.limit(limit)
			.getMany();
	}

	/** The latest finished test runs of one workflow, newest first. */
	async findLatestFinishedTestRuns(
		workflowId: string,
		limit: number,
		ctx: OperationContext,
	): Promise<TestRunRow[]> {
		return await this.executions.managerFor(ctx).find(ExecutionEntity, {
			select: {
				id: true,
				status: true,
				mode: true,
				workflowVersionId: true,
				createdAt: true,
				stoppedAt: true,
			},
			where: { workflowId, mode: In(TEST_RUN_MODES), status: In(FINISHED_RUN_STATUSES) },
			order: { id: 'DESC' },
			take: limit,
		});
	}
}
// EOF Experiment cleanup
