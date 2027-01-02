import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import type { IWorkflowBase, VersionedWorkflowSettings } from 'n8n-workflow';
import { WebhookPathTakenError } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import {
	WebhookEntity,
	WorkflowEntity,
	WorkflowPublishedVersion,
	type WorkflowHistory,
} from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { isUniqueConstraintError } from '../utils/is-unique-constraint-error';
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

	async setPublishedVersion(workflowId: string, publishedVersionId: string): Promise<void> {
		await this.upsert({ workflowId, publishedVersionId }, ['workflowId']);
	}

	/** Keep the old routes live until the replacement and its version can commit together. */
	async replacePublishedWebhooks(
		workflowId: string,
		previousVersionId: string,
		publishedVersionId: string,
		changes: {
			remove: string[];
			insert: WebhookEntity[][];
			refresh?: WebhookEntity[];
			triggerCount: number;
			hasOtherTriggers?: boolean;
		},
	): Promise<Map<string, Error> | null> {
		return await this.runInTransaction({}, async (tx) => {
			// A delayed publisher must not remove routes installed by a newer publication.
			const result = await tx.update(
				WorkflowPublishedVersion,
				{ workflowId, publishedVersionId: previousVersionId },
				{ publishedVersionId },
			);
			if (result.affected !== 1) return null;

			await tx.delete(WebhookEntity, { workflowId, node: In(changes.remove) });
			for (const { method, webhookPath } of changes.refresh ?? []) {
				await tx.delete(WebhookEntity, { workflowId, method, webhookPath });
			}
			const conflicts = new Map<string, Error>();
			const allowPartial = changes.hasOtherTriggers || changes.insert.length > 1;
			for (const routes of changes.insert) {
				if (!routes.length) continue;
				// A conflict must not stop independent triggers. Keep all methods of each node together.
				if (allowPartial) await tx.query('SAVEPOINT webhook_node');
				try {
					await tx.insert(WebhookEntity, routes);
				} catch (error) {
					if (!(error instanceof Error && isUniqueConstraintError(error))) throw error;
					const conflict = new WebhookPathTakenError(routes[0].node, error);
					if (!allowPartial) throw conflict;
					await tx.query('ROLLBACK TO SAVEPOINT webhook_node');
					conflicts.set(routes[0].node, conflict);
				}
				if (allowPartial) await tx.query('RELEASE SAVEPOINT webhook_node');
			}
			// If no replacement can run, roll back to the previous set of routes.
			if (
				!changes.hasOtherTriggers &&
				conflicts.size > 0 &&
				conflicts.size === changes.insert.length
			) {
				const [firstConflict] = conflicts.values();
				throw firstConflict;
			}
			await tx.update(WorkflowEntity, workflowId, {
				triggerCount: changes.triggerCount,
				updatedAt: () => '"updatedAt"',
			});
			return conflicts;
		});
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
