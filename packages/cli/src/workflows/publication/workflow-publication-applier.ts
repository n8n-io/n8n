import { Logger } from '@n8n/backend-common';
import { isNodeIdTooLong } from '@n8n/constants';
import {
	SharedWorkflowRepository,
	TransactionRunner,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationReason,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
	type WorkflowPublicationTriggerKind,
	type WorkflowPublishedVersion,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { INode, WorkflowActivateMode } from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';

import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';
import { WorkflowScheduledJobOwner } from '@/scheduling/workflow-scheduled-job-owner';
import { OwnershipService } from '@/services/ownership.service';
import { Telemetry } from '@/telemetry';
import {
	formatFailedActivationError,
	formatNodeFailures,
} from '@/workflows/publication/format-node-failures';
import { healNodeIds } from '@/workflows/publication/heal-node-ids';
import { isPermanentFailure } from '@/workflows/publication/permanent-failure';
import type {
	PublicationResult,
	TriggerPublicationStatus,
} from '@/workflows/publication/publication-result';
import { computeTriggerDiff } from '@/workflows/publication/trigger-diff';
import { TriggerNodeIdTooLongError } from '@/workflows/publication/trigger-node-id-too-long.error';
import {
	isTriggerLikeNodeType,
	type WorkflowTriggerVersion,
} from '@/workflows/triggers/enabled-trigger-nodes';
import { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import { WorkflowService } from '@/workflows/workflow.service';
import {
	WorkflowTriggerActivator,
	type TriggerActivationFailure,
	type TriggerActivationOutcome,
	type TriggerOperationAbort,
	type TriggerTeardownFailure,
} from '@/workflows/triggers/workflow-trigger-activator';
import { WorkflowPublishedDataService } from '@n8n/backend-services';

/** A node whose type this instance cannot load, with the loader's error. */
type UnresolvableNode = { node: INode; error: Error };

/** A version split into the part a `Workflow` can be built from and the nodes it cannot include. */
type PartitionedVersion = { runnable: WorkflowTriggerVersion; unresolvable: UnresolvableNode[] };

/**
 * The activation mode reported to trigger nodes for each enqueue reason, so
 * e.g. the n8n Trigger's "Instance Started" event fires exactly for the
 * leader's startup pass. Records from before the `reason` column existed
 * default to `publish` at the DB level, i.e. today's `update` behavior.
 * A first publication overrides `publish` → `activate`; see
 * {@link WorkflowPublicationApplier.resolveActivationMode}.
 */
const ACTIVATION_MODE_BY_REASON: Record<WorkflowPublicationReason, WorkflowActivateMode> = {
	[WorkflowPublicationReason.Publish]: 'update',
	[WorkflowPublicationReason.Startup]: 'init',
	[WorkflowPublicationReason.LeadershipTakeover]: 'leadershipChange',
	[WorkflowPublicationReason.Reconcile]: 'update',
};

/** Whether a user asked for the publication; records from before the `reason` column count as `publish`. */
function isUserIntent(record: WorkflowPublicationOutbox): boolean {
	const reason = record.reason ?? WorkflowPublicationReason.Publish;
	return reason === WorkflowPublicationReason.Publish;
}

/** The owner row that equals the column, else the lowest owner project id. */
function appliedOwnerProjectId(
	ownerProjectIds: string[],
	publishedProjectId: string | null,
): string | null {
	return ownerProjectIds.find((id) => id === publishedProjectId) ?? ownerProjectIds[0] ?? null;
}

/** The project the old triggers were armed as: the column, or the owner if the column is empty. */
function removalProjectId(publishedProjectId: string | null, ownerProjectId: string): string {
	return publishedProjectId ?? ownerProjectId;
}

/**
 * The projects one record arms as and removes as. `ownerChanged`: a mapping exists and its
 * column equals no owner row, so every trigger must be removed and armed again.
 */
type RecordProjects = { owner: string; removal: string; ownerChanged: boolean };

/** Null if the workflow has no owner row. */
function recordProjects(
	mapping: WorkflowPublishedVersion | null,
	ownerProjectIds: string[],
): RecordProjects | null {
	const column = mapping?.publishedProjectId ?? null;
	const owner = appliedOwnerProjectId(ownerProjectIds, column);
	return owner === null
		? null
		: {
				owner,
				removal: removalProjectId(column, owner),
				ownerChanged: mapping !== null && !ownerProjectIds.some((id) => id === column),
			};
}

type FailedPublicationResult = Extract<PublicationResult, { type: 'failed' }>;

/**
 * Reconciles a workflow's triggers to a published version, one outbox record at
 * a time. This is the only class that knows the remove → advance published
 * version → add ordering invariant, and the only one that touches
 * `workflow_published_version`. It writes no outbox statuses; instead each
 * {@link WorkflowPublicationApplier.apply} call returns a
 * {@link PublicationResult} for {@link PublicationStatusReporter} to turn into
 * terminal state.
 */
@Service()
export class WorkflowPublicationApplier {
	constructor(
		private readonly logger: Logger,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly workflowPublishedVersionRepository: WorkflowPublishedVersionRepository,
		private readonly workflowTriggerActivator: WorkflowTriggerActivator,
		private readonly workflowPublishedDataService: WorkflowPublishedDataService,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowService: WorkflowService,
		private readonly telemetry: Telemetry,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly ownershipService: OwnershipService,
		private readonly workflowScheduledJobOwner: WorkflowScheduledJobOwner,
		private readonly durableJobProvisioner: DurableJobProvisioner,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly workflowPublisherService: WorkflowPublisherService,
		private readonly triggerStatusRepository: WorkflowPublicationTriggerStatusRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly retryStateRepository: WorkflowPublicationRetryStateRepository,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.logger = this.logger.scoped('workflow-publication');
	}

	/**
	 * Applies a single publication outbox record, dispatching to {@link publish}
	 * (reconcile triggers to the requested version) or {@link unpublish} (tear the
	 * published triggers down) based on the workflow's current state.
	 *
	 * The caller must uphold these invariants for `apply` to behave correctly:
	 *
	 * - **Serialized per workflow.** Two concurrent `apply` calls for the same
	 *   workflow would race on the published version and on trigger registration,
	 *   leaving the in-memory triggers inconsistent with `workflow_published_version`.
	 *   The outbox claim guarantees this: a workflow with an in-progress record is
	 *   never claimed again, and records are processed in FIFO (enqueue) order.
	 * - **Runs on the instance that owns trigger execution (the leader).**
	 *   (De)activation mutates in-memory webhook/poll registrations, so it must run
	 *   where those triggers actually fire. The consumer only polls on the leader.
	 * - **The currently registered triggers match the published version.** The diff
	 *   is computed against `oldVersion` (= the row in `workflow_published_version`)
	 *   and the remove step deregisters from it, so the triggers running in memory
	 *   must correspond to that version; otherwise the wrong triggers are
	 *   (de)registered.
	 */
	async apply(
		record: WorkflowPublicationOutbox,
		abort: TriggerOperationAbort,
	): Promise<PublicationResult> {
		// The report of the record before this one is committed, because a workflow with a record in progress is never claimed.
		if (record.reason === WorkflowPublicationReason.Publish) {
			await this.retryStateRepository.clearRetrySuppression(record.workflowId);
		}
		const ownerCacheFailure = await this.deleteOwnerCacheEntry(record.workflowId);
		const { workflow, oldVersion, newVersion, projects } = await this.resolveVersions(record);

		if (!workflow) return { type: 'skipped', reason: 'workflow-not-found' };
		if (!projects) throw new UnexpectedError('Workflow has no owner project');

		// `activeVersionId` is the source of truth for activity; `active` is deprecated.
		// A null `activeVersionId` means the workflow has been unpublished, so we
		// reconcile its triggers down to nothing rather than to a target version.
		if (workflow.activeVersionId === null) {
			return await this.unpublish(workflow, oldVersion, record, abort, projects, ownerCacheFailure);
		}

		// Before the owner-change removal, so the record of the healed version does the removal.
		let healSkip: PublicationResult | null = null;
		if (ownerCacheFailure === null && newVersion !== null) {
			healSkip = await this.healBrokenNodeIds(workflow, newVersion);
		}
		if (healSkip !== null) return healSkip;

		const activationMode = this.resolveActivationMode(record, oldVersion);

		if (projects.ownerChanged) {
			return await this.applyOwnerChange(
				workflow,
				oldVersion,
				newVersion,
				record,
				activationMode,
				abort,
				projects,
				ownerCacheFailure,
			);
		}

		if (ownerCacheFailure) return { type: 'failed', error: ownerCacheFailure };

		if (!newVersion) return { type: 'version-missing' };

		return await this.publish(
			workflow,
			oldVersion,
			newVersion,
			record,
			activationMode,
			abort,
			projects,
		);
	}

	/**
	 * Removes every old trigger as the project in the column and writes the owner to the column
	 * before each check that can fail for good, then publishes as a first publication.
	 */
	private async applyOwnerChange(
		workflow: WorkflowEntity,
		oldVersion: WorkflowHistory | null,
		newVersion: WorkflowHistory | null,
		record: WorkflowPublicationOutbox,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		projects: RecordProjects,
		ownerCacheFailure: Error | null,
	): Promise<PublicationResult> {
		const { old, oldTriggerCandidates } = this.resolveOldTriggerCandidates(oldVersion);
		const teardownFailures = await this.teardownOldVersionNodes(
			workflow,
			projects.removal,
			old,
			new Set(oldTriggerCandidates.map((node) => node.id)),
			abort,
		);
		await this.recordOwnerChange(workflow.id, projects.owner);

		let result: PublicationResult;
		if (ownerCacheFailure) {
			result = { type: 'failed', error: ownerCacheFailure };
		} else if (newVersion === null) {
			result = await this.failAfterRemoval(
				workflow.id,
				new UserError('Published version not found'),
			);
		} else {
			const published = await this.publish(
				workflow,
				null,
				newVersion,
				record,
				activationMode,
				abort,
				{
					owner: projects.owner,
					removal: projects.owner,
					ownerChanged: true,
				},
			).catch((error: unknown) => ensureError(error));
			// A throw from `publish` leaves no trigger armed.
			if (published instanceof Error) {
				result = await this.failAfterRemoval(workflow.id, published);
			} else {
				result = published;
			}
		}

		return this.withTeardownFailures(
			this.withOldTriggersFailed(
				result,
				oldVersion?.versionId ?? record.publishedVersionId,
				old?.runnable ?? null,
			),
			teardownFailures,
		);
	}

	/** One transaction, so the column never equals the owner while a retry note of the old owner stays. */
	private async recordOwnerChange(workflowId: string, ownerProjectId: string): Promise<void> {
		await this.transactionRunner.run({}, async (ctx) => {
			await this.workflowPublishedVersionRepository.setPublishedProject(
				workflowId,
				ownerProjectId,
				ctx,
			);
			await this.retryStateRepository.clearRetrySuppression(workflowId, ctx);
		});
	}

	/** After the removal of an owner change no trigger runs, so a permanent failure leaves no mapping. */
	private async removeAppliedStateIfPermanent(workflowId: string, error: Error): Promise<void> {
		if (isPermanentFailure(error)) await this.removeAppliedState(workflowId);
	}

	/** A failed removal of the applied state becomes the failed result, so the steps after the removal still run. */
	private async failAfterRemoval(
		workflowId: string,
		error: Error,
	): Promise<FailedPublicationResult> {
		const cleanupFailure = await this.removeAppliedStateIfPermanent(workflowId, error).then(
			() => null,
			(cleanupError: unknown) => ensureError(cleanupError),
		);
		return { type: 'failed', error: cleanupFailure ?? error };
	}

	/** Marks every trigger of the old version `failed` on a failed result that has no trigger state. */
	private withOldTriggersFailed(
		result: PublicationResult,
		oldVersionId: string,
		oldRunnable: WorkflowTriggerVersion | null,
	): PublicationResult {
		return result.type === 'failed' && result.triggerState === undefined
			? {
					...result,
					triggerState: this.failedTriggerState(oldVersionId, oldRunnable, result.error),
				}
			: result;
	}

	/** Returns the error of a failed delete, so the record fails after the steps that must still run. */
	private async deleteOwnerCacheEntry(workflowId: string): Promise<Error | null> {
		try {
			await this.ownershipService.invalidateWorkflowProjectCacheByIds([workflowId]);
			return null;
		} catch (error) {
			return new OperationalError('Failed to delete the owner cache entry of the workflow', {
				cause: ensureError(error),
			});
		}
	}

	/**
	 * Publishes `newVersion`: computes a trigger-level diff between the currently
	 * published version and the requested version, augments it with any desired
	 * non-webhook trigger that is missing locally, and applies only the necessary
	 * operations — removing deleted triggers, adding new ones, and re-applying
	 * modified ones (remove-then-add) while leaving unchanged triggers running. The
	 * published version is advanced between the remove and add steps.
	 */
	private async publish(
		workflow: WorkflowEntity,
		oldVersion: WorkflowHistory | null,
		newVersion: WorkflowHistory,
		record: WorkflowPublicationOutbox,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		projects: RecordProjects,
	): Promise<PublicationResult> {
		const oversized = this.rejectOversizedTriggerNodeIds(workflow, newVersion);
		if (oversized !== null) {
			return await this.settleRefusal(workflow, oldVersion, projects, oversized, abort);
		}

		const unrunnable = await this.handleUnrunnableVersion(
			workflow,
			oldVersion,
			newVersion,
			record,
			abort,
			projects,
		);
		if (unrunnable !== null) return unrunnable;

		const blocked = await this.enforcePublishPolicy(workflow, projects.owner, newVersion);
		if (blocked !== null) {
			return await this.settleRefusal(workflow, oldVersion, projects, blocked, abort);
		}

		const refused = await this.refuseUnusableTriggerCredentials(
			workflow,
			newVersion,
			projects.owner,
		);
		if (refused !== null) {
			return await this.settleRefusal(workflow, oldVersion, projects, refused, abort);
		}

		const { old, oldTriggerCandidates } = this.resolveOldTriggerCandidates(oldVersion);
		const desiredTriggerNodes = this.workflowTriggerActivator.getEnabledTriggerNodes(newVersion);
		const triggerKinds = this.workflowTriggerActivator.getTriggerKinds(desiredTriggerNodes);

		const versionChanged = oldVersion !== null && oldVersion.versionId !== newVersion.versionId;
		const { toAdd, toRemove } = computeTriggerDiff(oldTriggerCandidates, desiredTriggerNodes, {
			versionChanged,
		});

		this.logger.debug(
			`Calculated trigger diff for workflow publication: ${toAdd.size} to add, ${toRemove.size} to remove`,
			{
				workflowId: record.workflowId,
				publishedVersionId: record.publishedVersionId,
				toAdd: Array.from(toAdd),
				toRemove: Array.from(toRemove),
			},
		);

		// We also register triggers that are in our desired state that aren't
		// present locally, even if they aren't in this version diff. This is
		// necessary for startup/retry/crash recovery.
		this.workflowTriggerActivator
			.getUnregisteredNonWebhookTriggerNodeIds(record.workflowId, desiredTriggerNodes)
			.forEach((nodeId) => toAdd.add(nodeId));

		// Webhook triggers live in the `webhook_entity` table, so reconcile them
		// against that stored state the same way: re-add any desired webhook node
		// whose webhooks aren't all registered locally.
		const nodesWithUnregisteredWebhooks =
			await this.workflowTriggerActivator.getNodesWithUnregisteredWebhooks(
				workflow,
				projects.owner,
				newVersion,
			);
		nodesWithUnregisteredWebhooks.forEach((nodeId) => toAdd.add(nodeId));
		const asyncTriggersToRegister =
			await this.workflowTriggerActivator.getAsyncTriggerNodeIdsToRegister(
				workflow.id,
				newVersion,
				abort,
			);
		asyncTriggersToRegister.forEach((nodeId) => toAdd.add(nodeId));

		// No trigger changed: advance the published version and finish. Unchanged
		// triggers keep running and re-read the new version on their next fire.
		if (toAdd.size === 0 && toRemove.size === 0) {
			await this.advancePublishedVersion(record, projects.owner);
			return {
				type: 'completed',
				triggerStatuses: this.buildTriggerStatuses(desiredTriggerNodes, triggerKinds, {
					activated: [],
					failures: [],
				}),
			};
		}

		// Abort only before the trigger (de)activation phases — those run node
		// code and can be slow; every state they leave behind on a mid-apply stop
		// is one a crashed leader could also leave, which retries already handle.
		abort.signal.throwIfAborted();

		// Must happen BEFORE advancing the version, using the currently published
		// version so the right webhooks are deregistered. Teardown is best-effort
		// for external webhook state (local routing stops first inside
		// `deactivate`): abandoned external deregistrations ride along on the
		// result rather than blocking the new version behind a third party. Only
		// a failure that leaves local trigger state possibly live (a non-webhook
		// close failure, or an abort) bubbles up so the version is not advanced.
		const teardownFailures = await this.teardownOldVersionNodes(
			workflow,
			projects.removal,
			old,
			toRemove,
			abort,
		);
		// Whatever the activation outcome, the remove phase already ran (and the
		// version advances below), so its abandoned external deregistrations must
		// ride along for the reporter to surface.
		const withTeardownFailures = (result: PublicationResult): PublicationResult =>
			this.withTeardownFailures(result, teardownFailures);

		// Inside the try: once teardown has run, any failure — advancing the
		// version included — must return a `failed` result (not throw) so the
		// teardown failures collected above still reach the reporter.
		try {
			await this.advancePublishedVersion(record, projects.owner);

			abort.signal.throwIfAborted();
			if (toAdd.size > 0) {
				// A user publication keeps the full attempt budget even when a retry note exists.
				let retriedNodeIds = new Set<INode['id']>();
				if (!isUserIntent(record)) {
					retriedNodeIds = await this.triggerStatusRepository.findRetriedTriggerNodeIds(
						record.workflowId,
						newVersion.versionId,
					);
				}
				const outcome = await this.workflowTriggerActivator.activate(
					workflow,
					projects.owner,
					newVersion,
					toAdd,
					activationMode,
					abort,
					retriedNodeIds,
				);
				return withTeardownFailures(
					this.classifyActivationOutcome(
						outcome,
						desiredTriggerNodes,
						triggerKinds,
						newVersion.versionId,
					),
				);
			}

			if (toRemove.size > 0) {
				await this.workflowTriggerActivator.updateTriggerCount(
					workflow,
					projects.owner,
					newVersion,
				);
			}
		} catch (e) {
			return withTeardownFailures({ type: 'failed', error: ensureError(e) });
		}

		return withTeardownFailures({
			type: 'completed',
			triggerStatuses: this.buildTriggerStatuses(desiredTriggerNodes, triggerKinds, {
				activated: [],
				failures: [],
			}),
		});
	}

	/**
	 * Splits a version's nodes by whether this instance can load their type.
	 * Disabled nodes count too: execution resolves every node when it constructs
	 * the workflow, so one unknown type anywhere makes the version unrunnable here.
	 * `runnable` is the version without those nodes, so the activator can still
	 * build a `Workflow` from it.
	 */
	private partitionByResolvability(version: WorkflowTriggerVersion): PartitionedVersion {
		const unresolvable: UnresolvableNode[] = [];
		const resolvable: INode[] = [];
		for (const node of version.nodes) {
			try {
				this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
				resolvable.push(node);
			} catch (e) {
				unresolvable.push({ node, error: ensureError(e) });
			}
		}
		// The version itself when everything resolves, so callers see the same object.
		const runnable =
			unresolvable.length === 0 ? version : { nodes: resolvable, connections: version.connections };
		return { runnable, unresolvable };
	}

	/**
	 * Lists the previously published version's enabled trigger nodes and every
	 * unresolvable node as conservative trigger candidates. The applier cannot
	 * inspect an unknown type to determine whether it owns trigger state, so the
	 * remove phase tries type-agnostic cleanup by node ID and name. It is a no-op
	 * for an unresolvable node that never owned trigger state.
	 */
	private resolveOldTriggerCandidates(oldVersion: WorkflowHistory | null): {
		old: PartitionedVersion | null;
		oldTriggerCandidates: INode[];
	} {
		const old = oldVersion === null ? null : this.partitionByResolvability(oldVersion);
		const oldTriggerCandidates = [
			...this.workflowTriggerActivator.getEnabledTriggerNodes(old?.runnable ?? null),
			...(old?.unresolvable ?? []).map(({ node }) => node),
		];
		return { old, oldTriggerCandidates };
	}

	/**
	 * Handles a version that holds node types this instance cannot load, or
	 * returns `null` when every node resolves and the normal publication applies.
	 *
	 * This can happen when a node type lands in `NODES_EXCLUDE` or is uninstalled
	 * after publication: on the next start, reconciliation re-publishes the
	 * active triggers through the outbox. Every path into publication refuses a
	 * version with unresolvable nodes, so this never arises in normal operation.
	 *
	 * The version is published as a failed activation of every trigger: the
	 * published triggers come down, the version advances, nothing is activated.
	 * Refusing the version instead would not help, since on a restart the
	 * previous version is this same version. The `failed` rows are what stops
	 * reconciliation from re-enqueueing the workflow; the unresolvable nodes get
	 * rows too, so a workflow whose only trigger is unknown is not left row-less.
	 */
	private async handleUnrunnableVersion(
		workflow: WorkflowEntity,
		oldVersion: WorkflowHistory | null,
		newVersion: WorkflowHistory,
		record: WorkflowPublicationOutbox,
		abort: TriggerOperationAbort,
		projects: RecordProjects,
	): Promise<PublicationResult | null> {
		const { runnable, unresolvable } = this.partitionByResolvability(newVersion);
		if (unresolvable.length === 0) return null;

		this.logger.warn('Published version holds node types this instance cannot load', {
			workflowId: workflow.id,
			versionId: record.publishedVersionId,
			nodeTypes: [...new Set(unresolvable.map(({ node }) => node.type))],
		});

		// The old version may hold the unknown node too; tear down what can be built.
		const { old, oldTriggerCandidates } = this.resolveOldTriggerCandidates(oldVersion);
		const toRemove = new Set(oldTriggerCandidates.map((node) => node.id));

		abort.signal.throwIfAborted();
		const teardownFailures = await this.teardownOldVersionNodes(
			workflow,
			projects.removal,
			old,
			toRemove,
			abort,
		);

		try {
			await this.advancePublishedVersion(record, projects.owner);
			// The count describes the published version, not what runs; keep it on
			// the version's known triggers, as a failed activation would.
			await this.workflowTriggerActivator.updateTriggerCount(workflow, projects.owner, runnable);
		} catch (e) {
			return this.withTeardownFailures({ type: 'failed', error: ensureError(e) }, teardownFailures);
		}

		const error = new UserError(
			`Workflow cannot run on this instance: ${formatNodeFailures(
				unresolvable.map(({ node, error }) => ({ nodeName: node.name, message: error.message })),
			)}`,
		);
		const desiredTriggerNodes = this.workflowTriggerActivator.getEnabledTriggerNodes(runnable);
		const triggerKinds = this.workflowTriggerActivator.getTriggerKinds(desiredTriggerNodes);
		const triggerStatuses: TriggerPublicationStatus[] = [
			...this.buildTriggerStatuses(desiredTriggerNodes, triggerKinds, {
				activated: [],
				failures: desiredTriggerNodes.map((node) => ({
					nodeId: node.id,
					nodeName: node.name,
					error,
				})),
			}),
			...unresolvable.map(
				({ node, error }): TriggerPublicationStatus => ({
					nodeId: node.id,
					nodeName: node.name,
					status: 'failed',
					triggerKind: 'persisted',
					errorMessage: error.message,
				}),
			),
		];

		return this.withTeardownFailures(
			{
				type: 'failed',
				error,
				nodeId: triggerStatuses.length === 1 ? triggerStatuses[0].nodeId : undefined,
				triggerState: { versionId: newVersion.versionId, triggerStatuses },
			},
			teardownFailures,
		);
	}

	/**
	 * Tears down the requested node IDs from the previously published version and
	 * returns the abandoned external deregistrations. Nodes whose type this
	 * instance cannot load are not in the version the activator can build, so
	 * their local state (keyed by ID and name, not type) comes down separately.
	 */
	private async teardownOldVersionNodes(
		workflow: WorkflowEntity,
		projectId: string,
		old: PartitionedVersion | null,
		nodeIds: Set<INode['id']>,
		abort: TriggerOperationAbort,
	): Promise<TriggerTeardownFailure[]> {
		if (!old || nodeIds.size === 0) return [];

		abort.signal.throwIfAborted();

		const unresolvableIds = new Set(old.unresolvable.map(({ node }) => node.id));
		const resolvable = new Set([...nodeIds].filter((id) => !unresolvableIds.has(id)));

		let teardownFailures: TriggerTeardownFailure[] = [];
		if (resolvable.size > 0) {
			({ externalTeardownFailures: teardownFailures } =
				await this.workflowTriggerActivator.deactivate(
					workflow,
					projectId,
					old.runnable,
					resolvable,
					abort,
				));
		}
		await this.workflowTriggerActivator.deregisterUnresolvableNodes(
			workflow.id,
			old.unresolvable.map(({ node }) => node).filter((node) => nodeIds.has(node.id)),
			abort,
		);
		return teardownFailures;
	}

	/**
	 * Attaches abandoned external deregistrations from the remove phase to a
	 * result that follows a teardown, so the reporter can surface them.
	 */
	private withTeardownFailures(
		result: PublicationResult,
		teardownFailures: TriggerTeardownFailure[],
	): PublicationResult {
		return (result.type === 'completed' || result.type === 'partial' || result.type === 'failed') &&
			teardownFailures.length > 0
			? { ...result, teardownFailures }
			: result;
	}

	/** After the removal of an owner change a refusal also removes the applied state; otherwise the old triggers keep running. */
	private async settleRefusal(
		workflow: WorkflowEntity,
		oldVersion: WorkflowHistory | null,
		projects: RecordProjects,
		refusal: FailedPublicationResult,
		abort: TriggerOperationAbort,
	): Promise<PublicationResult> {
		let settled: PublicationResult = refusal;
		if (projects.ownerChanged) {
			await this.removeAppliedStateIfPermanent(workflow.id, refusal.error);
		} else {
			settled = await this.preserveRunningTriggerStatuses(
				workflow,
				projects.owner,
				oldVersion,
				refusal,
				abort,
			);
		}
		return settled;
	}

	/**
	 * Blocks a version that policy objects to, or `null` to carry on.
	 *
	 * Runs before the trigger diff: the no-change branch still advances the
	 * published version, which running triggers re-read on their next fire.
	 */
	private async enforcePublishPolicy(
		workflow: WorkflowEntity,
		projectId: string,
		newVersion: WorkflowHistory,
	): Promise<FailedPublicationResult | null> {
		try {
			if (this.policyEnforcementService.hasChecksFor('workflowPublish')) {
				await this.policyEnforcementService.enforceWorkflowPublish(
					{
						workflow: { id: workflow.id, name: workflow.name, nodes: newVersion.nodes },
						projectId,
					},
					{ kind: 'system', reason: 'publication' },
				);
			}

			return null;
		} catch (e) {
			// `instanceof`, not `isPolicyRefusal`: the violations and the `Error` shape
			// below both need the typed instance.
			if (!(e instanceof PolicyViolationError)) throw e;

			this.logger.warn('Workflow publication blocked by policy', {
				workflowId: workflow.id,
				versionId: newVersion.versionId,
				violations: e.violations.map((violation) => violation.kind),
			});

			return this.failAllTriggers(newVersion, e);
		}
	}

	/**
	 * Blocks a version that uses a credential that its runs cannot use.
	 * Registration uses the node's credentials before any run starts, so it must
	 * pass the same check, as the same user: the publisher of this version.
	 * It checks every node, not only triggers: a trigger can load its sub-nodes,
	 * with their credentials, while it answers a webhook and before a run starts.
	 */
	private async refuseUnusableTriggerCredentials(
		workflow: WorkflowEntity,
		newVersion: WorkflowHistory,
		ownerProjectId: string,
	): Promise<FailedPublicationResult | null> {
		// A failed lookup throws, so the record is retried rather than refused.
		const publisherUserId = await this.workflowPublisherService.findPublisherUserIdForAccessCheck(
			workflow.id,
			newVersion.versionId,
		);

		try {
			await this.credentialsPermissionChecker.check(
				workflow.id,
				newVersion.nodes,
				publisherUserId,
				ownerProjectId,
			);

			return null;
		} catch (e) {
			// Any other error is transient, so the record is retried.
			if (!(e instanceof UserError)) throw e;

			this.logger.warn('Workflow publication blocked by credential access', {
				workflowId: workflow.id,
				versionId: newVersion.versionId,
				error: e.message,
			});

			return this.failAllTriggers(newVersion, e);
		}
	}

	/** Keep live trigger state separate from a request refused before trigger changes. */
	private async preserveRunningTriggerStatuses(
		workflow: WorkflowEntity,
		projectId: string,
		oldVersion: WorkflowHistory | null,
		result: PublicationResult,
		abort: TriggerOperationAbort,
	): Promise<PublicationResult> {
		if (result.type !== 'failed' || oldVersion === null || oldVersion.nodes.length === 0) {
			return result;
		}

		const { runnable } = this.partitionByResolvability(oldVersion);
		const triggers = this.workflowTriggerActivator.getEnabledTriggerNodes(runnable);
		const missingTriggers = await this.findUnregisteredTriggers(
			workflow,
			projectId,
			runnable,
			triggers,
			abort,
		);
		if (missingTriggers === undefined) {
			// The refusal did not change registrations. Keep the stored state if its check fails.
			return { ...result, triggerState: undefined };
		}
		if (missingTriggers.length === triggers.length) return result;

		// The refusal did not stop these triggers, so do not report it as their cause.
		const notRegistered = new Error('Trigger is not registered');
		return {
			...result,
			triggerState: {
				versionId: oldVersion.versionId,
				triggerStatuses: this.buildTriggerStatuses(
					triggers,
					this.workflowTriggerActivator.getTriggerKinds(triggers),
					{
						activated: [],
						failures: missingTriggers.map((node) => ({
							nodeId: node.id,
							nodeName: node.name,
							error: notRegistered,
						})),
					},
				),
			},
		};
	}

	private async findUnregisteredTriggers(
		workflow: WorkflowEntity,
		projectId: string,
		runnable: WorkflowTriggerVersion,
		triggers: INode[],
		abort: TriggerOperationAbort,
	): Promise<INode[] | undefined> {
		try {
			const missingNonWebhooks =
				this.workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds(
					workflow.id,
					triggers,
				);
			const missingWebhooks = await this.workflowTriggerActivator.getNodesWithUnregisteredWebhooks(
				workflow,
				projectId,
				runnable,
			);
			const missingAsyncTriggers =
				await this.workflowTriggerActivator.getUnregisteredAsyncTriggerNodeIds(
					workflow.id,
					runnable,
					abort,
				);
			// Stored activation rows alone do not prove that triggers survived a restart.
			return triggers.filter(
				(node) =>
					missingNonWebhooks.has(node.id) ||
					missingWebhooks.has(node.id) ||
					missingAsyncTriggers.has(node.id),
			);
		} catch (error) {
			this.logger.warn('Could not check the triggers of the previous version after a refusal', {
				workflowId: workflow.id,
				error: ensureError(error).message,
			});
			return undefined;
		}
	}

	/**
	 * Report the refused request's trigger failures. Retry suppression prevents
	 * reconciliation from retrying it when the previous version stays live.
	 */
	private failAllTriggers(newVersion: WorkflowHistory, error: Error): FailedPublicationResult {
		return {
			type: 'failed',
			error,
			triggerState: this.failedTriggerState(newVersion.versionId, newVersion, error),
		};
	}

	/** The trigger state of `version` with every enabled trigger `failed` on `error`. */
	private failedTriggerState(
		versionId: string,
		version: WorkflowTriggerVersion | null,
		error: Error,
	): { versionId: string; triggerStatuses: TriggerPublicationStatus[] } {
		const triggerNodes = this.workflowTriggerActivator.getEnabledTriggerNodes(version);
		const triggerKinds = this.workflowTriggerActivator.getTriggerKinds(triggerNodes);

		return {
			versionId,
			triggerStatuses: this.buildTriggerStatuses(triggerNodes, triggerKinds, {
				activated: [],
				failures: triggerNodes.map((node) => ({ nodeId: node.id, nodeName: node.name, error })),
			}),
		};
	}

	/**
	 * A first publication (no old version) reports `activate`, so the n8n Trigger's
	 * "Workflow Published" event fires; otherwise the mode follows the record's reason.
	 */
	private resolveActivationMode(
		record: WorkflowPublicationOutbox,
		oldVersion: WorkflowHistory | null,
	): WorkflowActivateMode {
		if (isUserIntent(record) && oldVersion === null) return 'activate';
		return ACTIVATION_MODE_BY_REASON[record.reason ?? WorkflowPublicationReason.Publish];
	}

	/**
	 * Unpublishes a workflow by tearing down the triggers of its currently
	 * published version and removing the `workflow_published_version` mapping. The
	 * version to deactivate comes from the mapping (`oldVersion`), since the
	 * workflow's `activeVersionId` has already been cleared by the service that
	 * enqueued this record.
	 *
	 * A missing mapping means nothing was published on this leader, so there is
	 * nothing to tear down. In that case the record still completes as a
	 * successful `unpublished` to support idempotent retries — the reporter then
	 * clears any trigger-status rows left behind by an interrupted unpublish.
	 *
	 * Only a teardown failure that leaves local trigger state possibly live (a
	 * non-webhook close failure, or an abort) bubbles up — the consumer turns it
	 * into a `failed` result and the mapping stays for the retry. A webhook's
	 * external deregistration failure does not: local routing already stopped
	 * inside `deactivate` (rows deleted before any external call), so the
	 * unpublish completes with the abandoned nodes in `teardownFailures`.
	 * Keeping the mapping for external garbage would make the reconciler
	 * re-enqueue this unpublish forever and block deleting the workflow.
	 */
	private async unpublish(
		workflow: WorkflowEntity,
		oldVersion: WorkflowHistory | null,
		record: WorkflowPublicationOutbox,
		abort: TriggerOperationAbort,
		projects: RecordProjects,
		ownerCacheFailure: Error | null,
	): Promise<PublicationResult> {
		// If there is no oldVersion we may be retrying an unpublish that was
		// interrupted after removing the mapping: nothing to tear down, but we
		// still complete as `unpublished`.
		const { old, oldTriggerCandidates } = this.resolveOldTriggerCandidates(oldVersion);
		const toRemove = new Set(oldTriggerCandidates.map((node) => node.id));

		const teardownFailures = await this.teardownOldVersionNodes(
			workflow,
			projects.removal,
			old,
			toRemove,
			abort,
		);

		if (ownerCacheFailure) {
			return this.withTeardownFailures(
				{ type: 'failed', error: ownerCacheFailure },
				teardownFailures,
			);
		}

		await this.removeAppliedState(record.workflowId);

		return teardownFailures.length > 0
			? { type: 'unpublished', teardownFailures }
			: { type: 'unpublished' };
	}

	/** Removes the published-data cache entry, the scheduled jobs, and the mapping of a workflow whose triggers are down. */
	private async removeAppliedState(workflowId: string): Promise<void> {
		// Invalidate before the mapping is removed, so reads fall through to the
		// database instead of the cache ever serving a version for an unpublished
		// workflow. No repopulation follows: the end state has no published version.
		await this.workflowPublishedDataService.invalidateCache(workflowId);

		// Before the mapping goes, not after. The mapping is what makes the workflow an
		// owner of scheduled jobs, so removing it first would turn any job this misses
		// into an orphan only the reconciliation sweep could find. The two are not one
		// transaction: a crash between them, or a failing mapping removal, leaves no
		// jobs and an intact mapping. The reconciler re-enqueues that unpublish, and
		// the retry deprovisions nothing before it removes the mapping.
		//
		// Keyed by the workflow alone, not by the nodes deactivated above, so a job
		// whose node is gone from the version goes too.
		await this.durableJobProvisioner.deprovisionOwner(
			this.workflowScheduledJobOwner.ref(workflowId),
		);

		await this.workflowPublishedVersionRepository.removePublishedVersion(workflowId);
	}

	/**
	 * Maps per-node activation outcomes to a combined publication result, attaching
	 * the full desired trigger set's statuses to every version-advancing result.
	 */
	private classifyActivationOutcome(
		outcome: TriggerActivationOutcome,
		desiredTriggerNodes: INode[],
		triggerKinds: Map<INode['id'], WorkflowPublicationTriggerKind>,
		versionId: string,
	): PublicationResult {
		const triggerStatuses = this.buildTriggerStatuses(desiredTriggerNodes, triggerKinds, outcome);
		if (outcome.failures.length === 0) return { type: 'completed', triggerStatuses };

		// Check whether this is a partial or full failure: If at least one trigger
		// has been activated successfully, it's partial.
		const hasRunningTrigger = triggerStatuses.some((s) => s.status === 'activated');
		if (!hasRunningTrigger) {
			return {
				type: 'failed',
				error: this.toActivationError(outcome.failures),
				nodeId: outcome.failures.length === 1 ? outcome.failures[0].nodeId : undefined,
				triggerState: { versionId, triggerStatuses },
			};
		}

		return {
			type: 'partial',
			triggerStatuses,
			error: this.toActivationError(outcome.failures),
		};
	}

	/**
	 * Builds per-trigger statuses for the full set of desired trigger nodes.
	 * Nodes in `outcome.failures` are marked `failed`; all others are `activated`,
	 * including unchanged-but-still-running triggers that were not in `toAdd`.
	 */
	private buildTriggerStatuses(
		desiredTriggerNodes: INode[],
		triggerKinds: Map<INode['id'], WorkflowPublicationTriggerKind>,
		outcome: TriggerActivationOutcome,
	): TriggerPublicationStatus[] {
		const failureByNodeId = new Map(outcome.failures.map((f) => [f.nodeId, f]));
		return desiredTriggerNodes.map((node): TriggerPublicationStatus => {
			// Every desired node is classified by `getTriggerKinds`; the fallback only
			// guards an unexpected miss, and 'persisted' is the safe one (the reconciler
			// ignores it) since a stray in-memory guess would re-enqueue forever.
			const triggerKind = triggerKinds.get(node.id) ?? 'persisted';
			const failure = failureByNodeId.get(node.id);
			return failure
				? {
						nodeId: node.id,
						nodeName: node.name,
						status: 'failed',
						triggerKind,
						errorMessage: failure.error.message,
					}
				: { nodeId: node.id, nodeName: node.name, status: 'activated', triggerKind };
		});
	}

	/**
	 * Combines multiple per trigger failures into a single error.
	 */
	private toActivationError(failures: TriggerActivationFailure[]): Error {
		// The lone error keeps its class: the reporter checks it for a policy refusal.
		if (failures.length === 1) return failures[0].error;

		return new AggregateError(
			failures.map(({ error }) => error),
			formatFailedActivationError(
				failures.map(({ nodeName, error }) => ({ nodeName, message: error.message })),
			),
		);
	}

	/**
	 * Loads the workflow and the two versions whose triggers are diffed: the
	 * version being published (`newVersion`, null if its history row no longer
	 * exists) and the currently published version (`oldVersion`, null on a first
	 * publication). The workflow is loaded independently of the published-version
	 * mapping so a first publication (no mapping row yet) still resolves it.
	 */
	private async resolveVersions(record: WorkflowPublicationOutbox): Promise<{
		workflow: WorkflowEntity | null;
		oldVersion: WorkflowHistory | null;
		newVersion: WorkflowHistory | null;
		projects: RecordProjects | null;
	}> {
		const [workflow, currentlyPublishedVersion, newVersion, ownerProjectIds] = await Promise.all([
			this.workflowRepository.findOneBy({ id: record.workflowId }),
			this.workflowPublishedVersionRepository.findOne({
				where: { workflowId: record.workflowId },
				relations: { publishedVersion: true },
				loadEagerRelations: false,
			}),
			this.workflowHistoryRepository.findOneBy({ versionId: record.publishedVersionId }),
			this.sharedWorkflowRepository.findOwnerProjectIds(record.workflowId),
		]);

		const oldVersion = currentlyPublishedVersion?.publishedVersion ?? null;
		const projects = recordProjects(currentlyPublishedVersion, ownerProjectIds);

		return { workflow, oldVersion, newVersion, projects };
	}

	/**
	 * Guards activation against a version whose nodes carry duplicate or missing
	 * ids — wild data predating id enforcement, or reimported around it. Applying
	 * such a version breaks everything keyed on `(workflowId, nodeId)`: its
	 * trigger-status rows collide on their primary key and durable poll cursors
	 * are shared between nodes. Instead, a corrected copy is published as a new
	 * system-authored version and this record is skipped; the publish enqueued
	 * the record that applies the healed version. Healing a healed version is a
	 * no-op, so this converges instead of publishing forever. A lost publish
	 * race (concurrent user publish, unpublish, or deletion) means something
	 * newer superseded this version, and its own record does the work.
	 */
	private async healBrokenNodeIds(
		workflow: WorkflowEntity,
		newVersion: WorkflowHistory,
	): Promise<PublicationResult | null> {
		const healed = healNodeIds(newVersion.nodes, {
			isTriggerLike: (node) => this.isTriggerLikeNode(node),
		});
		if (!healed.changed) return null;

		this.logger.warn(
			'Published version carries duplicate or missing node ids, publishing a healed version',
			{
				workflowId: workflow.id,
				versionId: newVersion.versionId,
				filled: healed.report.filled.length,
				reassigned: healed.report.reassigned.length,
				dropped: healed.report.dropped.length,
			},
		);

		// Baseline on the version the healed copy was derived from: if anything
		// newer was published while this record was in flight, the heal must lose.
		const published = await this.workflowService.publishAsSystem(
			workflow.id,
			{
				nodes: healed.nodes,
				connections: newVersion.connections,
				nodeGroups: newVersion.nodeGroups,
				settings: newVersion.settings,
			},
			newVersion.versionId,
		);

		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW.NODE_IDS_HEALED, {
			workflow_id: workflow.id,
			filled_count: healed.report.filled.length,
			reassigned_count: healed.report.reassigned.length,
			dropped_count: healed.report.dropped.length,
			superseded: !published.published,
		});

		return { type: 'skipped', reason: published.published ? 'node-ids-healed' : 'superseded' };
	}

	/**
	 * Fails a version whose trigger node ids cannot be stored in status rows. This
	 * runs before trigger changes, so the old version keeps running.
	 */
	private rejectOversizedTriggerNodeIds(
		workflow: WorkflowEntity,
		newVersion: WorkflowHistory,
	): FailedPublicationResult | null {
		const { runnable, unresolvable } = this.partitionByResolvability(newVersion);
		const enabledTriggerNodes = this.workflowTriggerActivator.getEnabledTriggerNodes(runnable);
		const oversized = [...enabledTriggerNodes, ...unresolvable.map(({ node }) => node)].filter(
			(node) => isNodeIdTooLong(node.id),
		);
		if (oversized.length === 0) return null;

		this.logger.warn('Published version carries trigger node ids that are too long', {
			workflowId: workflow.id,
			versionId: newVersion.versionId,
			nodeNames: oversized.map((node) => node.name),
		});

		const error = new TriggerNodeIdTooLongError(oversized);
		const storable = enabledTriggerNodes.filter((node) => !isNodeIdTooLong(node.id));
		return {
			type: 'failed',
			error,
			nodeId: oversized.length === 1 ? oversized[0].id : undefined,
			triggerState: {
				versionId: newVersion.versionId,
				triggerStatuses: this.buildTriggerStatuses(
					storable,
					this.workflowTriggerActivator.getTriggerKinds(storable),
					{
						activated: [],
						failures: storable.map((node) => ({ nodeId: node.id, nodeName: node.name, error })),
					},
				),
			},
		};
	}

	private isTriggerLikeNode(node: INode): boolean {
		try {
			return isTriggerLikeNodeType(this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion));
		} catch {
			// An unresolvable node type (e.g. an uninstalled community node) must not
			// block healing; the keeper preference falls back to the first sharer.
			return false;
		}
	}

	/**
	 * Advances the canonical version read by triggers. Runs before registering
	 * the new triggers so they execute the newly published version rather than
	 * the previous one.
	 */
	private async advancePublishedVersion(
		record: WorkflowPublicationOutbox,
		publishedProjectId: string,
	): Promise<void> {
		// Invalidate → write → refresh: with the cache empty across the write, reads
		// fall through to the database (the source of truth) rather than ever serving
		// a stale version, before the new version is cached again.
		await this.workflowPublishedDataService.invalidateCache(record.workflowId);
		await this.workflowPublishedVersionRepository.setPublishedVersion(
			record.workflowId,
			record.publishedVersionId,
			publishedProjectId,
		);
		await this.workflowPublishedDataService.refreshCache(record.workflowId);
	}
}
