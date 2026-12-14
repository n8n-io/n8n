import { Logger } from '@n8n/backend-common';
import {
	UserRepository,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

type LifecycleHook = 'workflow.afterActivate' | 'workflow.afterDeactivate';

/** A prepared hook call, to give to {@link PublicationLifecycleHooks.dispatch}. */
export type LifecycleHookCall = {
	hook: LifecycleHook;
	record: WorkflowPublicationOutbox;
	run: () => Promise<void>;
};

/** After this time, the next hook of the same workflow runs, and the slow hook keeps running. */
export const LIFECYCLE_HOOK_TIMEOUT_MS = 30_000;

/**
 * Runs the `workflow.afterActivate` and `workflow.afterDeactivate` external
 * hooks once the outbox consumer applied a publication, so they see the final
 * state instead of the requested one.
 *
 * The hooks fire for the same operations as `workflow.activate` and
 * `workflow.deactivate`: a user publish, and a user or system unpublish. A
 * user publish that failed and then went live through a retry also fires
 * `workflow.afterActivate`, when the retry applies it, unless the outbox
 * cleanup already deleted the failed record. The hooks do not fire for the
 * other passes that only restore a state (startup, leadership takeover,
 * reconcile, transfer), for system-authored versions, for an unpublish caused
 * by archiving, or for a record that a later record of the workflow replaces.
 *
 * The reporter prepares a call under the publication lock, so the decision
 * and the payload match the applied state. {@link dispatch} then runs the hook
 * outside the lock: the calls of one workflow run in order, and a slow hook
 * does not delay the next publication. A hook failure or timeout is logged;
 * the publication status stays as it is.
 */
@Service()
export class PublicationLifecycleHooks {
	/** The last queued call for each workflow, so that the calls of one workflow run in order. */
	private readonly queues = new Map<string, Promise<void>>();

	constructor(
		private readonly logger: Logger,
		private readonly externalHooks: ExternalHooks,
		private readonly workflowHookContextService: WorkflowHookContextService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly publishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly userRepository: UserRepository,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
		private readonly retryStateRepository: WorkflowPublicationRetryStateRepository,
	) {
		this.logger = this.logger.scoped('workflow-publication');
	}

	/**
	 * Prepares `workflow.afterActivate` for a fully or partially published record.
	 * Call it before the record completes, because completing deletes the retry note.
	 */
	async prepareAfterActivate(
		record: WorkflowPublicationOutbox,
	): Promise<LifecycleHookCall | undefined> {
		return await this.prepareSafely('workflow.afterActivate', record, async () => {
			if (!isUserRequested(record) && !(await this.isRetryOfFailedUserPublish(record))) return;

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
			const actor = await this.findActor(publish.userId);

			return async () =>
				await this.externalHooks.run('workflow.afterActivate', [
					activatedWorkflow,
					this.workflowHookContextService,
					actor,
				]);
		});
	}

	/** Prepares `workflow.afterDeactivate` for an unpublished record. */
	async prepareAfterDeactivate(
		record: WorkflowPublicationOutbox,
	): Promise<LifecycleHookCall | undefined> {
		return await this.prepareSafely('workflow.afterDeactivate', record, async () => {
			if (!isUserRequested(record)) return;

			const workflow = await this.workflowRepository.findOne({ where: { id: record.workflowId } });
			// Archiving reports through `workflow.afterArchive`; a republish reports through its own record.
			if (!workflow || workflow.isArchived || workflow.activeVersionId !== null) return;

			// A publish that a quick unpublish overtook also applies as an unpublish.
			// Only the last request reports it, so the hook fires once.
			if (await this.outboxRepository.hasLaterPublishRequest(record)) return;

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
				activeVersion: null,
				nodes: deactivatedVersion?.nodes ?? workflow.nodes,
				connections: deactivatedVersion?.connections ?? workflow.connections,
			});
			const actor = await this.findActor(unpublish?.userId ?? null);

			return async () =>
				await this.externalHooks.run('workflow.afterDeactivate', [
					deactivatedWorkflow,
					this.workflowHookContextService,
					actor,
				]);
		});
	}

	/** Queues a prepared call and returns at once. */
	dispatch(call: LifecycleHookCall | undefined): void {
		if (!call) return;

		const { workflowId } = call.record;
		const previous = this.queues.get(workflowId) ?? Promise.resolve();
		const next = previous.then(async () => await this.runWithTimeout(call));
		this.queues.set(workflowId, next);
		void next.then(() => {
			if (this.queues.get(workflowId) === next) this.queues.delete(workflowId);
		});
	}

	/**
	 * A retry applies a failed user publish only while the failure is unresolved.
	 * The retry note is the durable signal. The outbox history alone is not:
	 * the cleanup deletes the completed records long before the failed ones.
	 */
	private async isRetryOfFailedUserPublish(record: WorkflowPublicationOutbox): Promise<boolean> {
		return (
			(await this.retryStateRepository.hasFailedAttempt(
				record.workflowId,
				record.publishedVersionId,
			)) && (await this.outboxRepository.isRetryOfFailedUserPublish(record))
		);
	}

	private async findActor(userId: string | null) {
		if (!userId) return undefined;

		const user = await this.userRepository.findOne({
			where: { id: userId },
			relations: { role: true },
		});
		return toWorkflowLifecycleHookActor(user ?? undefined);
	}

	private async prepareSafely(
		hook: LifecycleHook,
		record: WorkflowPublicationOutbox,
		prepare: () => Promise<(() => Promise<void>) | undefined>,
	): Promise<LifecycleHookCall | undefined> {
		try {
			const run = await prepare();
			return run ? { hook, record, run } : undefined;
		} catch (error) {
			this.logFailure(hook, record, error);
			return undefined;
		}
	}

	private async runWithTimeout({ hook, record, run }: LifecycleHookCall): Promise<void> {
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<'timeout'>((resolve) => {
			timer = setTimeout(() => resolve('timeout'), LIFECYCLE_HOOK_TIMEOUT_MS);
		});

		try {
			const outcome = await Promise.race([run(), timeout]);
			if (outcome === 'timeout') {
				this.logger.warn(
					`${hook} hook did not finish in ${LIFECYCLE_HOOK_TIMEOUT_MS}ms, the next hooks of this workflow run now`,
					{ workflowId: record.workflowId, outboxId: record.id },
				);
			}
		} catch (error) {
			this.logFailure(hook, record, error);
		} finally {
			clearTimeout(timer);
		}
	}

	private logFailure(hook: LifecycleHook, record: WorkflowPublicationOutbox, error: unknown) {
		this.logger.warn(`${hook} hook failed, the publication status stays as it is`, {
			workflowId: record.workflowId,
			outboxId: record.id,
			error: ensureError(error).message,
		});
	}
}

/** Records from before the `reason` column count as `publish`. */
function isUserRequested(record: WorkflowPublicationOutbox): boolean {
	return (record.reason ?? WorkflowPublicationReason.Publish) === WorkflowPublicationReason.Publish;
}
