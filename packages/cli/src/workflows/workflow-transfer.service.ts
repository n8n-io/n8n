import type { WorkflowTransferResult } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	EventService,
	WorkflowMutationHooksProxy,
	WorkflowPublishGuardProxy,
} from '@n8n/backend-services';
import type { OperationContext, Project, User, WorkflowEntity, WorkflowHistory } from '@n8n/db';
import {
	SharedWorkflowRepository,
	TransactionRunner,
	WorkflowPublicationOutboxRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { TriggerCredentialAccessError } from '@/errors/trigger-credential-access.error';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { findPolicyViolations } from '@/policy/policy-violation.error';
import { OwnershipService } from '@/services/ownership.service';

import { WorkflowPublicationNotifier } from './publication/workflow-publication-notifier';
import { WorkflowService } from './workflow.service';

type PublishedWorkflow = WorkflowEntity & { activeVersion: WorkflowHistory };

type PublishRefusal = {
	workflow: PublishedWorkflow;
	result: WorkflowTransferResult;
	reviewRequired: boolean;
};

type TransferCaller = Pick<
	RelayEventMap['workflow-deactivated'],
	'publicApi' | 'source' | 'loginId' | 'loginSourceId'
>;

function toTransferResult(error: Error): WorkflowTransferResult {
	const unpublishReasons = findPolicyViolations(error);
	const { name, message } = error;
	return unpublishReasons ? { unpublishReasons } : { error: { name, message } };
}

@Service()
export class WorkflowTransferService {
	constructor(
		private readonly logger: Logger,
		private readonly transactionRunner: TransactionRunner,
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly ownershipService: OwnershipService,
		private readonly workflowMutationHooks: WorkflowMutationHooksProxy,
		private readonly activeWorkflowManager: ActiveWorkflowManager,
		private readonly workflowService: WorkflowService,
		private readonly eventService: EventService,
		private readonly workflowPublicationNotifier: WorkflowPublicationNotifier,
		private readonly workflowPublishGuard: WorkflowPublishGuardProxy,
	) {}

	/**
	 * Commits `writeTransfer`, an unpublish for each workflow the destination refuses, and a
	 * `transfer` record for the rest in one transaction. Returns each workflow the move unpublished.
	 */
	async transfer(
		user: User,
		workflowIds: string[],
		destinationProject: Pick<Project, 'id' | 'type'>,
		writeTransfer: (ctx: OperationContext) => Promise<string[]>,
		caller: TransferCaller,
	): Promise<Map<string, WorkflowTransferResult>> {
		const destinationProjectId = destinationProject.id;
		const published = await this.publishedWorkflows(workflowIds);
		const leaving = await this.leavingWorkflows(published, destinationProjectId);
		const refusedByPolicy = await this.refusedByPublishPolicy(user, leaving, destinationProjectId);
		const policyRefusedIds = new Set(refusedByPolicy.map(({ workflow }) => workflow.id));
		const refused = [
			...refusedByPolicy,
			...(await this.refusedForMissingReview(
				leaving.filter(({ id }) => !policyRefusedIds.has(id)),
				destinationProject,
			)),
		];

		const { transferredIds, unpublishedRefusals } = await this.transactionRunner.run(
			{},
			async (ctx) => {
				const transferred = await writeTransfer(ctx);
				const unpublished: PublishRefusal[] = [];
				for (const refusal of refused) {
					const { workflow } = refusal;
					const isUnpublished = await this.workflowService.deactivateIfStillActive(
						user.id,
						workflow.id,
						workflow.activeVersion.versionId,
						destinationProjectId,
						workflow.updatedAt,
						ctx,
					);
					if (isUnpublished) unpublished.push(refusal);
				}
				const notUnpublished = refused.filter((refusal) => !unpublished.includes(refusal));
				await this.failIfPublishedSinceTheCheck(
					notUnpublished.map(({ workflow }) => workflow.id),
					ctx,
				);
				await this.outboxRepository.enqueueMovedWorkflows(
					transferred,
					unpublished.map(({ workflow }) => ({
						workflowId: workflow.id,
						versionId: workflow.activeVersion.versionId,
					})),
					ctx,
				);
				return { transferredIds: transferred, unpublishedRefusals: unpublished };
			},
		);

		await this.deleteOwnerCacheEntries(transferredIds);
		if (transferredIds.length > 0) {
			await this.workflowMutationHooks.afterWorkflowsTransferred(transferredIds, user.id);
		}

		const results = new Map<string, WorkflowTransferResult>();
		for (const { workflow, result, reviewRequired } of unpublishedRefusals) {
			await this.announceUnpublish(
				user,
				workflow,
				caller,
				reviewRequired ? destinationProjectId : undefined,
			);
			results.set(workflow.id, result);
		}

		const transferred = new Set(transferredIds);
		const refusedIds = new Set(refused.map(({ workflow }) => workflow.id));
		const allowed = published.filter(({ id }) => transferred.has(id) && !refusedIds.has(id));
		for (const workflow of allowed) {
			const refusal = await this.triggerCredentialRefusal(workflow, destinationProjectId);
			if (refusal) {
				const unpublished = await this.unpublishAfterCommit(user, workflow, destinationProjectId);
				if (unpublished) {
					await this.announceUnpublish(user, workflow, caller);
					results.set(workflow.id, toTransferResult(refusal));
				}
			}
		}

		this.workflowPublicationNotifier.requestDrain();

		return results;
	}

	private async publishedWorkflows(workflowIds: string[]): Promise<PublishedWorkflow[]> {
		const workflows = await this.workflowRepository.findWithActiveVersionByIds(workflowIds);
		return workflows.filter(
			(workflow): workflow is PublishedWorkflow => workflow.activeVersion !== null,
		);
	}

	private async leavingWorkflows(
		workflows: PublishedWorkflow[],
		destinationProjectId: string,
	): Promise<PublishedWorkflow[]> {
		if (workflows.length === 0) return [];
		const owners = await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(
			workflows.map(({ id }) => id),
		);
		return workflows.filter(({ id }) => owners.get(id)?.id !== destinationProjectId);
	}

	/** Each workflow that the destination refuses. Any error other than a refusal throws. */
	private async refusedByPublishPolicy(
		user: User,
		leaving: PublishedWorkflow[],
		destinationProjectId: string,
	): Promise<PublishRefusal[]> {
		const refusals: PublishRefusal[] = [];
		if (this.policyEnforcementService.hasChecksFor('workflowPublish')) {
			for (const workflow of leaving) {
				try {
					await this.policyEnforcementService.enforceWorkflowPublish(
						{
							workflow: {
								id: workflow.id,
								name: workflow.name,
								nodes: workflow.activeVersion.nodes,
							},
							projectId: destinationProjectId,
						},
						{ kind: 'user', user },
					);
				} catch (error) {
					if (!findPolicyViolations(error)) throw error;
					refusals.push({
						workflow,
						result: toTransferResult(ensureError(error)),
						reviewRequired: false,
					});
				}
			}
		}
		return refusals;
	}

	private async refusedForMissingReview(
		leaving: PublishedWorkflow[],
		destinationProject: Pick<Project, 'id' | 'type'>,
	): Promise<PublishRefusal[]> {
		const requiringReview = await this.workflowPublishGuard.findWorkflowsRequiringReviewAfterMove(
			leaving.map(({ id, activeVersion }) => ({
				workflowId: id,
				versionId: activeVersion.versionId,
			})),
			destinationProject,
		);
		return leaving
			.filter(({ id }) => requiringReview.has(id))
			.map((workflow) => ({ workflow, result: { reviewRequired: true }, reviewRequired: true }));
	}

	/** Throws a conflict if any of the refused workflows that the move did not unpublish has an active version now. */
	private async failIfPublishedSinceTheCheck(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		const activeVersionIds = await this.workflowRepository.findActiveVersionIds(workflowIds, ctx);
		const republished = [...activeVersionIds.values()].some((versionId) => versionId !== null);
		if (republished) {
			throw new ConflictError(
				'A workflow was published again during the move. Reload it and try again.',
			);
		}
	}

	private async deleteOwnerCacheEntries(workflowIds: string[]): Promise<void> {
		try {
			await this.ownershipService.invalidateWorkflowProjectCacheByIds(workflowIds);
		} catch (error) {
			this.logger.error('Failed to delete the owner cache entries of moved workflows', {
				workflowIds,
				error,
			});
		}
	}

	/** Any other error is only logged, because the leader checks again and retries it. */
	private async triggerCredentialRefusal(
		workflow: PublishedWorkflow,
		destinationProjectId: string,
	): Promise<TriggerCredentialAccessError | null> {
		let refusal: TriggerCredentialAccessError | null = null;
		try {
			await this.activeWorkflowManager.checkTriggerCredentialAccess(
				workflow.id,
				workflow.activeVersion,
				undefined,
				destinationProjectId,
			);
		} catch (error) {
			if (error instanceof TriggerCredentialAccessError) {
				refusal = error;
			} else {
				this.logger.error(
					`Failed to check the credentials of workflow "${workflow.id}" after a move`,
					{
						workflowId: workflow.id,
						error,
					},
				);
			}
		}
		return refusal;
	}

	/** Returns false when the unpublish failed, another version is active now, or another project owns the workflow now. */
	private async unpublishAfterCommit(
		user: User,
		workflow: PublishedWorkflow,
		destinationProjectId: string,
	): Promise<boolean> {
		let unpublished = false;
		try {
			unpublished = await this.transactionRunner.run({}, async (ctx) => {
				const deactivated = await this.workflowService.deactivateIfStillActive(
					user.id,
					workflow.id,
					workflow.activeVersion.versionId,
					destinationProjectId,
					workflow.updatedAt,
					ctx,
				);
				if (deactivated) {
					await this.outboxRepository.enqueueMovedWorkflows(
						[],
						[{ workflowId: workflow.id, versionId: workflow.activeVersion.versionId }],
						ctx,
					);
				}
				return deactivated;
			});
		} catch (error) {
			this.logger.error(`Failed to unpublish workflow "${workflow.id}" after a move`, {
				workflowId: workflow.id,
				error,
			});
		}
		return unpublished;
	}

	/** `reviewProjectId` is the project whose review rule unpublished the workflow. */
	private async announceUnpublish(
		user: User,
		workflow: PublishedWorkflow,
		{ publicApi, source, loginId, loginSourceId }: TransferCaller,
		reviewProjectId?: string,
	): Promise<void> {
		const deactivatedVersionId = workflow.activeVersion.versionId;
		await this.workflowService.runDeactivateHookAsWarning(workflow, deactivatedVersionId, user);
		this.eventService.emit('workflow-deactivated', {
			user,
			workflowId: workflow.id,
			workflow: this.workflowRepository.create({
				...workflow,
				// oxlint-disable-next-line typescript/no-deprecated -- Preserve the active field for existing event consumers.
				active: false,
				activeVersionId: null,
				activeVersion: null,
			}),
			publicApi,
			deactivatedVersionId,
			source: source ?? (publicApi ? 'api' : 'ui'),
			loginId,
			loginSourceId,
			reason: reviewProjectId ? 'review-required' : undefined,
			projectId: reviewProjectId,
		});
	}
}
