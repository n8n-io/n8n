import type { ManualRunResponse } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	EventService,
	InstanceWriteAccessService,
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { GlobalConfig, WorkflowsConfig } from '@n8n/config';
import type {
	Project,
	User,
	CreateExecutionPayload,
	WorkflowEntity,
	OperationContext,
	PollLeaseFence,
} from '@n8n/db';
import { TransactionRunner, WorkflowRepository } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { LeaseFence } from '@n8n/leases';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Response } from 'express';
import {
	DirectedGraph,
	ErrorReporter,
	ExecutionContextService,
	anyReachableRootHasRunData,
	collectAllowedBinaryDataIds,
	filterBinaryDataIds,
} from 'n8n-core';
import type {
	IExecuteData,
	IExecuteResponsePromiseData,
	INode,
	INodeExecutionData,
	IPinData,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	WorkflowExecuteMode,
	IWorkflowExecutionDataProcess,
	IWorkflowExecutionTelemetryMetadata,
	IWorkflowBase,
	IDataObject,
	PollCursor,
} from 'n8n-workflow';
import {
	BINARY_MODE_COMBINED,
	SubworkflowOperationError,
	Workflow,
	createRunExecutionData,
} from 'n8n-workflow';

import { ExecutionAlreadyResumingError } from '@/errors/execution-already-resuming.error';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';
import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import { ConflictError, ForbiddenError, OperationalError, UnexpectedError } from '@n8n/errors';
import { ExecutionCrashService } from '@/executions/execution-crash.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { FailedRunFactory } from '@/executions/failed-run-factory';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { IWorkflowErrorData } from '@/interfaces';
import { NodeTypes } from '@/node-types';
import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { OwnershipService } from '@/services/ownership.service';
import type { RegisterWebhooksOptions } from '@/webhooks/test-webhooks';
import { TestWebhooks } from '@/webhooks/test-webhooks';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowRunner } from '@/workflow-runner';
import { EngineV2ActiveTriggers } from '@/workflows/triggers/engine-v2-active-triggers';
import { PollCursorService } from '@/workflows/triggers/poll-cursor.service';
import { getWorkflowProjectDetailsSafe } from '@/workflows/utils';

import type { WorkflowRequest } from '@/workflows/workflow.request';

export const TRIGGER_EVENT_REQUIRED_MESSAGE =
	'The run data does not reach the destination node from a trigger, and the trigger needs an ' +
	'external event to start. Pin data on the trigger. Or add run data for a trigger node ' +
	'that comes before the destination node to `runData`.';

