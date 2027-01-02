import { DEFAULT_AGENT_PERSONALISATION, DeleteExecutionsDto } from '@n8n/api-types';
import type { ModuleName, ModuleRegistry } from '@n8n/backend-common';
import {
	type EventService,
	type ExecutionRedactionServiceProxy,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type {
	AnnotationTagMappingRepository,
	CanceledExecution,
	ExecutionAnnotationRepository,
	ExecutionEntity,
	IExecutionBase,
	IExecutionDb,
	IExecutionResponse,
	ExecutionRepository,
	Project,
	User,
	WorkflowHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { QueryFailedError } from '@n8n/typeorm';
import type { IRun, IRunData, IRunExecutionData, ITaskData } from 'n8n-workflow';
import { ManualExecutionCancelledError, WorkflowOperationError } from 'n8n-workflow';
import { setImmediate } from 'node:timers/promises';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import type { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import { AbortedExecutionRetryError } from '@/errors/aborted-execution-retry.error';
import { MissingExecutionStopError } from '@/errors/missing-execution-stop.error';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import type { EngineV2ExecutionReader } from '@/executions/engine-v2-execution-reader.service';
import { MissingExecutionDataError } from '@/executions/execution-data/missing-execution-data.error';
import type { ExecutionCancelService } from '@/executions/execution-cancel.service';
import type { AgentRunAttributionService } from '@/modules/agents/agent-run-attribution.service';
import type { ExecutionPersistence } from '@/executions/execution-persistence';

import { ExecutionService } from '@/executions/execution.service';
import type { ExecutionRequest } from '@/executions/execution.types';
import { ProductionHold } from '@/memory-guard/production-hold';
import type { ExecutionStopService } from '@/scaling/execution-stop.service';
import { ScalingService } from '@/scaling/scaling.service';
import type { Job } from '@/scaling/scaling.types';
import type { OwnershipService } from '@/services/ownership.service';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import type { WaitTracker } from '@/wait-tracker';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { WorkflowRunner } from '@/workflow-runner';

const V2_EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn().mockResolvedValue(true),
}));

