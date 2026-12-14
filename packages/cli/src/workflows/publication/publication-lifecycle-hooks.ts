import { Logger } from '@n8n/backend-common';
import {
	UserRepository,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

/**
 * Runs the `workflow.afterActivate` and `workflow.afterDeactivate` external
 * hooks once the outbox consumer applied a publication, so they see the final
 * state instead of the requested one.
 *
 * The hooks fire for the same operations as `workflow.activate` and
 * `workflow.deactivate`: a user publish, and a user or system unpublish. A
 * user publish that failed and then went live through a retry also fires
 * `workflow.afterActivate`, when the retry applies it, unless the outbox
 * cleanup already deleted the failed record. The hooks do not fire
 * for the other passes that only restore a state (startup, leadership
 * takeover, reconcile, transfer), for system-authored versions, or for an
 * unpublish caused by archiving. A hook failure is logged; the publication
 * status stays as it is.
 */
@Service()
export class PublicationLifecycleHooks {
	constructor(
		private readonly logger: Logger,
		private readonly externalHooks: ExternalHooks,
		private readonly workflowHookContextService: WorkflowHookContextService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly publishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly userRepository: UserRepository,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
	) {
		this.logger = this.logger.scoped('workflow-publication');
	}

	/** Runs `workflow.afterActivate` for a fully or partially published record. */
	async afterPublished(record: WorkflowPublicationOutbox): Promise<void> {
		await this.runSafely('workflow.afterActivate', record, async () => {
			if (
				!isUserRequested(record) &&
				!(await this.outboxRepository.isRetryOfFailedUserPublish(record))
			) {
				return;
			}

			const publish = await this.publishHistoryRepository.findLatestEvent(
				record.workflowId,
				record.publishedVersionId,
				'activated',
			);
			// No user means a system-authored version, which `workflow.activate` never sees.
			if (!publish?.userId) return;

			const workflow = await this.workflowRepository.findOne({
				where: { id: record.workflowId },
				relations: { activeVersion: true },
			});
			// A later publish or unpublish moved on; its own record reports the final state.
			if (workflow?.activeVersionId !== record.publishedVersionId || !workflow.activeVersion) {
				return;
			}

			const activatedWorkflow = this.workflowRepository.create({
				...workflow,
				// oxlint-disable-next-line typescript/no-deprecated -- Preserve the active field for existing lifecycle hook consumers.
				active: true,
				nodes: workflow.activeVersion.nodes,
				connections: workflow.activeVersion.connections,
			});

			await this.externalHooks.run('workflow.afterActivate', [
				activatedWorkflow,
				this.workflowHookContextService,
				await this.findActor(publish.userId),
			]);
		});
	}

	/** Runs `workflow.afterDeactivate` for an unpublished record. */
	async afterUnpublished(record: WorkflowPublicationOutbox): Promise<void> {
		await this.runSafely('workflow.afterDeactivate', record, async () => {
			if (!isUserRequested(record)) return;

			const workflow = await this.workflowRepository.findOne({ where: { id: record.workflowId } });
			// Archiving reports through `workflow.afterArchive`; a republish reports through its own record.
			if (!workflow || workflow.isArchived || workflow.activeVersionId !== null) return;

			const deactivatedVersionId = record.publishedVersionId;
			const [unpublish, deactivatedVersion] = await Promise.all([
				this.publishHistoryRepository.findLatestEvent(
					record.workflowId,
					deactivatedVersionId,
					'deactivated',
				),
				this.workflowHistoryRepository.findOneBy({
					workflowId: record.workflowId,
					versionId: deactivatedVersionId,
				}),
			]);

			const deactivatedWorkflow = this.workflowRepository.create({
				...workflow,
				versionId: deactivatedVersionId,
				nodes: deactivatedVersion?.nodes ?? workflow.nodes,
				connections: deactivatedVersion?.connections ?? workflow.connections,
			});

			await this.externalHooks.run('workflow.afterDeactivate', [
				deactivatedWorkflow,
				this.workflowHookContextService,
				await this.findActor(unpublish?.userId ?? null),
			]);
		});
	}

	private async findActor(userId: string | null) {
		if (!userId) return undefined;

		const user = await this.userRepository.findOne({
			where: { id: userId },
			relations: { role: true },
		});
		return toWorkflowLifecycleHookActor(user ?? undefined);
	}

	private async runSafely(
		hook: 'workflow.afterActivate' | 'workflow.afterDeactivate',
		record: WorkflowPublicationOutbox,
		run: () => Promise<void>,
	): Promise<void> {
		try {
			await run();
		} catch (error) {
			this.logger.warn(`${hook} hook failed, the publication status stays as it is`, {
				workflowId: record.workflowId,
				outboxId: record.id,
				error: ensureError(error).message,
			});
		}
	}
}

/** Records from before the `reason` column count as `publish`. */
function isUserRequested(record: WorkflowPublicationOutbox): boolean {
	return (record.reason ?? WorkflowPublicationReason.Publish) === WorkflowPublicationReason.Publish;
}