@Service()
export class WorkflowExecutionService {
	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly workflowRepository: WorkflowRepository,
		private readonly nodeTypes: NodeTypes,
		private readonly testWebhooks: TestWebhooks,
		private readonly workflowRunner: WorkflowRunner,
		private readonly globalConfig: GlobalConfig,
		private readonly subworkflowPolicyChecker: SubworkflowPolicyChecker,
		private readonly failedRunFactory: FailedRunFactory,
		private readonly eventService: EventService,
		private readonly ownershipService: OwnershipService,
		private readonly executionContextService: ExecutionContextService,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly workflowPublishedDataService: WorkflowPublishedDataService,
		private readonly pollCursorService: PollCursorService,
		private readonly executionCrashService: ExecutionCrashService,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
		private readonly transactionRunner: TransactionRunner,
		private readonly engineV2ActiveTriggers: EngineV2ActiveTriggers,
	) {}

	async runWorkflow(
		workflowData: IWorkflowBase,
		node: INode,
		data: INodeExecutionData[][],
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
		deduplicationKey?: string,
		callerAwaitsOutcome: IWorkflowExecutionDataProcess['callerAwaitsOutcome'] = 'none',
	) {
		const binaryDataAccess =
			workflowData.settings?.engineType === 'v2'
				? []
				: await collectAllowedBinaryDataIds(
						data.flat(),
						additionalData.binaryDataAccess,
						workflowData,
					);
		const nodeExecutionStack: IExecuteData[] = [
			{
				node,
				data: {
					main: data,
				},
				source: null,
			},
		];

		const executionData = createRunExecutionData({
			binaryDataAccess,
			executionData: {
				nodeExecutionStack,
			},
		});

		const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflowData.id,
		);

		// Start the workflow
		const runData: IWorkflowExecutionDataProcess = {
			...(binaryDataAccess.length > 0 ? { binaryDataAccess } : {}),
			userId: additionalData.userId,
			executionMode: mode,
			executionData,
			workflowData,
			deduplicationKey,
			projectId,
			projectName,
			projectType,
			callerAwaitsOutcome,
		};

		return await this.workflowRunner.run(runData, true, undefined, undefined, responsePromise);
	}

	/**
	 * Starts an execution for polled items, committing its row in the same transaction
	 * as the poll's cursor advance. A refused run advances the cursor alone, unless the poll is bounded.
	 */
	async runPolledWorkflow(
		workflowData: IWorkflowBase,
		node: INode,
		data: INodeExecutionData[][],
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		cursor: PollCursor,
		responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
		fence?: PollLeaseFence,
		callerAwaitsOutcome: IWorkflowExecutionDataProcess['callerAwaitsOutcome'] = 'none',
		pollIsBounded = false,
	): Promise<string | undefined> {
		const binaryDataAccess =
			workflowData.settings?.engineType === 'v2'
				? []
				: await collectAllowedBinaryDataIds(
						data.flat(),
						additionalData.binaryDataAccess,
						workflowData,
					);
		const nodeExecutionStack: IExecuteData[] = [
			{
				node,
				data: {
					main: data,
				},
				source: null,
			},
		];

		const executionData = createRunExecutionData({
			binaryDataAccess,
			executionData: {
				nodeExecutionStack,
			},
		});

		const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflowData.id,
		);

		const runData: IWorkflowExecutionDataProcess = {
			...(binaryDataAccess.length > 0 ? { binaryDataAccess } : {}),
			userId: additionalData.userId,
			executionMode: mode,
			executionData,
			workflowData,
			projectId,
			projectName,
			projectType,
			callerAwaitsOutcome,
		};

		// Mask the trigger items before the payload is committed, so the persisted row
		// never holds raw header data. `run` below establishes the context again, which
		// early-exits once it is in place.
		const establishContextError = await this.workflowRunner.establishContextForPersistence(runData);

		if (establishContextError) {
			this.errorReporter.error(establishContextError, { shouldBeLogged: false });
			this.logger.error('Failed to prepare a polled execution, so its cursor was not committed', {
				workflowId: workflowData.id,
				nodeName: node.name,
				error: establishContextError,
			});

			responsePromise?.reject(ensureError(establishContextError));

			return undefined;
		}

		let admission: PolicyCleared<'executionAdmission'>;
		try {
			({ admission } = await this.workflowRunner.prepareNewExecution(runData, true));
		} catch (error) {
			if (error instanceof PreExecuteBlockedError) {
				const policyRefusal = isPolicyRefusal(error.cause);
				const level = policyRefusal ? 'debug' : 'error';
				this.logger[level]('Blocked a polled execution before its row was committed', {
					workflowId: workflowData.id,
					nodeName: node.name,
					pollIsBounded,
					error: error.cause,
				});

				responsePromise?.reject(error.cause);

				if (!pollIsBounded) {
					const committed = await this.pollCursorService.commitCursorOnly({
						workflowId: workflowData.id,
						nodeId: node.id,
						cursor,
						fence,
					});
					if (!committed) {
						this.logger.warn(
							'Poll cursor commit skipped after a blocked execution: the poll no longer holds its lease',
							{ workflowId: workflowData.id, nodeId: node.id, nodeName: node.name },
						);
					} else if (policyRefusal) {
						this.logger.info(
							`Skipped poll items after a policy refusal (workflowId=${workflowData.id}, nodeId=${node.id})`,
							{ workflowId: workflowData.id, nodeId: node.id, nodeName: node.name },
						);
					}
				}

				return undefined;
			}

			throw error;
		}

		const payload: CreateExecutionPayload = {
			data: executionData,
			mode,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
			finished: false,
			workflowData,
			status: 'new',
			workflowId: workflowData.id,
			retryOf: runData.retryOf ?? undefined,
			tracingContext: runData.tracingContext ?? null,
		};

		const commitResult = await this.pollCursorService.commitWithExecution({
			workflowId: workflowData.id,
			nodeId: node.id,
			cursor,
			payload,
			projectId,
			fence,
			admission,
		});

		if (commitResult === null) {
			this.logger.debug('Poll cursor commit skipped: the poll no longer holds its lease', {
				workflowId: workflowData.id,
				nodeId: node.id,
				nodeName: node.name,
			});
			responsePromise?.reject(
				new OperationalError('Poll cursor commit skipped: the poll no longer holds its lease'),
			);
			return undefined;
		}

		const { executionId } = commitResult;

		// The row was committed at `new`; `expectedStatus` claims it and moves it to
		// running, so a concurrent starter cannot run it a second time.
		try {
			await this.workflowRunner.run(
				runData,
				false,
				undefined,
				{ executionId, expectedStatus: 'new' },
				responsePromise,
			);
		} catch (error) {
			if (error instanceof ExecutionAlreadyResumingError) {
				this.logger.debug('Polled execution was already claimed, leaving it to its owner', {
					executionId,
				});
			} else {
				await this.crashFailedCommittedExecution(executionId, error, responsePromise);
			}
		}

		return executionId;
	}

	/**
	 * Starts an execution for a leased trigger, committing its row in the same transaction
	 * that checks the lease. A trigger that no longer holds its lease starts nothing and is refused.
	 * Engine v2 starts skip the lease check.
	 */
	async runFencedWorkflow(
		fence: LeaseFence<OperationContext>,
		workflowData: IWorkflowBase,
		node: INode,
		data: INodeExecutionData[][],
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
		deduplicationKey?: string,
		callerAwaitsOutcome: IWorkflowExecutionDataProcess['callerAwaitsOutcome'] = 'none',
	): Promise<string | undefined> {
		// Engine v2 keeps no control-plane execution row, so there is no row to commit with the lease check.
		if (this.engineV2ActiveTriggers.handles(workflowData, mode)) {
			return await this.runWorkflow(
				workflowData,
				node,
				data,
				additionalData,
				mode,
				responsePromise,
				deduplicationKey,
				callerAwaitsOutcome,
			);
		}

		const binaryDataAccess = await collectAllowedBinaryDataIds(
			data.flat(),
			additionalData.binaryDataAccess,
			workflowData,
		);
		const nodeExecutionStack: IExecuteData[] = [
			{
				node,
				data: {
					main: data,
				},
				source: null,
			},
		];

		const executionData = createRunExecutionData({
			binaryDataAccess,
			executionData: {
				nodeExecutionStack,
			},
		});

		const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflowData.id,
		);

		const runData: IWorkflowExecutionDataProcess = {
			...(binaryDataAccess.length > 0 ? { binaryDataAccess } : {}),
			userId: additionalData.userId,
			executionMode: mode,
			executionData,
			workflowData,
			deduplicationKey,
			projectId,
			projectName,
			projectType,
			callerAwaitsOutcome,
		};

		const establishContextError = await this.workflowRunner.establishContextForPersistence(runData);

		if (establishContextError) {
			this.errorReporter.error(establishContextError, { shouldBeLogged: false });
			this.logger.error('Failed to prepare a leased trigger execution, so it was not committed', {
				workflowId: workflowData.id,
				nodeName: node.name,
				error: establishContextError,
			});

			const error = ensureError(establishContextError);
			responsePromise?.reject(error);

			throw error;
		}

		let admission: PolicyCleared<'executionAdmission'>;
		try {
			({ admission } = await this.workflowRunner.prepareNewExecution(runData, true));
		} catch (error) {
			if (error instanceof PreExecuteBlockedError) {
				this.logger.error('Blocked a leased trigger execution before its row was committed', {
					workflowId: workflowData.id,
					nodeName: node.name,
					error: error.cause,
				});

				responsePromise?.reject(error.cause);

				throw error.cause;
			}

			throw error;
		}

		const payload: CreateExecutionPayload = {
			data: executionData,
			mode,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
			finished: false,
			workflowData,
			status: 'new',
			workflowId: workflowData.id,
			deduplicationKey,
		};

		const afterCommit: Array<() => Promise<void>> = [];
		const executionId = await this.transactionRunner.run({}, async (ctx) => {
			if (!(await fence.isHeld(ctx))) return null;

			return await this.executionPersistence.createForAdmittedRun(
				payload,
				{ ...ctx, policyCleared: admission },
				{ projectId, deferUntilCommitted: (task) => afterCommit.push(task) },
			);
		});
		for (const task of afterCommit) await task();

		if (executionId === null) {
			const error = new LeasedTriggerStartRefusedError();
			responsePromise?.reject(error);

			throw error;
		}

		try {
			await this.workflowRunner.run(
				runData,
				true,
				undefined,
				{ executionId, expectedStatus: 'new' },
				responsePromise,
			);
		} catch (error) {
			if (error instanceof ExecutionAlreadyResumingError) {
				this.logger.debug('Leased trigger execution was already claimed, leaving it to its owner', {
					executionId,
				});
			} else {
				await this.crashFailedCommittedExecution(executionId, error, responsePromise);
			}
		}

		return executionId;
	}

	/**
	 * Starts a polled execution on engine v2, then advances the cursor.
	 *
	 * The v2 path keeps no control-plane execution row, so the cursor cannot
	 * commit in the same transaction as the run the way {@link runPolledWorkflow}
	 * does. It commits after the data plane confirms the run started instead: a
	 * crash between the two calls can duplicate a poll, never lose one.
	 * TODO(CAT-4078): add a dedup key once `StartExecutionRequest` supports one.
	 */
	async runPolledWorkflowV2(
		workflowData: IWorkflowBase,
		node: INode,
		data: INodeExecutionData[][],
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		cursor: PollCursor,
		responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
		fence?: PollLeaseFence,
	): Promise<string> {
		const executionId = await this.runWorkflow(
			workflowData,
			node,
			data,
			additionalData,
			mode,
			responsePromise,
		);

		const committed = await this.pollCursorService.commitCursorOnly({
			workflowId: workflowData.id,
			nodeId: node.id,
			cursor,
			fence,
		});

		if (!committed) {
			// The run already started; the lease loss only means a concurrent
			// poller may repeat the same window, not that anything was lost.
			this.logger.warn(
				'Poll cursor commit skipped after its execution already started: the poll no longer holds its lease',
				{ workflowId: workflowData.id, nodeId: node.id, nodeName: node.name, executionId },
			);
		}

		return executionId;
	}

	/**
	 * Marks a committed row that failed to start as crashed, so it does not sit at
	 * `new` indefinitely.
	 */
	private async crashFailedCommittedExecution(
		executionId: string,
		error: unknown,
		responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
	): Promise<void> {
		this.errorReporter.error(error, { executionId, shouldBeLogged: false });
		this.logger.error('Failed to start a committed execution', {
			executionId,
			error,
		});

		responsePromise?.reject(ensureError(error));

		await this.executionCrashService.markAsCrashed(executionId, 'start-failure');
	}

	private isDestinationNodeATrigger(destinationNode: string, workflow: IWorkflowBase) {
		const node = workflow.nodes.find((n) => n.name === destinationNode);

		if (node === undefined) {
			return false;
		}

		const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);

		return nodeType.description.group.includes('trigger');
	}

	private async assertNoTriggerEventNeeded(webhookOptions: RegisterWebhooksOptions) {
		const needsTriggerEvent = await this.testWebhooks.needsTriggerEvent({
			additionalData: webhookOptions.additionalData,
			destinationNode: webhookOptions.destinationNode,
			triggerToStartFrom: webhookOptions.triggerToStartFrom,
			workflowEntity: webhookOptions.workflowEntity,
		});

		if (needsTriggerEvent) {
			throw new ConflictError(TRIGGER_EVENT_REQUIRED_MESSAGE);
		}
	}

	async executeManually({
		workflowData,
		payload,
		user,
		pushRef,
		n8nAuthCookie,
		waitForWebhook = true,
		telemetryMetadata,
	}: {
		workflowData: IWorkflowBase;
		payload: WorkflowRequest.ManualRunPayload;
		user: User;
		pushRef?: string;
		n8nAuthCookie?: string;
		waitForWebhook?: boolean;
		telemetryMetadata?: IWorkflowExecutionTelemetryMetadata;
	}): Promise<ManualRunResponse> {
		this.assertManualExecutionAllowed();

		// Check whether this workflow is active.
		const workflowIsActive = await this.workflowRepository.isActive(workflowData.id);

		// For manual testing always set to not active
		workflowData.active = false;
		workflowData.activeVersionId = null;

		// The pinData column is nullable, but the engine expects `undefined` for
		// "no pinned data". A NULL fails the partial execution when it looks up pinned data.
		workflowData.pinData ??= undefined;

		// The UI can send runData alongside triggerToStartFrom, but a trigger
		// means a full run, so stale runData must not demote it to a partial
		// execution. ManualRunDto already strips it for endpoint traffic; this
		// keeps the same precedence for direct callers.
		// TODO: Remove once the FE stops sending it (CAT-1808)
		if ('triggerToStartFrom' in payload && payload.triggerToStartFrom !== undefined) {
			Reflect.deleteProperty(payload, 'runData');
		}

		let data: IWorkflowExecutionDataProcess | undefined;

		// Case 1: Partial execution to a destination node, and we have enough runData to start the execution.
		if (isPartialExecution(payload)) {
			if (this.partialExecutionFulfilsPreconditions(workflowData, payload)) {
				data = {
					destinationNode: payload.destinationNode,
					executionMode: 'manual',
					runData: payload.runData,
					pinData: workflowData.pinData,
					pushRef,
					workflowData,
					userId: user.id,
					dirtyNodeNames: payload.dirtyNodeNames,
					agentRequest: payload.agentRequest,
				};
			} else {
				payload = upgradeToFullManualExecutionFromUnknownTrigger(payload);
			}
		}

		// Case 2: Full execution from a known trigger.
		if (isFullExecutionFromKnownTrigger(payload)) {
			// We must always register the webhook - even when the Chat Trigger has
			// pinned data – because the chat SDK will POST the message to it.
			if (payload.chatSessionId || triggerHasNoPinnedData(workflowData, payload)) {
				const webhookOptions: RegisterWebhooksOptions = {
					userId: user.id,
					workflowEntity: workflowData,
					additionalData: await WorkflowExecuteAdditionalData.getBase({
						userId: user.id,
						workflowId: workflowData.id,
					}),
					pushRef,
					triggerToStartFrom: payload.triggerToStartFrom,
					destinationNode: payload.destinationNode,
					chatSessionId: payload.chatSessionId,
					workflowIsActive,
					n8nAuthCookie,
				};

				if (!waitForWebhook) {
					await this.assertNoTriggerEventNeeded(webhookOptions);
				} else {
					const { nodeNames, formTestUrls } =
						await this.testWebhooks.registerWebhooks(webhookOptions);

					if (nodeNames.length > 0) {
						return { waitingForWebhook: true, formTestUrls };
					}
				}
			}

			data = {
				executionMode: 'manual',
				pinData: workflowData.pinData,
				pushRef,
				workflowData,
				userId: user.id,
				triggerToStartFrom: payload.triggerToStartFrom,
				agentRequest: payload.agentRequest,
				destinationNode: payload.destinationNode,
			};
		}

		// Case 3: Full execution from an unknown trigger.
		if (isFullExecutionFromUnknownTrigger(payload)) {
			const pinnedTrigger = this.selectPinnedTrigger(
				workflowData,
				payload.destinationNode.nodeName,
				workflowData.pinData ?? {},
			);

			if (pinnedTrigger === undefined) {
				const webhookOptions: RegisterWebhooksOptions = {
					userId: user.id,
					workflowEntity: workflowData,
					additionalData: await WorkflowExecuteAdditionalData.getBase({
						userId: user.id,
						workflowId: workflowData.id,
					}),
					pushRef,
					destinationNode: payload.destinationNode,
					workflowIsActive,
					n8nAuthCookie,
				};

				if (!waitForWebhook) {
					await this.assertNoTriggerEventNeeded(webhookOptions);
				} else {
					const { nodeNames, formTestUrls } =
						await this.testWebhooks.registerWebhooks(webhookOptions);

					if (nodeNames.length > 0) {
						return { waitingForWebhook: true, formTestUrls };
					}
				}
			}

			data = {
				executionMode: 'manual',
				pinData: workflowData.pinData,
				pushRef,
				workflowData,
				userId: user.id,
				agentRequest: payload.agentRequest,
				destinationNode: payload.destinationNode,
				triggerToStartFrom: pinnedTrigger ? { name: pinnedTrigger.name } : undefined,
			};
		}

		if (data) {
			const usesEngineV2 = workflowData.settings?.engineType === 'v2';
			if (!usesEngineV2) {
				const binaryItems = [
					...Object.values(data.pinData ?? {}).flatMap((items) => items ?? []),
					...Object.values(data.runData ?? {})
						.flatMap((runs) => runs ?? [])
						.flatMap((run) => run.data?.main ?? [])
						.flatMap((items) => items ?? []),
					...(data.triggerToStartFrom?.data?.data?.main ?? []).flatMap((items) => items ?? []),
				];
				const accessService = Container.get(BinaryDataAccessService);
				const binaryDataAccess = await filterBinaryDataIds(
					binaryItems,
					workflowData.settings?.binaryMode === BINARY_MODE_COMBINED,
					async (binaryDataId) => await accessService.hasReadAccess(user, binaryDataId),
				);
				if (binaryDataAccess.length > 0) data.binaryDataAccess = binaryDataAccess;
			}

			const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
				this.ownershipService,
				workflowData.id,
			);
			data.projectId = projectId;
			data.projectName = projectName;
			data.projectType = projectType;

			if (telemetryMetadata) {
				data.telemetryMetadata = telemetryMetadata;
			}

			data.encryptedRunnerIdentity = n8nAuthCookie
				? await this.executionContextService.buildManualExecutionCredentials(n8nAuthCookie)
				: undefined;

			/**
			 * Historically, manual executions in scaling mode ran in the main process,
			 * so some execution details were never persisted in the database.
			 *
			 * Currently, manual executions in scaling mode are offloaded to workers,
			 * so we persist all details to give workers full access to them.
			 */
			if (data.executionMode === 'manual' && this.globalConfig.executions.mode === 'queue') {
				data.executionData = createRunExecutionData({
					binaryDataAccess: data.binaryDataAccess,
					startData: {
						startNodes: data.startNodes,
						destinationNode: data.destinationNode,
					},
					resultData: {
						pinData: data.pinData,
						// Set this to null so `createRunExecutionData` doesn't initialize it.
						// Otherwise this would be treated as a partial execution.
						runData: data.runData ?? null,
					},
					manualData: {
						userId: data.userId,
						dirtyNodeNames: data.dirtyNodeNames,
						triggerToStartFrom: data.triggerToStartFrom,
						// A run of a single tool node needs this to reach the worker, or the
						// tool runs on empty arguments.
						agentRequest: data.agentRequest,
						source: data.source,
					},
					// Set this to null so `createRunExecutionData` doesn't initialize it.
					// Otherwise this would be treated as a resumed execution after waiting.
					executionData: null,
				});
			}

			const executionId = await this.workflowRunner.run(data);
			return { executionId };
		}

		throw new UnexpectedError('`executeManually` was called with an unexpected payload', {
			extra: { payload },
		});
	}

	async executeChatWorkflow(
		user: User,
		workflowData: IWorkflowBase,
		executionData: IRunExecutionData,
		httpResponse?: Response,
		streamingEnabled?: boolean,
		executionMode: WorkflowExecuteMode = 'chat',
		pushRef?: string,
	) {
		const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflowData.id,
		);

		const data: IWorkflowExecutionDataProcess = {
			userId: user.id,
			// The user is signed in to n8n. A workflow agent runs in `webhook` mode, where
			// `userId` alone does not record who started the run.
			triggerUserId: user.id,
			executionMode,
			workflowData,
			executionData,
			streamingEnabled,
			httpResponse,
			pushRef,
			projectId,
			projectName,
			projectType,
		};

		const executionId = await this.workflowRunner.run(data, undefined, true);

		this.eventService.emit('workflow-executed', {
			user: { id: user.id },
			workflowId: workflowData.id,
			workflowName: workflowData.name,
			executionId,
			projectId,
			projectName,
			source: 'chat',
		});

		return {
			executionId,
		};
	}

	/**
	 * Loads the workflow to run as an error workflow, with its production
	 * nodes/connections applied. Returns `null` (after logging) when the workflow
	 * cannot be found or has no published/active version.
	 */
	private async loadErrorWorkflowData(
		workflowId: string,
		callerLabel: string,
	): Promise<WorkflowEntity | null> {
		const notActiveError = `Calling Error Workflow for "${callerLabel}". Workflow "${workflowId}" is not active and cannot be executed`;

		// Load the workflow with its production version in a single query, using
		// the published nodes/connections for execution rather than the draft.
		if (this.workflowsConfig.useWorkflowPublicationService) {
			// Behind the flag, the published version comes from the
			// workflow_published_version mapping. A null result means the workflow
			// has no published version (not found or not published) — not active.
			const publishedData =
				await this.workflowPublishedDataService.getPublishedWorkflowData(workflowId);
			if (publishedData === null) {
				this.logger.error(notActiveError, { workflowId });
				return null;
			}
			const workflowData = publishedData.workflow;
			workflowData.nodes = publishedData.publishedVersion.nodes;
			workflowData.connections = publishedData.publishedVersion.connections;
			workflowData.settings = this.workflowVersionedSettings.forPublishedRun(
				workflowData.settings,
				publishedData.publishedVersion,
			);
			return workflowData;
		}

		const loaded = await this.workflowRepository.get(
			{ id: workflowId },
			{ relations: ['activeVersion'] },
		);
		if (loaded === null) {
			this.logger.error(
				`Calling Error Workflow for "${callerLabel}". Could not find workflow "${workflowId}"`,
				{ workflowId },
			);
			return null;
		}
		if (loaded.activeVersion === null) {
			this.logger.error(notActiveError, { workflowId });
			return null;
		}
		loaded.nodes = loaded.activeVersion.nodes;
		loaded.connections = loaded.activeVersion.connections;
		loaded.settings = this.workflowVersionedSettings.forPublishedRun(
			loaded.settings,
			loaded.activeVersion,
		);
		return loaded;
	}

	/** Executes an error workflow */
	async executeErrorWorkflow(
		workflowId: string,
		workflowErrorData: IWorkflowErrorData,
		runningProject: Project,
	): Promise<void> {
		// Wrap everything in try/catch to make sure that no errors bubble up and all get caught here
		try {
			const executionMode = 'error';

			const workflowData = await this.loadErrorWorkflowData(
				workflowId,
				String(workflowErrorData.workflow.id ?? ''),
			);
			if (workflowData === null) return;

			const workflowInstance = new Workflow({
				id: workflowId,
				name: workflowData.name,
				nodeTypes: this.nodeTypes,
				nodes: workflowData.nodes,
				connections: workflowData.connections,
				active: true,
				staticData: workflowData.staticData,
				settings: workflowData.settings,
			});

			try {
				const failedNode = workflowErrorData.execution?.lastNodeExecuted
					? workflowInstance.getNode(workflowErrorData.execution?.lastNodeExecuted)
					: undefined;
				await this.subworkflowPolicyChecker.check(
					workflowInstance,
					workflowErrorData.workflow.id!,
					failedNode ?? undefined,
				);
			} catch (error) {
				const initialNode = workflowInstance.getStartNode();
				if (initialNode) {
					const errorWorkflowPermissionError = new SubworkflowOperationError(
						`Another workflow: (ID ${workflowErrorData.workflow.id}) tried to invoke this workflow to handle errors.`,
						"Unfortunately current permissions do not allow this. Please check that this workflow's settings allow it to be called by others",
					);

					// Create a fake execution and save it to DB.
					const fakeExecution = this.failedRunFactory.generateFailedExecutionFromError(
						'error',
						errorWorkflowPermissionError,
						initialNode,
					);
					fakeExecution.data.resultData.failedBeforeStart = 'policy';

					const fullExecutionData: CreateExecutionPayload = {
						data: fakeExecution.data,
						mode: fakeExecution.mode,
						// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
						finished: false,
						stoppedAt: new Date(),
						workflowData,
						waitTill: null,
						status: fakeExecution.status,
						workflowId: workflowData.id,
					};

					await this.executionPersistence.createRecordWithoutRun(fullExecutionData);
				}
				this.logger.info('Error workflow execution blocked due to subworkflow settings', {
					erroredWorkflowId: workflowErrorData.workflow.id,
					errorWorkflowId: workflowId,
				});
				return;
			}

			let node: INode;
			let workflowStartNode: INode | undefined;
			const { errorTriggerType } = this.globalConfig.nodes;
			for (const nodeName of Object.keys(workflowInstance.nodes)) {
				node = workflowInstance.nodes[nodeName];
				if (node.type === errorTriggerType) {
					workflowStartNode = node;
				}
			}

			if (workflowStartNode === undefined) {
				this.logger.error(
					`Calling Error Workflow for "${workflowErrorData.workflow.id}". Could not find "${errorTriggerType}" in workflow "${workflowId}"`,
				);
				return;
			}

			const parentExecution =
				workflowErrorData.execution?.id && workflowErrorData.workflow?.id
					? {
							executionId: workflowErrorData.execution.id,
							workflowId: workflowErrorData.workflow.id,
							executionContext: workflowErrorData.execution.executionContext,
							shouldResume: false, // Error workflows must not resume the failed parent workflow
						}
					: undefined;

			// Can execute without webhook so go on
			// Initialize the data of the webhook node
			const nodeExecutionStack: IExecuteData[] = [];
			nodeExecutionStack.push({
				node: workflowStartNode,
				data: {
					main: [
						[
							{
								json: workflowErrorData,
							},
						],
					],
				},
				source: null,
				...(parentExecution && {
					metadata: {
						parentExecution,
					},
				}),
			});

			const runExecutionData = createRunExecutionData({
				executionData: {
					nodeExecutionStack,
				},
				parentExecution,
			});

			const runData: IWorkflowExecutionDataProcess = {
				executionMode,
				executionData: runExecutionData,
				workflowData,
				projectId: runningProject.id,
				projectName: runningProject.name,
			};

			const executionId = await this.workflowRunner.run(runData);

			this.eventService.emit('workflow-executed', {
				workflowId,
				workflowName: workflowData.name,
				executionId,
				projectId: runningProject.id,
				projectName: runningProject.name,
				source: 'error',
			});
		} catch (error) {
			this.errorReporter.error(error);
			this.logger.error(
				// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
				`Calling Error Workflow for "${workflowErrorData.workflow.id}": "${error.message}"`,
				{ workflowId: workflowErrorData.workflow.id },
			);
		}
	}

	/**
	 * Starts a published Error Trigger workflow for a failed agent turn.
	 * Failures stay in the logs: the agent execution is already stored as error.
	 */
	async executeErrorWorkflowFromAgent(
		workflowId: string,
		payload: IDataObject,
		project: Pick<Project, 'id' | 'name'>,
	): Promise<void> {
		try {
			const executionMode = 'error';
			const callerLabel = `agent ${String((payload.agent as IDataObject | undefined)?.id ?? '')}`;

			const workflowData = await this.loadErrorWorkflowData(workflowId, callerLabel);
			if (workflowData === null) return;

			const workflowInstance = new Workflow({
				id: workflowId,
				name: workflowData.name,
				nodeTypes: this.nodeTypes,
				nodes: workflowData.nodes,
				connections: workflowData.connections,
				active: true,
				staticData: workflowData.staticData,
				settings: workflowData.settings,
			});

			try {
				await this.subworkflowPolicyChecker.checkForProject(workflowInstance, project.id);
			} catch (error) {
				this.logger.info('Error workflow execution blocked due to subworkflow settings', {
					agentId: (payload.agent as IDataObject | undefined)?.id,
					errorWorkflowId: workflowId,
					error,
				});
				return;
			}

			let node: INode;
			let workflowStartNode: INode | undefined;
			const { errorTriggerType } = this.globalConfig.nodes;
			for (const nodeName of Object.keys(workflowInstance.nodes)) {
				node = workflowInstance.nodes[nodeName];
				if (node.type === errorTriggerType && !node.disabled) {
					workflowStartNode = node;
				}
			}

			if (workflowStartNode === undefined) {
				this.logger.error(
					`Calling Error Workflow for "${callerLabel}". Could not find "${errorTriggerType}" in workflow "${workflowId}"`,
				);
				return;
			} else if (workflowStartNode.disabled) {
				this.logger.error(
					`Calling Error Workflow for "${callerLabel}". "${errorTriggerType}" node "${workflowStartNode.name}" is disabled in workflow "${workflowId}"`,
				);
				return;
			}

			const nodeExecutionStack: IExecuteData[] = [];
			nodeExecutionStack.push({
				node: workflowStartNode,
				data: {
					main: [
						[
							{
								json: payload,
							},
						],
					],
				},
				source: null,
			});

			const runExecutionData = createRunExecutionData({
				executionData: {
					nodeExecutionStack,
				},
			});

			const runData: IWorkflowExecutionDataProcess = {
				executionMode,
				executionData: runExecutionData,
				workflowData,
				projectId: project.id,
				projectName: project.name,
			};

			const executionId = await this.workflowRunner.run(runData);

			this.eventService.emit('workflow-executed', {
				workflowId,
				workflowName: workflowData.name,
				executionId,
				projectId: project.id,
				projectName: project.name,
				source: 'error',
			});
		} catch (error) {
			this.errorReporter.error(error);
			this.logger.error(
				`Calling Error Workflow for agent failed: "${ensureError(error).message}"`,
				{ workflowId },
			);
		}
	}

	/**
	 * Select the pinned trigger node to use as starter for a manual execution.
	 *
	 * Finds all pinned trigger nodes in the workflow, then returns the first pinned trigger
	 * that is the destination node or one of its parents. Webhook triggers are prioritized over other
	 * trigger types in the sorting order.
	 *
	 * @param workflow The workflow containing the nodes and connections
	 * @param destinationNode The name of the node to find a pinned trigger for
	 * @param pinData Pin data mapping node names to their pinned data
	 * @returns The pinned trigger node if found, undefined otherwise
	 */
	selectPinnedTrigger(
		workflow: IWorkflowBase,
		destinationNode: string,
		pinData: IPinData,
	): INode | undefined {
		const allPinnedTriggers = this.findAllPinnedTriggers(workflow, pinData);

		if (allPinnedTriggers.length === 0) return undefined;

		const destinationAndParents = new Set([
			destinationNode,
			...new Workflow({
				nodes: workflow.nodes,
				connections: workflow.connections,
				active: workflow.activeVersionId !== null,
				nodeTypes: this.nodeTypes,
			}).getParentNodes(destinationNode),
		]);

		const trigger = allPinnedTriggers.find((a) => destinationAndParents.has(a.name));

		return trigger;
	}

	private findAllPinnedTriggers(workflow: IWorkflowBase, pinData?: IPinData) {
		return workflow.nodes
			.filter(
				(node) =>
					!node.disabled &&
					pinData?.[node.name] &&
					['trigger', 'webhook'].some((suffix) => node.type.toLowerCase().endsWith(suffix)) &&
					node.type !== 'n8n-nodes-base.respondToWebhook',
			)
			.sort((a) => (a.type.endsWith('webhook') ? -1 : 1));
	}

	/**
	 * Checks if there is enough run data to run this as a partial execution and
	 * that we're not having the edge case that the destination node itself is a
	 * trigger.
	 */
	private partialExecutionFulfilsPreconditions(
		workflowData: IWorkflowBase,
		payload: WorkflowRequest.PartialManualExecutionToDestinationPayload,
	): boolean {
		// If the destination is a trigger node, we treat it as a full execution.
		if (this.isDestinationNodeATrigger(payload.destinationNode.nodeName, workflowData)) {
			return false;
		}

		// If we have enough run data to reach the destination from a trigger it's a partial execution.
		// Otherwise it's a full execution.
		return anyReachableRootHasRunData(
			DirectedGraph.fromNodesAndConnections(workflowData.nodes, workflowData.connections),
			payload.destinationNode.nodeName,
			payload.runData,
		);
	}

	/** Production triggers still run on a protected instance. Block only user-started manual runs. */
	private assertManualExecutionAllowed() {
		if (this.instanceWriteAccess.isReadOnly()) {
			throw new ForbiddenError(
				'Cannot run workflows manually on a protected instance. This instance is in read-only mode.',
			);
		}
	}
}

