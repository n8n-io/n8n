import { UpdateWorkflowHistoryVersionDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import type { OperationContext, PublishHistoryScope, User, WorkflowEntity } from '@n8n/db';
import {
	accountFullName,
	WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { EntityManager } from '@n8n/typeorm';
import { In } from '@n8n/typeorm';
import type { IWorkflowBase, IWorkflowSettings, StoredVersionedSettings } from 'n8n-workflow';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { pickVersionedSettings } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';

import { SharedWorkflowNotFoundError } from '@/errors/shared-workflow-not-found.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';
import type { WorkflowActionSource } from '@/events/maps/relay.event-map';

import { WorkflowFinderService } from '../workflow-finder.service';
import { toUserLike } from '@/utils/to-user-like';

type WorkflowHistoryVersionInput = {
	user: User | string;
	workflow: {
		versionId: string;
		nodes: IWorkflowBase['nodes'];
		connections: IWorkflowBase['connections'];
		nodeGroups?: IWorkflowBase['nodeGroups'];
		/** The row stores only the version-scoped settings. */
		settings?: IWorkflowSettings;
	};
	workflowId: string;
	autosaved?: boolean;
	source?: WorkflowActionSource;
	versionMetadata?: { name?: string; description?: string };
};

/** A source whose saves stay disposable when it names them, because it names every save. */
export function savesDisposableVersions(source?: WorkflowActionSource): boolean {
	return source === 'n8n-mcp';
}

@Service()
export class WorkflowHistoryService {
	constructor(
		private readonly logger: Logger,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly workflowPublishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly eventService: EventService,
	) {}

	async getList(
		user: User,
		workflowId: string,
		take: number,
		skip: number,
	): Promise<Array<Omit<WorkflowHistory, 'nodes' | 'connections' | 'nodeGroups'>>> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:read',
		]);

		if (!workflow) {
			throw new SharedWorkflowNotFoundError('');
		}

		const versions = await this.workflowHistoryRepository.find({
			where: {
				workflowId: workflow.id,
			},
			take,
			skip,
			select: [
				'workflowId',
				'versionId',
				'authors',
				'createdAt',
				'updatedAt',
				'name',
				'description',
				'autosaved',
				'settings',
			],
			order: { createdAt: 'DESC', versionId: 'ASC' },
		});

		// Callers only show the latest publish of each version.
		const activations = await this.workflowPublishHistoryRepository.findLatestActivations(
			workflow.id,
			versions.map(({ versionId }) => versionId),
		);
		const activationsByVersion = new Map(
			activations.map((activation) => [activation.versionId, activation]),
		);
		for (const version of versions) {
			const activation = activationsByVersion.get(version.versionId);
			version.workflowPublishHistory = activation ? [activation] : [];
		}

		return versions;
	}

	/** Read the exact version for each workflow the caller can read. */
	async getVersionsForPublish(user: User, workflows: WorkflowEntity[]) {
		const readable = await this.workflowFinderService.findWorkflowIdsWithScopeForUser(
			workflows.map((w) => w.id),
			user,
			['workflow:read'],
		);
		const requested = new Map(
			workflows.filter((w) => readable.has(w.id)).map((w) => [w.id, w.versionId]),
		);
		const versions = await this.workflowHistoryRepository.find({
			where: { workflowId: In([...requested.keys()]), versionId: In([...requested.values()]) },
		});
		return new Map(
			versions
				.filter((v) => requested.get(v.workflowId) === v.versionId)
				.map((v) => [v.workflowId, v]),
		);
	}

	async getVersion(
		user: User,
		workflowId: string,
		versionId: string,
		settings?: { publishHistory?: PublishHistoryScope },
	): Promise<WorkflowHistory> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:read',
		]);

		if (!workflow) {
			throw new SharedWorkflowNotFoundError('');
		}

		const hist = await this.workflowHistoryRepository.findOne({
			where: {
				workflowId: workflow.id,
				versionId,
			},
		});
		if (!hist) {
			throw new WorkflowHistoryVersionNotFoundError('');
		}

		const publishHistory = settings?.publishHistory ?? 'all';
		if (publishHistory !== 'none') {
			hist.workflowPublishHistory = await this.workflowPublishHistoryRepository.findByVersion(
				workflow.id,
				versionId,
				publishHistory,
			);
		}
		return hist;
	}

	/**
	 * Find a workflow history version without permission checks.
	 */
	async findVersion(workflowId: string, versionId: string): Promise<WorkflowHistory | null> {
		return await this.workflowHistoryRepository.findOne({
			where: {
				workflowId,
				versionId,
			},
		});
	}

	/** Reads only the version-scoped settings of a version, not its nodes. */
	async findVersionSettings(workflowId: string, versionId: string) {
		const version = await this.workflowHistoryRepository.findOne({
			where: { workflowId, versionId },
			select: ['settings'],
		});
		return version?.settings;
	}

	/**
	 * Ensure a {@link WorkflowHistory} row exists for the workflow's *current*
	 * draft state and return its `versionId`. Used by the eval-collections
	 * setup wizard when the user picks "current draft" — the run is pinned to
	 * an immutable snapshot so future edits don't break comparability with
	 * sibling runs in the collection.
	 *
	 * Idempotent: if a history row already exists for the workflow's current
	 * `versionId`, we return it unchanged (no duplicate snapshot, no churn in
	 * the version history list). License-on instances will have a history row
	 * from the regular save flow; license-off instances get the snapshot
	 * lazily here for eval comparability without otherwise enabling history.
	 */
	async snapshotCurrent(workflowId: string): Promise<{ versionId: string }> {
		const workflow = await this.workflowRepository.findOneBy({ id: workflowId });
		if (!workflow) {
			throw new UnexpectedError(`Workflow ${workflowId} not found`);
		}

		const existing = await this.workflowHistoryRepository.findOne({
			where: { workflowId, versionId: workflow.versionId },
			select: ['versionId'],
		});
		if (existing) return { versionId: existing.versionId };

		await this.saveVersion(
			'eval-snapshot',
			{
				versionId: workflow.versionId,
				nodes: workflow.nodes,
				connections: workflow.connections,
				nodeGroups: workflow.nodeGroups,
				settings: workflow.settings,
			},
			workflowId,
		);

		// `saveVersion` deliberately swallows insert errors (it only logs them)
		// so the regular workflow-save flow can never be blocked by a history
		// write failure. The snapshot use case is different: callers will
		// hand this `versionId` to `findVersion()` moments later and assert
		// the row is non-null. Verify persistence here and fail loudly while
		// we still have the caller's stack — otherwise the next reader hits
		// a generic "version not found" deep inside the test runner.
		const persisted = await this.workflowHistoryRepository.findOne({
			where: { workflowId, versionId: workflow.versionId },
			select: ['versionId'],
		});
		if (!persisted) {
			throw new UnexpectedError(
				`Failed to persist workflow history snapshot for workflow ${workflowId}`,
			);
		}

		return { versionId: persisted.versionId };
	}

	async saveVersion(
		user: User | string,
		workflow: WorkflowHistoryVersionInput['workflow'],
		workflowId: string,
		autosaved = false,
		source?: WorkflowActionSource,
		transactionManager?: EntityManager,
		versionMetadata?: WorkflowHistoryVersionInput['versionMetadata'],
		{ ctx, propagateErrors = false }: { ctx?: OperationContext; propagateErrors?: boolean } = {},
	) {
		const version = this.createVersionRecord({
			user,
			workflow,
			workflowId,
			autosaved,
			source,
			versionMetadata,
		});
		try {
			if (ctx) {
				await this.workflowHistoryRepository.insertVersion(version, ctx);
			} else {
				const repository = transactionManager
					? transactionManager.getRepository(WorkflowHistory)
					: this.workflowHistoryRepository;
				await repository.insert(version);
			}
		} catch (e) {
			if (propagateErrors) throw e;
			const error = ensureError(e);
			this.logger.error(`Failed to save workflow history version for workflow ${workflowId}`, {
				error,
			});
		}
	}

	/** Save each new draft in the same transaction as the imported workflows. */
	async saveImportedVersions(
		user: User,
		workflows: WorkflowEntity[],
		source: WorkflowActionSource,
		ctx: OperationContext,
	) {
		const versions = workflows.map((workflow) => {
			const { workflowId, versionId, authors, autosaved, isDisposable, settings } =
				this.createVersionRecord({ user, workflow, workflowId: workflow.id, source });
			return { workflowId, versionId, authors, autosaved, isDisposable, settings };
		});
		await this.workflowHistoryRepository.insertImportedVersions(versions, ctx);
	}

	private createVersionRecord({
		user,
		workflow,
		workflowId,
		autosaved = false,
		source,
		versionMetadata,
	}: WorkflowHistoryVersionInput) {
		if (!workflow.nodes || !workflow.connections) {
			throw new UnexpectedError(
				`Cannot save workflow history: nodes and connections are required for workflow ${workflowId}`,
			);
		}

		const name = typeof user === 'string' ? user : accountFullName(user);
		const authors =
			source === 'n8n-mcp'
				? `${name} (via MCP)`
				: source === 'n8n-ai'
					? `${name} (with n8n Assistant)`
					: name;

		return {
			authors,
			connections: workflow.connections,
			nodes: workflow.nodes,
			nodeGroups: workflow.nodeGroups,
			versionId: workflow.versionId,
			workflowId,
			autosaved,
			settings: pickVersionedSettings(workflow.settings),
			isDisposable: savesDisposableVersions(source),
			...(versionMetadata?.name ? { name: versionMetadata.name } : {}),
			...(versionMetadata?.description ? { description: versionMetadata.description } : {}),
		};
	}

	async updateVersionForUser(
		user: User,
		workflowId: string,
		versionId: string,
		updateData: UpdateWorkflowHistoryVersionDto,
		source?: WorkflowActionSource,
	) {
		// Check rights and ensure version exists
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:update',
		]);

		if (!workflow) {
			throw new SharedWorkflowNotFoundError('');
		}

		const version = await this.workflowHistoryRepository.findOne({
			where: {
				workflowId: workflow.id,
				versionId,
			},
		});
		if (!version) {
			throw new WorkflowHistoryVersionNotFoundError('');
		}

		const namesVersion = updateData.name !== undefined || updateData.description !== undefined;
		const keepsVersion = namesVersion && !savesDisposableVersions(source);
		await this.updateVersion(
			workflowId,
			versionId,
			keepsVersion ? { ...updateData, isDisposable: false } : updateData,
		);

		if (namesVersion) {
			this.eventService.emit('workflow-version-updated', {
				user: toUserLike(user),
				workflowId: workflow.id,
				workflowName: workflow.name,
				versionId,
				versionName: updateData.name,
				versionDescription: updateData.description,
				source,
			});
		}
	}

	/**
	 * Update a workflow history version without permission checks.
	 */
	async updateVersion(
		workflowId: string,
		versionId: string,
		updateData: Omit<
			Partial<WorkflowHistory>,
			'versionId' | 'workflowId' | 'createdAt' | 'updatedAt' | 'settings'
		> & { settings?: StoredVersionedSettings },
	) {
		// Cast avoids a TypeORM `QueryDeepPartialEntity` deep-instantiation (TS2589);
		// same workaround as workflow.service.ts / import.service.ts.
		await this.workflowHistoryRepository.update({ versionId, workflowId }, updateData);
	}

	/**
	 * Get multiple versions by their IDs
	 * Returns only versions that exist, skipping non-existent ones
	 */
	async getVersionsByIds(
		user: User,
		workflowId: string,
		versionIds: string[],
	): Promise<Array<{ versionId: string; createdAt: Date }>> {
		if (versionIds.length === 0) {
			return [];
		}

		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:read',
		]);

		if (!workflow) {
			throw new SharedWorkflowNotFoundError('');
		}

		const versions = await this.workflowHistoryRepository.find({
			where: {
				workflowId: workflow.id,
				versionId: In(versionIds),
			},
			select: ['versionId', 'createdAt'],
		});

		return versions.map((v) => ({ versionId: v.versionId, createdAt: v.createdAt }));
	}

	async getPublishTimeline(
		user: User,
		workflowId: string,
		page: { offset: number; limit: number },
	) {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:read',
		]);

		if (!workflow) {
			throw new SharedWorkflowNotFoundError('');
		}

		const events = await this.workflowPublishHistoryRepository.findTimelinePage(workflow.id, page);

		return events.map((e) => ({
			id: e.id,
			workflowId: e.workflowId,
			versionId: e.versionId,
			event: e.event,
			createdAt: e.createdAt,
			user: e.user,
			versionName: e.workflowHistory?.name ?? null,
			settings: e.workflowHistory?.settings ?? null,
		}));
	}
}
