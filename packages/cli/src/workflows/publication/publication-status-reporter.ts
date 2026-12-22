import type { WorkflowPublicationStatusMessage } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
	TransactionRunner,
	type OperationContext,
	type TriggerStatusRow,
} from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ErrorReporter } from 'n8n-core';
import { OperationalError, UserError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { errorChain } from '@n8n/utils/errors/error-chain';

import { ActivationErrorsService } from '@/activation-errors.service';
import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { Publisher } from '@n8n/backend-services';
import { formatNodeFailures } from '@/workflows/publication/format-node-failures';
import {
	isUserRequested,
	type LifecycleHookCall,
	PublicationLifecycleHooks,
} from '@/workflows/publication/publication-lifecycle-hooks';
import type {
	FailedTriggerPublicationStatus,
	PublicationResult,
	PublicationSkipReason,
	TriggerPublicationStatus,
} from '@/workflows/publication/publication-result';
import { WorkflowPushNotifier } from '@/workflows/workflow-push-notifier.service';
import { isTransientActivationError } from '@/workflows/triggers/trigger-activation-retry';
import type { TriggerTeardownFailure } from '@/workflows/triggers/workflow-trigger-activator';

/** A failure that only a user change can fix, for every failed trigger, so automatic retries never run it again. */
function isPermanentFailure(error: Error): boolean {
	return error instanceof AggregateError
		? error.errors.every((triggerError) => isPermanentFailure(ensureError(triggerError)))
		: errorChain(error).some(
				(level) =>
					level instanceof UserError ||
					isPolicyRefusal(level) ||
					(level instanceof Error && !isTransientActivationError(level)),
			);
}

/**
 * Turns a {@link PublicationResult} into terminal state. This is the only place
 * that writes terminal outbox statuses and the only place that maps a result to
 * its side effects: persisting per-trigger status rows, clearing legacy activation
 * errors on success, and pushing publication status to the UI.
 */
const SKIP_LOG_MESSAGE: Record<PublicationSkipReason, string> = {
	'workflow-not-found': 'Workflow not found',
	'node-ids-healed': 'Version was healed and republished; its own record applies it',
	superseded: 'Version was superseded by a concurrent publication',
};

@Service()
export class PublicationStatusReporter {
	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
		private readonly retryStateRepository: WorkflowPublicationRetryStateRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly activationErrorsService: ActivationErrorsService,
		private readonly publisher: Publisher,
		private readonly triggerStatusRepository: WorkflowPublicationTriggerStatusRepository,
		private readonly workflowPushNotifier: WorkflowPushNotifier,
		private readonly lifecycleHooks: PublicationLifecycleHooks,
	) {
		this.logger = this.logger.scoped('workflow-publication');
	}

	async report(record: WorkflowPublicationOutbox, result: PublicationResult): Promise<void> {
		switch (result.type) {
			case 'completed': {
				const warningMessage = this.surfaceTeardownFailures(result.teardownFailures);
				// Before `complete`, which deletes the retry note that the hook reads.
				const afterActivate = await this.lifecycleHooks.prepareAfterActivate(record);
				await this.complete(
					record,
					this.toRows(record, result.triggerStatuses),
					warningMessage,
					afterActivate,
				);
				await this.pushStatus({
					type: 'workflowActivated',
					data: { workflowId: record.workflowId, activeVersionId: record.publishedVersionId },
				});
				return;
			}

			case 'unpublished': {
				const warningMessage = this.surfaceTeardownFailures(result.teardownFailures);
				const afterDeactivate = await this.lifecycleHooks.prepareAfterDeactivate(record, result);
				await this.complete(record, /*triggerStatuses=*/ [], warningMessage, afterDeactivate);
				await this.pushStatus({
					type: 'workflowDeactivated',
					data: { workflowId: record.workflowId },
				});
				return;
			}

			case 'skipped': {
				this.logSkip(record, result.reason);
				await this.complete(record);
				return;
			}

			case 'version-missing': {
				const errorMessage = 'Published version not found';
				this.logger.warn('Published version not found, marking outbox record as failed', {
					workflowId: record.workflowId,
					publishedVersionId: record.publishedVersionId,
					outboxId: record.id,
				});
				await this.transactionRunner.run({}, async (ctx) => {
					await this.retryStateRepository.suppressRetry(
						record.workflowId,
						record.publishedVersionId,
						ctx,
					);
					await this.outboxRepository.markFailed(record.id, errorMessage, ctx);
				});
				await this.pushFailedToActivate(record.workflowId, errorMessage);
				return;
			}

			case 'failed': {
				// The record's failure stays the activation error; the abandoned
				// deregistrations (whose teardown already ran) get their own report.
				this.surfaceTeardownFailures(result.teardownFailures);
				const { triggerState } = result;
				await this.transactionRunner.run({}, async (ctx) => {
					if (triggerState) {
						await this.triggerStatusRepository.replaceForWorkflow(
							record.workflowId,
							this.toRows(
								{ publishedVersionId: triggerState.versionId },
								triggerState.triggerStatuses,
							),
							ctx,
						);
					}
					await this.updateRetryNote(record, result.error, ctx);
					// The retry that applies this request then fires the lifecycle hook that this failure did not.
					// A partial result fired it already, so only a failure marks the note.
					if (isUserRequested(record)) {
						await this.retryStateRepository.markFromUserRequest(
							record.workflowId,
							record.publishedVersionId,
							ctx,
						);
					}
					await this.outboxRepository.markFailed(record.id, result.error.message, ctx);
				});
				// An expected denial, already logged as a warning by the applier — the
				// terminal state and the UI push stand, the fault report does not.
				const policyRefusal = isPolicyRefusal(result.error);
				if (!policyRefusal) {
					this.errorReporter.error(result.error, { shouldBeLogged: true });
				}
				await this.pushFailedToActivate(
					record.workflowId,
					result.error.message,
					policyRefusal ? undefined : result.nodeId,
				);
				return;
			}

			case 'partial': {
				// As on 'failed': the stored/pushed message stays about activation.
				this.surfaceTeardownFailures(result.teardownFailures);
				// The version stays published, so this is an activation like a full success.
				const afterActivate = await this.lifecycleHooks.prepareAfterActivate(record);
				await this.reportPartial(record, result.triggerStatuses, result.error, afterActivate);
				return;
			}
		}
	}

	/** Ends the retries of a permanent failure and schedules the next retry of any other failure. */
	private async updateRetryNote(
		record: WorkflowPublicationOutbox,
		error: Error,
		ctx: OperationContext,
	): Promise<void> {
		if (isPermanentFailure(error)) {
			await this.retryStateRepository.suppressRetry(
				record.workflowId,
				record.publishedVersionId,
				ctx,
			);
		} else {
			await this.retryStateRepository.scheduleRetry(
				record.workflowId,
				record.publishedVersionId,
				ctx,
			);
		}
	}

	/**
	 * Reports a partial publication: the new version stays published with the
	 * surviving triggers running. Marks the outbox record `partial_success`,
	 * full-replaces the workflow's per-trigger status rows, and pushes the
	 * per-node failure detail to connected clients. The workflow is not unpublished.
	 */
	private async reportPartial(
		record: WorkflowPublicationOutbox,
		triggerStatuses: TriggerPublicationStatus[],
		error: Error,
		lifecycleHook: LifecycleHookCall | undefined,
	): Promise<void> {
		const failures = triggerStatuses.filter(
			(s): s is FailedTriggerPublicationStatus => s.status === 'failed',
		);
		const errorMessage = this.formatPartialActivationError(failures);

		this.logger.warn('Workflow partially published; some triggers failed to activate', {
			workflowId: record.workflowId,
			outboxId: record.id,
			failedNodeIds: failures.map((s) => s.nodeId),
		});

		await this.transactionRunner.run({}, async (ctx) => {
			await this.triggerStatusRepository.replaceForWorkflow(
				record.workflowId,
				this.toRows(record, triggerStatuses),
				ctx,
			);
			await this.updateRetryNote(record, error, ctx);
			// The version is now live and workflow.afterActivate fired for it, so the
			// retries of the failed triggers must not fire it again.
			await this.retryStateRepository.unmarkFromUserRequest(record.workflowId, ctx);
			await this.outboxRepository.markPartialSuccess(record.id, errorMessage, ctx);
		});
		this.lifecycleHooks.dispatch(lifecycleHook);

		await this.pushStatus({
			type: 'workflowPartiallyActivated',
			data: {
				workflowId: record.workflowId,
				activeVersionId: record.publishedVersionId,
				errorMessage,
				failedNodes: failures.map((triggerStatus) => ({
					nodeId: triggerStatus.nodeId,
					nodeName: triggerStatus.nodeName,
					errorMessage: triggerStatus.errorMessage,
				})),
			},
		});
	}

	/** Maps trigger publication statuses to repository row objects, stamping the published version. */
	private toRows(
		record: Pick<WorkflowPublicationOutbox, 'publishedVersionId'>,
		statuses: TriggerPublicationStatus[],
	): TriggerStatusRow[] {
		return statuses.map((triggerStatus) => ({
			nodeId: triggerStatus.nodeId,
			versionId: record.publishedVersionId,
			status: triggerStatus.status,
			triggerKind: triggerStatus.triggerKind,
			errorMessage: triggerStatus.status === 'failed' ? triggerStatus.errorMessage : null,
		}));
	}

	/** Builds a human-readable message naming each failed node and its error. */
	private formatPartialActivationError(failures: FailedTriggerPublicationStatus[]): string {
		const detail = formatNodeFailures(
			failures.map(({ nodeName, errorMessage }) => ({ nodeName, message: errorMessage })),
		);

		return `Some triggers failed to activate: ${detail}`;
	}

	/** Pushes a failed-to-activate status to clients connected to any main. */
	private async pushFailedToActivate(
		workflowId: string,
		errorMessage: string,
		nodeId?: string,
	): Promise<void> {
		await this.pushStatus({
			type: 'workflowFailedToActivate',
			data: { workflowId, errorMessage, nodeId },
		});
	}

	/**
	 * Pushes a publication status to locally connected clients and relays it to
	 * the other main instances, whose clients would otherwise only learn of the
	 * status from polling: the reporter runs on the leader (the outbox consumer
	 * is leader-only), but clients may be connected to a follower. The relay is
	 * fire-and-forget so a pubsub failure never fails the terminal-status report.
	 */
	private async pushStatus(pushMsg: WorkflowPublicationStatusMessage): Promise<void> {
		// Relayed before the lookup, so a recipient-lookup failure only drops
		// the local push, not the relay.
		void this.publisher
			.publishCommand({ command: 'display-workflow-publication-status', payload: pushMsg })
			.catch((error) => this.errorReporter.error(error, { shouldBeLogged: true }));

		await this.workflowPushNotifier.notify(pushMsg.data.workflowId, pushMsg);
	}

	/** Displays a publication status relayed by the leader (see {@link pushStatus}). */
	@OnPubSubEvent('display-workflow-publication-status', { instanceType: 'main' })
	async handleDisplayWorkflowPublicationStatus(
		pushMsg: WorkflowPublicationStatusMessage,
	): Promise<void> {
		await this.workflowPushNotifier.notify(pushMsg.data.workflowId, pushMsg);
	}

	/**
	 * Surfaces abandoned external webhook deregistrations carried on a
	 * successful result: the publication itself succeeded (local routing has
	 * stopped), but a third-party subscription may remain. Reports once at
	 * error level — explicit, since `OperationalError` defaults to `warning`,
	 * which the error reporter filters from Sentry — and returns the message
	 * to store on the completed record for diagnostics.
	 */
	private surfaceTeardownFailures(
		teardownFailures: TriggerTeardownFailure[] | undefined,
	): string | undefined {
		if (!teardownFailures?.length) return undefined;

		const detail = formatNodeFailures(
			teardownFailures.map(({ nodeName, error }) => ({ nodeName, message: error.message })),
		);
		const message = `External webhook deregistration failed for: ${detail}`;

		this.errorReporter.error(
			new OperationalError(message, { level: 'error', cause: teardownFailures[0].error }),
			{ shouldBeLogged: true },
		);

		return message;
	}

	/**
	 * Marks the record completed and clears any activation errors for the workflow.
	 * If there are any per-trigger statuses passed in, they are persisted in the same transaction.
	 * The lifecycle hook is dispatched right after the commit, so a later failure does not lose it.
	 */
	private async complete(
		record: WorkflowPublicationOutbox,
		triggerStatuses?: TriggerStatusRow[],
		warningMessage?: string,
		lifecycleHook?: LifecycleHookCall,
	): Promise<void> {
		await this.transactionRunner.run({}, async (ctx) => {
			if (triggerStatuses !== undefined) {
				await this.triggerStatusRepository.replaceForWorkflow(
					record.workflowId,
					triggerStatuses,
					ctx,
				);
			}
			await this.retryStateRepository.clearRetrySuppression(record.workflowId, ctx);
			await this.outboxRepository.markCompleted(record.id, ctx, warningMessage);
		});
		this.lifecycleHooks.dispatch(lifecycleHook);
		await this.activationErrorsService.deregister(record.workflowId);
	}

	private logSkip(record: WorkflowPublicationOutbox, reason: PublicationSkipReason): void {
		const context = { workflowId: record.workflowId, outboxId: record.id };

		this.logger.warn(`${SKIP_LOG_MESSAGE[reason]}, marking outbox record as completed`, context);
	}
}
