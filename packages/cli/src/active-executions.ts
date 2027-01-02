import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { ExecutionsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { CreateExecutionPayload, IExecutionDb } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { InstanceSettings } from 'n8n-core';
import type {
	IExecuteResponsePromiseData,
	IRun,
	ExecutionStatus,
	IWorkflowExecutionDataProcess,
	StructuredChunk,
	WebhookResponseMode,
} from 'n8n-workflow';
import { ExecutionCancelledError, SystemShutdownExecutionCancelledError } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';
import { sleep } from '@n8n/utils/sleep';
import { strict as assert } from 'node:assert';
import type PCancelable from 'p-cancelable';
import { v4 as uuid } from 'uuid';

import { ConcurrencyCapacityReservation } from './concurrency/concurrency-capacity-reservation';
import { ConcurrencyControlService } from './concurrency/concurrency-control.service';

import { AdmissionLimitError } from '@/errors/admission-limit.error';
import { ExecutionAlreadyResumingError } from '@/errors/execution-already-resuming.error';
import { ExecutionNotFoundError } from '@/errors/execution-not-found-error';
import { UnsavedManualExecutionService } from '@/execution-lifecycle/unsaved-manual-execution.service';
import { ExecutionCancelService } from '@/executions/execution-cancel.service';
import { isUserInitiated } from '@/executions/execution.utils';
import {
	ExecutionPersistence,
	type CreateExecutionOptions,
} from '@/executions/execution-persistence';
import type {
	IExecutingWorkflowData,
	IExecutionsCurrentSummary,
	ResumableExecution,
} from '@/interfaces';
import { isWorkflowIdValid } from '@/utils';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';

const DEFAULT_CANCEL_WRITE_TIMEOUT_MS = 3 * Time.seconds.toMilliseconds;

type NewExecution = {
	insert: (payload: CreateExecutionPayload, options: CreateExecutionOptions) => Promise<string>;
};

@Service()
export class ActiveExecutions {
	/**
	 * Active executions in the current process, not globally.
	 */
	private activeExecutions: {
		[executionId: string]: IExecutingWorkflowData;
	} = {};

	private activationPromises = new Map<string, Promise<void>>();
	private activationCancellationPromises = new Map<string, IDeferredPromise<void>>();

	/** Response mode by execution ID, if webhook-initiated. */
	private responseModes = new Map<string, WebhookResponseMode>();

	/** True once `shutdown()` has started. A parked execution is then removed instead of retained for resume. */
	private isDraining = false;

	/** Set at a worker's drain deadline. A sub-workflow then must not start. */
	private refusingNewInProcessExecutions = false;

	constructor(
		private readonly logger: Logger,
		private readonly executionRepository: ExecutionRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly concurrencyControl: ConcurrencyControlService,
		private readonly eventService: EventService,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly unsavedManualExecutionService: UnsavedManualExecutionService,
		private readonly executionCancelService: ExecutionCancelService,
	) {}

	has(executionId: string) {
		return this.activeExecutions[executionId] !== undefined;
	}

	/**
	 * Creates the row of a run that starts and registers it. The run must hold its admission token.
	 * `onInserted` runs before other processes can see the row (see `CreateExecutionOptions`).
	 */
	async addNewRun(
		executionData: IWorkflowExecutionDataProcess,
		admission: PolicyCleared<'executionAdmission'>,
		onInserted?: CreateExecutionOptions['onInserted'],
		responseMode?: WebhookResponseMode,
	): Promise<string> {
		return await this.add(
			executionData,
			{
				insert: async (payload, options) =>
					await this.executionPersistence.createForAdmittedRun(
						payload,
						{ policyCleared: admission },
						onInserted ? { ...options, onInserted } : options,
					),
			},
			responseMode,
		);
	}

	/** Claims and registers a run that was admitted when it first started. Inserts no row. */
	async addExistingRun(
		executionData: IWorkflowExecutionDataProcess,
		existingExecution: ResumableExecution,
	): Promise<string> {
		return await this.add(executionData, { existingExecution });
	}

	/** Creates and registers the row of a run that failed before it started, so it needs no admission. */
	async addFailedStart(executionData: IWorkflowExecutionDataProcess): Promise<string> {
		return await this.add(executionData, {
			insert: async (payload, options) =>
				await this.executionPersistence.createRecordWithoutRun(payload, {}, options),
		});
	}

	/**
	 * The account that started a new execution, for the "Started by" of the execution
	 * lists: a person, or the service account of an agent.
	 */
	private async startedBy({
		executionMode: mode,
		executionData: runData,
		userId,
		triggerUserId,
	}: IWorkflowExecutionDataProcess): Promise<Pick<CreateExecutionPayload, 'startedById'>> {
		// A retry copies the run data of the original execution, but its caller starts it.
		const agentRun = mode === 'retry' ? undefined : runData?.parentAgentRun;
		// An inline agent has no account. Its run is still the agent's, not a person's.
		if (agentRun) return { startedById: agentRun.agentServiceAccountId ?? null };

		// A sub-execution is run by whoever ran its parent.
		const parentId = mode === 'integrated' ? runData?.parentExecution?.executionId : undefined;
		if (parentId) {
			// The starter is only shown in the lists, so a failed lookup must not stop the run.
			try {
				const parent = await this.executionRepository.findStartedBy(parentId);
				return { startedById: parent?.startedById ?? null };
			} catch (error) {
				this.logger.warn('Could not find who started the parent execution', {
					parentExecutionId: parentId,
					error: ensureError(error),
				});
				return { startedById: null };
			}
		}

		// A caller that n8n verified: a trigger with n8n user auth, an app visitor, or a user
		// who ran the workflow from the assistant or an MCP client.
		if (triggerUserId) return { startedById: triggerUserId };

		// In other modes, `userId` can be the user who published the workflow, not the
		// one who asked for this run.
		return { startedById: isUserInitiated(mode) ? (userId ?? null) : null };
	}

	private async add(
		executionData: IWorkflowExecutionDataProcess,
		start: NewExecution | { existingExecution: ResumableExecution },
		responseMode?: WebhookResponseMode,
	): Promise<string> {
		let executionStatus: ExecutionStatus = 'insert' in start ? 'new' : 'running';
		const mode = executionData.executionMode;
		const capacityReservation = new ConcurrencyCapacityReservation(this.concurrencyControl);

		// Evaluation executions are already gated instance-wide by the
		// test-runner fan-out, which throttles the shared evaluation
		// concurrency queue before launching each case (see
		// `test-runner.service.ee.ts`). Reserving capacity again here would
		// consume a second slot from the same queue for the same case; once
		// the fan-out fills the queue up to its cap, this nested reservation
		// blocks forever — before `setRunning` runs — leaving the execution
		// stuck at status 'new' with `startedAt` null (TRUST-144). Skip the
		// reservation for evaluation mode; `release()` below is a no-op when
		// nothing was reserved.
		const shouldReserveCapacity = mode !== 'evaluation';
		const shouldActivateInBackground = responseMode === 'onReceived' && 'insert' in start;

		let tempReservationId: string | undefined;

		let executionId: string;

		try {
			// For onReceived webhooks, atomically reserve a slot in activationPromises before DB operations
			// to prevent TOCTOU race conditions and orphaned DB records.
			if (shouldActivateInBackground) {
				const maxPending = this.executionsConfig.onReceivedWebhookQueueLimit;
				// Use a temporary UUID to reserve the slot
				tempReservationId = uuid();
				this.activationPromises.set(tempReservationId, Promise.resolve());

				if (this.activationPromises.size > maxPending) {
					// Limit exceeded - clean up and reject immediately
					this.activationPromises.delete(tempReservationId);
					throw new AdmissionLimitError();
				}
			}

			if ('insert' in start) {
				const fullExecutionData: CreateExecutionPayload = {
					data: executionData.executionData!,
					mode,
					// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
					finished: false,
					workflowData: executionData.workflowData,
					status: executionStatus,
					workflowId: executionData.workflowData.id,
					retryOf: executionData.retryOf ?? undefined,
					tracingContext: executionData.tracingContext ?? null,
					deduplicationKey: executionData.deduplicationKey,
					...(await this.startedBy(executionData)),
				};

				const workflowId = executionData.workflowData.id;
				if (workflowId !== undefined && isWorkflowIdValid(workflowId)) {
					fullExecutionData.workflowId = workflowId;
				}

				executionId = await start.insert(fullExecutionData, {
					source: executionData.source,
					// On an error workflow run, this is the project of the workflow that failed, not the owner.
					projectId: mode === 'error' ? undefined : executionData.projectId,
				});
				assert(executionId);
				await this.unsavedManualExecutionService.recordStarter(executionId, executionData);

				if (!shouldActivateInBackground) {
					if (shouldReserveCapacity) {
						await capacityReservation.reserve({ mode, executionId });
					}

					if (this.executionsConfig.mode === 'regular') {
						await this.executionRepository.setRunning(executionId);
					}
					executionStatus = 'running';
				}
			} else {
				// Is an existing execution we want to finish so update in DB
				executionId = start.existingExecution.executionId;

				if (shouldReserveCapacity) {
					await capacityReservation.reserve({ mode, executionId });
				}

				const execution: Pick<
					IExecutionDb,
					'id' | 'data' | 'waitTill' | 'status' | 'resumeAttempts'
				> = {
					id: executionId,
					data: executionData.executionData!,
					waitTill: null,
					status: executionStatus,
					resumeAttempts: 0,
				};

				const updateSucceeded = await this.executionPersistence.updateExistingExecution(
					executionId,
					execution,
					// Only claim the execution if it is still in the status the caller expected
					{ requireStatus: start.existingExecution.expectedStatus },
				);

				if (!updateSucceeded) {
					// Another process is already resuming this execution
					throw new ExecutionAlreadyResumingError(executionId);
				}

				if (start.existingExecution.expectedStatus === 'new') {
					await this.executionRepository.setRunning(executionId);
				}
			}
		} catch (error) {
			capacityReservation.release();
			// Clean up temporary reservation if it was created
			if (tempReservationId) {
				this.activationPromises.delete(tempReservationId);
			}
			throw error;
		}

		const resumingExecution = this.activeExecutions[executionId];
		const postExecutePromise = createDeferredPromise<IRun | undefined>();

		const execution: IExecutingWorkflowData = {
			executionData,
			startedAt: resumingExecution?.startedAt ?? new Date(),
			postExecutePromise,
			status: executionStatus,
			responsePromise: resumingExecution?.responsePromise,
			httpResponse: executionData.httpResponse ?? undefined,
		};

		this.activeExecutions[executionId] = execution;

		this.attachCleanupHandlers(executionId, execution, capacityReservation);

		if (shouldActivateInBackground && tempReservationId) {
			const activationCancellationPromise = createDeferredPromise();
			this.activationCancellationPromises.set(executionId, activationCancellationPromise);
			// Replace temporary reservation with actual activation promise
			const activationPromise = this.reserveCapacityAndActivate(
				executionId,
				executionData,
				capacityReservation,
				shouldReserveCapacity,
			)
				.catch((error: unknown) => {
					const executionError = ensureError(error);
					this.responseModes.delete(executionId);
					this.logger.error('Failed to reserve capacity for onReceived execution', {
						executionId,
						error: executionError,
					});
					postExecutePromise.reject(executionError);
					throw executionError;
				})
				.finally(() => {
					this.activationPromises.delete(executionId);
					this.activationCancellationPromises.delete(executionId);
				});
			// Replace temp reservation with real promise using executionId
			this.activationPromises.delete(tempReservationId);
			this.activationPromises.set(executionId, activationPromise);
			// Guard stored promises against unobserved rejections. Callers of
			// waitForActivation() attach their own handlers; this no-op catch
			// only prevents Node's unhandledRejection when nobody waits.
			activationCancellationPromise.promise.catch(() => {});
			activationPromise.catch(() => {});
		}

		this.logger.debug('Execution added', { executionId });

		return executionId;
	}

	/**
	 * Attaches an execution
	 */

	attachWorkflowExecution(
		executionId: string,
		workflowExecution: PCancelable<IRun>,
		options?: { isQueueJob?: boolean },
	) {
		const execution = this.getExecutionOrFail(executionId);
		execution.workflowExecution = workflowExecution;
		execution.isQueueJob = options?.isQueueJob;
	}

	async waitForActivation(executionId: string): Promise<void> {
		const activationPromise = this.activationPromises.get(executionId);
		const cancellationPromise = this.activationCancellationPromises.get(executionId)?.promise;
		await (cancellationPromise
			? Promise.race([activationPromise, cancellationPromise])
			: activationPromise);
	}

	private async reserveCapacityAndActivate(
		executionId: string,
		executionData: IWorkflowExecutionDataProcess,
		capacityReservation: ConcurrencyCapacityReservation,
		shouldReserveCapacity: boolean,
	): Promise<void> {
		const mode = executionData.executionMode;
		if (!this.has(executionId)) {
			return;
		}
		if (shouldReserveCapacity) {
			await capacityReservation.reserve({ mode, executionId });
		}

		if (!this.has(executionId)) {
			capacityReservation.release();
			return;
		}

		try {
			if (this.executionsConfig.mode === 'regular') {
				await this.executionRepository.setRunning(executionId);
			}
			if (this.has(executionId)) {
				this.activeExecutions[executionId].status = 'running';
			}
		} catch (error) {
			if (this.has(executionId)) {
				delete this.activeExecutions[executionId];
			}
			throw error;
		}
	}

	private attachCleanupHandlers(
		executionId: string,
		execution: IExecutingWorkflowData,
		capacityReservation: ConcurrencyCapacityReservation,
	): void {
		void execution.postExecutePromise.promise
			.catch((error) => {
				if (error instanceof ExecutionCancelledError) return;
				this.logger.error('There was an error in the post-execution promise', {
					error,
					executionId,
				});
			})
			.finally(() => {
				capacityReservation.release();
				execution.postExecuteSettled = true;
				const mayResumeHere = !this.isDraining && !this.instanceSettings.isWorker;
				if (execution.status === 'waiting' && mayResumeHere) {
					delete execution.workflowExecution;
				} else if (this.activeExecutions[executionId] === execution) {
					delete this.activeExecutions[executionId];
					this.responseModes.delete(executionId);
					this.logger.debug('Execution removed', { executionId });
				}
			});
	}

	attachResponsePromise(
		executionId: string,
		responsePromise: IDeferredPromise<IExecuteResponsePromiseData>,
	): void {
		this.getExecutionOrFail(executionId).responsePromise = responsePromise;
	}

	resolveResponsePromise(executionId: string, response: IExecuteResponsePromiseData): void {
		const execution = this.activeExecutions[executionId];
		execution?.responsePromise?.resolve(response);
	}

	/** Used for sending a chunk to a streaming response */
	sendChunk(executionId: string, chunkText: StructuredChunk): void {
		const execution = this.activeExecutions[executionId];
		if (execution?.httpResponse) {
			execution?.httpResponse.write(JSON.stringify(chunkText) + '\n');
			execution?.httpResponse.flush();
		}
	}

	/** Cancel the execution promise and reject its post-execution promise. */
	stopExecution(executionId: string, cancellationError: ExecutionCancelledError): void {
		const execution = this.activeExecutions[executionId];
		if (execution === undefined) {
			// There is no execution running with that id
			return;
		}

		this.logger.debug('Cancelling execution', { executionId, reason: cancellationError.reason });
		if (execution.status === 'new') {
			this.concurrencyControl.remove({ mode: execution.executionData.executionMode, executionId });
			this.activationCancellationPromises.get(executionId)?.reject(cancellationError);
		}

		const workflowData = execution.executionData.workflowData;
		this.eventService.emit('execution-cancelled', {
			executionId,
			workflowId: workflowData?.id,
			workflowName: workflowData?.name,
			reason: cancellationError.reason,
		});
		execution.responsePromise?.reject(cancellationError);
		if (execution.status === 'waiting') {
			// A waiting execution will not have a valid workflowExecution or postExecutePromise
			// So we can't rely on the `.finally` on the postExecutePromise for the execution removal
			delete this.activeExecutions[executionId];
			this.responseModes.delete(executionId);
		} else {
			execution.workflowExecution?.cancel();
			execution.postExecutePromise.reject(cancellationError);
		}
		this.logger.debug('Execution cancelled', { executionId });
	}

	/** Resolve the post-execution promise in an execution. */
	finalizeExecution(executionId: string, fullRunData?: IRun) {
		if (!this.has(executionId)) return;
		const execution = this.getExecutionOrFail(executionId);

		// Close response if it exists (for streaming responses)
		if (execution.executionData.httpResponse) {
			try {
				this.logger.debug('Closing response for execution', { executionId });
				execution.executionData.httpResponse.end();
			} catch (error) {
				this.logger.error('Error closing streaming response', {
					executionId,
					error: ensureError(error).message,
				});
			}
		}

		execution.postExecutePromise.resolve(fullRunData);
		this.logger.debug('Execution finalized', { executionId });
	}

	/** Resolve the response promise in an execution. */
	resolveExecutionResponsePromise(executionId: string) {
		// TODO: This should probably be refactored.
		// The reason for adding this method is that the Form node works in 'responseNode' mode
		// and expects the next Form to 'sendResponse' to redirect to the current Form node.
		// Resolving responsePromise here is needed to complete the redirection chain; otherwise, a manual reload will be required.

		if (!this.has(executionId)) return;
		const execution = this.getExecutionOrFail(executionId);

		if (execution.status !== 'waiting' && execution?.responsePromise) {
			execution.responsePromise.resolve(EXECUTION_ENDED_WITHOUT_RESPONSE);
			this.logger.debug('Execution response promise cleaned', { executionId });
		}
	}

	/**
	 * Returns a promise which will resolve with the data of the execution with the given id
	 */
	async getPostExecutePromise(executionId: string): Promise<IRun | undefined> {
		return await this.getExecutionOrFail(executionId).postExecutePromise.promise;
	}

	/**
	 * Returns all the currently active executions
	 */
	getActiveExecutions(): IExecutionsCurrentSummary[] {
		const returnData: IExecutionsCurrentSummary[] = [];

		let data;

		for (const id of Object.keys(this.activeExecutions)) {
			data = this.activeExecutions[id];
			returnData.push({
				id,
				retryOf: data.executionData.retryOf ?? undefined,
				startedAt: data.startedAt,
				mode: data.executionData.executionMode,
				workflowId: data.executionData.workflowData.id,
				status: data.status,
			});
		}

		return returnData;
	}

	getRunningExecutionIds(): string[] {
		// An enqueued execution runs as a Bull job, which the queue drain tracks, so this only returns executions this process runs outside the queue.
		return Object.keys(this.activeExecutions).filter(
			(executionId) =>
				this.activeExecutions[executionId].status === 'running' &&
				!this.activeExecutions[executionId].isQueueJob,
		);
	}

	/** Sizes of the in-memory collections, for diagnostics and tests. */
	getDiagnosticCounts() {
		return {
			executions: Object.keys(this.activeExecutions).length,
			responseModes: this.responseModes.size,
		};
	}

	/**
	 * @param writeDeadlineMs - How long to wait for the cancelled status to be recorded.
	 *   Pass what the caller's own shutdown window can still afford.
	 */
	async cancelRunningExecutions(
		writeDeadlineMs = DEFAULT_CANCEL_WRITE_TIMEOUT_MS,
	): Promise<string[]> {
		// An execution is registered before its workflow execution is attached. To
		// cancel inside that window records the execution as failed, not cancelled.
		const executionIds = this.getRunningExecutionIds().filter(
			(executionId) => this.activeExecutions[executionId].workflowExecution !== undefined,
		);

		if (executionIds.length === 0) return executionIds;

		// Stop the engines before the write, so that no node runs while the write waits. A
		// stopped engine also saves itself as canceled, and each save applies only while the
		// execution is still running, so whichever save comes first records the cancellation.
		for (const executionId of executionIds) {
			this.stopExecution(executionId, new SystemShutdownExecutionCancelledError(executionId));
		}

		// The engine's own save is fire-and-forget, so wait for this one before shutdown goes on.
		await this.recordAsCancelled(executionIds, writeDeadlineMs);

		return executionIds;
	}

	/**
	 * Refuse every sub-workflow that starts from now on, before its first node runs.
	 * A draining worker calls this at its deadline, because a parent run can still start sub-workflows.
	 */
	refuseNewInProcessExecutions() {
		this.refusingNewInProcessExecutions = true;
	}

	isRefusingNewInProcessExecutions() {
		return this.refusingNewInProcessExecutions;
	}

	/** Record executions as cancelled, bounded so a stalling database cannot hold up shutdown. */
	private async recordAsCancelled(executionIds: string[], writeDeadlineMs: number) {
		let timeout: NodeJS.Timeout | undefined;

		try {
			await Promise.race([
				(async () => {
					const { recorded } = await this.executionCancelService.markAsCanceled(executionIds, [
						'running',
					]);
					await recorded;
				})(),
				new Promise<never>((_, reject) => {
					timeout = setTimeout(
						() => reject(new OperationalError('Timed out writing the cancelled status')),
						writeDeadlineMs,
					);
				}),
			]);
		} catch (error) {
			this.logger.error(
				`Failed to record ${executionIds.length} cancelled executions: ${ensureError(error).message}`,
				{ executionIds },
			);
		} finally {
			clearTimeout(timeout);
		}
	}

	setStatus(executionId: string, status: ExecutionStatus) {
		this.getExecutionOrFail(executionId).status = status;
	}

	getStatus(executionId: string): ExecutionStatus {
		return this.getExecutionOrFail(executionId).status;
	}

	setResponseMode(executionId: string, responseMode: WebhookResponseMode): void {
		this.responseModes.set(executionId, responseMode);
	}

	getResponseMode(executionId: string): WebhookResponseMode | undefined {
		return this.responseModes.get(executionId);
	}

	/**
	 * Wait for all active executions to finish.
	 *
	 * A parked (waiting) execution keeps its entry so a resume can answer its original caller.
	 * No resume happens during a drain, so a parked entry is dropped as soon as its run has
	 * stopped writing: here for entries parked before the drain, and in the settle handler
	 * for entries that park while the drain waits.
	 */
	async shutdown(cancelAll = false) {
		this.isDraining = true;
		const isRegularMode = this.executionsConfig.mode === 'regular';

		const isWorker = this.instanceSettings.instanceType === 'worker';
		let executionIds = Object.keys(this.activeExecutions);
		const toCancel: string[] = [];
		for (const executionId of executionIds) {
			const execution = this.activeExecutions[executionId];
			const { status, isQueueJob, postExecuteSettled } = execution;
			const isParked = status === 'waiting' && postExecuteSettled === true;
			if (isRegularMode && cancelAll) {
				this.stopExecution(executionId, new SystemShutdownExecutionCancelledError(executionId));
				toCancel.push(executionId);
			} else if (status === 'new') {
				// Reject the post-execute promise so that attachCleanupHandlers fires
				// (releasing any reserved capacity), remove a pending reservation, and any caller of
				// getPostExecutePromise() is unblocked rather than hung forever.
				// Note: The postExecutePromise from createDeferredPromise is idempotent on
				// double-settle, so rejecting it again in the activation catch path is safe.
				const shutdownError = new SystemShutdownExecutionCancelledError(executionId);
				this.concurrencyControl.remove({ mode: execution.executionData.executionMode, executionId });
				execution.postExecutePromise.reject(shutdownError);
				this.activationCancellationPromises.get(executionId)?.reject(shutdownError);
				// The .finally() in attachCleanupHandlers will remove the entry from
				// activeExecutions once the rejection propagates; we do not delete here.
			} else if (isParked || (isWorker && isQueueJob)) {
				// A parked execution or a queued worker job cannot resume during shutdown.
				delete this.activeExecutions[executionId];
			}
		}

		await this.concurrencyControl.removeAll(toCancel);

		if (isRegularMode) {
			// removal of active executions will no longer release capacity back,
			// so that throttled executions cannot resume during shutdown
			this.concurrencyControl.disable();
		}

		let count = 0;
		executionIds = Object.keys(this.activeExecutions);
		while (executionIds.length !== 0) {
			if (count++ % 4 === 0) {
				this.logger.info(`Waiting for ${executionIds.length} active executions to finish...`);
			}

			await sleep(500);
			if (isWorker) {
				for (const [executionId, { isQueueJob }] of Object.entries(this.activeExecutions)) {
					if (isQueueJob) delete this.activeExecutions[executionId];
				}
			}
			executionIds = Object.keys(this.activeExecutions);
		}
	}

	getExecutionOrFail(executionId: string): IExecutingWorkflowData {
		const execution = this.activeExecutions[executionId];
		if (!execution) {
			throw new ExecutionNotFoundError(executionId);
		}
		return execution;
	}
}