describe('ExecutionService', () => {
	const scalingService = mockInstance(ScalingService);
	const activeExecutions = mock<ActiveExecutions>();
	const executionAnnotationRepository = mock<ExecutionAnnotationRepository>();
	const annotationTagMappingRepository = mock<AnnotationTagMappingRepository>();
	const executionRepository = mock<ExecutionRepository>();
	const executionPersistence = mock<ExecutionPersistence>();
	const executionCancelService = mock<ExecutionCancelService>();
	const agentRunAttribution = mock<AgentRunAttributionService>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const waitTracker = mock<WaitTracker>();
	const concurrencyControl = mock<ConcurrencyControlService>();
	const globalConfig = Container.get(GlobalConfig);
	const executionRedactionServiceProxy = mock<ExecutionRedactionServiceProxy>();
	const executionStopService = mock<ExecutionStopService>();
	const ownershipService = mock<OwnershipService>();
	const eventService = mock<EventService>();
	const engineV2ExecutionReader = mock<EngineV2ExecutionReader>();
	const engineDataPlane = mock<EngineDataPlaneProxyService>();
	const workflowRepository = mock<WorkflowRepository>();
	const eligibleModules: ModuleName[] = [];
	const moduleRegistry = mock<ModuleRegistry>({ eligibleModules });

	const executionService = new ExecutionService(
		globalConfig,
		mock(),
		activeExecutions,
		executionAnnotationRepository,
		annotationTagMappingRepository,
		executionRepository,
		executionPersistence,
		workflowHistoryRepository,
		workflowRepository,
		mock(),
		waitTracker,
		mock(),
		concurrencyControl,
		mock(),
		eventService,
		executionRedactionServiceProxy,
		executionStopService,
		ownershipService,
		engineV2ExecutionReader,
		engineDataPlane,
		new WorkflowVersionedSettingsService(moduleRegistry),
		executionCancelService,
		mock(),
		agentRunAttribution,
	);

	beforeEach(() => {
		globalConfig.executions.mode = 'regular';
		vi.clearAllMocks();
		executionCancelService.endedFacts.mockResolvedValue(undefined);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Test Project' }),
		);
	});

	describe('findOne', () => {
		it('should return the agent that started the execution', async () => {
			const execution = {
				id: '123',
				data: { resultData: {}, parentAgentRun: { agentId: 'agent-1' } },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			const agentRun = {
				status: 'found' as const,
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: true,
				personalisation: DEFAULT_AGENT_PERSONALISATION,
			};
			agentRunAttribution.resolve.mockResolvedValue(agentRun);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(agentRunAttribution.resolve).toHaveBeenCalledWith(req.user, { agentId: 'agent-1' });
			expect(result?.runBy).toEqual({ kind: 'agent', agent: agentRun });
		});

		it('should return no agent when no agent started the execution', async () => {
			const execution = {
				id: '123',
				data: { resultData: {} },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			agentRunAttribution.resolve.mockClear();
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(agentRunAttribution.resolve).not.toHaveBeenCalled();
			expect(result).not.toHaveProperty('runBy');
		});

		it('should return the account in the column when no agent is in the run data', async () => {
			const execution = {
				id: '123',
				data: { resultData: {} },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			executionRepository.findStartedBy.mockResolvedValueOnce({ startedById: 'person-1' });
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(executionRepository.findStartedBy).toHaveBeenCalledWith('123');
			expect(result?.startedById).toBe('person-1');
		});

		it('should not read the column when the run data names the agent', async () => {
			const execution = {
				id: '123',
				data: { resultData: {}, parentAgentRun: { agentId: 'agent-1' } },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			agentRunAttribution.resolve.mockResolvedValueOnce({ status: 'deleted' });
			executionRepository.findStartedBy.mockClear();
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(executionRepository.findStartedBy).not.toHaveBeenCalled();
			expect(result?.runBy).toEqual({ kind: 'agent', agent: { status: 'deleted' } });
		});

		it('should return a queued execution that has no run data yet, with no agent', async () => {
			const execution = { id: '123', data: undefined } as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			agentRunAttribution.resolve.mockClear();
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(result).toMatchObject({ id: '123' });
			expect(result).not.toHaveProperty('runBy');
			expect(agentRunAttribution.resolve).not.toHaveBeenCalled();
		});

		it('should return no agent when the agents module is not active', async () => {
			const execution = {
				id: '123',
				data: { resultData: {}, parentAgentRun: { agentId: 'agent-1' } },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			agentRunAttribution.resolve.mockResolvedValue(undefined);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(result).not.toHaveProperty('runBy');
		});

		it('should return no agent for a retry, which copies the run data of the agent tool run', async () => {
			const execution = {
				id: '123',
				mode: 'retry',
				data: { resultData: {}, parentAgentRun: { agentId: 'agent-1' } },
			} as unknown as IExecutionResponse;
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);
			agentRunAttribution.resolve.mockClear();
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const result = await executionService.findOne(req, ['workflow-1']);

			expect(agentRunAttribution.resolve).not.toHaveBeenCalled();
			expect(result).not.toHaveProperty('runBy');
		});

		it('should parse redactExecutionData from query string and pass to redaction proxy', async () => {
			/**
			 * Arrange
			 */
			const execution = mock<IExecutionResponse>({ id: '123', data: { resultData: {} } });
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);

			const req = mock<ExecutionRequest.GetOne>({
				params: { id: '123' },
				query: { redactExecutionData: 'true' } as unknown as Record<string, string>,
			});

			/**
			 * Act
			 */
			await executionService.findOne(req, ['workflow-1']);

			/**
			 * Assert
			 */
			expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(
				execution,
				expect.objectContaining({ redactExecutionData: true }),
			);
		});

		it('should leave redactExecutionData undefined when query param is absent', async () => {
			/**
			 * Arrange
			 */
			const execution = mock<IExecutionResponse>({ id: '123', data: { resultData: {} } });
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);

			const req = mock<ExecutionRequest.GetOne>({
				params: { id: '123' },
				query: {},
			});

			/**
			 * Act
			 */
			await executionService.findOne(req, ['workflow-1']);

			/**
			 * Assert
			 */
			expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(
				execution,
				expect.objectContaining({ redactExecutionData: undefined }),
			);
		});

		it('should surface missing execution data as a user-facing not-found error', async () => {
			executionPersistence.findOneInWorkflows.mockRejectedValue(
				new MissingExecutionDataError({ workflowId: 'workflow-1', executionId: '123' }),
			);

			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			const promise = executionService.findOne(req, ['workflow-1']);

			await expect(promise).rejects.toThrow(NotFoundError);
			await expect(promise).rejects.toThrow(
				'Data for this execution is unavailable. It may have already been deleted based on your data retention settings.',
			);
		});

		it('should rethrow errors other than missing execution data unchanged', async () => {
			const error = new Error('boom');
			executionPersistence.findOneInWorkflows.mockRejectedValue(error);

			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' }, query: {} });

			await expect(executionService.findOne(req, ['workflow-1'])).rejects.toBe(error);
		});

		it('should read an engine v2 id from the data plane, not the control plane', async () => {
			const execution = mock<IExecutionResponse>({
				id: V2_EXECUTION_ID,
				data: { resultData: {} },
			});
			engineV2ExecutionReader.findOne.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);

			const req = mock<ExecutionRequest.GetOne>({
				params: { id: V2_EXECUTION_ID },
				query: {},
			});

			await executionService.findOne(req, ['workflow-1']);

			expect(engineV2ExecutionReader.findOne).toHaveBeenCalledWith(
				V2_EXECUTION_ID,
				['workflow-1'],
				{ maxDataSizeBytes: globalConfig.executions.maxDisplaySize },
			);
			expect(executionPersistence.findOneInWorkflows).not.toHaveBeenCalled();
		});

		it('should redact a data-plane execution like any other', async () => {
			const execution = mock<IExecutionResponse>({
				id: V2_EXECUTION_ID,
				data: { resultData: {} },
			});
			engineV2ExecutionReader.findOne.mockResolvedValue(execution);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);

			const req = mock<ExecutionRequest.GetOne>({
				params: { id: V2_EXECUTION_ID },
				query: { redactExecutionData: 'true' } as unknown as Record<string, string>,
			});

			await executionService.findOne(req, ['workflow-1']);

			expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(
				execution,
				expect.objectContaining({ redactExecutionData: true }),
			);
		});
	});

	describe('findOneAcrossEngines', () => {
		const options = { includeData: true, includeAnnotation: false };

		it('should read a v1 id from the control plane', async () => {
			const execution = mock<IExecutionResponse>({ id: '123' });
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);

			const result = await executionService.findOneAcrossEngines('123', ['workflow-1'], options);

			expect(result).toBe(execution);
			expect(executionPersistence.findOneInWorkflows).toHaveBeenCalledWith(
				'123',
				['workflow-1'],
				options,
			);
			expect(engineV2ExecutionReader.findOne).not.toHaveBeenCalled();
		});

		it('should read a v2 id from the data plane', async () => {
			const execution = mock<IExecutionResponse>({ id: V2_EXECUTION_ID });
			engineV2ExecutionReader.findOne.mockResolvedValue(execution);

			const result = await executionService.findOneAcrossEngines(
				V2_EXECUTION_ID,
				['workflow-1'],
				options,
			);

			expect(result).toBe(execution);
			expect(engineV2ExecutionReader.findOne).toHaveBeenCalledWith(
				V2_EXECUTION_ID,
				['workflow-1'],
				options,
			);
			expect(executionPersistence.findOneInWorkflows).not.toHaveBeenCalled();
		});

		// The metadata-only read must stay cheap on both stores.
		it('should pass includeData through to the data plane', async () => {
			await executionService.findOneAcrossEngines(V2_EXECUTION_ID, ['workflow-1'], {
				includeData: false,
			});

			expect(engineV2ExecutionReader.findOne).toHaveBeenCalledWith(
				V2_EXECUTION_ID,
				['workflow-1'],
				{ includeData: false },
			);
		});
	});

	describe('retry', () => {
		it('explains why engine v2 executions cannot be retried', async () => {
			const retry = executionService.retry({
				executionId: V2_EXECUTION_ID,
				sharedWorkflowIds: ['workflow-1'],
				user: mock<User>(),
			});

			await expect(retry).rejects.toMatchObject({
				httpStatusCode: 501,
				level: 'warning',
				shouldReport: false,
				message: "Retrying executions isn't supported for engine v2 yet.",
			});
		});

		it('should error on retrying a execution that was aborted before starting', async () => {
			/**
			 * Arrange
			 */
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				mock<IExecutionResponse>({ data: { executionData: undefined } }),
			);
			/**
			 * Act
			 */
			const retry = executionService.retry({
				executionId: 'original-123',
				sharedWorkflowIds: [],
				user: mock<User>(),
			});

			/**
			 * Assert
			 */
			await expect(retry).rejects.toThrow(AbortedExecutionRetryError);
		});

		it('should apply redaction to the retry response', async () => {
			/**
			 * Arrange
			 */
			const workflowRunner = mock<WorkflowRunner>();
			const localExecutionRedactionProxy = mock<ExecutionRedactionServiceProxy>();
			const localExecutionService = new ExecutionService(
				globalConfig,
				mock(),
				activeExecutions,
				mock(),
				mock(),
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				waitTracker,
				workflowRunner,
				concurrencyControl,
				mock(),
				mock(),
				localExecutionRedactionProxy,
				executionStopService,
				ownershipService,
				mock(),
				mock(),
				new WorkflowVersionedSettingsService(moduleRegistry),
				executionCancelService,
				mock(),
				agentRunAttribution,
			);

			const mockUser = mock<User>({ id: 'user-1' });
			const sourceExecution = mock<IExecutionResponse>({
				workflowId: 'workflow-1',
				mode: 'trigger',
				finished: false,
				status: 'error',
				data: {
					executionData: {
						nodeExecutionStack: [],
						waitingExecution: {},
						waitingExecutionSource: {},
					},
					resultData: { runData: {} },
				},
				workflowData: { id: 'workflow-1', settings: {} } as IExecutionDb['workflowData'],
			});
			executionPersistence.findWithUnflattenedData.mockResolvedValue(sourceExecution);

			const retriedExecutionId = 'retried-123';
			workflowRunner.run.mockResolvedValue(retriedExecutionId);

			const retriedRunData = mock<IRunExecutionData>({ resultData: { runData: {} } });
			const retriedRun = mock<IRun>({
				data: retriedRunData,
				mode: 'trigger',
				startedAt: new Date(),
				finished: true,
				status: 'success',
				waitTill: null,
			});
			activeExecutions.getPostExecutePromise.mockResolvedValue(retriedRun);

			localExecutionRedactionProxy.processExecution.mockImplementation(async (exec) => exec);

			/**
			 * Act
			 */
			await localExecutionService.retry({
				executionId: 'original-123',
				options: { loadWorkflow: false },
				sharedWorkflowIds: ['workflow-1'],
				user: mockUser,
			});

			/**
			 * Assert
			 */
			expect(localExecutionRedactionProxy.processExecution).toHaveBeenCalledWith(
				expect.objectContaining({ id: retriedExecutionId }),
				expect.objectContaining({ user: mockUser, redactExecutionData: undefined }),
			);
		});

		/**
		 * Builds an ExecutionService wired up for the retry happy path, so a test
		 * can focus on the runData guard without re-stubbing the whole run flow.
		 */
		const buildRetryService = () => {
			const workflowRunner = mock<WorkflowRunner>();
			const redactionProxy = mock<ExecutionRedactionServiceProxy>();
			const binaryDataAccessService = mock<BinaryDataAccessService>();
			const service = new ExecutionService(
				globalConfig,
				mock(),
				activeExecutions,
				mock(),
				mock(),
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				waitTracker,
				workflowRunner,
				concurrencyControl,
				mock(),
				eventService,
				redactionProxy,
				mock(),
				ownershipService,
				mock(),
				mock(),
				new WorkflowVersionedSettingsService(moduleRegistry),
				executionCancelService,
				binaryDataAccessService,
				agentRunAttribution,
			);

			workflowRunner.run.mockResolvedValue('retried-123');
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				mock<IRun>({
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
					mode: 'trigger',
					startedAt: new Date(),
					finished: true,
					status: 'success',
					waitTill: null,
				}),
			);
			redactionProxy.processExecution.mockImplementation(async (exec) => exec);

			return { service, workflowRunner, redactionProxy, binaryDataAccessService };
		};

		const retryArgs = (): Parameters<ExecutionService['retry']>[0] => ({
			executionId: 'original-123',
			options: { loadWorkflow: false },
			sharedWorkflowIds: ['workflow-1'],
			user: mock<User>({ id: 'user-1' }),
		});

		/**
		 * Builds a crashed (status 'error') source execution to retry. The data is a real
		 * object, not a mock proxy, so reading a missing runData key cannot auto-create an
		 * entry and the tests can assert on runData mutation directly.
		 */
		const buildCrashedExecution = (resultData: {
			lastNodeExecuted: string;
			runData: IRunData | undefined;
		}) => {
			const execution = mock<IExecutionResponse>({
				workflowId: 'workflow-1',
				finished: false,
				status: 'error',
				workflowData: { id: 'workflow-1', settings: {} } as IExecutionDb['workflowData'],
			});
			execution.data = {
				executionData: {
					nodeExecutionStack: [],
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				resultData,
			} as unknown as IRunExecutionData;
			return execution;
		};

		const erroredRun = (error: boolean) =>
			[{ error: error ? new Error('boom') : undefined }] as unknown as ITaskData[];

		it('should return the execution data when the user can read the executions', async () => {
			const { service } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			const retried = await service.retry(retryArgs());

			expect(retried).toHaveProperty('data');
			expect(retried).toHaveProperty('workflowData');
		});

		it('should leave out the execution data when the user cannot read the executions', async () => {
			const { service, workflowRunner, redactionProxy } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			vi.mocked(userHasScopes).mockResolvedValueOnce(false);
			const args = retryArgs();

			const retried = await service.retry(args);

			expect(userHasScopes).toHaveBeenCalledWith(args.user, ['execution:read'], false, {
				workflowId: 'workflow-1',
			});

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(retried).toMatchObject({
				id: 'retried-123',
				workflowId: 'workflow-1',
				retryOf: 'original-123',
				status: 'success',
			});
			expect(retried).not.toHaveProperty('data');
			expect(retried).not.toHaveProperty('workflowData');
			expect(retried).not.toHaveProperty('customData');
			expect(retried).not.toHaveProperty('annotation');
			expect(redactionProxy.processExecution).not.toHaveBeenCalled();
		});

		it('should pass the login id to the workflow-executed event', async () => {
			const { service } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			await service.retry(retryArgs(), {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			});

			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-executed',
				expect.objectContaining({ source: 'user-retry', loginId: 'login-1' }),
			);
		});

		it('should emit no login id on the workflow-executed event without an operation context', async () => {
			const { service } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			await service.retry(retryArgs());

			const call = eventService.emit.mock.calls.find(([name]) => name === 'workflow-executed');
			expect(call?.[1]).toMatchObject({ loginId: undefined });
		});

		it('should mark the retry as awaited to completion', async () => {
			const { service, workflowRunner } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			await service.retry(retryArgs());

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ callerAwaitsOutcome: 'completion' }),
			);
		});

		it('should pass the telemetry metadata to the run', async () => {
			const { service, workflowRunner } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
			);

			await service.retry({
				...retryArgs(),
				telemetryMetadata: { origin: { caller: 'public_api' } },
			});

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ telemetryMetadata: { origin: { caller: 'public_api' } } }),
			);
		});

		it('should not carry the root execution mode of the original run into the retry', async () => {
			const { service, workflowRunner } = buildRetryService();
			const execution = buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} });
			execution.data.rootExecutionMode = 'manual';
			executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);

			await service.retry(retryArgs());

			expect(workflowRunner.run.mock.calls[0][0].executionData?.rootExecutionMode).toBeUndefined();
		});

		it('keeps the recorded trigger of the original run', async () => {
			const { service, workflowRunner } = buildRetryService();
			const execution = buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} });
			execution.data.startData = { triggerNodeType: 'n8n-nodes-base.webhook' };
			executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);

			await service.retry(retryArgs());

			expect(workflowRunner.run.mock.calls[0][0].executionData?.startData?.triggerNodeType).toBe(
				'n8n-nodes-base.webhook',
			);
		});

		it('should not throw when retrying a crashed execution whose runData is undefined', async () => {
			const { service, workflowRunner } = buildRetryService();
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				// lastNodeExecuted is set but runData is missing entirely
				buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: undefined }),
			);

			await expect(service.retry(retryArgs())).resolves.toBeDefined();
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		});

		it('should not throw or pop when runData has no entry for lastNodeExecuted', async () => {
			const { service, workflowRunner } = buildRetryService();
			const otherNodeRun = erroredRun(false);
			// lastNodeExecuted points at a node absent from runData; an unrelated node's run
			// must survive the retry untouched.
			const runData: IRunData = { 'Other Node': otherNodeRun };
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Missing Node', runData }),
			);

			await expect(service.retry(retryArgs())).resolves.toBeDefined();
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			// No entry is created for the missing node, and unrelated run data is left intact.
			expect(runData['Missing Node']).toBeUndefined();
			expect(runData['Other Node']).toBe(otherNodeRun);
		});

		describe('with dynamic credentials', () => {
			const withRuntimeData = (
				execution: IExecutionResponse,
				runtimeData: Record<string, unknown>,
			) => {
				execution.data.executionData!.runtimeData = {
					version: 1,
					establishedAt: Date.now(),
					source: 'manual',
					...runtimeData,
				};
				return execution;
			};

			it.each([{ loadWorkflow: false }, { loadWorkflow: true }])(
				'should reject a retry by another user (%o)',
				async (options) => {
					const { service, workflowRunner } = buildRetryService();
					executionPersistence.findWithUnflattenedData.mockResolvedValue(
						withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
							usesDynamicCredentials: true,
							executedByUserId: 'owner-1',
						}),
					);

					await expect(service.retry({ ...retryArgs(), options })).rejects.toThrow(ForbiddenError);
					expect(workflowRunner.run).not.toHaveBeenCalled();
				},
			);

			it('should reject a retry when the run has no n8n user', async () => {
				const { service, workflowRunner } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
						usesDynamicCredentials: true,
					}),
				);

				await expect(service.retry(retryArgs())).rejects.toThrow(ForbiddenError);
				expect(workflowRunner.run).not.toHaveBeenCalled();
			});

			it('should reject a retry by another user when only the run data flags the credential', async () => {
				const { service, workflowRunner } = buildRetryService();
				const runData = {
					'Credential Node': [{ usedDynamicCredentials: true }],
				} as unknown as IRunData;
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData }), {
						executedByUserId: 'owner-1',
					}),
				);

				await expect(service.retry(retryArgs())).rejects.toThrow(ForbiddenError);
				expect(workflowRunner.run).not.toHaveBeenCalled();
			});

			it('should drop the original identity when another user retries a run without private credentials', async () => {
				const { service, workflowRunner } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
						credentials: 'encrypted-owner-identity',
					}),
				);

				await expect(service.retry(retryArgs())).resolves.toBeDefined();

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.executionData?.runtimeData).not.toHaveProperty('credentials');
			});

			it('should drop the trigger secrets when another user retries the run', async () => {
				const { service, workflowRunner } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
						secureArtifacts: 'encrypted-artifacts',
					}),
				);

				await expect(service.retry(retryArgs())).resolves.toBeDefined();

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.executionData?.runtimeData).not.toHaveProperty(
					'secureArtifacts',
				);
			});

			it('should keep the original identity when the same user retries the run', async () => {
				const { service, workflowRunner } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
						credentials: 'encrypted-user-identity',
						secureArtifacts: 'encrypted-artifacts',
						usesDynamicCredentials: true,
						executedByUserId: 'user-1',
					}),
				);

				await service.retry(retryArgs());

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.executionData?.runtimeData).toMatchObject({
					credentials: 'encrypted-user-identity',
					secureArtifacts: 'encrypted-artifacts',
				});
			});

			it('should allow the user who started the run to retry it', async () => {
				const { service, workflowRunner } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withRuntimeData(buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }), {
						usesDynamicCredentials: true,
						executedByUserId: 'user-1',
					}),
				);

				await expect(service.retry(retryArgs())).resolves.toBeDefined();
				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			});
		});

		describe('with a binary data grant', () => {
			const withGrant = (grantedIds: string[]) => {
				const execution = buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} });
				execution.data.binaryDataAccess = grantedIds;
				return execution;
			};

			it('keeps only the granted files that the user who retries can read', async () => {
				const { service, workflowRunner, binaryDataAccessService } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withGrant(['filesystem-v2:readable', 'filesystem-v2:other']),
				);
				binaryDataAccessService.hasReadAccess.mockImplementation(
					async (_user, id) => id === 'filesystem-v2:readable',
				);

				await service.retry(retryArgs());

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.binaryDataAccess).toEqual(['filesystem-v2:readable']);
				expect(binaryDataAccessService.hasReadAccess).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'user-1' }),
					'filesystem-v2:other',
				);
			});

			it('drops the grant when the user who retries can read none of its files', async () => {
				const { service, workflowRunner, binaryDataAccessService } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					withGrant(['filesystem-v2:other']),
				);
				binaryDataAccessService.hasReadAccess.mockResolvedValue(false);

				await service.retry(retryArgs());

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.binaryDataAccess).toBeUndefined();
			});

			it('keeps the grant for the user who started the run', async () => {
				const { service, workflowRunner, binaryDataAccessService } = buildRetryService();
				const execution = withGrant(['filesystem-v2:chat-file']);
				execution.data.manualData = { userId: 'user-1' };
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);

				await service.retry(retryArgs());

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.binaryDataAccess).toEqual(['filesystem-v2:chat-file']);
				expect(binaryDataAccessService.hasReadAccess).not.toHaveBeenCalled();
			});

			it('filters the grant when another user started the run', async () => {
				const { service, workflowRunner, binaryDataAccessService } = buildRetryService();
				const execution = withGrant(['filesystem-v2:chat-file']);
				execution.data.manualData = { userId: 'user-2' };
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
				binaryDataAccessService.hasReadAccess.mockResolvedValue(false);

				await service.retry(retryArgs());

				const [data] = workflowRunner.run.mock.calls[0];
				expect(data.executionData?.binaryDataAccess).toBeUndefined();
			});

			it('checks nothing when the run has no grant', async () => {
				const { service, binaryDataAccessService } = buildRetryService();
				executionPersistence.findWithUnflattenedData.mockResolvedValue(
					buildCrashedExecution({ lastNodeExecuted: 'Some Node', runData: {} }),
				);

				await service.retry(retryArgs());

				expect(binaryDataAccessService.hasReadAccess).not.toHaveBeenCalled();
			});
		});

		it('should remove the last run of the node when it ended in an error', async () => {
			const { service, workflowRunner } = buildRetryService();
			// Last run of the node carries an error, so it must be dropped before the retry.
			const runData: IRunData = { 'Crash Node': erroredRun(true) };
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Crash Node', runData }),
			);

			await expect(service.retry(retryArgs())).resolves.toBeDefined();
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(runData['Crash Node']).toHaveLength(0);
		});

		it('should keep the last run of the node when it did not error', async () => {
			const { service, workflowRunner } = buildRetryService();
			// A crash can leave valid success info for the last node, which must be preserved.
			const runData: IRunData = { 'Last Node': erroredRun(false) };
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Last Node', runData }),
			);

			await expect(service.retry(retryArgs())).resolves.toBeDefined();
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(runData['Last Node']).toHaveLength(1);
		});

		it('should not pop when the node has an empty run-data array', async () => {
			const { service, workflowRunner } = buildRetryService();
			const emptyRun = [] as unknown as ITaskData[];
			const runData: IRunData = { 'Empty Node': emptyRun };
			executionPersistence.findWithUnflattenedData.mockResolvedValue(
				buildCrashedExecution({ lastNodeExecuted: 'Empty Node', runData }),
			);

			await expect(service.retry(retryArgs())).resolves.toBeDefined();
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(runData['Empty Node']).toHaveLength(0);
		});
	});

	describe('getLastSuccessfulExecution', () => {
		it('should return the redacted last successful execution for a workflow', async () => {
			/**
			 * Arrange
			 */
			const workflowId = 'workflow-123';
			const mockUser = mock<User>();
			const mockExecution = mock<IExecutionResponse>({
				id: 'execution-456',
				workflowId,
				mode: 'trigger',
				startedAt: new Date('2025-01-15T10:00:00Z'),
				stoppedAt: new Date('2025-01-15T10:05:00Z'),
				status: 'success',
			});
			executionPersistence.findMultipleExecutions.mockResolvedValue([mockExecution]);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(mockExecution);

			/**
			 * Act
			 */
			const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

			/**
			 * Assert
			 */
			expect(result).toEqual(mockExecution);
			expect(executionPersistence.findMultipleExecutions).toHaveBeenCalledWith(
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
					maxDataSizeBytes: globalConfig.executions.maxDisplaySize,
				},
			);
			expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(mockExecution, {
				user: mockUser,
				redactExecutionData: undefined,
			});
		});

		it('should return undefined without loading data when the user cannot read the executions', async () => {
			const workflowId = 'workflow-123';
			const mockUser = mock<User>();
			vi.mocked(userHasScopes).mockResolvedValueOnce(false);

			const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

			expect(userHasScopes).toHaveBeenCalledWith(mockUser, ['execution:read'], false, {
				workflowId,
			});
			expect(result).toBeUndefined();
			expect(executionPersistence.findMultipleExecutions).not.toHaveBeenCalled();
			expect(engineV2ExecutionReader.findLatest).not.toHaveBeenCalled();
			expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
		});

		it('should return undefined when no successful execution exists', async () => {
			/**
			 * Arrange
			 */
			const workflowId = 'workflow-with-no-success';
			const mockUser = mock<User>();
			executionPersistence.findMultipleExecutions.mockResolvedValue([]);

			/**
			 * Act
			 */
			const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

			/**
			 * Assert
			 */
			expect(result).toBeUndefined();
			expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
		});

		describe('with the engine-v2 module', () => {
			const workflowId = 'workflow-123';
			const mockUser = mock<User>();
			const v1Execution = mock<IExecutionResponse>({
				id: 'v1-execution',
				createdAt: new Date('2025-01-15T10:00:00Z'),
				startedAt: new Date('2025-01-15T10:00:00Z'),
			});
			const v2Execution = mock<IExecutionResponse>({
				id: V2_EXECUTION_ID,
				createdAt: new Date('2025-01-15T11:00:00Z'),
				startedAt: new Date('2025-01-15T11:00:00Z'),
			});

			beforeEach(() => {
				eligibleModules.push('engine-v2');
				executionRedactionServiceProxy.processExecution.mockImplementation(
					async (execution) => execution,
				);
			});

			afterEach(() => {
				eligibleModules.length = 0;
			});

			it('should return the newest success of both engines', async () => {
				executionPersistence.findMultipleExecutions.mockResolvedValue([v1Execution]);
				engineV2ExecutionReader.findLatest.mockResolvedValue(v2Execution);

				const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

				expect(result).toBe(v2Execution);
			});

			it('should compare the engines by creation, as each engine picks its newest run', async () => {
				const queuedV1Execution = mock<IExecutionResponse>({
					id: 'queued-v1-execution',
					createdAt: new Date('2025-01-15T10:00:00Z'),
					startedAt: new Date('2025-01-15T12:00:00Z'),
				});
				executionPersistence.findMultipleExecutions.mockResolvedValue([queuedV1Execution]);
				engineV2ExecutionReader.findLatest.mockResolvedValue(v2Execution);

				const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

				expect(result).toBe(v2Execution);
			});

			it('should return the success of the engine that has one', async () => {
				executionPersistence.findMultipleExecutions.mockResolvedValue([v1Execution]);
				engineV2ExecutionReader.findLatest.mockResolvedValue(undefined);

				const result = await executionService.getLastSuccessfulExecution(workflowId, mockUser);

				expect(result).toBe(v1Execution);
			});
		});

		it('should read only engine v1 without the engine-v2 module', async () => {
			const execution = mock<IExecutionResponse>({ id: 'v1-execution' });
			executionPersistence.findMultipleExecutions.mockResolvedValue([execution]);
			executionRedactionServiceProxy.processExecution.mockResolvedValue(execution);

			const result = await executionService.getLastSuccessfulExecution(
				'workflow-123',
				mock<User>(),
			);

			expect(result).toBe(execution);
			expect(engineV2ExecutionReader.findLatest).not.toHaveBeenCalled();
		});
	});

	describe('stop', () => {
		it('should throw when stopping a missing execution', async () => {
			/**
			 * Arrange
			 */
			executionPersistence.findWithUnflattenedData.mockResolvedValue(undefined);
			const req = mock<ExecutionRequest.Stop>({ params: { id: '1234' } });

			/**
			 * Act
			 */
			const stop = executionService.stop(req.params.id, []);

			/**
			 * Assert
			 */
			await expect(stop).rejects.toThrowError(MissingExecutionStopError);
		});

		it('should throw when stopping a not-in-progress execution', async () => {
			/**
			 * Arrange
			 */
			const execution = mock<IExecutionResponse>({ id: '123', status: 'success' });
			executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
			const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });

			/**
			 * Act
			 */
			const stop = executionService.stop(req.params.id, [execution.id]);

			/**
			 * Assert
			 */
			await expect(stop).rejects.toThrowError(WorkflowOperationError);
		});

		describe.each(['regular', 'queue'] as const)('stop races in %s mode', (mode) => {
			it.each(['success', 'error', 'canceled'] as const)(
				'keeps a %s outcome that wins after the initial read',
				async (status) => {
					globalConfig.executions.mode = mode;
					const execution = mock<IExecutionResponse>({
						id: '123',
						workflowId: 'workflow-1',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData
						.mockResolvedValueOnce(execution)
						.mockResolvedValue({ ...execution, status });
					executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
						updated: false,
						ended: false,
					});
					concurrencyControl.has.mockReturnValue(false);
					activeExecutions.has.mockReturnValue(false);
					waitTracker.has.mockReturnValue(false);

					const stop = executionService.stop(execution.id, ['workflow-1']);
					if (status === 'canceled') {
						await expect(stop).resolves.toMatchObject({ status });
					} else {
						await expect(stop).rejects.toThrow(`currently ${status}`);
					}
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledExactlyOnceWith(
						execution.id,
						execution,
						{ requireStatus: 'running' },
					);
				},
			);

			it('cancels an execution that resumes during the stop', async () => {
				globalConfig.executions.mode = mode;
				const execution = mock<IExecutionResponse>({
					id: '123',
					workflowId: 'workflow-1',
					status: 'waiting',
					data: { resultData: {} },
				});
				executionPersistence.findWithUnflattenedData
					.mockResolvedValueOnce(execution)
					.mockResolvedValue({ ...execution, status: 'running' });
				executionPersistence.saveExecutionOutcome
					.mockResolvedValueOnce({ updated: false, ended: false })
					.mockResolvedValue({ updated: true, ended: true });
				concurrencyControl.has.mockReturnValue(false);
				activeExecutions.has.mockReturnValue(false);
				waitTracker.has.mockReturnValue(false);

				await expect(executionService.stop(execution.id, ['workflow-1'])).resolves.toMatchObject({
					status: 'canceled',
				});
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenNthCalledWith(
					1,
					execution.id,
					expect.objectContaining({ status: 'canceled' }),
					{ requireStatus: 'waiting' },
				);
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenNthCalledWith(
					2,
					execution.id,
					expect.objectContaining({ status: 'canceled' }),
					{ requireStatus: 'running' },
				);
			});
		});

		describe('engine v2', () => {
			const executionId = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';
			const startedAt = new Date('2026-09-28T10:00:00.000Z');
			// A plain object: `mock()` would wrap the date in a proxy.
			const running = {
				id: executionId,
				status: 'running',
				mode: 'manual',
				startedAt,
			} as IExecutionResponse;

			it('cancels a running execution through the engine', async () => {
				engineV2ExecutionReader.findOne.mockResolvedValue(running);
				const finishedAt = new Date('2026-09-28T10:00:05.000Z');
				engineDataPlane.cancelExecution.mockResolvedValue({ cancelled: true, finishedAt });

				const result = await executionService.stop(executionId, ['wf-1']);

				expect(engineV2ExecutionReader.findOne).toHaveBeenCalledWith(executionId, ['wf-1']);
				expect(engineDataPlane.cancelExecution).toHaveBeenCalledWith(executionId);
				expect(result).toEqual({
					mode: 'manual',
					startedAt,
					stoppedAt: finishedAt,
					finished: false,
					status: 'canceled',
				});
				expect(executionPersistence.findWithUnflattenedData).not.toHaveBeenCalled();
			});

			it('throws when the execution is absent or not visible to the caller', async () => {
				engineV2ExecutionReader.findOne.mockResolvedValue(undefined);

				await expect(executionService.stop(executionId, ['wf-1'])).rejects.toThrowError(
					MissingExecutionStopError,
				);
				expect(engineDataPlane.cancelExecution).not.toHaveBeenCalled();
			});

			it('throws when the execution has already ended', async () => {
				engineV2ExecutionReader.findOne.mockResolvedValue(
					mock<IExecutionResponse>({ id: executionId, status: 'success' }),
				);

				await expect(executionService.stop(executionId, ['wf-1'])).rejects.toThrowError(
					WorkflowOperationError,
				);
				expect(engineDataPlane.cancelExecution).not.toHaveBeenCalled();
			});

			it('throws when the engine reports the execution ended meanwhile', async () => {
				engineV2ExecutionReader.findOne.mockResolvedValue(running);
				engineDataPlane.cancelExecution.mockResolvedValue({
					cancelled: false,
					status: 'completed',
				});

				await expect(executionService.stop(executionId, ['wf-1'])).rejects.toThrowError(
					WorkflowOperationError,
				);
			});

			it('throws when the engine no longer has the execution', async () => {
				engineV2ExecutionReader.findOne.mockResolvedValue(running);
				engineDataPlane.cancelExecution.mockResolvedValue(undefined);

				await expect(executionService.stop(executionId, ['wf-1'])).rejects.toThrowError(
					MissingExecutionStopError,
				);
			});
		});

		describe('regular mode', () => {
			it('should stop a `running` execution in regular mode', async () => {
				/**
				 * Arrange
				 */
				const execution = mock<IExecutionResponse>({
					id: '123',
					status: 'running',
					data: { resultData: {} },
				});
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
				concurrencyControl.has.mockReturnValue(false);
				activeExecutions.has.mockReturnValue(true);
				waitTracker.has.mockReturnValue(false);
				executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });

				const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });

				/**
				 * Act
				 */
				await executionService.stop(req.params.id, [execution.id]);

				/**
				 * Assert
				 */
				expect(concurrencyControl.remove).not.toHaveBeenCalled();
				expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
					execution.id,
					expect.any(ManualExecutionCancelledError),
				);
				expect(waitTracker.stopExecution).not.toHaveBeenCalled();
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					execution.id,
					execution,
					{ requireStatus: 'running' },
				);
			});

			it('passes the ended facts with the cancel write, so the ledger row commits with it', async () => {
				const execution = mock<IExecutionResponse>({
					id: '123',
					workflowId: 'workflow-1',
					status: 'running',
					mode: 'trigger',
					startedAt: undefined,
					data: { resultData: {} },
				});
				const endedFacts = {
					executionId: '123',
					workflowId: 'workflow-1',
					workflowName: 'Workflow',
					mode: 'trigger' as const,
					occurredAt: new Date(),
					outcome: 'canceled' as const,
					runtimeMs: 0,
					timeSavedMin: 0,
				};
				executionCancelService.endedFacts.mockResolvedValue(endedFacts);
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
				concurrencyControl.has.mockReturnValue(false);
				activeExecutions.has.mockReturnValue(true);
				waitTracker.has.mockReturnValue(false);
				executionPersistence.saveExecutionOutcome.mockResolvedValue({
					updated: true,
					ended: true,
				});

				await executionService.stop(execution.id, ['workflow-1']);

				expect(executionCancelService.endedFacts).toHaveBeenCalledWith({
					id: '123',
					workflowId: 'workflow-1',
					workflowName: execution.workflowData?.name,
					mode: 'trigger',
					startedAt: null,
					stoppedAt: execution.stoppedAt,
				});
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					execution.id,
					execution,
					{ requireStatus: 'running' },
					{ ledgerEnded: endedFacts },
				);
			});

			it('should stop a `waiting` execution in regular mode', async () => {
				/**
				 * Arrange
				 */
				const execution = mock<IExecutionResponse>({
					id: '123',
					status: 'waiting',
					data: { resultData: {} },
				});
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
				concurrencyControl.has.mockReturnValue(false);
				activeExecutions.has.mockReturnValue(true);
				waitTracker.has.mockReturnValue(true);
				executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });

				const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });

				/**
				 * Act
				 */
				await executionService.stop(req.params.id, [execution.id]);

				/**
				 * Assert
				 */
				expect(concurrencyControl.remove).not.toHaveBeenCalled();
				expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
					execution.id,
					expect.any(ManualExecutionCancelledError),
				);
				expect(waitTracker.stopExecution).toHaveBeenCalledWith(execution.id);
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					execution.id,
					execution,
					{ requireStatus: 'waiting' },
				);
			});

			it('should stop a concurrency-controlled `new` execution in regular mode', async () => {
				/**
				 * Arrange
				 */
				const execution = mock<IExecutionResponse>({ id: '123', status: 'new', mode: 'trigger' });
				executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
				concurrencyControl.has.mockReturnValue(true);
				activeExecutions.has.mockReturnValue(false);
				waitTracker.has.mockReturnValue(false);
				const stoppedAt = new Date();
				executionCancelService.markAsCanceled.mockResolvedValue({
					canceled: [{ id: '123', workflowId: 'wf', mode: 'trigger', startedAt: null, stoppedAt }],
				});

				const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });

				/**
				 * Act
				 */
				const result = await executionService.stop(req.params.id, [execution.id]);

				/**
				 * Assert
				 */
				expect(concurrencyControl.remove).toHaveBeenCalledWith({
					mode: execution.mode,
					executionId: execution.id,
				});
				expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
				expect(waitTracker.stopExecution).not.toHaveBeenCalled();
				expect(executionPersistence.saveExecutionOutcome).not.toHaveBeenCalled();
				expect(executionCancelService.markAsCanceled).toHaveBeenCalledWith(['123']);
				expect(result).toMatchObject({ status: 'canceled', stoppedAt });
			});

			it('should return the finished run when a queued run finished before the stop', async () => {
				const execution = mock<IExecutionResponse>({ id: '123', status: 'new', mode: 'trigger' });
				const finished = mock<IExecutionResponse>({ id: '123', status: 'success' });
				executionPersistence.findWithUnflattenedData
					.mockResolvedValueOnce(execution)
					.mockResolvedValueOnce(finished);
				concurrencyControl.has.mockReturnValue(true);
				executionCancelService.markAsCanceled.mockResolvedValue({ canceled: [] });

				const result = await executionService.stop('123', ['wf']);

				expect(result).toMatchObject({ status: 'success' });
			});

			describe.each(['concurrency limit', 'memory hold'] as const)(
				'when the run waits for the %s',
				(reason) => {
					const mode = 'trigger';
					const queued = () =>
						mock<IExecutionResponse>({ id: '123', workflowId: 'wf', status: 'new', mode });
					const canceledRow = {
						id: '123',
						workflowId: 'wf',
						mode,
						startedAt: null,
						stoppedAt: new Date('2026-01-01T00:00:00.000Z'),
					} as const;

					/** Make run `123` wait in the real queue or hold, and stop it with a save that is open. */
					const stopWaitingRun = async () => {
						const productionLimit = reason === 'concurrency limit' ? 1 : -1;
						const hold = new ProductionHold(mock());
						const control = new ConcurrencyControlService(
							mockLogger(),
							executionCancelService,
							mock(),
							mock(),
							mock<GlobalConfig>({
								executions: {
									mode: 'regular',
									concurrency: { productionLimit, evaluationLimit: -1 },
								},
							}),
							mock(),
							hold,
						);

						if (reason === 'memory hold') hold.start();
						else await control.throttle({ mode, executionId: 'other' });

						const started = vi.fn();
						void control.throttle({ mode, executionId: '123' }).then(started);
						await setImmediate();

						concurrencyControl.has.mockImplementation((id) => control.has(id));
						concurrencyControl.remove.mockImplementation((target) => control.remove(target));
						concurrencyControl.block.mockImplementation((id) => control.block(id));
						concurrencyControl.unblock.mockImplementation((id) => control.unblock(id));

						const save = createDeferredPromise<{ canceled: CanceledExecution[] }>();
						executionCancelService.markAsCanceled.mockReturnValue(save.promise);
						const stop = executionService.stop('123', ['wf']);
						await setImmediate();

						return {
							started,
							save,
							stop,
							/** The other run ends, or the memory guard lets a held run start. */
							freePlace: () =>
								reason === 'memory hold' ? hold.admit(1) : control.release({ mode }),
							/** The memory guard tries again on each check. The queue does not. */
							nextGuardCheck: () => reason === 'memory hold' && hold.admit(1),
						};
					};

					it('keeps the run waiting while the cancellation saves, and lets it start if that fails', async () => {
						executionPersistence.findWithUnflattenedData.mockImplementation(async () => queued());
						const { started, save, stop, freePlace, nextGuardCheck } = await stopWaitingRun();

						freePlace();
						await setImmediate();
						expect(started).not.toHaveBeenCalled();

						save.reject(new Error('ledger insert failed'));
						await expect(stop).rejects.toThrow('ledger insert failed');
						nextGuardCheck();
						await setImmediate();
						expect(started).toHaveBeenCalledTimes(1);
					});

					it('never starts the run when a place becomes free during a successful cancellation', async () => {
						executionPersistence.findWithUnflattenedData.mockImplementation(async () => queued());
						const { started, save, stop, freePlace, nextGuardCheck } = await stopWaitingRun();

						freePlace();
						save.resolve({ canceled: [canceledRow] });

						await expect(stop).resolves.toMatchObject({ status: 'canceled' });
						nextGuardCheck();
						await setImmediate();
						expect(started).not.toHaveBeenCalled();
					});

					it('never starts the run when the cancellation commits but its reply is lost', async () => {
						executionPersistence.findWithUnflattenedData.mockImplementation(async () => queued());
						executionRepository.findOne.mockResolvedValueOnce({
							...canceledRow,
							status: 'canceled',
						} as ExecutionEntity);
						const { started, save, stop, freePlace, nextGuardCheck } = await stopWaitingRun();

						freePlace();
						save.reject(new Error('read ECONNRESET'));

						await expect(stop).resolves.toMatchObject({ status: 'canceled' });
						nextGuardCheck();
						await setImmediate();
						expect(started).not.toHaveBeenCalled();
					});

					it.each([
						{ saved: 'canceled' as const, starts: 0 },
						{ saved: 'new' as const, starts: 1 },
					])(
						'keeps the run waiting until the database answers, then follows the `$saved` status',
						async ({ saved, starts }) => {
							executionPersistence.findWithUnflattenedData.mockImplementation(async () => queued());
							const { started, save, stop, freePlace, nextGuardCheck } = await stopWaitingRun();
							vi.useFakeTimers({ toFake: ['setTimeout'] });
							onTestFinished(() => {
								vi.useRealTimers();
							});
							executionRepository.findOne
								.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
								.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
								.mockResolvedValueOnce({ ...canceledRow, status: saved } as ExecutionEntity);

							freePlace();
							save.reject(new Error('read ECONNRESET'));
							await expect(stop).rejects.toThrow('read ECONNRESET');
							await vi.advanceTimersByTimeAsync(1_000);
							nextGuardCheck();
							await setImmediate();
							expect(started).not.toHaveBeenCalled();

							await vi.advanceTimersByTimeAsync(2_000);
							nextGuardCheck();
							await setImmediate();
							expect(started).toHaveBeenCalledTimes(starts);
						},
					);
				},
			);
		});

		describe('scaling mode', () => {
			describe('manual execution', () => {
				it('should stop a `running` execution in scaling mode', async () => {
					/**
					 * Arrange
					 */
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: '123',
						mode: 'manual',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					concurrencyControl.has.mockReturnValue(false);
					activeExecutions.has.mockReturnValue(true);
					waitTracker.has.mockReturnValue(false);

					const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });
					const job = mock<Job>({ data: { executionId: execution.id } });
					scalingService.findJobsByStatus.mockResolvedValue([job]);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});
					const stopInRegularModeSpy = vi.spyOn(executionService, 'stopInRegularMode');

					/**
					 * Act
					 */
					await executionService.stop(req.params.id, [execution.id]);

					/**
					 * Assert
					 */
					expect(stopInRegularModeSpy).not.toHaveBeenCalled();
					expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
						execution.id,
						expect.any(ManualExecutionCancelledError),
					);
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
						execution.id,
						execution,
						{ requireStatus: 'running' },
					);

					expect(concurrencyControl.remove).not.toHaveBeenCalled();
					expect(waitTracker.stopExecution).not.toHaveBeenCalled();
					expect(scalingService.stopJob).not.toHaveBeenCalled();
				});
			});

			describe('production execution', () => {
				it('should stop a `running` execution in scaling mode', async () => {
					/**
					 * Arrange
					 */
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: '123',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					waitTracker.has.mockReturnValue(false);

					const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });
					const job = mock<Job>({ data: { executionId: execution.id } });
					scalingService.findJobsByStatus.mockResolvedValue([job]);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});

					/**
					 * Act
					 */
					await executionService.stop(req.params.id, [execution.id]);

					/**
					 * Assert
					 */
					expect(waitTracker.stopExecution).not.toHaveBeenCalled();
					expect(activeExecutions.stopExecution).toHaveBeenCalled();
					expect(scalingService.findJobsByStatus).not.toHaveBeenCalled();
					expect(scalingService.stopJob).not.toHaveBeenCalled();
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalled();
				});

				it('should stop a `waiting` execution in scaling mode', async () => {
					/**
					 * Arrange
					 */
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: '123',
						status: 'waiting',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					waitTracker.has.mockReturnValue(true);

					const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });
					const job = mock<Job>({ data: { executionId: execution.id } });
					scalingService.findJobsByStatus.mockResolvedValue([job]);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});

					/**
					 * Act
					 */
					await executionService.stop(req.params.id, [execution.id]);

					/**
					 * Assert
					 */
					expect(waitTracker.stopExecution).toHaveBeenCalledWith(execution.id);
					expect(scalingService.findJobsByStatus).not.toHaveBeenCalled();
					expect(scalingService.stopJob).not.toHaveBeenCalled();
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalled();
				});
			});

			describe('subworkflow execution', () => {
				it('should broadcast a stop request so the worker running a subworkflow can cancel it', async () => {
					/**
					 * A subworkflow runs inline in a worker process, so it is absent from the main
					 * process `activeExecutions`. The main cannot stop it locally and must broadcast.
					 */
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: 'child-123',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					activeExecutions.has.mockReturnValue(false);
					waitTracker.has.mockReturnValue(false);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});

					const req = mock<ExecutionRequest.Stop>({ params: { id: execution.id } });

					await executionService.stop(req.params.id, [execution.id]);

					expect(executionStopService.requestStop).toHaveBeenCalledWith(execution.id);
					expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
					// The canceled status is still persisted by the main process.
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
						execution.id,
						execution,
						{ requireStatus: 'running' },
					);
				});

				it('should persist the canceled status before it broadcasts the stop request', async () => {
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: 'exec-123',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					activeExecutions.has.mockReturnValue(false);
					waitTracker.has.mockReturnValue(false);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});

					await executionService.stop(execution.id, [execution.id]);

					const [updateOrder] = executionPersistence.saveExecutionOutcome.mock.invocationCallOrder;
					const [broadcastOrder] = executionStopService.requestStop.mock.invocationCallOrder;
					expect(updateOrder).toBeLessThan(broadcastOrder);
				});

				it('should broadcast the stop request when persisting the canceled status fails', async () => {
					globalConfig.executions.mode = 'queue';
					const execution = mock<IExecutionResponse>({
						id: 'exec-123',
						status: 'running',
						data: { resultData: {} },
					});
					executionPersistence.findWithUnflattenedData.mockResolvedValue(execution);
					activeExecutions.has.mockReturnValue(false);
					waitTracker.has.mockReturnValue(false);
					executionPersistence.saveExecutionOutcome.mockRejectedValue(
						new Error('database unavailable'),
					);

					await expect(executionService.stop(execution.id, [execution.id])).rejects.toThrow(
						'database unavailable',
					);

					expect(executionStopService.requestStop).toHaveBeenCalledWith(execution.id);
				});
			});
		});

		describe.each(['regular', 'queue'] as const)(
			'sub-executions of a waiting parent in %s mode',
			(mode) => {
				const execution = (
					id: string,
					status: IExecutionResponse['status'],
					waitingChildExecutionIds?: string[],
				) =>
					({
						id,
						workflowId: `workflow-of-${id}`,
						mode: 'webhook',
						status,
						startedAt: new Date(),
						data: {
							resultData: {},
							executionData: {
								nodeExecutionStack: [{ metadata: { waitingChildExecutionIds } }],
							},
						},
					}) as unknown as IExecutionResponse;

				// Only the parent goes through the access-checked read.
				const arrange = (parent: IExecutionResponse, executions: IExecutionResponse[]) => {
					executionPersistence.findWithUnflattenedData.mockResolvedValue(parent);
					executionPersistence.findSingleExecution.mockImplementation(
						async (id: string) => executions.find((e) => e.id === id) as never,
					);
					executionPersistence.findStatusesByIds.mockImplementation(async (ids: string[]) =>
						executions.filter((e) => ids.includes(e.id)).map(({ id, status }) => ({ id, status })),
					);
				};

				const stoppedIds = () =>
					executionPersistence.saveExecutionOutcome.mock.calls.map(([id]) => id);

				beforeEach(() => {
					globalConfig.executions.mode = mode;
					concurrencyControl.has.mockReturnValue(false);
					activeExecutions.has.mockReturnValue(false);
					waitTracker.has.mockReturnValue(false);
					executionPersistence.saveExecutionOutcome.mockResolvedValue({
						updated: true,
						ended: true,
					});
					executionStopService.requestStop.mockResolvedValue(undefined);
				});

				it('stops each child after the parent, also in a workflow the caller cannot access', async () => {
					arrange(execution('parent', 'waiting', ['child-1', 'child-2']), [
						execution('child-1', 'waiting'),
						execution('child-2', 'running'),
					]);

					const result = await executionService.stop('parent', ['workflow-of-parent']);

					expect(result.status).toBe('canceled');
					expect(stoppedIds()).toEqual(['parent', 'child-1', 'child-2']);
				});

				it('stops the children of a waiting child', async () => {
					arrange(execution('parent', 'waiting', ['child']), [
						execution('child', 'waiting', ['grandchild']),
						execution('grandchild', 'waiting'),
					]);

					await executionService.stop('parent', ['workflow-of-parent']);

					expect(stoppedIds()).toEqual(['parent', 'child', 'grandchild']);
				});

				it('skips a child that has already ended without loading its data', async () => {
					arrange(execution('parent', 'waiting', ['child']), [execution('child', 'success')]);

					await executionService.stop('parent', ['workflow-of-parent']);

					expect(stoppedIds()).toEqual(['parent']);
					expect(executionPersistence.findSingleExecution).not.toHaveBeenCalled();
				});

				it('skips a child whose execution is gone when it is loaded', async () => {
					arrange(execution('parent', 'waiting', ['child-1', 'child-2']), [
						execution('child-1', 'waiting'),
						execution('child-2', 'waiting'),
					]);
					executionPersistence.findSingleExecution.mockResolvedValueOnce(undefined);

					const result = await executionService.stop('parent', ['workflow-of-parent']);

					expect(result.status).toBe('canceled');
					expect(stoppedIds()).toEqual(['parent', 'child-2']);
					// A missing child is skipped on purpose, not reported as a failed stop.
					expect(executionService['logger'].warn).not.toHaveBeenCalled();
				});

				it('keeps the parent stopped when the child status lookup fails', async () => {
					arrange(execution('parent', 'waiting', ['child']), [execution('child', 'waiting')]);
					executionPersistence.findStatusesByIds.mockRejectedValueOnce(
						new Error('database unavailable'),
					);

					const result = await executionService.stop('parent', ['workflow-of-parent']);

					expect(result.status).toBe('canceled');
					expect(stoppedIds()).toEqual(['parent']);
				});

				it('stops the other children when one child fails to stop', async () => {
					arrange(execution('parent', 'waiting', ['child-1', 'child-2']), [
						execution('child-1', 'waiting'),
						execution('child-2', 'waiting'),
					]);
					executionPersistence.findSingleExecution.mockRejectedValueOnce(
						new Error('database unavailable'),
					);

					const result = await executionService.stop('parent', ['workflow-of-parent']);

					expect(result.status).toBe('canceled');
					expect(stoppedIds()).toEqual(['parent', 'child-2']);
				});

				it('does not stop the children when the parent ended before the stop', async () => {
					const parent = execution('parent', 'waiting', ['child']);
					arrange(parent, [execution('child', 'waiting')]);
					executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
						updated: false,
						ended: false,
					});
					executionPersistence.findWithUnflattenedData
						.mockResolvedValueOnce(parent)
						.mockResolvedValue({ ...parent, status: 'success' });

					await expect(executionService.stop('parent', ['workflow-of-parent'])).rejects.toThrow(
						'currently success',
					);

					expect(executionPersistence.findSingleExecution).not.toHaveBeenCalled();
				});

				it.runIf(mode === 'queue')('stops the children when the stop broadcast fails', async () => {
					arrange(execution('parent', 'waiting', ['child']), [execution('child', 'waiting')]);
					executionStopService.requestStop.mockImplementation(async (id) => {
						if (id === 'parent') throw new Error('publish failed');
					});

					await expect(executionService.stop('parent', ['workflow-of-parent'])).rejects.toThrow(
						'publish failed',
					);

					expect(stoppedIds()).toEqual(['parent', 'child']);
				});

				it('does not look for children when the parent is running', async () => {
					arrange(execution('parent', 'running', ['child']), [execution('child', 'waiting')]);

					await executionService.stop('parent', ['workflow-of-parent']);

					expect(stoppedIds()).toEqual(['parent']);
				});
			},
		);
	});
	describe('stopMany', () => {
		it('should call stop function for the given filters', async () => {
			executionRepository.findByStopExecutionsFilter.mockResolvedValue(
				['1', '2', '3'].map((id) => ({ id })),
			);
			const stopFn = vi.fn();
			executionService.stop = stopFn;

			const filters = {
				workflowId: '1',
				startedAfter: new Date().toISOString(),
				startedBefore: new Date().toISOString(),
				status: ['running'],
			} satisfies ExecutionRequest.StopMany['body']['filter'];

			const shared = ['A'];

			/**
			 * Act
			 */
			await executionService.stopMany(filters, shared);

			/**
			 * Assert
			 */
			expect(stopFn).toBeCalledTimes(3);
			expect(stopFn).toBeCalledWith('1', shared);
			expect(stopFn).toBeCalledWith('2', shared);
			expect(stopFn).toBeCalledWith('3', shared);
			expect(executionRepository.findByStopExecutionsFilter).toBeCalledWith(filters);
		});
	});

	describe('getExecutedVersions', () => {
		const workflowId = 'workflow-123';

		it('should return empty array when no version IDs exist', async () => {
			executionRepository.getDistinctVersionIds.mockResolvedValue([]);

			const result = await executionService.getExecutedVersions(workflowId);

			expect(result).toEqual([]);
			expect(workflowHistoryRepository.findVersionSummaries).not.toHaveBeenCalled();
		});

		it('should return versions with metadata from workflow history', async () => {
			const versionIds = ['v1', 'v2'];
			executionRepository.getDistinctVersionIds.mockResolvedValue(versionIds);

			const historySummaries = [
				{ versionId: 'v2', name: null, createdAt: new Date('2025-01-02') },
				{ versionId: 'v1', name: 'Release 1', createdAt: new Date('2025-01-01') },
			];
			workflowHistoryRepository.findVersionSummaries.mockResolvedValue(historySummaries);

			const result = await executionService.getExecutedVersions(workflowId);

			expect(executionRepository.getDistinctVersionIds).toHaveBeenCalledWith(workflowId);
			expect(workflowHistoryRepository.findVersionSummaries).toHaveBeenCalledWith(
				workflowId,
				versionIds,
			);
			expect(result).toHaveLength(2);
			expect(result[0].versionId).toBe('v2');
			expect(result[0].name).toBeNull();
			expect(result[1].versionId).toBe('v1');
			expect(result[1].name).toBe('Release 1');
		});

		it('should return empty array when version IDs have no matching history', async () => {
			executionRepository.getDistinctVersionIds.mockResolvedValue(['orphan-v1']);
			workflowHistoryRepository.findVersionSummaries.mockResolvedValue([]);

			const result = await executionService.getExecutedVersions(workflowId);

			expect(result).toEqual([]);
		});
	});

	describe('findManyAndCount', () => {
		it('should exclude live running executions when excludeRunning is true', async () => {
			activeExecutions.getActiveExecutions.mockReturnValue([
				{ id: 'run-1', status: 'running' },
				{ id: 'wait-1', status: 'waiting' },
			] as never);
			executionPersistence.findManyInWorkflows.mockResolvedValue({
				executions: [mock<IExecutionBase>({ id: '10' })],
				lastReadId: '10',
			});
			executionRepository.countInWorkflows.mockResolvedValue(0);

			await executionService.findManyAndCount(['wf-1'], {
				limit: 10,
				excludeRunning: true,
			});

			expect(executionPersistence.findManyInWorkflows).toHaveBeenCalledWith(
				['wf-1'],
				expect.objectContaining({ excludedExecutionsIds: ['run-1'] }),
				undefined,
			);
		});

		it('should not exclude running executions when excludeRunning is false', async () => {
			executionPersistence.findManyInWorkflows.mockResolvedValue({ executions: [] });
			executionRepository.countInWorkflows.mockResolvedValue(0);

			await executionService.findManyAndCount(['wf-1'], {
				limit: 10,
				excludeRunning: false,
			});

			expect(executionPersistence.findManyInWorkflows).toHaveBeenCalledWith(
				['wf-1'],
				expect.objectContaining({ excludedExecutionsIds: undefined }),
				undefined,
			);
			expect(activeExecutions.getActiveExecutions).not.toHaveBeenCalled();
		});

		it('should forward startedAfter and startedBefore to the query', async () => {
			executionPersistence.findManyInWorkflows.mockResolvedValue({ executions: [] });
			executionRepository.countInWorkflows.mockResolvedValue(0);
			const startedAfter = '2024-01-01T00:00:00.000Z';
			const startedBefore = '2024-12-31T23:59:59.999Z';

			await executionService.findManyAndCount(['wf-1'], {
				limit: 10,
				startedAfter,
				startedBefore,
			});

			expect(executionPersistence.findManyInWorkflows).toHaveBeenCalledWith(
				['wf-1'],
				expect.objectContaining({ startedAfter, startedBefore }),
				undefined,
			);
			expect(executionRepository.countInWorkflows).toHaveBeenCalledWith(
				['wf-1'],
				expect.objectContaining({ startedAfter, startedBefore }),
			);
		});

		it('should continue after the last row read when the data of the rows is gone', async () => {
			executionPersistence.findManyInWorkflows.mockResolvedValue({
				executions: [],
				lastReadId: '7',
			});
			executionRepository.countInWorkflows.mockResolvedValue(3);

			const result = await executionService.findManyAndCount(['wf-1'], {
				limit: 2,
				includeData: true,
			});

			expect(result).toEqual({ executions: [], count: 3, lastId: '7' });
			expect(executionRepository.countInWorkflows).toHaveBeenCalledWith(
				['wf-1'],
				expect.objectContaining({ lastId: '7' }),
			);
		});

		it('should end paging when no row was read', async () => {
			executionPersistence.findManyInWorkflows.mockResolvedValue({ executions: [] });
			executionRepository.countInWorkflows.mockResolvedValue(0);

			const result = await executionService.findManyAndCount(['wf-1'], { limit: 2 });

			expect(result).toEqual({ executions: [], count: 0, lastId: '0' });
		});
	});

	describe('delete', () => {
		const user = mock<User>({ id: 'user-1' });

		it('should pass the coerced `deleteBefore` down to persistence and the event', async () => {
			// the DTO does the coercion, since a JSON body cannot carry a `Date`
			const payload = DeleteExecutionsDto.parse({ deleteBefore: '2026-01-01T00:00:00.000Z' });

			await executionService.delete(user, payload, ['wf-1']);

			expect(executionPersistence.hardDeleteBy).toHaveBeenCalledWith(
				expect.objectContaining({
					deleteConditions: { deleteBefore: new Date('2026-01-01T00:00:00.000Z'), ids: undefined },
				}),
			);

			// the log-streaming relay calls `.toISOString()` on this
			const [[event, eventPayload]] = eventService.emit.mock.calls;
			expect(event).toBe('execution-deleted');
			expect(eventPayload).toEqual(
				expect.objectContaining({ deleteBefore: new Date('2026-01-01T00:00:00.000Z') }),
			);
		});

		it('should leave `deleteBefore` unset when deleting by ids', async () => {
			await executionService.delete(user, DeleteExecutionsDto.parse({ ids: ['1', '2'] }), ['wf-1']);

			expect(executionPersistence.hardDeleteBy).toHaveBeenCalledWith(
				expect.objectContaining({
					deleteConditions: { deleteBefore: undefined, ids: ['1', '2'] },
				}),
			);
		});

		describe('engine filter', () => {
			const deleteBefore = '2026-01-01T00:00:00.000Z';

			// A delete by date reaches only the engine v1 table, so a v2 filter must not
			// fall through to deleting the v1 rows that match the other filters.
			it('should delete nothing by date for the engine v2 filter', async () => {
				await executionService.delete(
					user,
					DeleteExecutionsDto.parse({ deleteBefore, filters: { engine: 'v2' } }),
					['wf-1'],
				);

				expect(executionPersistence.hardDeleteBy).not.toHaveBeenCalled();
				expect(eventService.emit).not.toHaveBeenCalled();
			});

			it('should delete nothing by date for the engine v2 filter when another field is invalid', async () => {
				await executionService.delete(
					user,
					DeleteExecutionsDto.parse({ deleteBefore, filters: { engine: 'v2', status: 123 } }),
					['wf-1'],
				);

				expect(executionPersistence.hardDeleteBy).not.toHaveBeenCalled();
			});

			// An unknown engine fails the schema, which drops every filter. A delete by
			// date would then match every v1 execution before the date.
			it.each([['v3'], [123], [null]])(
				'should reject an unknown engine %s instead of deleting without filters',
				async (engine) => {
					await expect(
						executionService.delete(
							user,
							DeleteExecutionsDto.parse({ deleteBefore, filters: { engine, mode: 'manual' } }),
							['wf-1'],
						),
					).rejects.toThrow(BadRequestError);

					expect(executionPersistence.hardDeleteBy).not.toHaveBeenCalled();
				},
			);

			it('should keep the engine v1 filter when deleting by date', async () => {
				await executionService.delete(
					user,
					DeleteExecutionsDto.parse({ deleteBefore, filters: { engine: 'v1', mode: 'manual' } }),
					['wf-1'],
				);

				expect(executionPersistence.hardDeleteBy).toHaveBeenCalledWith(
					expect.objectContaining({ filters: { engine: 'v1', mode: 'manual' } }),
				);
			});

			it('should delete by ids whatever the engine filter', async () => {
				await executionService.delete(
					user,
					DeleteExecutionsDto.parse({ ids: ['1'], filters: { engine: 'v2' } }),
					['wf-1'],
				);

				expect(executionPersistence.hardDeleteBy).toHaveBeenCalledWith(
					expect.objectContaining({ deleteConditions: { deleteBefore: undefined, ids: ['1'] } }),
				);
			});
		});
	});

	describe('deleteOne', () => {
		it('should reject deleting a running execution', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(
				mock<IExecutionBase>({ id: '1', status: 'running', workflowId: 'wf-1' }),
			);

			await expect(executionService.deleteOne('1', ['wf-1'])).rejects.toThrow(BadRequestError);
			expect(executionPersistence.hardDelete).not.toHaveBeenCalled();
		});

		it('should remove from concurrency control when deleting a new execution', async () => {
			const execution = mock<IExecutionBase>({
				id: '1',
				status: 'new',
				mode: 'manual',
				workflowId: 'wf-1',
				storedAt: 'db',
			});
			executionPersistence.findOneInWorkflows.mockResolvedValue(execution);

			await executionService.deleteOne('1', ['wf-1']);

			expect(concurrencyControl.remove).toHaveBeenCalledWith({
				executionId: '1',
				mode: 'manual',
			});
			expect(executionPersistence.hardDelete).toHaveBeenCalledWith({
				workflowId: 'wf-1',
				executionId: '1',
				storedAt: 'db',
			});
		});

		it('should throw NotFoundError when execution is inaccessible', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(undefined);

			await expect(executionService.deleteOne('1', ['wf-1'])).rejects.toThrow(NotFoundError);
		});
	});

	describe('getExecutionTags', () => {
		it('should return mapped tags for an accessible execution', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(mock<IExecutionBase>({ id: '1' }));
			executionAnnotationRepository.findWithTagsByExecutionId.mockResolvedValue({
				tags: [
					{
						id: 'tag-1',
						name: 'Important',
						createdAt: new Date('2025-01-01'),
						updatedAt: new Date('2025-01-02'),
					},
				],
			} as never);

			const result = await executionService.getExecutionTags('1', ['wf-1']);

			expect(result).toEqual([
				{
					id: 'tag-1',
					name: 'Important',
					createdAt: new Date('2025-01-01'),
					updatedAt: new Date('2025-01-02'),
				},
			]);
		});

		it('should throw NotFoundError when execution is inaccessible', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(undefined);

			await expect(executionService.getExecutionTags('1', ['wf-1'])).rejects.toThrow(NotFoundError);
		});
	});

	describe('updateExecutionTags', () => {
		it('should overwrite tags and return the updated list', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(mock<IExecutionBase>({ id: '1' }));
			executionAnnotationRepository.findByExecutionIdOrFail.mockResolvedValueOnce({
				id: 42,
			} as never);
			executionAnnotationRepository.findWithTagsByExecutionIdOrFail.mockResolvedValueOnce({
				tags: [
					{
						id: 'tag-1',
						name: 'A',
						createdAt: new Date('2025-01-01'),
						updatedAt: new Date('2025-01-01'),
					},
				],
			} as never);

			const result = await executionService.updateExecutionTags('1', ['tag-1'], ['wf-1']);

			expect(annotationTagMappingRepository.overwriteTags).toHaveBeenCalledWith(42, ['tag-1']);
			expect(result).toEqual([
				{
					id: 'tag-1',
					name: 'A',
					createdAt: new Date('2025-01-01'),
					updatedAt: new Date('2025-01-01'),
				},
			]);
		});

		it('should map a foreign-key-constraint violation to NotFoundError for missing tags', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(mock<IExecutionBase>({ id: '1' }));
			executionAnnotationRepository.findByExecutionIdOrFail.mockResolvedValue({ id: 42 } as never);
			annotationTagMappingRepository.overwriteTags.mockRejectedValue(
				new QueryFailedError(
					'INSERT',
					[],
					Object.assign(new Error('FOREIGN KEY constraint failed'), {
						code: 'SQLITE_CONSTRAINT_FOREIGNKEY',
					}),
				),
			);

			await expect(
				executionService.updateExecutionTags('1', ['missing'], ['wf-1']),
			).rejects.toThrow('Some tags not found');
		});

		it('should let a non-foreign-key QueryFailedError propagate instead of mapping it to a 404', async () => {
			executionPersistence.findOneInWorkflows.mockResolvedValue(mock<IExecutionBase>({ id: '1' }));
			executionAnnotationRepository.findByExecutionIdOrFail.mockResolvedValue({ id: 42 } as never);
			const dbError = new QueryFailedError(
				'INSERT',
				[],
				Object.assign(new Error('Connection timeout after 30000ms'), {}),
			);
			annotationTagMappingRepository.overwriteTags.mockRejectedValue(dbError);

			await expect(executionService.updateExecutionTags('1', ['tag-1'], ['wf-1'])).rejects.toThrow(
				dbError,
			);
		});
	});
});
