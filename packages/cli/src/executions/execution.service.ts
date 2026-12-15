import type { DeleteExecutionsDto } from '@n8n/api-types';
import { ExecutionRedactionQueryDtoSchema } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	EventService,
	ExecutionRedactionServiceProxy,
	WorkflowVersionedSettingsService,
	loginIdOf,
} from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type {
	CreateExecutionPayload,
	ExecutionSummaries,
	IExecutionBase,
	IExecutionResponse,
	IGetExecutionsQueryFilter,
	OperationContext,
	User,
} from '@n8n/db';
import {
	AnnotationTagMappingRepository,
	ExecutionAnnotationRepository,
	ExecutionAnnotationV2Repository,
	ExecutionRepository,
	isForeignKeyConstraintError,
	WorkflowHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { stringify } from 'flatted';
import { validate as jsonSchemaValidate } from 'jsonschema';
import type {
	ExecutionError,
	ExecutionStatus,
	INode,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	IWorkflowExecutionTelemetryMetadata,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import {
	ManualExecutionCancelledError,
	Workflow,
	WorkflowOperationError,
	createEmptyRunExecutionData,
	createErrorExecutionData,
	isTerminalExecutionStatus,
	runDataUsedDynamicCredentials,
	WORKFLOW_ENGINE_TYPES,
} from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import { AbortedExecutionRetryError } from '@/errors/aborted-execution-retry.error';
import { MissingExecutionStopError } from '@/errors/missing-execution-stop.error';
import { QueuedExecutionRetryError } from '@/errors/queued-execution-retry.error';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import type { IExecutionFlattedResponse } from '@/interfaces';
import { License } from '@/license';
import { NodeTypes } from '@/node-types';
import { userHasScopes } from '@/permissions.ee/check-access';
import { ExecutionStopService } from '@/scaling/execution-stop.service';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { OwnershipService } from '@/services/ownership.service';
import { WaitTracker } from '@/wait-tracker';
import { WorkflowRunner } from '@/workflow-runner';
import { getWorkflowProjectDetailsSafe } from '@/workflows/utils';

import { EngineV2ExecutionReader } from './engine-v2-execution-reader.service';
import { MissingExecutionDataError } from './execution-data/missing-execution-data.error';
import { isExecutionIdV2, type ExecutionIdV2 } from './execution-id';
import { ExecutionCancelService } from './execution-cancel.service';
import { ExecutionPersistence } from './execution-persistence';

import type { ExecutionRequest, RetriedExecution, StopResult } from './execution.types';
import { toUserLike } from '@/utils/to-user-like';

export const schemaGetExecutionsQueryFilter = {
	$id: '/IGetExecutionsQueryFilter',
	type: 'object',
	properties: {
		mode: { type: 'string' },
		status: {
			type: 'array',
			items: { type: 'string' },
		},
		workflowId: { anyOf: [{ type: 'integer' }, { type: 'string' }] },
		metadata: { type: 'array', items: { $ref: '#/$defs/metadata' } },
		startedAfter: { type: 'date-time' },
		startedBefore: { type: 'date-time' },
		annotationTags: { type: 'array', items: { type: 'string' } },
		vote: { type: 'string' },
		projectId: { type: 'string' },
		workflowVersionId: { type: 'string' },
		engine: { type: 'string', enum: [...WORKFLOW_ENGINE_TYPES] },
	},
	$defs: {
		metadata: {
			type: 'object',
			required: ['key', 'value'],
			properties: {
				key: {
					type: 'string',
				},
				value: { type: 'string' },
				exactMatch: {
					type: 'boolean',
					default: true,
				},
			},
		},
	},
};

export const allowedExecutionsQueryFilterFields = Object.keys(
	schemaGetExecutionsQueryFilter.properties,
);

@Service()
export class ExecutionService {
	private readonly v2AnnotationLocks = new Map<string, Promise<void>>();

	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly activeExecutions: ActiveExecutions,
		private readonly executionAnnotationRepository: ExecutionAnnotationRepository,
		private readonly executionAnnotationV2Repository: ExecutionAnnotationV2Repository,
		private readonly annotationTagMappingRepository: AnnotationTagMappingRepository,
		private readonly executionRepository: ExecutionRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly nodeTypes: NodeTypes,
		private readonly waitTracker: WaitTracker,
		private readonly workflowRunner: WorkflowRunner,
		private readonly concurrencyControl: ConcurrencyControlService,
		private readonly license: License,
		private readonly eventService: EventService,
		private readonly executionRedactionServiceProxy: ExecutionRedactionServiceProxy,
		private readonly executionStopService: ExecutionStopService,
		private readonly ownershipService: OwnershipService,
		private readonly engineV2ExecutionReader: EngineV2ExecutionReader,
		private readonly engineDataPlane: EngineDataPlaneProxyService,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
		private readonly executionCancelService: ExecutionCancelService,
		private readonly binaryDataAccessService: BinaryDataAccessService,
	) {}

	/**
	 * Editor/internal GET: load an execution for display, apply redaction, and
	 * return flatted `data` (`IExecutionFlattedResponse`).
	 *
	 * Prefer this for the private executions API. For a domain entity with
	 * caller-controlled options, use {@link findOneInWorkflows}.
	 */
	async findOne(
		req: ExecutionRequest.GetOne | ExecutionRequest.Update,
		sharedWorkflowIds: string[],
	): Promise<IExecutionFlattedResponse | undefined> {
		if (!sharedWorkflowIds.length) return undefined;

		const { id: executionId } = req.params;
		let execution: IExecutionResponse | IExecutionBase | undefined;
		try {
			execution = await this.findOneAcrossEngines(executionId, sharedWorkflowIds, {
				maxDataSizeBytes: this.globalConfig.executions.maxDisplaySize,
			});
		} catch (error) {
			if (error instanceof MissingExecutionDataError) {
				throw new NotFoundError(
					'Data for this execution is unavailable. It may have already been deleted based on your data retention settings.',
				);
			}
			throw error;
		}

		if (!execution) {
			this.logger.info('Attempt to read execution was blocked due to insufficient permissions', {
				userId: req.user.id,
				executionId,
			});
			return undefined;
		}

		if (!('data' in execution)) {
			throw new UnexpectedError('Expected execution data for display read');
		}

		let redactExecutionData: boolean | undefined;
		const redactQuery = ExecutionRedactionQueryDtoSchema.safeParse(req.query);
		if (redactQuery.success) {
			redactExecutionData = redactQuery.data.redactExecutionData;
		}

		const processedExecution = await this.executionRedactionServiceProxy.processExecution(
			execution,
			{
				user: req.user,
				redactExecutionData,
				ipAddress: req.ip ?? '',
				userAgent: req.headers['user-agent'] ?? '',
			},
		);

		return {
			...execution,
			data: stringify(processedExecution.data),
			dataTooLargeToDisplay: execution.dataTooLargeToDisplay,
		};
	}

	async getLastSuccessfulExecution(
		workflowId: string,
		user: User,
		redactExecutionData?: boolean,
	): Promise<IExecutionResponse | undefined> {
		// Reading a workflow is not reading its runs: a custom project role can
		// hold `workflow:read` without `execution:read`, as in the executions API.
		const canReadExecutions = await userHasScopes(user, ['execution:read'], false, {
			workflowId,
		});
		if (!canReadExecutions) return undefined;

		const execution = this.workflowVersionedSettings.isEnabled()
			? await this.lastSuccessfulExecutionOnEitherEngine(workflowId)
			: await this.lastSuccessfulExecutionOnEngineV1(workflowId);
		if (!execution) return undefined;

		await this.executionRedactionServiceProxy.processExecution(execution, {
			user,
			redactExecutionData,
		});
		return execution;
	}

	/**
	 * Manual runs use the draft engine and production runs use the published one,
	 * so the latest success can be on either engine.
	 */
	private async lastSuccessfulExecutionOnEitherEngine(
		workflowId: string,
	): Promise<IExecutionResponse | undefined> {
		const [v1Execution, v2Execution] = await Promise.all([
			this.lastSuccessfulExecutionOnEngineV1(workflowId),
			this.engineV2ExecutionReader.findLatest({ status: ['success'] }, [workflowId]),
		]);
		if (!v1Execution || !v2Execution) return v1Execution ?? v2Execution;

		// Both engines pick their newest run by creation. A queued run can start
		// after a newer one, so comparing start times would mix two orders.
		return v2Execution.createdAt.getTime() > v1Execution.createdAt.getTime()
			? v2Execution
			: v1Execution;
	}

	private async lastSuccessfulExecutionOnEngineV1(
		workflowId: string,
	): Promise<IExecutionResponse | undefined> {
		const executions = await this.executionPersistence.findMultipleExecutions(
			{
				select: [
					'id',
					'mode',
					'createdAt',
					'startedAt',
					'stoppedAt',
					'workflowId',
					'jsonSizeBytes',
				],
				where: {
					workflowId,
					status: 'success',
				},
				order: { id: 'DESC' },
				take: 1,
			},
			{
				includeData: true,
				unflattenData: true,
				maxDataSizeBytes: this.globalConfig.executions.maxDisplaySize,
			},
		);

		return executions[0];
	}

	async retry(
		{
			executionId,
			options = {},
			sharedWorkflowIds,
			user,
			telemetryMetadata,
		}: {
			executionId: string;
			options?: { loadWorkflow?: boolean; redactExecutionData?: boolean };
			sharedWorkflowIds: string[];
			user: User;
			telemetryMetadata?: IWorkflowExecutionTelemetryMetadata;
		},
		ctx: OperationContext = {},
	): Promise<RetriedExecution> {
		const execution = await this.executionPersistence.findWithUnflattenedData(
			executionId,
			sharedWorkflowIds,
		);

		if (!execution) {
			this.logger.info(
				'Attempt to retry an execution was blocked due to insufficient permissions',
				{
					userId: user.id,
					executionId,
				},
			);
			throw new NotFoundError(`The execution with the ID "${executionId}" does not exist.`);
		}

		if (execution.status === 'new') throw new QueuedExecutionRetryError();

		if (!execution.data.executionData) throw new AbortedExecutionRetryError();

		// oxlint-disable-next-line typescript/no-deprecated
		if (execution.finished) {
			throw new ConflictError('The execution succeeded, so it cannot be retried.');
		}

		// A retry reuses the original run's identity, so its private credentials
		// resolve as the user who started it. Only that user may retry it.
		const runtimeData = execution.data.executionData.runtimeData;
		const usesDynamicCredentials =
			runtimeData?.usesDynamicCredentials === true ||
			runDataUsedDynamicCredentials(execution.data.resultData?.runData);
		if (usesDynamicCredentials && runtimeData?.executedByUserId !== user.id) {
			this.logger.info('Attempt to retry an execution was blocked because it ran as another user', {
				userId: user.id,
				executionId,
			});
			throw new ForbiddenError(
				"This execution ran with another user's credentials. Run the workflow yourself instead.",
			);
		}

		// The saved workflow can reference private credentials that the original
		// run did not. Keep the original identity and trigger secrets only for the
		// user the run belongs to. Sub-workflows inherit this context, so this also covers them.
		if (runtimeData && runtimeData.executedByUserId !== user.id) {
			delete runtimeData.credentials;
			delete runtimeData.secureArtifacts;
		}

		// The saved run can grant read access to stored files that its own workflow
		// does not own, such as chat files. The grant is for the user who started
		// the run. Chat hub and the Assistant record that user in `manualData`, and
		// that user keeps the grant. For other users, or when the run records no
		// user, keep only the files that the user who retries can read, as a manual
		// run does. Chat files never pass this check.
		const grantedIds = execution.data.binaryDataAccess;
		if (grantedIds?.length && execution.data.manualData?.userId !== user.id) {
			const readable = await this.filterReadableBinaryDataIds(user, grantedIds);
			execution.data.binaryDataAccess = readable.length > 0 ? readable : undefined;
		}

		const executionMode = 'retry';

		// oxlint-disable-next-line typescript/no-deprecated
		execution.workflowData.active = false;
		execution.workflowData.activeVersionId = null;

		// Start the workflow
		const data: IWorkflowExecutionDataProcess = {
			executionMode,
			// A retry is a new root execution. It must not take the root mode of the original run.
			executionData: { ...execution.data, rootExecutionMode: undefined },
			retryOf: executionId,
			workflowData: execution.workflowData,
			userId: user.id,
			// The retry caller awaits the result below, so a worker must not park it.
			callerAwaitsOutcome: 'completion',
			...(telemetryMetadata ? { telemetryMetadata } : {}),
		};

		const { lastNodeExecuted } = data.executionData!.resultData;

		if (lastNodeExecuted) {
			// Remove the old error and the data of the last run of the node that it can be replaced
			delete data.executionData!.resultData.error;
			const nodeRunData = data.executionData!.resultData.runData?.[lastNodeExecuted];
			if (
				nodeRunData &&
				nodeRunData.length > 0 &&
				nodeRunData[nodeRunData.length - 1].error !== undefined
			) {
				// Remove results only if it is an error.
				// If we are retrying due to a crash, the information is simply success info from last node
				nodeRunData.pop();
				// Stack will determine what to run next
			}
		}

		if (options.loadWorkflow) {
			// Loads the currently saved workflow to execute instead of the
			// one saved at the time of the execution.
			const workflowId = execution.workflowData.id;
			const workflowData = (await this.workflowRepository.findOneBy({
				id: workflowId,
			})) as IWorkflowBase;

			if (workflowData === undefined) {
				throw new UserError(
					'Workflow could not be found and so the data not be loaded for the retry.',
					{ extra: { workflowId } },
				);
			}

			data.workflowData = workflowData;

			const workflowInstance = new Workflow({
				id: workflowData.id,
				name: workflowData.name,
				nodes: workflowData.nodes,
				connections: workflowData.connections,
				active: false,
				nodeTypes: this.nodeTypes,
				staticData: undefined,
				settings: workflowData.settings,
			});

			// Replace all of the nodes in the execution stack with the ones of the new workflow
			for (const stack of data.executionData!.executionData!.nodeExecutionStack) {
				// Find the data of the last executed node in the new workflow
				const node = workflowInstance.getNode(stack.node.name);
				if (node === null) {
					this.logger.error('Failed to retry an execution because a node could not be found', {
						userId: user.id,
						executionId,
						nodeName: stack.node.name,
					});
					throw new WorkflowOperationError(
						`Could not find the node "${stack.node.name}" in workflow. It probably got deleted or renamed. Without it the workflow can sadly not be retried.`,
					);
				}

				// Replace the node data in the stack that it really uses the current data
				stack.node = node;
			}
		}

		const retriedExecutionId = await this.workflowRunner.run(data);

		const executionData = await this.activeExecutions.getPostExecutePromise(retriedExecutionId);

		if (!executionData) {
			throw new UnexpectedError('The retry did not start for an unknown reason.');
		}

		const { projectId, projectName } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			execution.workflowId,
		);

		this.eventService.emit('workflow-executed', {
			user: toUserLike(user),
			workflowId: execution.workflowId,
			workflowName: execution.workflowData.name,
			executionId: retriedExecutionId,
			projectId,
			projectName,
			source: 'user-retry',
			loginId: loginIdOf(ctx),
		});

		const summary: RetriedExecution = {
			id: retriedExecutionId,
			mode: executionData.mode,
			startedAt: executionData.startedAt,
			workflowId: execution.workflowId,
			// oxlint-disable-next-line typescript/no-deprecated
			finished: executionData.finished ?? false,
			retryOf: executionId,
			status: executionData.status,
			waitTill: executionData.waitTill,
			storedAt: execution.storedAt,
		};

		// A retry carries over the data of the nodes that ran before, so the data
		// is only returned to a user who may read the workflow's executions.
		const canReadExecutions = await userHasScopes(user, ['execution:read'], false, {
			workflowId: execution.workflowId,
		});
		if (!canReadExecutions) return summary;

		const response: Omit<IExecutionResponse, 'createdAt'> = {
			...summary,
			data: executionData.data,
			workflowData: execution.workflowData,
			customData: execution.customData,
			annotation: execution.annotation,
		};

		await this.executionRedactionServiceProxy.processExecution(response, {
			user,
			redactExecutionData: options.redactExecutionData,
			ctx,
		});

		return response;
	}

	private async filterReadableBinaryDataIds(user: User, ids: string[]): Promise<string[]> {
		const readable = await Promise.all(
			ids.map(async (id) => await this.binaryDataAccessService.hasReadAccess(user, id)),
		);
		return ids.filter((_, index) => readable[index]);
	}

	async delete(user: User, payload: DeleteExecutionsDto, sharedWorkflowIds: string[]) {
		const { deleteBefore, ids, filters: requestFiltersRaw } = payload;

		// Read the engine from the raw filter: if a field fails the schema, the
		// filters are dropped and a delete by date would match every v1 row.
		const engine: unknown = requestFiltersRaw?.engine;
		if (engine !== undefined && !WORKFLOW_ENGINE_TYPES.some((known) => known === engine)) {
			throw new BadRequestError('Unknown engine in the executions filter');
		}

		// A delete by date reaches only the engine v1 table, so an engine v2 filter
		// matches nothing there.
		if (deleteBefore && engine === 'v2') return;

		let requestFilters: IGetExecutionsQueryFilter | undefined;
		if (requestFiltersRaw) {
			try {
				Object.keys(requestFiltersRaw).map((key) => {
					if (!allowedExecutionsQueryFilterFields.includes(key)) delete requestFiltersRaw[key];
				});
				if (jsonSchemaValidate(requestFiltersRaw, schemaGetExecutionsQueryFilter).valid) {
					requestFilters = requestFiltersRaw;
				}
			} catch (error) {
				throw new InternalServerError('Parameter "filter" contained invalid JSON string.', error);
			}
		}

		// oxlint-disable-next-line typescript/no-deprecated
		if (requestFilters?.metadata && !this.license.isAdvancedExecutionFiltersEnabled()) {
			delete requestFilters.metadata;
		}

		await this.executionPersistence.hardDeleteBy({
			filters: requestFilters,
			accessibleWorkflowIds: sharedWorkflowIds,
			deleteConditions: { deleteBefore, ids },
		});

		this.eventService.emit('execution-deleted', {
			user: toUserLike(user),
			executionIds: ids ?? [],
			deleteBefore,
		});
	}

	async createErrorExecution(
		error: ExecutionError,
		node: INode,
		workflowData: IWorkflowBase,
		workflow: Workflow,
		mode: WorkflowExecuteMode,
	) {
		const saveDataErrorExecutionDisabled =
			workflowData?.settings?.saveDataErrorExecution === 'none';

		if (saveDataErrorExecutionDisabled) return;

		const executionData = createErrorExecutionData(node, error);

		const fullExecutionData: CreateExecutionPayload = {
			data: executionData,
			mode,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
			finished: false,
			workflowData,
			workflowId: workflow.id,
			stoppedAt: new Date(),
			status: 'error',
		};

		await this.executionPersistence.createRecordWithoutRun(fullExecutionData);
	}

	// ----------------------------------
	//             new API
	// ----------------------------------

	/**
	 * @returns
	 *  - the number of concurrent executions
	 *  - `-1` if the count is not applicable (e.g. in 'queue' mode or if concurrency control is disabled)
	 *
	 * In 'queue' mode, concurrency control is applied per worker, so returning a global count of concurrent executions
	 * would not be meaningful or helpful.
	 */
	async getConcurrentExecutionsCount() {
		if (!this.isConcurrentExecutionsCountSupported()) {
			return -1;
		}

		return await this.executionRepository.getConcurrentExecutionsCount();
	}

	private isConcurrentExecutionsCountSupported(): boolean {
		const isConcurrencyEnabled = this.globalConfig.executions.concurrency.productionLimit !== -1;
		const isInRegularMode = this.globalConfig.executions.mode === 'regular';

		if (!isConcurrencyEnabled || !isInRegularMode) {
			return false;
		}

		return true;
	}

	async findEnqueuedExecutionIds() {
		return await this.executionRepository.findEnqueuedIds();
	}

	async stop(executionId: string, sharedWorkflowIds: string[]): Promise<StopResult> {
		if (isExecutionIdV2(executionId)) {
			return await this.stopEngineV2Execution(executionId, sharedWorkflowIds);
		}

		const execution = await this.executionPersistence.findWithUnflattenedData(
			executionId,
			sharedWorkflowIds,
		);

		if (!execution) {
			this.logger.info(
				`Unable to stop execution "${executionId}" as it was not found or not accessible`,
				{
					executionId,
				},
			);

			throw new MissingExecutionStopError(executionId);
		}

		return await this.stopV1Execution(execution);
	}

	private async stopV1Execution(execution: IExecutionResponse): Promise<StopResult> {
		this.assertStoppable(execution);

		// oxlint-disable-next-line typescript/no-deprecated
		const { mode, startedAt, stoppedAt, finished, status } =
			this.globalConfig.executions.mode === 'regular'
				? await this.stopInRegularMode(execution)
				: await this.stopInScalingMode(execution);

		return {
			mode,
			startedAt: new Date(startedAt),
			stoppedAt: stoppedAt ? new Date(stoppedAt) : undefined,
			finished,
			status,
		};
	}

	async stopMany(query: ExecutionSummaries.StopExecutionFilterQuery, sharedWorkflowIds: string[]) {
		const executions = await this.executionRepository.findByStopExecutionsFilter(query);
		let stopped = 0;
		for (const { id } of executions) {
			try {
				await this.stop(id, sharedWorkflowIds);
				this.logger.debug(`Stopped execution ${id}`);
				stopped++;
			} catch (e) {
				// the throwing code already logs the failure otherwise
				if (!(e instanceof MissingExecutionStopError)) {
					this.logger.warn(
						`Unexpected error while attempting to stop execution ${id}: ${ensureError(e).message}`,
					);
				}
			}
		}

		return stopped;
	}

	/**
	 * Stop the sub-executions that a waiting parent waits for. The caller may not have access to
	 * a child's workflow. The child is stopped anyway, because it only runs for the parent.
	 */
	private async stopWaitingChildren(parentId: string, childIds: string[]) {
		if (childIds.length === 0) return;

		let unfinishedIds: string[];
		try {
			unfinishedIds = await this.findUnfinishedIds(childIds);
		} catch (error) {
			this.logger.warn('Failed to find the sub-executions of a stopped parent', {
				parentExecutionId: parentId,
				error: ensureError(error).message,
			});
			return;
		}

		for (const childId of unfinishedIds) {
			try {
				const child = await this.executionPersistence.findSingleExecution(childId, {
					includeData: true,
					unflattenData: true,
				});
				if (!child || isTerminalExecutionStatus(child.status)) continue;

				await this.stopV1Execution(child);
			} catch (error) {
				this.logger.warn('Failed to stop a sub-execution of a stopped parent', {
					parentExecutionId: parentId,
					executionId: childId,
					error: ensureError(error).message,
				});
			}
		}
	}

	/** Reads only the status column, so the data of executions that ended is never loaded. */
	private async findUnfinishedIds(executionIds: string[]) {
		const statuses = await this.executionPersistence.findStatusesByIds(executionIds);
		return statuses.filter(({ status }) => !isTerminalExecutionStatus(status)).map(({ id }) => id);
	}

	private assertStoppable(execution: IExecutionResponse) {
		const STOPPABLE_STATUSES: ExecutionStatus[] = ['new', 'unknown', 'waiting', 'running'];

		if (!STOPPABLE_STATUSES.includes(execution.status)) {
			throw this.notStoppableError(execution.id, execution.status);
		}
	}

	private notStoppableError(executionId: string, status: string) {
		return new WorkflowOperationError(
			`Only running or waiting executions can be stopped and ${executionId} is currently ${status}`,
		);
	}

	/**
	 * The data plane owns the run, so the cancel goes to the engine. The reader
	 * answers the visibility check: absent and inaccessible read alike.
	 */
	private async stopEngineV2Execution(
		executionId: ExecutionIdV2,
		sharedWorkflowIds: string[],
	): Promise<StopResult> {
		const execution = await this.engineV2ExecutionReader.findOne(executionId, sharedWorkflowIds);
		if (!execution) {
			this.logger.info(
				`Unable to stop execution "${executionId}" as it was not found or not accessible`,
				{ executionId },
			);
			throw new MissingExecutionStopError(executionId);
		}

		this.assertStoppable(execution);

		// The engine decides the race against completion, so its answer wins over the read above.
		const outcome = await this.engineDataPlane.cancelExecution(executionId);
		if (!outcome) throw new MissingExecutionStopError(executionId);
		if (!outcome.cancelled) throw this.notStoppableError(executionId, outcome.status);

		return {
			mode: execution.mode,
			startedAt: execution.startedAt,
			stoppedAt: outcome.finishedAt,
			finished: false,
			status: 'canceled',
		};
	}

	private async stopInRegularMode(execution: IExecutionResponse) {
		if (this.concurrencyControl.has(execution.id)) {
			this.concurrencyControl.remove({ mode: execution.mode, executionId: execution.id });
			return await this.stopBeforeRun(execution);
		}

		if (this.activeExecutions.has(execution.id)) {
			this.activeExecutions.stopExecution(
				execution.id,
				new ManualExecutionCancelledError(execution.id),
			);
		}

		if (this.waitTracker.has(execution.id)) {
			this.waitTracker.stopExecution(execution.id);
		}

		return await this.stopDuringRun(execution);
	}

	private async stopInScalingMode(execution: IExecutionResponse) {
		if (this.activeExecutions.has(execution.id)) {
			this.activeExecutions.stopExecution(
				execution.id,
				new ManualExecutionCancelledError(execution.id),
			);
		}

		if (this.waitTracker.has(execution.id)) {
			this.waitTracker.stopExecution(execution.id);
		}

		// Mark the execution as canceled before the broadcast. A worker that dequeues the job after
		// the update reads the canceled status and skips the job. The broadcast also runs when the
		// update fails, so a worker does not keep running the execution.
		try {
			return await this.stopDuringRun(execution);
		} finally {
			// Broadcast a stop to whichever worker runs this execution. Workers not running it ignore
			// the command. The abort-job triggered above only works on the main that enqueued the
			// job, so the broadcast is the only stop path for a subworkflow execution and for a
			// top-level job enqueued by another process. Both paths are idempotent.
			await this.executionStopService.requestStop(execution.id);
		}
	}

	private async stopBeforeRun(execution: IExecutionResponse): Promise<IExecutionResponse> {
		const {
			canceled: [canceled],
		} = await this.executionCancelService.markAsCanceled([execution.id]);
		if (canceled) {
			return { ...execution, status: 'canceled', stoppedAt: canceled.stoppedAt, waitTill: null };
		}

		// Nothing changed, so the run finished first and its own outcome is the answer.
		return await this.findCurrentOrThrow(execution);
	}

	private async findCurrentOrThrow(execution: IExecutionResponse) {
		const current = await this.executionPersistence.findWithUnflattenedData(execution.id, [
			execution.workflowId,
		]);
		if (!current) throw new MissingExecutionStopError(execution.id);
		return current;
	}

	private async stopDuringRun(execution: IExecutionResponse): Promise<IExecutionResponse> {
		const expectedStatus = execution.status;
		const waitingChildIds = expectedStatus === 'waiting' ? getWaitingChildIds(execution) : [];
		const error = new ManualExecutionCancelledError(execution.id);

		execution.data = execution.data ?? createEmptyRunExecutionData();
		execution.data.resultData.error = {
			...error,
			message: error.message,
			stack: error.stack,
		};
		execution.stoppedAt = new Date();
		execution.waitTill = null;
		execution.status = 'canceled';

		const { updated, ended } = await this.executionPersistence.saveExecutionOutcome(
			execution.id,
			execution,
			{ requireStatus: expectedStatus },
		);
		if (ended) {
			void this.executionCancelService.recordEnded([
				{
					id: execution.id,
					workflowId: execution.workflowId,
					workflowName: execution.workflowData?.name,
					mode: execution.mode,
					startedAt: execution.startedAt ?? null,
					stoppedAt: execution.stoppedAt,
				},
			]);
		}
		if (!updated) {
			const current = await this.findCurrentOrThrow(execution);
			if (current.status === 'canceled') return current;
			this.assertStoppable(current);
			return this.globalConfig.executions.mode === 'regular'
				? await this.stopInRegularMode(current)
				: await this.stopInScalingMode(current);
		}

		// The parent is canceled now, so a child that ends cannot resume it. The queue-mode
		// broadcast runs after this, so a failed broadcast does not skip the children.
		await this.stopWaitingChildren(execution.id, waitingChildIds);

		return execution;
	}

	async annotate(
		executionId: string,
		updateData: ExecutionRequest.ExecutionUpdatePayload,
		sharedWorkflowIds: string[],
	) {
		if (isExecutionIdV2(executionId)) {
			const execution = await this.engineV2ExecutionReader.findOne(executionId, sharedWorkflowIds, {
				includeData: false,
			});

			if (!execution) {
				this.logger.info('Attempt to read execution was blocked due to insufficient permissions', {
					executionId,
				});

				throw new NotFoundError('Execution not found');
			}

			// Serialize annotation and retention transitions per executionId so a clear
			// cannot unretain an execution after a concurrent write commits a new annotation.
			await this.withV2AnnotationLock(executionId, async () => {
				// Secure retention in DP before committing the CP annotation so a pruning
				// race or DP failure cannot leave an unprotected annotation behind.
				const retained = await this.engineDataPlane.setExecutionRetention(executionId, true);
				if (!retained) {
					throw new NotFoundError('Execution not found');
				}

				let isEmpty = false;
				try {
					({ isEmpty } = await this.executionAnnotationV2Repository.upsertWithTags(
						executionId,
						execution.workflowId,
						{
							vote: updateData.vote,
							tags: updateData.tags,
						},
					));
				} catch (error) {
					if (isForeignKeyConstraintError(error)) {
						throw new NotFoundError('Some tags not found');
					}
					throw error;
				}

				if (isEmpty) {
					await this.releaseRetentionIfAnnotationEmpty(executionId);
				}
			});
			return;
		}

		// Check if user can access the execution
		const execution = await this.executionRepository.findIfAccessible(
			executionId,
			sharedWorkflowIds,
		);

		if (!execution) {
			this.logger.info('Attempt to read execution was blocked due to insufficient permissions', {
				executionId,
			});

			throw new NotFoundError('Execution not found');
		}

		// Create or update execution annotation
		await this.executionAnnotationRepository.upsert(
			{ execution: { id: executionId }, vote: updateData.vote },
			['execution'],
		);

		// Upsert behavior differs for Postgres and sqlite,
		// so we need to fetch the annotation to get the ID
		const annotation = await this.executionAnnotationRepository.findOneOrFail({
			where: {
				execution: { id: executionId },
			},
		});

		if (updateData.tags) {
			await this.annotationTagMappingRepository.overwriteTags(annotation.id, updateData.tags);
		}
	}

	/**
	 * Load an execution from engine v1 or v2, based on the shape of the id.
	 * Returns `undefined` if the execution does not belong to one of `workflowIds`.
	 * A v2 execution has no retries or `waitTill`; its annotation is hydrated from CP.
	 */
	async findOneAcrossEngines(
		executionId: string,
		workflowIds: string[],
		options: {
			includeData?: boolean;
			includeAnnotation?: boolean;
			maxDataSizeBytes?: number;
		} = {},
	): Promise<IExecutionResponse | IExecutionBase | undefined> {
		if (isExecutionIdV2(executionId)) {
			const execution = await this.engineV2ExecutionReader.findOne(
				executionId,
				workflowIds,
				options,
			);
			if (!execution) return undefined;

			if ('data' in execution && options.includeAnnotation !== false) {
				const annotation = await this.executionAnnotationV2Repository.findWithTags(executionId);
				if (annotation) {
					execution.annotation = {
						vote: annotation.vote ?? null,
						tags: (annotation.tags ?? []).map(({ id, name }) => ({ id, name })),
					};
				}
			}

			return execution;
		}

		return await this.executionPersistence.findOneInWorkflows(executionId, workflowIds, options);
	}

	/**
	 * Load one execution scoped to `workflowIds` as a domain entity.
	 * Options control data/annotation inclusion; no redaction or flatting.
	 *
	 * Control-plane only. For an id that may come from either engine, use
	 * {@link findOneAcrossEngines}. For the editor flatted response, use
	 * {@link findOne}.
	 */
	async findOneInWorkflows(
		executionId: string,
		workflowIds: string[],
		options?: {
			includeData?: boolean;
			includeAnnotation?: boolean;
			maxDataSizeBytes?: number;
		},
	) {
		return await this.executionPersistence.findOneInWorkflows(executionId, workflowIds, options);
	}

	async findManyAndCount(
		workflowIds: string[],
		options: {
			limit: number;
			includeData?: boolean;
			lastId?: string;
			status?: ExecutionStatus;
			excludeRunning?: boolean;
			maxDataSizeBytes?: number;
			startedAfter?: string;
			startedBefore?: string;
		},
	): Promise<{ executions: IExecutionBase[]; count: number }> {
		const excludedExecutionsIds = options.excludeRunning
			? this.activeExecutions
					.getActiveExecutions()
					.filter(({ status }) => status === 'running')
					.map(({ id }) => id)
			: undefined;

		const listOptions = {
			limit: options.limit,
			includeData: options.includeData,
			lastId: options.lastId,
			status: options.status,
			excludedExecutionsIds,
			startedAfter: options.startedAfter,
			startedBefore: options.startedBefore,
		};

		const executions = await this.executionPersistence.findManyInWorkflows(
			workflowIds,
			listOptions,
			options.maxDataSizeBytes,
		);

		const newLastId = executions.length === 0 ? '0' : executions.at(-1)!.id;
		const count = await this.executionRepository.countInWorkflows(workflowIds, {
			...listOptions,
			lastId: newLastId,
		});

		return { executions, count };
	}

	async deleteOne(executionId: string, sharedWorkflowIds: string[]) {
		const execution = await this.findOneInWorkflows(executionId, sharedWorkflowIds, {
			includeData: false,
			includeAnnotation: false,
		});

		if (!execution) {
			throw new NotFoundError('Not Found');
		}

		if (execution.status === 'running') {
			throw new BadRequestError('Cannot delete a running execution');
		}

		if (execution.status === 'new') {
			this.concurrencyControl.remove({
				executionId: execution.id,
				mode: execution.mode,
			});
		}

		await this.executionPersistence.hardDelete({
			workflowId: execution.workflowId,
			executionId: execution.id,
			storedAt: execution.storedAt,
		});

		return execution;
	}

	async getExecutionTags(executionId: string, sharedWorkflowIds: string[]) {
		if (isExecutionIdV2(executionId)) {
			const execution = await this.engineV2ExecutionReader.findOne(executionId, sharedWorkflowIds, {
				includeData: false,
			});

			if (!execution) {
				throw new NotFoundError('Not Found');
			}

			const annotation = await this.executionAnnotationV2Repository.findWithTags(executionId);

			return (annotation?.tags ?? []).map(({ id, name, createdAt, updatedAt }) => ({
				id,
				name,
				createdAt,
				updatedAt,
			}));
		}

		const execution = await this.findOneInWorkflows(executionId, sharedWorkflowIds, {
			includeData: false,
			includeAnnotation: false,
		});

		if (!execution) {
			throw new NotFoundError('Not Found');
		}

		const annotation = await this.executionAnnotationRepository.findOne({
			where: { execution: { id: executionId } },
			relations: ['tags'],
		});

		return (annotation?.tags ?? []).map(({ id, name, createdAt, updatedAt }) => ({
			id,
			name,
			createdAt,
			updatedAt,
		}));
	}

	async updateExecutionTags(executionId: string, tagIds: string[], sharedWorkflowIds: string[]) {
		if (isExecutionIdV2(executionId)) {
			const execution = await this.engineV2ExecutionReader.findOne(executionId, sharedWorkflowIds, {
				includeData: false,
			});

			if (!execution) {
				throw new NotFoundError('Not Found');
			}

			return await this.withV2AnnotationLock(executionId, async () => {
				// Secure retention in DP before committing the CP annotation.
				const retained = await this.engineDataPlane.setExecutionRetention(executionId, true);
				if (!retained) {
					throw new NotFoundError('Not Found');
				}

				let isEmpty = false;
				try {
					({ isEmpty } = await this.executionAnnotationV2Repository.upsertWithTags(
						executionId,
						execution.workflowId,
						{ tags: tagIds },
					));
				} catch (error) {
					if (isForeignKeyConstraintError(error)) {
						throw new NotFoundError('Some tags not found');
					}
					throw error;
				}

				if (isEmpty) {
					await this.releaseRetentionIfAnnotationEmpty(executionId);
				}

				const updatedAnnotation =
					await this.executionAnnotationV2Repository.findWithTags(executionId);

				return (updatedAnnotation?.tags ?? []).map(({ id, name, createdAt, updatedAt }) => ({
					id,
					name,
					createdAt,
					updatedAt,
				}));
			});
		}

		const execution = await this.findOneInWorkflows(executionId, sharedWorkflowIds, {
			includeData: false,
			includeAnnotation: false,
		});

		if (!execution) {
			throw new NotFoundError('Not Found');
		}

		await this.executionAnnotationRepository.upsert({ execution: { id: executionId } }, [
			'execution',
		]);

		const annotation = await this.executionAnnotationRepository.findOneOrFail({
			where: { execution: { id: executionId } },
		});

		try {
			await this.annotationTagMappingRepository.overwriteTags(annotation.id, tagIds);
		} catch (error) {
			if (isForeignKeyConstraintError(error)) {
				throw new NotFoundError('Some tags not found');
			}
			throw error;
		}

		const updatedAnnotation = await this.executionAnnotationRepository.findOneOrFail({
			where: { execution: { id: executionId } },
			relations: ['tags'],
		});

		return (updatedAnnotation.tags ?? []).map(({ id, name, createdAt, updatedAt }) => ({
			id,
			name,
			createdAt,
			updatedAt,
		}));
	}

	private async withV2AnnotationLock<T>(
		executionId: ExecutionIdV2,
		fn: () => Promise<T>,
	): Promise<T> {
		const previous = this.v2AnnotationLocks.get(executionId) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = previous.then(async () => await current);
		this.v2AnnotationLocks.set(executionId, tail);

		await previous;
		try {
			return await fn();
		} finally {
			release();
			if (this.v2AnnotationLocks.get(executionId) === tail) {
				this.v2AnnotationLocks.delete(executionId);
			}
		}
	}

	private async releaseRetentionIfAnnotationEmpty(executionId: ExecutionIdV2): Promise<void> {
		// Re-check CP before unretaining in case another instance wrote an annotation concurrently.
		if (await this.executionAnnotationV2Repository.findWithTags(executionId)) {
			return;
		}
		await this.engineDataPlane.setExecutionRetention(executionId, false);
		// Re-check CP after unretaining and re-assert retention if a concurrent writer committed.
		if (await this.executionAnnotationV2Repository.findWithTags(executionId)) {
			await this.engineDataPlane.setExecutionRetention(executionId, true);
		}
	}

	async getExecutedVersions(
		workflowId: string,
	): Promise<Array<{ versionId: string; name: string | null; createdAt: Date }>> {
		const versionIds = await this.executionRepository.getDistinctVersionIds(workflowId);
		if (versionIds.length === 0) return [];

		const versions = await this.workflowHistoryRepository.findVersionSummaries(
			workflowId,
			versionIds,
		);

		return versions.map((v) => ({
			versionId: v.versionId,
			name: v.name,
			createdAt: v.createdAt,
		}));
	}
}

function getWaitingChildIds(execution: IExecutionResponse): string[] {
	return (
		execution.data?.executionData?.nodeExecutionStack?.[0]?.metadata?.waitingChildExecutionIds ?? []
	);
}
