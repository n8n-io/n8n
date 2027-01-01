import { Logger } from '@n8n/backend-common';
import { WorkflowsConfig } from '@n8n/config';
import type { OperationContext, User, WorkflowEntity } from '@n8n/db';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { ForbiddenError, NotFoundError } from '@n8n/errors';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { ProjectService } from '@/services/project.service.ee';
import { WEBHOOK_CONFLICT_MESSAGE } from '@/webhooks/constants';
import { WebhookService } from '@/webhooks/webhook.service';
import { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';
import { type ImportPublicationResult, WorkflowService } from '@/workflows/workflow.service';

import { orderBySubWorkflowDependencies } from './sub-workflow-ordering';
import type { PersistedWorkflowOutcome, PersistedWorkflowPlanItem } from './workflow-import.types';
import {
	WorkflowPublishingPolicy,
	type PublishingAction,
	type WorkflowPublishingBlockedReason,
	type WorkflowPublishingOutcome,
} from './workflow-publishing-policy.types';
import { getWorkflowConsumerIds } from '../../spec/requirement-consumers';
import type { PackageWorkflowRequirement } from '../../spec/requirements.schema';
import { blockedPublishingOutcome } from '../publishing';

// Limit the work before the publication worker can start the next group of triggers.
const PUBLICATION_BATCH_SIZE = 25;
const PUBLICATION_BATCH_NODES = 6_250;
const PUBLICATION_BATCH_BYTES = 8 * 1024 * 1024;
// Share the wait limit across all route changes in a package.
const ROUTE_RELEASE_TIMEOUT_MS = 5_000;

type PendingPublication = {
	outcome: Exclude<PersistedWorkflowOutcome, { status: 'skipped' }>;
	webhookKeys: string[];
	activeKeys: string[];
};

export interface WorkflowPublishingResult {
	workflow: WorkflowEntity;
	publishing: WorkflowPublishingOutcome;
}

/** What the publish sweep decided for each workflow, keyed by source workflow id. */
export type PackagePublishingResults = ReadonlyMap<string, WorkflowPublishingResult>;

export interface PackagePublishingRequest {
	user: User;
	publicApi: PublicApiCaller;
	/** The caller's operation context. Audit events read the login of a service account from it. */
	ctx?: OperationContext;
	/** Every workflow the package wrote, across all of its projects. */
	persisted: PersistedWorkflowOutcome[];
	policy: WorkflowPublishingPolicy;
	/** Package-wide sub-workflow graph, used to publish dependencies first. */
	subWorkflowRequirements: PackageWorkflowRequirement[] | undefined;
}

/**
 * Owns the publish lifecycle of imported workflows: an upfront permission check for
 * {@link WorkflowPublishingPolicy.PublishAll}, and per-workflow publish/unpublish
 * for every policy once the workflow is persisted.
 */
@Service()
export class WorkflowPublisher {
	constructor(
		private readonly logger: Logger,
		private readonly projectRepository: ProjectRepository,
		private readonly projectService: ProjectService,
		private readonly workflowService: WorkflowService,
		private readonly webhookService: WebhookService,
		private readonly publicationStatus: WorkflowPublicationStatusService,
		private readonly workflowsConfig: WorkflowsConfig,
	) {}

	/**
	 * Publishes a whole package's freshly written workflows, sub-workflows first.
	 *
	 * Activation rejects a parent whose referenced sub-workflow is not itself published, so this
	 * order is load-bearing — and it can only be resolved once every workflow in the package
	 * exists, which is why publishing is a package-wide sweep rather than part of each write.
	 */
	async applyToPackage({
		user,
		publicApi,
		ctx,
		persisted,
		subWorkflowRequirements,
	}: PackagePublishingRequest): Promise<PackagePublishingResults> {
		const results = new Map<string, WorkflowPublishingResult>();
		const claimedPaths = new Set<string>();
		const releasing = new Map<string, { workflowId: string; versionId: string }>();
		let waitRemaining = ROUTE_RELEASE_TIMEOUT_MS;

		const ordered = orderBySubWorkflowDependencies(persisted, subWorkflowRequirements);
		const callers = new Set(subWorkflowRequirements?.flatMap(getWorkflowConsumerIds));
		const pending: PendingPublication[] = [];
		const paths = new Set<string>();
		let nodes = 0;
		let bytes = 0;
		const flush = async () => {
			let published: Map<string, ImportPublicationResult> | undefined;
			if (pending.length > 1) {
				try {
					published = await this.workflowService.republishFromImport(
						user,
						pending.map(({ outcome }) => outcome.workflow),
						pending[0].outcome.projectId,
						publicApi,
						ctx,
					);
				} catch (error) {
					const failure = ensureError(error);
					published = new Map(
						pending.map(({ outcome: { workflow } }) => [workflow.id, { workflow, error: failure }]),
					);
				}
			}
			for (const { outcome, webhookKeys, activeKeys } of pending) {
				const saved = published?.get(outcome.workflow.id);
				// An unpublish request names the version to remove in the outbox.
				const versionId =
					outcome.item.publishingAction === 'unpublish'
						? outcome.workflow.activeVersionId
						: outcome.workflow.versionId;
				let result: WorkflowPublishingResult;
				if (saved?.error) {
					result = this.failed(saved.workflow, 'publish', saved.error.message);
				} else if (saved) {
					result = { workflow: saved.workflow, publishing: { state: 'published' } };
				} else {
					result = await this.apply(
						user,
						outcome.item,
						outcome.workflow,
						outcome.blockedFromPublish,
						webhookKeys.some((key) => claimedPaths.has(key)),
						publicApi,
						ctx,
					);
				}
				if (
					versionId &&
					(result.publishing.state === 'published' || result.publishing.state === 'unpublished')
				) {
					for (const key of webhookKeys) claimedPaths.add(key);
					for (const key of activeKeys ?? []) {
						if (!claimedPaths.has(key)) {
							releasing.set(key, { workflowId: outcome.workflow.id, versionId });
						}
					}
				}
				// Publication can reload the workflow without its folder.
				result.workflow.parentFolder =
					result.workflow.parentFolder ??
					outcome.workflow.parentFolder ??
					(outcome.item.action === 'update' ? outcome.item.existing.parentFolder : null) ??
					null;
				results.set(outcome.sourceWorkflowId, result);
			}
			pending.length = 0;
			nodes = 0;
			bytes = 0;
			paths.clear();
		};

		const plans = ordered
			.filter((outcome) => outcome.status !== 'skipped')
			.map((outcome) => {
				let unresolved = false;
				const onUnresolved = () => {
					unresolved = true;
				};
				const webhookKeys = this.webhookKeysOnPublish(outcome, onUnresolved);
				const { workflow, item } = outcome;
				// Publish dependencies and contested routes in order. A caller must see its
				// sub-workflows live, and a failed publication leaves its paths available.
				const canReleaseRoutes =
					outcome.status === 'updated' &&
					workflow.activeVersionId &&
					(item.publishingAction === 'unpublish' ||
						(item.publishingAction === 'publish' && !outcome.blockedFromPublish));
				const activeKeys = canReleaseRoutes
					? this.activeWebhookKeys(workflow, onUnresolved)
					: undefined;
				const independent =
					item.publishingAction === 'publish' &&
					workflow.activeVersionId !== workflow.versionId &&
					!callers.has(outcome.sourceWorkflowId) &&
					!unresolved &&
					activeKeys !== undefined;
				return { outcome, webhookKeys, activeKeys, independent, canReleaseRoutes };
			});

		// After a failed publication, the live routes can still belong to an older version.
		const requested = new Set(plans.flatMap((plan) => plan.webhookKeys));
		const useOutbox = this.workflowsConfig.useWorkflowPublicationService;
		let registered: Map<string, string[]> | undefined;
		let lookupFailed = false;
		if (
			useOutbox &&
			requested.size &&
			plans.length > 1 &&
			plans.some((plan) => plan.canReleaseRoutes)
		) {
			try {
				registered = await this.webhookService.getRegisteredStaticWebhookKeys(requested);
			} catch (error) {
				lookupFailed = true;
				this.logger.warn(
					'Could not read the registered routes. Publishing workflows individually.',
					{
						error: ensureError(error).message,
					},
				);
			}
		}
		for (const { outcome, webhookKeys, activeKeys: previous, independent: canBatch } of plans) {
			const independent = canBatch && !lookupFailed;
			const { workflow, item } = outcome;
			const live = registered?.get(workflow.id);
			const activeKeys = live ? [...new Set([...(previous ?? []), ...live])] : (previous ?? []);
			const size = item.sourceBytes ?? 0;
			if (
				pending.length &&
				(!independent ||
					pending[0].outcome.projectId !== outcome.projectId ||
					pending.length === PUBLICATION_BATCH_SIZE ||
					nodes + workflow.nodes.length > PUBLICATION_BATCH_NODES ||
					bytes + size > PUBLICATION_BATCH_BYTES ||
					webhookKeys.some((key) => paths.has(key) || claimedPaths.has(key)))
			)
				await flush();
			for (const key of webhookKeys) {
				const prior = releasing.get(key);
				if (!useOutbox || !prior || waitRemaining <= 0) continue;
				// The prior commit queued the removal. The normal activation check still
				// decides if the route is free after the worker finishes or the wait expires.
				const start = Date.now();
				try {
					await this.publicationStatus.waitForPublication(
						prior.workflowId,
						prior.versionId,
						waitRemaining,
					);
				} catch (error) {
					this.logger.warn('Could not read the previous publication status.', {
						error: ensureError(error).message,
					});
				}
				waitRemaining -= Date.now() - start;
				releasing.delete(key);
			}
			pending.push({ outcome, webhookKeys, activeKeys });
			if (!independent || webhookKeys.some((key) => claimedPaths.has(key))) {
				await flush();
				continue;
			}
			for (const key of webhookKeys) paths.add(key);
			// A later draft may need a route that this workflow will release. Commit the
			// owner first. The next publication must still check that the worker removed it.
			for (const key of activeKeys) paths.add(key);
			nodes += workflow.nodes.length;
			bytes += size;
		}
		await flush();
		return results;
	}

	private activeWebhookKeys(workflow: WorkflowEntity, onUnresolved: () => void) {
		if (!workflow.activeVersion) return;
		try {
			return this.webhookService.getStaticWebhookKeys(workflow.activeVersion.nodes, onUnresolved);
		} catch {
			// The active version can use a node type that is no longer installed.
			return undefined;
		}
	}

	/**
	 * Webhooks the workflow would register, empty unless the policy will publish it. The sweep
	 * tracks these itself because activation checks `webhook_entity`, whose rows the publication
	 * service writes asynchronously: a workflow published moments earlier isn't there yet, so the
	 * check passes and the workflow is reported published while its registration fails after.
	 */
	private webhookKeysOnPublish(
		outcome: Extract<PersistedWorkflowOutcome, { status: 'created' | 'updated' }>,
		onUnresolved: () => void,
	): string[] {
		if (outcome.blockedFromPublish) return [];

		const action = outcome.item.publishingAction;
		if (action !== 'publish') return [];

		return this.webhookService.getStaticWebhookKeys(outcome.workflow.nodes, onUnresolved);
	}

	/**
	 * Fail the import before any writes when {@link WorkflowPublishingPolicy.PublishAll}
	 * is selected and the actor lacks `workflow:publish`. Other policies skip this check;
	 * publish permission is checked per workflow in workflowService
	 *
	 * `projectPendingCreation` lets this run before the target project exists: a project the
	 * user is importing as new will be created with them as admin, so they can always publish
	 * in it and there is nothing to look up yet.
	 */
	async assertCanPublish(
		user: User,
		projectId: string,
		policy: WorkflowPublishingPolicy,
		projectPendingCreation = false,
	): Promise<void> {
		if (policy !== WorkflowPublishingPolicy.PublishAll) {
			return;
		}

		if (projectPendingCreation) {
			return;
		}

		const project = await this.projectService.getProjectWithScope(user, projectId, [
			'workflow:publish',
		]);
		if (project) {
			return;
		}

		if (!(await this.projectRepository.existsBy({ id: projectId }))) {
			throw new NotFoundError(`Project not found: ${projectId}`);
		}
		throw new ForbiddenError('You do not have permission to publish workflows in this project.');
	}

	/**
	 * Brings a freshly persisted workflow to the publish state its policy requires.
	 * Returns the workflow as left by the publish action, or unchanged on `noop`.
	 */
	async apply(
		user: User,
		item: PersistedWorkflowPlanItem,
		workflow: WorkflowEntity,
		blockedReason?: WorkflowPublishingBlockedReason,
		webhookContested = false,
		publicApi: PublicApiCaller = false,
		ctx: OperationContext = {},
	): Promise<WorkflowPublishingResult> {
		const action = item.publishingAction;

		if (action === 'noop') {
			return { workflow, publishing: { state: 'unchanged' } };
		}

		if (action === 'publish' && blockedReason) {
			return {
				workflow,
				publishing: blockedPublishingOutcome(blockedReason, Boolean(workflow.activeVersionId)),
			};
		}

		if (action === 'publish' && webhookContested) {
			return this.failed(workflow, action, WEBHOOK_CONFLICT_MESSAGE);
		}

		try {
			if (action === 'publish') {
				return {
					workflow: await this.workflowService.activateWorkflow(
						user,
						workflow.id,
						{ versionId: workflow.versionId, source: 'import', publicApi },
						ctx,
					),
					publishing: { state: 'published' },
				};
			}

			return {
				workflow: await this.workflowService.deactivateWorkflow(
					user,
					workflow.id,
					{ source: 'import', publicApi },
					ctx,
				),
				publishing: { state: 'unpublished' },
			};
		} catch (error) {
			return this.failed(workflow, action, ensureError(error).message);
		}
	}

	/**
	 * Content import already succeeded; a publish/unpublish failure (e.g. a triggerless workflow
	 * under `publish-all`) must not fail the import. Keep the post-save state and surface the
	 * reason for diagnostics.
	 */
	private failed(
		workflow: WorkflowEntity,
		action: PublishingAction,
		error: string,
	): WorkflowPublishingResult {
		this.logger.warn('Failed to apply publishing policy to imported workflow', {
			workflowId: workflow.id,
			action,
			error,
		});
		return { workflow, publishing: { state: 'failed', error } };
	}
}