/**
 * Type guard to check if payload is a PartialManualExecutionToDestinationPayload.
 *
 * A partial execution payload has both `destinationNode` and `runData`.
 * This indicates execution to a specific node using existing run data.
 */
function isPartialExecution(
	payload: WorkflowRequest.ManualRunPayload,
): payload is WorkflowRequest.PartialManualExecutionToDestinationPayload {
	return (
		'runData' in payload && payload.runData !== undefined && payload.destinationNode !== undefined
	);
}

/**
 * Type guard to check if payload is a FullManualExecutionFromKnownTriggerPayload.
 *
 * A known trigger payload has `triggerToStartFrom` specified but no `runData`.
 * This indicates the user has selected a specific trigger node to start the execution from.
 */
function isFullExecutionFromKnownTrigger(
	payload: WorkflowRequest.ManualRunPayload,
): payload is WorkflowRequest.FullManualExecutionFromKnownTriggerPayload {
	return 'triggerToStartFrom' in payload && payload.triggerToStartFrom !== undefined;
}

/**
 * Type guard to check if payload is a FullManualExecutionFromUnknownTriggerPayload.
 *
 * An unknown trigger payload has a `destinationNode` to work back from,
 * but neither `triggerToStartFrom` nor `runData`.
 * The trigger will need to be determined.
 */
function isFullExecutionFromUnknownTrigger(
	payload: WorkflowRequest.ManualRunPayload,
): payload is WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload {
	if ('triggerToStartFrom' in payload && payload.triggerToStartFrom !== undefined) {
		return false;
	}
	if ('runData' in payload && payload.runData !== undefined) {
		return false;
	}
	return payload.destinationNode !== undefined;
}

function triggerHasNoPinnedData(
	workflowData: IWorkflowBase,
	payload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload,
) {
	return workflowData.pinData?.[payload.triggerToStartFrom.name] === undefined;
}

function upgradeToFullManualExecutionFromUnknownTrigger(
	payload: WorkflowRequest.PartialManualExecutionToDestinationPayload,
): WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload {
	// If the payload has runData or executionData, remove them to convert to full execution.
	return {
		destinationNode: payload.destinationNode,
		agentRequest: payload.agentRequest,
	};
}
