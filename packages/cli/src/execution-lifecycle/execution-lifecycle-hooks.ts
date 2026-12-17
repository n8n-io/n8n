import { Logger } from '@n8n/backend-common';
import {
	EventService,
	type RedactableExecution,
	ExecutionRedactionServiceProxy,
} from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { ExecutionRepository, UserRepository } from '@n8n/db';
import { LifecycleMetadata } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { stringify } from 'flatted';
import {
	BinaryDataService,
	ErrorReporter,
	ExecutionLifecycleHooks,
	FileLocation,
	InstanceSettings,
} from 'n8n-core';
import type {
	ExecutionStatus,
	IRun,
	IRunData,
	IRunExecutionData,
	ITaskData,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	RelatedAgentRun,
	RelatedExecution,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';
import {
	redactExecutionError,
	runDataAttemptedDynamicCredentials,
	runDataUsedDynamicCredentials,
} from 'n8n-workflow';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { executeErrorWorkflow } from './execute-error-workflow';
import {
	assignDatabaseFilesToExecution,
	moveTriggerFilesToExecution,
	restoreBinaryDataId,
} from './restore-binary-data-id';
import { saveExecutionProgress } from './save-execution-progress';
import {
	databaseRetryDeadline,
	determineFinalExecutionStatus,
	ledgerEndedFactsForRun,
	prepareExecutionDataForDbUpdate,
	retryWhileDatabaseUnreachable,
	saveExecutionOutcome,
	updateExistingExecutionMetadata,
} from './shared/shared-hook-functions';
import { type ExecutionSaveSettings, toSaveSettings } from './to-save-settings';
import { UnsavedManualExecutionService } from './unsaved-manual-execution.service';

import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';

import { ExternalHooks } from '@/external-hooks';
import { MemoryStoppedExecutions } from '@/memory-guard/memory-stopped-executions';
import { Push } from '@/push';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import { isWorkflowIdValid } from '@/utils';
import { getItemCountByConnectionType } from '@/utils/get-item-count-by-connection-type';
import { getLastExecutedNodeData, getLastExecutedNodeRuns } from '@/workflow-helpers';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

@Service()
class ModulesHooksRegistry {
	/**
	 * `source` is not carried on `ExecutionLifecycleHooks`, so it is passed in
	 * here to let module handlers tell agent-initiated runs from user ones.
	 * `executedInThisProcess` is false for the hooks of a process that only enqueued the run.
	 */
	addHooks(
		hooks: ExecutionLifecycleHooks,
		source?: IWorkflowExecutionDataProcess['source'],
		{ executedInThisProcess = true }: { executedInThisProcess?: boolean } = {},
	) {
		const handlers = Container.get(LifecycleMetadata).getHandlers();

		for (const { handlerClass, methodName, eventName } of handlers) {
			const instance = Container.get(handlerClass);

			switch (eventName) {
				case 'workflowExecuteAfter':
					hooks.addHandler(eventName, async function (runData, newStaticData) {
						const context = {
							type: 'workflowExecuteAfter' as const,
							workflow: this.workflowData,
							mode: this.mode,
							runData,
							newStaticData,
							executionId: this.executionId,
							retryOf: this.retryOf,
							source,
							executedInThisProcess,
						};

						return await instance[methodName].call(instance, context);
					});
					break;

				case 'nodeExecuteBefore':
					hooks.addHandler(eventName, async function (nodeName, taskData) {
						const context = {
							type: 'nodeExecuteBefore' as const,
							workflow: this.workflowData,
							mode: this.mode,
							nodeName,
							taskData,
							executionId: this.executionId,
						};

						return await instance[methodName].call(instance, context);
					});
					break;

				case 'nodeExecuteAfter':
					hooks.addHandler(eventName, async function (nodeName, taskData, executionData) {
						const context = {
							type: 'nodeExecuteAfter' as const,
							workflow: this.workflowData,
							mode: this.mode,
							nodeName,
							taskData,
							executionData,
							executionId: this.executionId,
						};

						return await instance[methodName].call(instance, context);
					});
					break;

				case 'workflowExecuteBefore':
					hooks.addHandler(eventName, async function (workflowInstance, executionData) {
						const context = {
							type: 'workflowExecuteBefore' as const,
							workflow: this.workflowData,
							mode: this.mode,
							workflowInstance,
							executionData,
							executionId: this.executionId,
						};

						return await instance[methodName].call(instance, context);
					});
					break;

				case 'workflowExecuteResume':
					hooks.addHandler(eventName, async function (workflowInstance, executionData) {
						const context = {
							type: 'workflowExecuteResume' as const,
							workflow: this.workflowData,
							mode: this.mode,
							workflowInstance,
							executionData,
							executionId: this.executionId,
						};

						return await instance[methodName].call(instance, context);
					});
					break;
			}
		}
	}
}

type HooksSetupParameters = {
	saveSettings: ExecutionSaveSettings;
	pushRef?: string;
	pushRefUserId?: string;
	retryOf?: string;
	parentExecution?: RelatedExecution;
	source?: IWorkflowExecutionDataProcess['source'];
	suppressErrorWorkflow?: IWorkflowExecutionDataProcess['suppressErrorWorkflow'];
};

function hookFunctionsWorkflowEvents(
	hooks: ExecutionLifecycleHooks,
	userId?: string,
	projectId?: string,
	projectName?: string,
	source?: IWorkflowExecutionDataProcess['source'],
	telemetryMetadata?: IWorkflowExecutionDataProcess['telemetryMetadata'],
	parentAgentRun?: RelatedAgentRun,
	triggerNodeType?: string | null,
) {
	const eventService = Container.get(EventService);
	hooks.addHandler('workflowExecuteBefore', function () {
		const { executionId, workflowData, mode } = this;
		eventService.emit('workflow-pre-execute', {
			executionId,
			userId,
			data: workflowData,
			mode,
			projectId,
			projectName,
			...(parentAgentRun ? { parentAgentRun } : {}),
		});
	});
	hooks.addHandler('workflowExecuteAfter', function (runData) {
		if (runData.status === 'waiting') {
			const { executionId, workflowData: workflow } = this;
			const lastNodeName = runData.data.resultData.lastNodeExecuted;
			const lastNodeTaskData = lastNodeName
				? runData.data.resultData.runData[lastNodeName]
				: undefined;
			const latestTask = lastNodeTaskData?.at(-1);
			const isWaitingForWebhook = latestTask?.metadata?.resumeUrl;
			if (isWaitingForWebhook) {
				// As of today we only emit the execution-waiting event for webhook wait nodes.
				eventService.emit('execution-waiting', {
					executionId,
					workflowId: workflow.id,
				});
			}
			return;
		}

		const { executionId, workflowData: workflow } = this;

		// Early failures can return a new run object without the recorded start data.
		if (runData.data.startData?.triggerNodeType === undefined && triggerNodeType !== undefined) {
			(runData.data.startData ??= {}).triggerNodeType = triggerNodeType;
		}

		if (runData.data.startData) {
			const originalDestination = runData.data.startData.originalDestinationNode;
			if (originalDestination) {
				runData.data.startData.destinationNode = originalDestination;
				runData.data.startData.originalDestinationNode = undefined;
			}
		}

		eventService.emit('workflow-post-execute', {
			executionId,
			runData,
			workflow,
			userId,
			projectId,
			projectName,
			...(source ? { source } : {}),
			...(telemetryMetadata ? { telemetryMetadata } : {}),
			...(parentAgentRun ? { parentAgentRun } : {}),
		});
	});
}

/** Must be the first `workflowExecuteAfter` handler, so that every later handler sees a stop. */
function hookFunctionsMemoryGuard(hooks: ExecutionLifecycleHooks) {
	const memoryStoppedExecutions = Container.get(MemoryStoppedExecutions);
	hooks.addHandler('workflowExecuteBefore', function () {
		memoryStoppedExecutions.onWorkflowExecuteStart(this.executionId);
	});
	hooks.addHandler('workflowExecuteResume', function () {
		memoryStoppedExecutions.onWorkflowExecuteStart(this.executionId);
	});
	hooks.addHandler('workflowExecuteAfter', function (fullRunData) {
		memoryStoppedExecutions.onWorkflowExecuteAfter(this.executionId, fullRunData);
	});
}

function hookFunctionsNodeEvents(hooks: ExecutionLifecycleHooks) {
	const eventService = Container.get(EventService);
	hooks.addHandler('nodeExecuteBefore', function (nodeName) {
		const { executionId, workflowData: workflow } = this;
		const node = workflow.nodes.find((n) => n.name === nodeName);

		eventService.emit('node-pre-execute', {
			executionId,
			workflow,
			nodeId: node?.id,
			nodeName,
			nodeType: node?.type,
		});
	});
	hooks.addHandler('nodeExecuteAfter', function (nodeName) {
		const { executionId, workflowData: workflow } = this;
		const node = workflow.nodes.find((n) => n.name === nodeName);

		eventService.emit('node-post-execute', {
			executionId,
			workflow,
			nodeId: node?.id,
			nodeName,
			nodeType: node?.type,
		});
	});
}

/**
 * Constructs a minimal RedactableExecution from push event data so the existing
 * redaction pipeline can be reused for real-time push events.
 */
function buildRedactableExecution(
	hooks: ExecutionLifecycleHooks,
	runData: IRunData,
	executionData?: IRunExecutionData,
): RedactableExecution {
	return {
		id: hooks.executionId,
		mode: hooks.mode,
		workflowId: hooks.workflowData.id,
		data: {
			resultData: { runData },
			executionData: executionData?.executionData,
		},
		workflowData: {
			settings: hooks.workflowData.settings,
			nodes: hooks.workflowData.nodes,
		},
	};
}

/**
 * Task data for the node metadata push when the redaction decision is not known.
 * Keeps only the metadata that redaction keeps, so the editor can still show the node status.
 */
function toMinimalTaskMetadata(taskData: ITaskData): Omit<ITaskData, 'data'> {
	const { data: _, inputOverride: __, error, metadata, ...rest } = taskData;
	const result: Omit<ITaskData, 'data'> = { ...rest };
	if (metadata) {
		const { subNodeExecutionData: ___, ...safeMetadata } = metadata;
		result.metadata = safeMetadata;
	}
	if (error) {
		result.redactedError = redactExecutionError(error);
	}
	return result;
}

/**
 * Returns hook functions to push data to Editor-UI
 */
function hookFunctionsPush(
	hooks: ExecutionLifecycleHooks,
	{ pushRef, pushRefUserId, retryOf }: HooksSetupParameters,
	source?: IWorkflowExecutionDataProcess['source'],
) {
	if (!pushRef) return;
	const logger = Container.get(Logger);
	const pushInstance = Container.get(Push);
	const redactionProxy = Container.get(ExecutionRedactionServiceProxy);
	const userRepository = Container.get(UserRepository);
	const memoryStoppedExecutions = Container.get(MemoryStoppedExecutions);

	// Lazy user resolution — resolved once, reused across all node events in this execution
	let resolvedUser: User | null | undefined; // undefined = not yet resolved
	async function getUser(): Promise<User | null> {
		if (resolvedUser !== undefined) return resolvedUser;
		resolvedUser = pushRefUserId
			? await userRepository.findOne({ where: { id: pushRefUserId }, relations: ['role'] })
			: null;
		return resolvedUser;
	}

	// Monotonic counter over this execution segment's node-event pushes so the UI
	// can order events that arrive late or out of order (e.g. after a suspended
	// background tab resumes) and render only the latest node as executing
	// (CAT-2895). Assigned in engine order here on the instance running the
	// workflow; it rides the worker→main pubsub relay unchanged. Scoped to a
	// segment: this closure is per run, so a waiting-execution (Wait/Form node)
	// resume rebuilds the hooks and restarts the counter at 0.
	let nodeEventSequence = 0;

	hooks.addHandler('nodeExecuteBefore', function (nodeName, data) {
		const { executionId } = this;
		// Push data to session which started workflow before each
		// node which starts rendering
		logger.debug(`Executing hook on node "${nodeName}" (hookFunctionsPush)`, {
			executionId,
			pushRef,
			workflowId: this.workflowData.id,
		});

		pushInstance.send(
			{
				type: 'nodeExecuteBefore',
				data: { executionId, nodeName, sequenceNumber: nodeEventSequence++, data },
			},
			pushRef,
			pushRefUserId,
		);
	});
	hooks.addHandler('nodeExecuteAfter', async function (nodeName, data, executionData) {
		const { executionId } = this;
		// Do not push node data of a stopped execution. The editor clears it at the end.
		if (memoryStoppedExecutions.isStopped(executionId)) return;

		// Push data to session which started workflow after each rendered node
		logger.debug(`Executing hook on node "${nodeName}" (hookFunctionsPush)`, {
			executionId,
			pushRef,
			workflowId: this.workflowData.id,
		});

		const itemCountByConnectionType = getItemCountByConnectionType(data?.data);
		// Take the sequence number before any await to keep engine order.
		const sequenceNumber = nodeEventSequence++;
		const sendMetadata = (taskData: Omit<ITaskData, 'data'>) =>
			pushInstance.send(
				{
					type: 'nodeExecuteAfter',
					data: {
						executionId,
						nodeName,
						sequenceNumber,
						itemCountByConnectionType,
						data: taskData,
					},
				},
				pushRef,
				pushRefUserId,
			);

		// Fail-closed redaction: if user cannot be resolved, send only minimal
		// metadata and skip the data push.
		const user = await getUser();
		if (!user) {
			logger.warn('Skipping execution data push: unable to resolve user for redaction', {
				executionId,
				nodeName,
				userId: pushRefUserId,
			});
			if (!memoryStoppedExecutions.isStopped(executionId)) {
				sendMetadata(toMinimalTaskMetadata(data));
			}
			return;
		}

		// Apply copy-on-write redaction before sending binary data.
		// Returns the original data if no redaction is needed (zero-copy),
		// or a structuredClone with redaction applied.
		// Fail-closed: if redaction throws, send only minimal metadata and skip
		// the data push.
		let dataToSend = data;
		try {
			const dummy = buildRedactableExecution(this, { [nodeName]: [data] }, executionData);
			const result = await redactionProxy.processExecution(dummy, {
				user,
				keepOriginal: true,
			});
			if (result !== dummy) {
				dataToSend = result.data.resultData.runData[nodeName][0];
			}
		} catch (error) {
			logger.error('Failed to redact push data, skipping nodeExecuteAfterData', {
				executionId,
				nodeName,
				error,
			});
			if (!memoryStoppedExecutions.isStopped(executionId))
				sendMetadata(toMinimalTaskMetadata(data));
			return;
		}

		// The guard can stop the execution while the user or the redaction is awaited.
		if (memoryStoppedExecutions.isStopped(executionId)) return;

		// The metadata comes from the same redacted task data as the data push.
		const { data: _, ...taskData } = dataToSend;
		sendMetadata(taskData);

		// We send the node execution data as a WS binary message to the FE. Not
		// because it's more efficient on the wire: the content is a JSON string
		// so both text and binary would end the same on the wire. The reason
		// is that the FE can then receive the data directly as an ArrayBuffer,
		// and we can pass it directly to a web worker for processing without
		// extra copies.
		const asBinary = true;
		pushInstance.send(
			{
				type: 'nodeExecuteAfterData',
				data: { executionId, nodeName, itemCountByConnectionType, data: dataToSend },
			},
			pushRef,
			pushRefUserId,
			asBinary,
		);
	});
	hooks.addHandler('workflowExecuteBefore', async function (_workflow, data) {
		const { executionId } = this;
		const { id: workflowId, name: workflowName } = this.workflowData;
		logger.debug('Executing hook (hookFunctionsPush)', {
			executionId,
			pushRef,
			workflowId,
		});

		// Apply copy-on-write redaction to flattedRunData when retrying/resuming.
		// Fail-closed: if user cannot be resolved or redaction throws, send
		// empty runData rather than skipping the push or leaking unredacted data.
		const user = await getUser();
		let runDataToStringify: IRunData = {};
		const hasRunData = data?.resultData.runData && Object.keys(data.resultData.runData).length > 0;

		if (hasRunData && user) {
			try {
				const dummy = buildRedactableExecution(this, data.resultData.runData, data);
				const result = await redactionProxy.processExecution(dummy, {
					user,
					keepOriginal: true,
				});
				runDataToStringify =
					result !== dummy ? result.data.resultData.runData : data.resultData.runData;
			} catch (error) {
				logger.error('Failed to redact execution start data, sending empty runData', {
					executionId,
					workflowId,
					error,
				});
				// runDataToStringify stays {} — fail closed
			}
		} else if (hasRunData && !user) {
			logger.warn('Cannot redact execution start data: unable to resolve user', {
				executionId,
				workflowId,
				userId: pushRefUserId,
			});
			// runDataToStringify stays {} — fail closed
		}

		// Always send executionStarted so the editor can initialise the execution UI
		pushInstance.send(
			{
				type: 'executionStarted',
				data: {
					executionId,
					mode: this.mode,
					source,
					startedAt: new Date(),
					retryOf,
					workflowId,
					workflowName,
					flattedRunData: stringify(runDataToStringify),
				},
			},
			pushRef,
			pushRefUserId,
		);
	});
	hooks.addHandler('workflowExecuteAfter', function (fullRunData) {
		const { executionId } = this;
		const { id: workflowId } = this.workflowData;
		logger.debug('Executing hook (hookFunctionsPush)', {
			executionId,
			pushRef,
			workflowId,
		});

		const { status } = fullRunData;
		if (status === 'waiting') {
			pushInstance.send(
				{ type: 'executionWaiting', data: { executionId, source } },
				pushRef,
				pushRefUserId,
			);
		} else {
			pushInstance.send(
				{ type: 'executionFinished', data: { executionId, workflowId, status, source } },
				pushRef,
				pushRefUserId,
			);
		}
	});
}

function hookFunctionsPostExecute(hooks: ExecutionLifecycleHooks) {
	const externalHooks = Container.get(ExternalHooks);
	const workflowContext = Container.get(WorkflowHookContextService);

	hooks.addHandler('workflowExecuteAfter', async function (fullRunData) {
		await externalHooks.run('workflow.postExecute', [
			fullRunData,
			this.workflowData,
			this.executionId,
			workflowContext,
		]);
	});
}

function hookFunctionsSaveProgress(
	hooks: ExecutionLifecycleHooks,
	{ saveSettings }: HooksSetupParameters,
) {
	if (!saveSettings.progress) return;
	const memoryStoppedExecutions = Container.get(MemoryStoppedExecutions);
	hooks.addHandler('nodeExecuteAfter', async function (nodeName, data, executionData) {
		if (memoryStoppedExecutions.isStopped(this.executionId)) return;
		await saveExecutionProgress(
			this.workflowData.id,
			this.executionId,
			nodeName,
			data,
			executionData,
			memoryStoppedExecutions.enabled,
		);
	});
}

/** This should ideally be added before any other `workflowExecuteAfter` hook to ensure all hooks get the same execution status */
function hookFunctionsFinalizeExecutionStatus(hooks: ExecutionLifecycleHooks) {
	hooks.addHandler('workflowExecuteAfter', (fullRunData) => {
		fullRunData.status = determineFinalExecutionStatus(fullRunData);
	});
}

function hookFunctionsStatistics(
	hooks: ExecutionLifecycleHooks,
	source?: IWorkflowExecutionDataProcess['source'],
) {
	const workflowStatisticsService = Container.get(WorkflowStatisticsService);
	hooks.addHandler('nodeFetchedData', (workflowId, node) => {
		workflowStatisticsService.emit('nodeFetchedData', { workflowId, node, source });
	});
}

/**
 * Duplicates binary data from a subworkflow execution to the parent execution.
 * This ensures the parent can access the binary data after the subworkflow
 * execution is cleaned up. The duplicateBinaryData method also updates
 * the binary data IDs in the data to point to the new location.
 * Only binary data that the subworkflow may read is duplicated. Other IDs stay
 * unchanged, so the read check of the parent applies to them. Call this before
 * the subworkflow execution is deleted, because the check looks it up.
 */
async function duplicateBinaryDataToParent(
	fullRunData: IRun,
	parentExecution: RelatedExecution,
	subWorkflowId: string,
	binaryDataService: BinaryDataService,
) {
	// A waiting subworkflow can read these items again after it resumes.
	if (fullRunData.waitTill) return;

	const grantedIds = fullRunData.data.binaryDataAccess;
	const shouldDuplicate = async (binaryDataId: string) =>
		grantedIds?.includes(binaryDataId) === true ||
		(await Container.get(BinaryDataAccessService).isOwnedByWorkflow(subWorkflowId, binaryDataId));

	const outputRuns =
		fullRunData.data.subWorkflowOutput?.lastRunOnly === false
			? getLastExecutedNodeRuns(fullRunData)
			: [getLastExecutedNodeData(fullRunData)];
	for (const outputData of outputRuns) {
		if (!outputData?.data?.main) continue;
		const duplicatedData = await binaryDataService.duplicateBinaryData(
			FileLocation.ofExecution(parentExecution.workflowId, parentExecution.executionId),
			outputData.data.main,
			{ shouldDuplicate },
		);
		// Update the run data with the new binary data IDs
		outputData.data.main = duplicatedData;
	}
}

/**
 * Moves the files that a webhook or trigger stored before the execution existed,
 * at the start of the run, so that a sub-workflow gets their final ids.
 */
function hookFunctionsMoveTriggerFiles(hooks: ExecutionLifecycleHooks) {
	hooks.addHandler('workflowExecuteStart', async function (_workflow, data) {
		if (!(await moveTriggerFilesToExecution(data, this.executionId, this.mode))) return;

		// A crash and retry reads the stack from the stored execution, so it must hold the new ids.
		try {
			await Container.get(ExecutionPersistence).updateExistingExecution(
				this.executionId,
				{ data },
				// With the memory guard on, a stop leaves the row `error` and removes its run
				// data. `requireNotCanceled` does not catch that status, so require `running`.
				{ requireNotFinished: true, requireStatus: 'running' },
			);
		} catch (error) {
			Container.get(Logger).error('Failed to save the execution after moving its trigger files', {
				executionId: this.executionId,
				workflowId: this.workflowData.id,
				error: ensureError(error),
			});
		}
	});
}

/**
 * Returns hook functions to save workflow execution and call error workflow
 */
function hookFunctionsSave(
	hooks: ExecutionLifecycleHooks,
	{
		pushRef,
		pushRefUserId,
		retryOf,
		saveSettings,
		parentExecution,
		source,
		suppressErrorWorkflow,
	}: HooksSetupParameters,
) {
	const logger = Container.get(Logger);
	const errorReporter = Container.get(ErrorReporter);
	const executionRepository = Container.get(ExecutionRepository);
	const executionPersistence = Container.get(ExecutionPersistence);
	const unsavedManualExecutionService = Container.get(UnsavedManualExecutionService);
	const binaryDataService = Container.get(BinaryDataService);
	const workflowStaticDataService = Container.get(WorkflowStaticDataService);
	const workflowStatisticsService = Container.get(WorkflowStatisticsService);
	hooks.addHandler('workflowExecuteAfter', async function (fullRunData, newStaticData) {
		logger.debug('Executing hook (hookFunctionsSave)', {
			executionId: this.executionId,
			workflowId: this.workflowData.id,
		});
		// Every retried write below shares one window, so an outage holds the run for one window.
		const retryDeadline = databaseRetryDeadline();

		await restoreBinaryDataId(fullRunData, this.executionId, this.mode);

		const parent = parentExecution ?? fullRunData.data.parentExecution;
		if (parent) {
			await duplicateBinaryDataToParent(
				fullRunData,
				parent,
				this.workflowData.id,
				binaryDataService,
			);
		} else {
			// Not for a sub-execution: its run data refers to files of its parent.
			await assignDatabaseFilesToExecution(fullRunData, this.executionId, retryDeadline);
		}

		const isManualMode = this.mode === 'manual';
		const dispatchesErrorWorkflow = !isManualMode && !suppressErrorWorkflow;

		try {
			if (!isManualMode && isWorkflowIdValid(this.workflowData.id) && newStaticData) {
				// Workflow is saved so update in database
				try {
					await workflowStaticDataService.saveStaticDataById(this.workflowData.id, newStaticData);
				} catch (e) {
					errorReporter.error(e);
					logger.error(
						// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
						`There was a problem saving the workflow with id "${this.workflowData.id}" to save changed staticData: "${e.message}" (hookFunctionsSave)`,
						{ executionId: this.executionId, workflowId: this.workflowData.id },
					);
				}
			}

			// Although it is treated as IWorkflowBase here, it's being instantiated elsewhere with properties that may be sensitive
			// As a result, we should create an IWorkflowBase object with only the data we want to save in it.
			const prepareFullExecutionData = () => {
				const fullExecutionData = prepareExecutionDataForDbUpdate({
					runData: fullRunData,
					workflowData: this.workflowData,
					workflowStatusFinal: fullRunData.status,
					retryOf,
				});

				const resultRunData = fullRunData.data?.resultData?.runData;
				fullExecutionData.usedPrivateCredentials =
					runDataUsedDynamicCredentials(resultRunData) ||
					runDataAttemptedDynamicCredentials(resultRunData);

				return fullExecutionData;
			};

			// A completed run must never overwrite a status the user already canceled. This applies
			// to every save path that runs this hook; the case that motivated it is a subworkflow
			// stopped in queue mode, where the worker keeps running the child to completion after
			// the cancel and would otherwise write `success` over `canceled`.
			const saveConditions = { requireNotCanceled: true };

			const finalState = {
				status: fullRunData.status,
				// oxlint-disable-next-line typescript/no-deprecated
				finished: fullRunData.finished ?? false,
				stoppedAt: fullRunData.stoppedAt,
			};
			const ledgerEnded = await ledgerEndedFactsForRun({
				executionId: this.executionId,
				workflow: this.workflowData,
				run: fullRunData,
				source,
			});

			if (isManualMode && !saveSettings.manual && !fullRunData.waitTill) {
				/**
				 * When manual executions are not being saved, we only soft-delete
				 * the execution so that the user can access its binary data
				 * while building their workflow.
				 *
				 * The manual execution and its binary data will be hard-deleted
				 * on the next pruning cycle after the grace period set by
				 * `EXECUTIONS_DATA_HARD_DELETE_BUFFER`.
				 *
				 * Until then, the user recorded as its starter can also read its run
				 * data, for example in the n8n Assistant. The execution is deleted
				 * before its run data is written, so no other reader gets that data.
				 * Known limit: in blob storage, a write that stalls for longer than the
				 * buffer can leave its data behind after pruning removes the execution.
				 */
				if (!(await unsavedManualExecutionService.keep(this.executionId))) {
					// The final status goes in the same write, so a crash sweep cannot finish the run again.
					await retryWhileDatabaseUnreachable(
						this.executionId,
						async () =>
							ledgerEnded
								? await executionPersistence.softDeleteWithOutcome(this.executionId, finalState, {
										ledgerEnded,
									})
								: await executionPersistence.softDeleteWithOutcome(this.executionId, finalState),
						retryDeadline,
					);
					return;
				}

				// A kept run writes its status with its run data: readers take a start status as
				// "no run data yet". A failed write leaves the run to a crash sweep.
				await retryWhileDatabaseUnreachable(
					this.executionId,
					async () => await executionRepository.softDelete(this.executionId),
					retryDeadline,
				);
				try {
					await saveExecutionOutcome({
						executionId: this.executionId,
						workflowId: this.workflowData.id,
						executionData: prepareFullExecutionData(),
						// A canceled run writes its own outcome, like a worker does.
						conditions:
							fullRunData.status === 'canceled'
								? { includeDeleted: true }
								: { ...saveConditions, includeDeleted: true },
						ledgerEnded,
						retryDeadline,
					});
				} catch (error) {
					// The run data is only kept for reading. Failing to keep it must not
					// replace the run's own outcome.
					logger.warn('Failed to keep the run data of an unsaved manual execution', {
						executionId: this.executionId,
						workflowId: this.workflowData.id,
						error: ensureError(error),
					});
				}

				return;
			}

			const shouldNotSave =
				(fullRunData.status === 'success' && !saveSettings.success) ||
				(fullRunData.status !== 'success' && !saveSettings.error);

			if (shouldNotSave && !fullRunData.waitTill && !isManualMode) {
				if (dispatchesErrorWorkflow) {
					executeErrorWorkflow(
						this.workflowData,
						fullRunData,
						this.mode,
						this.executionId,
						retryOf,
					);
				}

				const target = {
					workflowId: this.workflowData.id,
					executionId: this.executionId,
					storedAt: fullRunData.storedAt,
				};
				await retryWhileDatabaseUnreachable(
					this.executionId,
					async () =>
						ledgerEnded
							? await executionPersistence.deleteInFlightExecution(target, finalState, {
									ledgerEnded,
								})
							: await executionPersistence.deleteInFlightExecution(target, finalState),
					retryDeadline,
				);

				return;
			}

			const fullExecutionData = prepareFullExecutionData();

			// When going into the waiting state, store the pushRef and its user in the execution-data
			if (fullRunData.waitTill && isManualMode) {
				fullExecutionData.data.pushRef = pushRef;
				fullExecutionData.data.pushRefUserId = pushRefUserId;
			}

			await saveExecutionOutcome({
				executionId: this.executionId,
				workflowId: this.workflowData.id,
				executionData: fullExecutionData,
				conditions: saveConditions,
				ledgerEnded,
				retryDeadline,
			});

			await updateExistingExecutionMetadata(
				this.executionId,
				fullRunData.data?.resultData?.metadata,
			);

			if (dispatchesErrorWorkflow) {
				executeErrorWorkflow(this.workflowData, fullRunData, this.mode, this.executionId, retryOf);
			}
		} finally {
			workflowStatisticsService.emit('workflowExecutionCompleted', {
				workflowData: this.workflowData,
				fullRunData,
				source,
			});
		}
	});
}

/**
 * Modes whose run data may be skipped when main is certain to discard it.
 */
const DISCARDABLE_DATA_MODES: WorkflowExecuteMode[] = ['trigger', 'cli', 'error', 'internal'];

/**
 * Returns hook functions to save workflow execution and call error workflow
 * for running with queues.
 */
function hookFunctionsSaveWorker(
	hooks: ExecutionLifecycleHooks,
	{
		pushRef,
		pushRefUserId,
		retryOf,
		saveSettings,
		source,
		suppressErrorWorkflow,
	}: HooksSetupParameters,
) {
	const logger = Container.get(Logger);
	const errorReporter = Container.get(ErrorReporter);
	const binaryDataService = Container.get(BinaryDataService);
	const workflowStaticDataService = Container.get(WorkflowStaticDataService);
	const workflowStatisticsService = Container.get(WorkflowStatisticsService);
	hooks.addHandler('workflowExecuteAfter', async function (fullRunData, newStaticData) {
		logger.debug('Executing hook (hookFunctionsSaveWorker)', {
			executionId: this.executionId,
			workflowId: this.workflowData.id,
		});
		// Every retried write below shares one window, so an outage holds the run for one window.
		const retryDeadline = databaseRetryDeadline();

		await restoreBinaryDataId(fullRunData, this.executionId, this.mode);

		const { parentExecution } = fullRunData.data;
		if (parentExecution) {
			await duplicateBinaryDataToParent(
				fullRunData,
				parentExecution,
				this.workflowData.id,
				binaryDataService,
			);
		} else {
			// Not for a sub-execution: its run data refers to files of its parent.
			await assignDatabaseFilesToExecution(fullRunData, this.executionId, retryDeadline);
		}

		const isManualMode = this.mode === 'manual';

		let wasUpdated = true;

		try {
			if (!isManualMode && isWorkflowIdValid(this.workflowData.id) && newStaticData) {
				// Workflow is saved so update in database
				try {
					await workflowStaticDataService.saveStaticDataById(this.workflowData.id, newStaticData);
				} catch (e) {
					errorReporter.error(e);
					logger.error(
						// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
						`There was a problem saving the workflow with id "${this.workflowData.id}" to save changed staticData: "${e.message}" (workflowExecuteAfter)`,
						{ workflowId: this.workflowData.id },
					);
				}
			}

			if (
				!isManualMode &&
				!suppressErrorWorkflow &&
				fullRunData.status !== 'success' &&
				fullRunData.status !== 'waiting'
			) {
				executeErrorWorkflow(this.workflowData, fullRunData, this.mode, this.executionId, retryOf);
			}

			// Although it is treated as IWorkflowBase here, it's being instantiated elsewhere with properties that may be sensitive
			// As a result, we should create an IWorkflowBase object with only the data we want to save in it.
			const fullExecutionData = prepareExecutionDataForDbUpdate({
				runData: fullRunData,
				workflowData: this.workflowData,
				workflowStatusFinal: fullRunData.status,
				retryOf,
			});

			// When going into the waiting state, store the pushRef and its user in the execution-data
			if (fullRunData.waitTill && isManualMode) {
				fullExecutionData.data.pushRef = pushRef;
				fullExecutionData.data.pushRefUserId = pushRefUserId;
			}

			const resultRunData = fullRunData.data?.resultData?.runData;
			fullExecutionData.usedPrivateCredentials =
				runDataUsedDynamicCredentials(resultRunData) ||
				runDataAttemptedDynamicCredentials(resultRunData);

			const mainWillDiscardData =
				fullRunData.status === 'success' &&
				!saveSettings.success &&
				!fullRunData.waitTill &&
				DISCARDABLE_DATA_MODES.includes(this.mode) &&
				!Container.get(ExternalHooks).hasHook('workflow.postExecute');

			const executionData = mainWillDiscardData
				? { ...fullExecutionData, data: undefined, workflowData: undefined }
				: fullExecutionData;

			// In scaling mode, worker saves execution without metadata
			// Main process will save metadata after deletion decisions to avoid FK violations
			// The guard only applies for a non-canceled outcome. This run's own canceled
			// completion must still persist its accumulated data.
			const saved = await saveExecutionOutcome({
				executionId: this.executionId,
				workflowId: this.workflowData.id,
				executionData,
				conditions: fullRunData.status === 'canceled' ? undefined : { requireNotCanceled: true },
				ledgerEnded: await ledgerEndedFactsForRun({
					executionId: this.executionId,
					workflow: this.workflowData,
					run: fullRunData,
					source,
				}),
				retryDeadline,
			});
			wasUpdated = saved.updated;
		} finally {
			// Counted only when the write above lands, so completions stay in sync with the database.
			if (wasUpdated) {
				workflowStatisticsService.emit('workflowExecutionCompleted', {
					workflowData: this.workflowData,
					fullRunData,
					source,
				});
			}
		}
	});
}

/**
 * Returns ExecutionLifecycleHooks instance for running integrated workflows
 * (Workflows which get started inside of another workflow)
 */
export function getLifecycleHooksForSubExecutions(
	mode: WorkflowExecuteMode,
	executionId: string,
	workflowData: IWorkflowBase,
	userId?: string,
	parentExecution?: RelatedExecution,
	projectId?: string,
	projectName?: string,
	telemetryMetadata?: IWorkflowExecutionDataProcess['telemetryMetadata'],
	source?: WorkflowExecutionSource,
): ExecutionLifecycleHooks {
	const hooks = new ExecutionLifecycleHooks(mode, executionId, workflowData);
	const saveSettings = toSaveSettings(workflowData.settings);
	hookFunctionsMemoryGuard(hooks);
	// No `parentAgentRun`: only the execution that an agent's workflow tool starts names the agent.
	hookFunctionsWorkflowEvents(hooks, userId, projectId, projectName, undefined, telemetryMetadata);
	hookFunctionsNodeEvents(hooks);
	hookFunctionsFinalizeExecutionStatus(hooks);
	hookFunctionsSave(hooks, { saveSettings, parentExecution, source });
	hookFunctionsSaveProgress(hooks, { saveSettings });
	hookFunctionsStatistics(hooks);
	hookFunctionsPostExecute(hooks);
	Container.get(ModulesHooksRegistry).addHooks(hooks);
	return hooks;
}

/**
 * Paths that resume or finalize an existing execution — wait resume, crash
 * recovery, enqueued recovery, chat — rebuild the run data from the persisted
 * execution and carry no transient top-level fields, so fall back to the copy
 * kept in `manualData`.
 */
export function resolveSuppressErrorWorkflow(
	data: IWorkflowExecutionDataProcess,
): boolean | undefined {
	return data.suppressErrorWorkflow ?? data.executionData?.manualData?.suppressErrorWorkflow;
}

/** The user who owns `pushRef`, so push messages for this run go only to that user's editor. */
export function getPushRefUserId(data: IWorkflowExecutionDataProcess): string | undefined {
	// Written into the job by the main, read on a worker.
	const ownerFromJob = data.pushRefUserId;
	// Stored when a manual run went to waiting, read when it resumes.
	const ownerStoredOnWait = data.executionData?.pushRefUserId;
	// Comes after the stored owner, because a resumed run can start as the publisher.
	const runUser = data.userId;
	// A manual run that a worker loads from the database keeps its user only here.
	const manualRunUser = data.executionData?.manualData?.userId;

	return data.pushRef === undefined
		? undefined
		: (ownerFromJob ?? ownerStoredOnWait ?? runUser ?? manualRunUser);
}

/**
 * Returns ExecutionLifecycleHooks instance for worker in scaling mode.
 */
export function getLifecycleHooksForScalingWorker(
	data: IWorkflowExecutionDataProcess,
	executionId: string,
): ExecutionLifecycleHooks {
	const { pushRef, retryOf, executionMode, workflowData } = data;
	const source = data.source ?? data.executionData?.manualData?.source;
	const suppressErrorWorkflow = resolveSuppressErrorWorkflow(data);
	const hooks = new ExecutionLifecycleHooks(
		executionMode,
		executionId,
		workflowData,
		retryOf ?? undefined,
	);
	const saveSettings = toSaveSettings(workflowData.settings);
	const optionalParameters = {
		pushRef,
		pushRefUserId: getPushRefUserId(data),
		retryOf: retryOf ?? undefined,
		saveSettings,
		source,
		suppressErrorWorkflow,
	};
	hookFunctionsNodeEvents(hooks);
	hookFunctionsFinalizeExecutionStatus(hooks);
	hookFunctionsMoveTriggerFiles(hooks);
	hookFunctionsSaveWorker(hooks, optionalParameters);
	hookFunctionsSaveProgress(hooks, optionalParameters);
	hookFunctionsStatistics(hooks, source);
	hookFunctionsPostExecute(hooks);

	if (executionMode === 'manual' && Container.get(InstanceSettings).isWorker) {
		hookFunctionsPush(hooks, optionalParameters, data.source);
	}

	Container.get(ModulesHooksRegistry).addHooks(hooks, source);

	return hooks;
}

export function addScalingMainWorkflowEventHooks(
	hooks: ExecutionLifecycleHooks,
	data: IWorkflowExecutionDataProcess,
) {
	const source = data.source ?? data.executionData?.manualData?.source;
	// Read `parentAgentRun` here: the run that the end hook gets does not always contain it.
	hookFunctionsWorkflowEvents(
		hooks,
		data.userId,
		data.projectId,
		data.projectName,
		source,
		data.telemetryMetadata,
		data.executionData?.parentAgentRun,
		data.executionData?.startData?.triggerNodeType,
	);
}

/**
 * Returns ExecutionLifecycleHooks instance for main process in scaling mode.
 */
export function getLifecycleHooksForScalingMain(
	data: IWorkflowExecutionDataProcess,
	executionId: string,
): ExecutionLifecycleHooks {
	const { pushRef, retryOf, executionMode, workflowData } = data;
	const source = data.source ?? data.executionData?.manualData?.source;
	const hooks = new ExecutionLifecycleHooks(
		executionMode,
		executionId,
		workflowData,
		retryOf ?? undefined,
	);
	const saveSettings = toSaveSettings(workflowData.settings);
	const optionalParameters = { pushRef, retryOf: retryOf ?? undefined, saveSettings, source };
	const executionRepository = Container.get(ExecutionRepository);
	const executionPersistence = Container.get(ExecutionPersistence);
	const unsavedManualExecutionService = Container.get(UnsavedManualExecutionService);

	addScalingMainWorkflowEventHooks(hooks, data);
	hookFunctionsSaveProgress(hooks, optionalParameters);
	hookFunctionsPostExecute(hooks);
	hookFunctionsFinalizeExecutionStatus(hooks);

	hooks.addHandler('workflowExecuteAfter', async function (fullRunData) {
		// Only process executions that have reached a terminal status.
		// We check `status` (not the deprecated `finished` field) because
		// errored executions have `finished = false` but a terminal `status`.
		const terminalStatuses: ExecutionStatus[] = ['success', 'error', 'crashed', 'canceled'];
		if (!terminalStatuses.includes(fullRunData.status) && !fullRunData.waitTill) return;

		const isManualMode = this.mode === 'manual';

		if (isManualMode && !saveSettings.manual && !fullRunData.waitTill) {
			/**
			 * When manual executions are not being saved, we only soft-delete
			 * the execution so that the user can access its binary data
			 * while building their workflow.
			 *
			 * The manual execution and its binary data will be hard-deleted
			 * on the next pruning cycle after the grace period set by
			 * `EXECUTIONS_DATA_HARD_DELETE_BUFFER`.
			 *
			 * The worker already wrote the run data, so until then the user
			 * recorded as its starter can also read it.
			 */
			await executionRepository.softDelete(this.executionId);
			await unsavedManualExecutionService.keep(this.executionId);

			return;
		}

		const shouldNotSave =
			(fullRunData.status === 'success' && !saveSettings.success) ||
			(fullRunData.status !== 'success' && !saveSettings.error);

		if (!isManualMode && shouldNotSave && !fullRunData.waitTill) {
			// If the worker save failed and WorkflowExecute swallowed the error, the execution row is
			// still unfinished and this delete ends the run. The gate inserts an `ended` row only when
			// this write ends the run, so no duplicate is written when the worker succeeded.
			const target = {
				workflowId: this.workflowData.id,
				executionId: this.executionId,
				storedAt: fullRunData.storedAt,
			};
			const finalState = {
				status: fullRunData.status,
				// oxlint-disable-next-line typescript/no-deprecated
				finished: fullRunData.finished ?? false,
				stoppedAt: fullRunData.stoppedAt,
			};
			const ledgerEnded = await ledgerEndedFactsForRun({
				executionId: this.executionId,
				workflow: this.workflowData,
				run: fullRunData,
				source,
			});
			if (ledgerEnded) {
				await executionPersistence.deleteInFlightExecution(target, finalState, { ledgerEnded });
			} else {
				await executionPersistence.deleteInFlightExecution(target, finalState);
			}
		} else {
			// Only save metadata if execution is being kept
			await updateExistingExecutionMetadata(
				this.executionId,
				fullRunData.data?.resultData?.metadata,
			);
		}
	});

	// When running with worker mode, main process executes
	// Only workflowExecuteBefore + workflowExecuteAfter
	// So to avoid confusion, we are removing other hooks.
	hooks.handlers.nodeExecuteBefore = [];
	hooks.handlers.nodeExecuteAfter = [];

	Container.get(ModulesHooksRegistry).addHooks(hooks, source, { executedInThisProcess: false });

	return hooks;
}

/**
 * Returns ExecutionLifecycleHooks instance for the main process in regular mode
 */
export function getLifecycleHooksForRegularMain(
	data: IWorkflowExecutionDataProcess,
	executionId: string,
): ExecutionLifecycleHooks {
	const {
		pushRef,
		retryOf,
		executionMode,
		workflowData,
		userId,
		projectId,
		projectName,
		telemetryMetadata,
	} = data;
	const source = data.source ?? data.executionData?.manualData?.source;
	const suppressErrorWorkflow = resolveSuppressErrorWorkflow(data);
	const hooks = new ExecutionLifecycleHooks(
		executionMode,
		executionId,
		workflowData,
		retryOf ?? undefined,
	);
	const saveSettings = toSaveSettings(workflowData.settings);
	const optionalParameters = {
		pushRef,
		pushRefUserId: getPushRefUserId(data),
		retryOf: retryOf ?? undefined,
		saveSettings,
		source,
		suppressErrorWorkflow,
	};
	hookFunctionsMemoryGuard(hooks);
	// Read the marker here, so that a failed run without run data still names the agent.
	hookFunctionsWorkflowEvents(
		hooks,
		userId,
		projectId,
		projectName,
		source,
		telemetryMetadata,
		data.executionData?.parentAgentRun,
		data.executionData?.startData?.triggerNodeType,
	);
	hookFunctionsNodeEvents(hooks);
	hookFunctionsFinalizeExecutionStatus(hooks);
	hookFunctionsMoveTriggerFiles(hooks);
	hookFunctionsSave(hooks, optionalParameters);
	hookFunctionsPush(hooks, optionalParameters, source);
	hookFunctionsSaveProgress(hooks, optionalParameters);
	hookFunctionsStatistics(hooks, source);
	hookFunctionsPostExecute(hooks);
	Container.get(ModulesHooksRegistry).addHooks(hooks, source);
	return hooks;
}
