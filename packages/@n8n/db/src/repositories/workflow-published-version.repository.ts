import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import type { IWorkflowBase, VersionedWorkflowSettings } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import { WorkflowPublishedVersion, type WorkflowHistory } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { getWithWorkflowCollections } from '../utils/workflow-collections';

export type PublishedWorkflowDataForExecution = Pick<
	IWorkflowBase,
	| 'id'
	| 'name'
	| 'description'
	| 'active'
	| 'isArchived'
	| 'createdAt'
	| 'updatedAt'
	| 'settings'
	| 'staticData'
	| 'activeVersionId'
	| 'versionCounter'
	| 'nodes'
	| 'connections'
	// We don't need this during workflow execution, but execution persistence
	// snapshots this into the execution's workflowData, and the UI uses it when
	// browsing workflow's execution history.
	| 'nodeGroups'
	| 'versionId'
>;

/**
 * The run data of the published version, with the settings of that version kept
 * apart from the workflow settings. `WorkflowPublishedDataService` merges them.
 */
export type PublishedVersionForExecution = PublishedWorkflowDataForExecution & {
	/** The version-scoped settings of the published version. Empty when it has none. */
	versionSettings: VersionedWorkflowSettings;
};

@Service()
export class WorkflowPublishedVersionRepository extends BaseRepository<WorkflowPublishedVersion> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowPublishedVersion, dataSource.manager, transactionRunner);
	}

	async setPublishedVersion(
		workflowId: string,
		publishedVersionId: string,
		publishedProjectId: string | null,
	): Promise<void> {
		await this.upsert({ workflowId, publishedVersionId, publishedProjectId }, ['workflowId']);
	}

	async setPublishedProject(
		workflowId: string,
		publishedProjectId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx).update(
			WorkflowPublishedVersion,
			{ workflowId },
			{ publishedProjectId },
		);
	}

	async removePublishedVersion(workflowId: string): Promise<void> {
		await this.delete({ workflowId });
	}

	/**
	 * Which of these workflows still have a published version.
	 *
	 * @returns the subset of `workflowIds` that have one.
	 */
	async findPublishedWorkflowIds(workflowIds: string[]): Promise<Set<string>> {
		if (workflowIds.length === 0) {
			return new Set();
		}
		const rows = await this.find({
			where: { workflowId: In(workflowIds) },
			select: ['workflowId'],
		});
		return new Set(rows.map((row) => row.workflowId));
	}

	/**
	 * The nodes and connections of the live published version of each of these workflows.
	 * A workflow without a published version has no entry.
	 */
	async findPublishedVersionContents(
		workflowIds: string[],
	): Promise<Map<string, Pick<WorkflowHistory, 'nodes' | 'connections'>>> {
		if (workflowIds.length === 0) return new Map();

		const rows = await this.createQueryBuilder('mapping')
			.innerJoin('mapping.publishedVersion', 'publishedVersion')
			.select([
				'mapping.workflowId',
				'publishedVersion.versionId',
				'publishedVersion.nodes',
				'publishedVersion.connections',
			])
			.where('mapping.workflowId IN (:...workflowIds)', { workflowIds })
			.getMany();
		return new Map(
			rows.map(({ workflowId, publishedVersion: { nodes, connections } }) => [
				workflowId,
				{ nodes, connections },
			]),
		);
	}

	/**
	 * @param ctx - Pass the active operation context so the read joins an open
	 * transaction (e.g. while holding `DbLock.WORKFLOW_REVIEW_MUTATION`).
	 * Defaults to `{}` for non-transactional callers.
	 */
	async getPublishedVersionId(
		workflowId: string,
		ctx: OperationContext = {},
	): Promise<string | null> {
		const record = await this.managerFor(ctx).findOne(WorkflowPublishedVersion, {
			where: { workflowId },
			select: ['publishedVersionId'],
		});
		return record?.publishedVersionId ?? null;
	}

	/**
	 * Loads the published version record with the related workflow entity
	 * (including shared/project relations) and the workflow history version
	 * (which contains the published nodes/connections).
	 */
	async getPublishedVersionWithRelations(
		workflowId: string,
		ctx: OperationContext = {},
	): Promise<WorkflowPublishedVersion | null> {
		// `workflowId` is the primary key and both joins have one row, so no LIMIT is needed.
		const qb = this.managerFor(ctx)
			.createQueryBuilder(WorkflowPublishedVersion, 'record')
			.innerJoinAndSelect('record.workflow', 'workflow')
			.leftJoinAndSelect('record.publishedVersion', 'publishedVersion')
			.where('record.workflowId = :workflowId', { workflowId });

		const [record] = await getWithWorkflowCollections(
			qb,
			{ shared: { project: true } },
			({ workflow }) => workflow,
		);
		return record ?? null;
	}

	async getPublishedVersionForExecution(
		workflowId: string,
	): Promise<PublishedVersionForExecution | null> {
		const record = await this.createQueryBuilder('mapping')
			.innerJoinAndSelect('mapping.workflow', 'workflow')
			.innerJoinAndSelect('mapping.publishedVersion', 'publishedVersion')
			.select([
				'mapping.workflowId',
				'mapping.publishedVersionId',
				'workflow.id',
				'workflow.name',
				'workflow.description',
				'workflow.active',
				'workflow.isArchived',
				'workflow.createdAt',
				'workflow.updatedAt',
				'workflow.settings',
				'workflow.staticData',
				'workflow.activeVersionId',
				'workflow.versionCounter',
				'publishedVersion.versionId',
				'publishedVersion.nodes',
				'publishedVersion.connections',
				'publishedVersion.nodeGroups',
				'publishedVersion.settings',
			])
			.where('mapping.workflowId = :workflowId', { workflowId })
			.getOne();

		if (!record?.publishedVersion || !record.workflow) {
			return null;
		}

		const { workflow, publishedVersion } = record;

		return {
			id: workflow.id,
			name: workflow.name,
			description: workflow.description,
			// oxlint-disable-next-line typescript/no-deprecated
			active: workflow.active,
			isArchived: workflow.isArchived,
			createdAt: workflow.createdAt,
			updatedAt: workflow.updatedAt,
			settings: workflow.settings,
			staticData: workflow.staticData,
			activeVersionId: workflow.activeVersionId,
			versionCounter: workflow.versionCounter,
			nodes: publishedVersion.nodes,
			connections: publishedVersion.connections,
			nodeGroups: publishedVersion.nodeGroups,
			versionId: publishedVersion.versionId,
			versionSettings: publishedVersion.settings,
		};
	}
}
