import { EventService } from '@n8n/backend-services';
import { GlobalConfig, TaskRunnersConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type {
	TaskResultData,
	RequesterMessage,
	BrokerMessage,
	RequestExpiredReason,
	TaskData,
} from '@n8n/task-runner';
import { AVAILABLE_RPC_METHODS } from '@n8n/task-runner';
import { isSerializedBuffer, serializeBuffer, toBuffer, ErrorReporter } from 'n8n-core';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { createResultOk, createResultError, type Result } from '@n8n/utils/result';
import type {
	EnvProviderState,
	IExecuteFunctions,
	Workflow,
	IRunExecutionData,
	INodeExecutionData,
	ITaskDataConnections,
	INode,
	INodeParameters,
	WorkflowExecuteMode,
	IExecuteData,
	IDataObject,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { NodeTypes } from '@/node-types';
import { TaskCancelledError } from '@/task-runners/errors/task-cancelled.error';
import { TaskRequestShutdownError } from '@/task-runners/errors/task-request-shutdown.error';
import { TaskRequestTimeoutError } from '@/task-runners/errors/task-request-timeout.error';

import { DataRequestResponseBuilder } from './data-request-response-builder';
import { DataRequestResponseStripper } from './data-request-response-stripper';

export type RequestAccept = (jobId: string) => void;
export type RequestReject = (reason: string | Error) => void;

export type TaskAccept = (data: TaskResultData) => void;
export type TaskReject = (error: unknown) => void;

export interface TaskRequest {
	requestId: string;
	taskType: string;
	settings: unknown;
	data: TaskData;
}

export interface Task {
	taskId: string;
	settings: unknown;
	data: TaskData;
}

interface ExecuteFunctionObject {
	[name: string]: ((...args: unknown[]) => unknown) | ExecuteFunctionObject;
}

export type RunnerStatus = { available: true } | { available: false; reason?: string };

@Service()
export abstract class TaskRequester {
	requestAcceptRejects: Map<
		string,
		{ accept: RequestAccept; reject: RequestReject; requestedAt: number; taskType: string }
	> = new Map();

	taskAcceptRejects: Map<string, { accept: TaskAccept; reject: TaskReject }> = new Map();

	tasks: Map<string, Task> = new Map();

	private readonly dataResponseBuilder = new DataRequestResponseBuilder();

	private readonly executionIdsToTaskIds: Map<string, Set<string>> = new Map();

	private readonly unavailableRunners: Map<string, string> = new Map();

	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly eventService: EventService,
		private readonly taskRunnersConfig: TaskRunnersConfig,
		private readonly globalConfig: GlobalConfig,
		protected readonly errorReporter: ErrorReporter,
	) {}

	setRunnerUnavailable(taskType: string, reason: string) {
		this.unavailableRunners.set(taskType, reason);
	}

	getRunnerStatus(taskType: string): RunnerStatus {
		const reason = this.unavailableRunners.get(taskType);
		return reason ? { available: false, reason } : { available: true };
	}

	async startTask<TData, TError>(
		additionalData: IWorkflowExecuteAdditionalData,
		taskType: string,
		settings: unknown,
		executeFunctions: IExecuteFunctions,
		inputData: ITaskDataConnections,
		node: INode,
		workflow: Workflow,
		runExecutionData: IRunExecutionData,
		runIndex: number,
		itemIndex: number,
		activeNodeName: string,
		connectionInputData: INodeExecutionData[],
		siblingParameters: INodeParameters,
		mode: WorkflowExecuteMode,
		envProviderState: EnvProviderState,
		executeData?: IExecuteData,
		defaultReturnRunIndex = -1,
		selfData: IDataObject = {},
		contextNodeName: string = activeNodeName,
	): Promise<Result<TData, TError>> {
		const data: TaskData = {
			workflow,
			runExecutionData,
			runIndex,
			connectionInputData,
			inputData,
			node,
			executeFunctions,
			itemIndex,
			siblingParameters,
			mode,
			envProviderState,
			executeData,
			defaultReturnRunIndex,
			selfData,
			contextNodeName,
			activeNodeName,
			additionalData,
		};

		const request: TaskRequest = {
			requestId: nanoid(),
			taskType,
			settings,
			data,
		};

		const taskIdPromise = new Promise<string>((resolve, reject) => {
			this.requestAcceptRejects.set(request.requestId, {
				accept: resolve,
				reject,
				requestedAt: Date.now(),
				taskType,
			});
		});

		this.sendMessage({
			type: 'requester:taskrequest',
			requestId: request.requestId,
			taskType,
		});

		const taskId = await taskIdPromise;

		const task: Task = {
			taskId,
			data,
			settings,
		};
		this.tasks.set(task.taskId, task);

		if (additionalData.executionId) {
			const taskIds = this.executionIdsToTaskIds.get(additionalData.executionId) ?? new Set();
			taskIds.add(taskId);
			this.executionIdsToTaskIds.set(additionalData.executionId, taskIds);
		}

		this.eventService.emit('runner-task-requested', {
			taskId: task.taskId,
			nodeId: task.data.node.id,
			workflowId: task.data.workflow.id,
			executionId: task.data.additionalData.executionId ?? 'unknown',
		});

		try {
			const dataPromise = new Promise<TaskResultData>((resolve, reject) => {
				this.taskAcceptRejects.set(task.taskId, {
					accept: resolve,
					reject,
				});
			});

			this.sendMessage({
				type: 'requester:tasksettings',
				taskId,
				settings,
			});

			const resultData = await dataPromise;

			this.eventService.emit('runner-response-received', {
				taskId: task.taskId,
				nodeId: task.data.node.id,
				workflowId: task.data.workflow.id,
				executionId: task.data.additionalData.executionId ?? 'unknown',
			});

			// Set custom execution data (`$execution.customData`) if sent
			if (resultData.customData) {
				Object.entries(resultData.customData).forEach(([k, v]) => {
					if (!runExecutionData.resultData.metadata) {
						runExecutionData.resultData.metadata = {};
					}
					runExecutionData.resultData.metadata[k] = v;
				});
			}

			const { staticData: incomingStaticData } = resultData;

			// if the runner sent back static data, then it changed, so update it
			if (incomingStaticData) workflow.overrideStaticData(incomingStaticData);

			return createResultOk(resultData.result as TData);
		} catch (e: unknown) {
			return createResultError(e as TError);
		} finally {
			this.tasks.delete(taskId);
			this.clearExecutionsMap(taskId);
		}
	}

	cancelTasks(executionId: string) {
		for (const taskId of this.getTaskIds(executionId)) {
			this.cancelTask(taskId);
		}
	}

	private getTaskIds(executionId: string): Set<string> {
		return this.executionIdsToTaskIds.get(executionId) ?? new Set();
	}

	private cancelTask(taskId: string, reason = 'Task cancelled by user') {
		const task = this.tasks.get(taskId);
		if (!task) return;

		this.tasks.delete(taskId);

		this.sendMessage({
			type: 'requester:taskcancel',
			taskId,
			reason,
		});

		const acceptReject = this.taskAcceptRejects.get(taskId);
		if (acceptReject) {
			acceptReject.reject(new TaskCancelledError(reason));
			this.taskAcceptRejects.delete(taskId);
		}
	}

	private clearExecutionsMap(taskId: string) {
		for (const [executionId, taskIds] of this.executionIdsToTaskIds.entries()) {
			if (taskIds.has(taskId)) {
				taskIds.delete(taskId);
				if (taskIds.size === 0) {
					this.executionIdsToTaskIds.delete(executionId);
				}
				break;
			}
		}
	}

	sendMessage(_message: RequesterMessage.ToBroker.All) {}

	onMessage(message: BrokerMessage.ToRequester.All) {
		switch (message.type) {
			case 'broker:taskready':
				this.taskReady(message.requestId, message.taskId);
				break;
			case 'broker:taskdone':
				this.taskDone(message.taskId, message.data);
				break;
			case 'broker:taskerror':
				this.taskError(message.taskId, message.error);
				break;
			case 'broker:requestexpired':
				this.requestExpired(message.requestId, message.reason);
				break;
			case 'broker:taskdatarequest':
				this.sendTaskData(message.taskId, message.requestId, message.requestParams);
				break;
			case 'broker:nodetypesrequest':
				this.sendNodeTypes(message.taskId, message.requestId, message.requestParams);
				break;
			case 'broker:rpc':
				void this.handleRpc(message.taskId, message.callId, message.name, message.params);
				break;
		}
	}

	taskReady(requestId: string, taskId: string) {
		const acceptReject = this.requestAcceptRejects.get(requestId);
		if (!acceptReject) {
			this.rejectTask(
				taskId,
				'Request ID not found. In multi-main setup, it is possible for one of the mains to have reported ready state already.',
			);
			return;
		}

		acceptReject.accept(taskId);
		this.requestAcceptRejects.delete(requestId);
	}

	requestExpired(requestId: string, reason: RequestExpiredReason) {
		const acceptReject = this.requestAcceptRejects.get(requestId);
		if (!acceptReject) return;

		// Shutdown is expected. Reporting it as a runner timeout sends a Sentry event
		// and tells the user a task request timed out while n8n was already stopping.
		if (reason === 'draining') {
			acceptReject.reject(new TaskRequestShutdownError());
			this.requestAcceptRejects.delete(requestId);
			return;
		}

		const elapsedSeconds = Math.round((Date.now() - acceptReject.requestedAt) / 1000);

		const error = new TaskRequestTimeoutError({
			reason,
			taskType: acceptReject.taskType,
			elapsedSeconds,
			isSelfHosted: this.globalConfig.deployment.type !== 'cloud',
		});

		this.errorReporter.error('Task request timed out', {
			extra: {
				requestId,
				elapsedSeconds,
				timeout: this.taskRunnersConfig.taskRequestTimeout,
				deploymentType: this.globalConfig.deployment.type,
			},
			tags: {
				issue: 'task-runners-timeouts',
				reason,
			},
		});

		acceptReject.reject(error);
		this.requestAcceptRejects.delete(requestId);
	}

	rejectTask(jobId: string, reason: string) {
		this.sendMessage({
			type: 'requester:taskcancel',
			taskId: jobId,
			reason,
		});
	}

	taskDone(taskId: string, data: TaskResultData) {
		const acceptReject = this.taskAcceptRejects.get(taskId);
		if (acceptReject) {
			acceptReject.accept(data);
			this.taskAcceptRejects.delete(taskId);
		}
	}

	taskError(taskId: string, error: unknown) {
		const acceptReject = this.taskAcceptRejects.get(taskId);
		if (acceptReject) {
			acceptReject.reject(error);
			this.taskAcceptRejects.delete(taskId);
		}
	}

	sendTaskData(
		taskId: string,
		requestId: string,
		requestParams: BrokerMessage.ToRequester.TaskDataRequest['requestParams'],
	) {
		const job = this.tasks.get(taskId);
		if (!job) {
			// TODO: logging
			return;
		}

		const dataRequestResponse = this.dataResponseBuilder.buildFromTaskData(job.data);

		const strippedData = new DataRequestResponseStripper(
			dataRequestResponse,
			requestParams,
		).strip();

		this.sendMessage({
			type: 'requester:taskdataresponse',
			taskId,
			requestId,
			data: strippedData,
		});
	}

	sendNodeTypes(
		taskId: string,
		requestId: string,
		neededNodeTypes: BrokerMessage.ToRequester.NodeTypesRequest['requestParams'],
	) {
		const nodeTypes = this.nodeTypes.getNodeTypeDescriptions(neededNodeTypes);

		this.sendMessage({
			type: 'requester:nodetypesresponse',
			taskId,
			requestId,
			nodeTypes,
		});
	}

	async handleRpc(
		taskId: string,
		callId: string,
		name: BrokerMessage.ToRequester.RPC['name'],
		params: unknown[],
	) {
		const job = this.tasks.get(taskId);
		if (!job) {
			// TODO: logging
			return;
		}

		try {
			if (!AVAILABLE_RPC_METHODS.includes(name)) {
				this.sendMessage({
					type: 'requester:rpcresponse',
					taskId,
					callId,
					status: 'error',
					data: 'Method not allowed',
				});
				return;
			}
			const splitPath = name.split('.');

			const funcs = job.data.executeFunctions;

			let func: ((...args: unknown[]) => Promise<unknown>) | undefined = undefined;
			let funcObj: ExecuteFunctionObject[string] | undefined =
				funcs as unknown as ExecuteFunctionObject;
			for (const part of splitPath) {
				funcObj = (funcObj as ExecuteFunctionObject)[part] ?? undefined;
				if (!funcObj) {
					break;
				}
			}
			func = funcObj as unknown as (...args: unknown[]) => Promise<unknown>;
			if (!func) {
				this.sendMessage({
					type: 'requester:rpcresponse',
					taskId,
					callId,
					status: 'error',
					data: 'Could not find method',
				});
				return;
			}

			// Convert any serialized buffers back to buffers
			for (let i = 0; i < params.length; i++) {
				const paramValue = params[i];
				if (isSerializedBuffer(paramValue)) {
					params[i] = toBuffer(paramValue);
				}
			}

			const data = await func.call(funcs, ...params);

			let encoded: unknown = data;
			try {
				if (Buffer.isBuffer(data)) encoded = serializeBuffer(data);
			} catch (error) {
				this.sendMessage({
					type: 'requester:rpcresponse',
					taskId,
					callId,
					status: 'error',
					data: `Failed to encode RPC response: ${ensureError(error).message}`,
				});
				return;
			}

			this.sendMessage({
				type: 'requester:rpcresponse',
				taskId,
				callId,
				status: 'success',
				data: encoded,
			});
		} catch (error) {
			this.sendMessage({
				type: 'requester:rpcresponse',
				taskId,
				callId,
				status: 'error',
				data: error instanceof Error ? { ...error, message: error.message } : error,
			});
		}
	}
}
