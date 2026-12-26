import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import {
	UserRepository,
	type WorkflowEntity,
	type WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { DEFAULT_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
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
 * The longest shutdown wait for queued calls. The wait is also at most this share of
 * the graceful shutdown timeout, which must also cover the other shutdown handlers.
 */
export const LIFECYCLE_HOOK_SHUTDOWN_WAIT_MS = 5_000;
export const LIFECYCLE_HOOK_SHUTDOWN_BUDGET_RATIO = 0.2;

/**
 * Runs the `workflow.afterActivate` and `workflow.afterDeactivate` external
 * hooks once the outbox consumer applied a publication, so they see the final
 * state instead of the requested one.
 *
 * The hooks fire for the same operations as `workflow.activate` and
 * `workflow.deactivate`: a user publish, and a user or system unpublish. An
 * archive of a published workflow also unpublishes it, so it fires
 * `workflow.afterDeactivate` too. When such a request fails, the retry note
 * remembers it, and the retry that applies the request fires the hook. The
 * hooks do not fire for the other passes that only restore a state (startup,
 * leadership takeover, reconcile, transfer), for system-authored versions, or
 * for a record that a later request of the workflow replaces.
 *
 * The reporter prepares a call under the publication lock, so the decision
 * and the payload match the applied state. {@link dispatch} then runs the hook
 * outside the lock: the calls of one workflow run in order, and a slow hook
 * does not delay the next publication. A hook failure or timeout is logged;
 * the publication status stays as it is. On shutdown, the queued calls get up
 * to {@link LIFECYCLE_HOOK_SHUTDOWN_WAIT_MS} to finish; calls that are still
 * queued then are lost.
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
		private readonly globalConfig: GlobalConfig,
	) {
		this.logger = this.logger.scoped('workflow-publication');
	}

	/**
	 * Prepares `workflow.afterActivate` for a fully or partially published record.
	 * Call the prepare methods before the record completes, because completing
	 * deletes the retry note.
	 */
	async prepareAfterActivate(
		record: WorkflowPublicationOutbox,
	): Promise<LifecycleHookCall | undefined> {
		return await this.prepareSafely('workflow.afterActivate', record, async () => {
			if (
				!isUserRequested(record) &&
				(await this.findUserRequestRetryTarget(record)) !== record.publishedVersionId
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
			// An unpublish and a republish of this version came in while it applied.
			// Only the last request reports it, so the hook fires once.
			if (await this.outboxRepository.hasLaterPublishRequest(record)) return;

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

	/**
	 * Prepares `workflow.afterDeactivate` for an unpublished record. `applied` is
	 * what the applier loaded, for a workflow that is deleted in the meantime.
	 */
	async prepareAfterDeactivate(
		record: WorkflowPublicationOutbox,
		applied: {
			workflow?: WorkflowEntity;
			deactivatedVersion?: WorkflowHistory | null;
			unpublishedBy?: string | null;
		} = {},
	): Promise<LifecycleHookCall | undefined> {
		return await this.prepareSafely('workflow.afterDeactivate', record, async () => {
			const deactivatedVersionId = await this.resolveDeactivatedVersionId(record);
			if (!deactivatedVersionId) return;

			const workflow =
				(await this.workflowRepository.findOne({ where: { id: record.workflowId } })) ??
				applied.workflow;
			// A republish reports through its own record.
			if (!workflow || workflow.activeVersionId !== null) return;

			// A publish that a quick unpublish overtook also applies as an unpublish.
			// Only the last request reports it, so the hook fires once.
			if (await this.outboxRepository.hasLaterPublishRequest(record)) return;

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

			const version = deactivatedVersion ?? applied.deactivatedVersion;
			const deactivatedWorkflow = this.workflowRepository.create({
				...workflow,
				versionId: deactivatedVersionId,
				activeVersion: null,
				nodes: version?.nodes ?? workflow.nodes,
				connections: version?.connections ?? workflow.connections,
			});
			// Deleting the workflow also deletes its publish history.
			const actor = await this.findActor(
				unpublish ? unpublish.userId : (applied.unpublishedBy ?? null),
			);

			return async () =>
				await this.externalHooks.run('workflow.afterDeactivate', [
					deactivatedWorkflow,
					this.workflowHookContextService,
					actor,
				]);
		});
	}

	/**
	 * Finds the user who requested the unpublish that `record` applies. The applier
	 * calls it while the published-version mapping still blocks a delete of the
	 * workflow, because a delete also deletes the publish history. The user is
	 * optional, so a failure is logged and gives `null`.
	 */
	async findUnpublishUser(record: WorkflowPublicationOutbox): Promise<string | null> {
		if (!this.externalHooks.hasHook('workflow.afterDeactivate')) return null;

		try {
			const versionId = await this.resolveDeactivatedVersionId(record);
			if (!versionId) return null;

			const unpublish = await this.publishHistoryRepository.findLatestEvent(
				record.workflowId,
				versionId,
				'deactivated',
			);
			return unpublish?.userId ?? null;
		} catch (error) {
			this.logFailure('workflow.afterDeactivate', record, error);
			return null;
		}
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

	/** Runs after the outbox consumer, which dispatches the last calls while it drains. */
	@OnShutdown(DEFAULT_SHUTDOWN_PRIORITY - 1)
	async shutdown(): Promise<void> {
		if (this.queues.size === 0) return;

		const waitMs = Math.min(
			LIFECYCLE_HOOK_SHUTDOWN_WAIT_MS,
			this.globalConfig.generic.gracefulShutdownTimeout *
				1000 *
				LIFECYCLE_HOOK_SHUTDOWN_BUDGET_RATIO,
		);
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<'timeout'>((resolve) => {
			timer = setTimeout(() => resolve('timeout'), waitMs);
		});
		const outcome = await Promise.race([Promise.allSettled([...this.queues.values()]), timeout]);
		clearTimeout(timer);

		if (outcome === 'timeout') {
			this.logger.warn(
				'Lifecycle hooks did not finish before shutdown, the queued calls are lost',
				{
					workflowIds: [...this.queues.keys()],
				},
			);
		}
	}

	/**
	 * The version that an unpublish record deactivates. A retry record carries the
	 * unpublish sentinel, so the retry note gives the version of the failed user
	 * unpublish. `null` when the record is no user unpublish.
	 */
	private async resolveDeactivatedVersionId(record: WorkflowPublicationOutbox) {
		if (isUserRequested(record)) return record.publishedVersionId;
		return await this.findUserRequestRetryTarget(record);
	}

	/**
	 * The target of a failed user request that is still unresolved. The
	 * retry note survives the outbox cleanup, and a successful apply deletes it,
	 * so a later pass does not fire again.
	 */
	private async findUserRequestRetryTarget(record: WorkflowPublicationOutbox) {
		return await this.retryStateRepository.findUserRequestRetryTarget(record.workflowId);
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
		// Most installs register no hook, and a startup pass prepares every workflow.
		if (!this.externalHooks.hasHook(hook)) return undefined;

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

		// The catch is on the call itself, so a failure after the timeout is still logged.
		const running = run().catch((error: unknown) => this.logFailure(hook, record, error));
		const outcome = await Promise.race([running, timeout]);
		clearTimeout(timer);
		if (outcome === 'timeout') {
			this.logger.warn(
				`${hook} hook did not finish in ${LIFECYCLE_HOOK_TIMEOUT_MS}ms, the next hooks of this workflow run now`,
				{ workflowId: record.workflowId, outboxId: record.id },
			);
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

/**
 * Whether a user (or the system for a user) published, unpublished or archived
 * the workflow. Transfer records are not. Records from before the `reason`
 * column count as `publish`.
 */
export function isUserRequested(record: WorkflowPublicationOutbox): boolean {
	return (record.reason ?? WorkflowPublicationReason.Publish) === WorkflowPublicationReason.Publish;
}
