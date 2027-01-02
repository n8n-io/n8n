import { DynamicStructuredTool } from '@langchain/core/tools';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { ExecutionsConfig } from '@n8n/config';
import type { IExecutionResponse, ExecutionRepository, Project } from '@n8n/db';
import { WorkflowPublishHistoryRepository } from '@n8n/db';
import type {
	WorkflowExecute as ActualWorkflowExecute,
	BinaryDataConfig,
	BinaryDataService,
	InstanceSettings,
} from 'n8n-core';
import {
	ENCODED_BUFFER_KEY,
	ExternalSecretsProxy,
	StructuredToolkit,
	SupplyDataContext,
} from 'n8n-core';
import { mockInstance } from 'n8n-core/test/utils';
import {
	type IPinData,
	type IRun,
	type IRunData,
	type ISupplyDataFunctions,
	type ITaskData,
	type IDataObject,
	type INode,
	type INodeExecutionData,
	type IWorkflowExecuteAdditionalData,
	Workflow,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	createRunExecutionData,
	ManualExecutionCancelledError,
	TimeoutExecutionCancelledError,
	type IRunExecutionData,
	type WorkflowExecuteMode,
	type ExecutionError,
	type ExecutionBlockedReason,
	WorkflowExpression,
	WorkflowOperationError,
} from 'n8n-workflow';
import type PCancelable from 'p-cancelable';
import type { Mock, MockedClass, MockInstance } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { z } from 'zod/v3';

import { CredentialsHelper } from '@/credentials-helper';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { WebhookResponseTooLargeError } from '@/errors/webhook-response-too-large.error';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExternalHooks } from '@/external-hooks';
import type { ManualExecutionService } from '@/manual-execution.service';
import { DataTableProxyService } from '@n8n/backend-module-data-table';
import type { NodeTypes } from '@/node-types';
import { Push } from '@/push';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { JobProcessor } from '../job-processor';
import type { Job, JobMessage } from '../scaling.types';
import type { SubExecutionTracker } from '../sub-execution-tracker';
import { WebhookResponseRelay } from '../webhook-response-relay';
import { CHAT_TRIGGER_NODE_TYPE } from 'n8n-workflow';

mockInstance(WorkflowPublishHistoryRepository);
mockInstance(VariablesService, {
	getAllCached: vi.fn().mockResolvedValue([]),
});
mockInstance(CredentialsHelper);
mockInstance(ExternalSecretsProxy);
mockInstance(WorkflowStaticDataService);
mockInstance(WorkflowStatisticsService);
mockInstance(ExternalHooks);
mockInstance(WorkflowHookContextService);
mockInstance(DataTableProxyService);
mockInstance(OwnershipService, {
	getWorkflowProjectCached: vi.fn().mockResolvedValue(mock<Project>({ id: 'project-id' })),
});

const processRunExecutionDataMock = vi.fn();
const workflowExecuteSuspendMock = vi.fn();
vi.mock('n8n-core', async () => {
	const original = await vi.importActual<typeof import('n8n-core')>('n8n-core');

	// Mock class constructor and prototype methods
	return {
		...original,
		WorkflowExecute: vi.fn(function () {
			return {
				processRunExecutionData: processRunExecutionDataMock,
				suspend: workflowExecuteSuspendMock,
			};
		}),
	};
});

const logger = mock<Logger>({
	scoped: vi.fn().mockImplementation(() => logger),
});

const executionsConfig = mock<ExecutionsConfig>({
	timeout: -1,
	maxTimeout: 3600,
});

const successRun = (): IRun =>
	mock<IRun>({
		status: 'success',
		stoppedAt: new Date(),
		data: mock<IRunExecutionData>({
			resultData: { runData: {}, error: undefined },
			executionData: undefined,
		}),
	});

const errorRun = (error: ExecutionError): IRun =>
	mock<IRun>({
		status: 'error',
		stoppedAt: new Date(),
		data: mock<IRunExecutionData>({
			resultData: { runData: {}, error },
			executionData: undefined,
		}),
	});

const createManualExecutionServiceMock = (run: IRun = successRun()): ManualExecutionService => {
	const svc = mock<ManualExecutionService>();
	svc.runManually.mockReturnValue(Promise.resolve(run) as ReturnType<typeof svc.runManually>);
	return svc;
};

describe('JobProcessor', () => {
	beforeEach(() => {
		processRunExecutionDataMock.mockReset();
		processRunExecutionDataMock.mockResolvedValue(successRun());
	});

	it('should refrain from processing a crashed execution', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({ status: 'crashed' }),
		);
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			mock(),
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const result = await jobProcessor.processJob(mock<Job>());

		expect(result).toEqual({ success: false });
	});

	it('should refrain from processing an execution canceled while queued', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({ status: 'canceled' }),
		);
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			mock(),
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const result = await jobProcessor.processJob(mock<Job>());

		expect(result).toEqual({ success: false });
		expect(executionRepository.setRunning).not.toHaveBeenCalled();
	});

	it('should throw a descriptive error when the execution has no run data', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({
				id: 'execution-id',
				mode: 'trigger',
				workflowData: { nodes: [] },
				data: undefined,
			}),
		);

		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

		await expect(jobProcessor.processJob(job)).rejects.toThrow(/without run data/);
		expect(manualExecutionService.runManually).not.toHaveBeenCalled();
	});

	it('should track sub-executions from before the run until the job ends, also on failure', async () => {
		const subExecutionTracker = mock<SubExecutionTracker>();
		const jobProcessor = new JobProcessor(
			logger,
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			executionsConfig,
			mock(),
			mock(),
			subExecutionTracker,
		);
		const job = mock<Job>();

		await expect(jobProcessor.processJob(job)).rejects.toThrow();

		expect(subExecutionTracker.startJob).toHaveBeenCalledWith(job);
		expect(subExecutionTracker.endJob).toHaveBeenCalledWith(job);
	});

	it.each(['manual', 'evaluation'] satisfies WorkflowExecuteMode[])(
		'should use manualExecutionService to process a job in %p mode',
		async (mode) => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode,
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();

			await jobProcessor.processJob(job);

			expect(manualExecutionService.runManually).toHaveBeenCalledTimes(1);

			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'job-finished',
					success: true,
				}),
			);
		},
	);

	it('should remove the running job entry when the workflow run rejects', async () => {
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({
				mode: 'manual',
				workflowData: { nodes: [], staticData: {} },
				data: mock<IRunExecutionData>({
					executionData: undefined,
				}),
			}),
		);

		const manualExecutionService = mock<ManualExecutionService>();
		manualExecutionService.runManually.mockReturnValue(
			Promise.reject(new Error('workflow run rejected')) as ReturnType<
				ManualExecutionService['runManually']
			>,
		);

		const jobProcessor = new JobProcessor(
			logger,
			mock<ExecutionRepository>(),
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const job = mock<Job>({ id: 'job-1' });

		await expect(jobProcessor.processJob(job)).rejects.toThrow('workflow run rejected');

		expect(jobProcessor.getTrackedJobIds()).toEqual([]);
	});

	describe('jobs in preflight', () => {
		const createJobProcessor = (executionPersistence: ExecutionPersistence) =>
			new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

		const createPendingExecution = (executionPersistence: MockProxy<ExecutionPersistence>) => {
			let resolveExecution: (execution: IExecutionResponse) => void = () => {};
			executionPersistence.findSingleExecution.mockReturnValue(
				new Promise<IExecutionResponse>((resolve) => (resolveExecution = resolve)),
			);
			return () => resolveExecution(mock<IExecutionResponse>({ status: 'crashed' }));
		};

		it('should list a job as running and in preflight, but not in the running jobs summary, while its execution is still being loaded', async () => {
			const executionPersistence = mock<ExecutionPersistence>();
			const settleExecution = createPendingExecution(executionPersistence);
			const jobProcessor = createJobProcessor(executionPersistence);
			const job = mock<Job>({
				id: 'job-1',
				data: { executionId: 'exec-1', loadStaticData: false },
			});

			const processing = jobProcessor.processJob(job);

			expect(jobProcessor.getTrackedJobIds()).toContain('job-1');
			expect(jobProcessor.getRunningJobsSummary()).toEqual([]);
			expect(jobProcessor.getJobsInPreflight()).toEqual([
				{ jobId: 'job-1', executionId: 'exec-1' },
			]);

			settleExecution();
			await processing;
			expect(jobProcessor.getTrackedJobIds()).not.toContain('job-1');
			expect(jobProcessor.getJobsInPreflight()).toEqual([]);
		});

		it('should list a job as running but no longer in preflight once its execution has loaded and its run has started', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const runPromise = new Promise<IRun>(() => {});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({
				id: 'job-1',
				data: { executionId: 'exec-1', loadStaticData: false },
			});

			void jobProcessor.processJob(job);

			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).not.toEqual([]));

			expect(jobProcessor.getJobsInPreflight()).toEqual([]);
			expect(jobProcessor.getTrackedJobIds()).toContain('job-1');
		});

		it('should stop tracking a job when loading its execution fails', async () => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockRejectedValue(new Error('database unavailable'));
			const jobProcessor = createJobProcessor(executionPersistence);
			const job = mock<Job>({
				id: 'job-1',
				data: { executionId: 'exec-1', loadStaticData: false },
			});

			await expect(jobProcessor.processJob(job)).rejects.toThrow('database unavailable');

			expect(jobProcessor.getTrackedJobIds()).not.toContain('job-1');
			expect(jobProcessor.getJobsInPreflight()).toEqual([]);
		});
	});

	describe('suspension', () => {
		beforeEach(() => {
			workflowExecuteSuspendMock.mockClear();
			logger.info.mockClear();
		});

		const createJobProcessor = (executionPersistence: ExecutionPersistence) =>
			new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

		it('should wire a suspend handle to the engine for a suspendable job', async () => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode: 'webhook',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>(),
				}),
			);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const jobProcessor = createJobProcessor(executionPersistence);

			let resolveRun!: (run: IRun) => void;
			processRunExecutionDataMock.mockReturnValue(new Promise<IRun>((r) => (resolveRun = r)));

			const job = mock<Job>({
				id: 'job-1',
				data: {
					executionId: 'exec-1',
					loadStaticData: false,
					streamingEnabled: false,
					isMcpExecution: false,
					callerAwaitsOutcome: 'none',
				},
			});

			const processPromise = jobProcessor.processJob(job);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).not.toEqual([]));

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).toHaveBeenCalledTimes(1);
			expect(logger.info).toHaveBeenCalledWith(
				expect.stringContaining('Requested suspension of 1 execution(s)'),
			);
			expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('exec-1'));

			resolveRun(successRun());
			await processPromise;
		});

		it('should suspend a suspendable job that registers after suspension was requested', async () => {
			const executionPersistence = mock<ExecutionPersistence>();
			let resolveExecution!: (execution: IExecutionResponse) => void;
			executionPersistence.findSingleExecution.mockReturnValue(
				new Promise<IExecutionResponse>((r) => (resolveExecution = r)),
			);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const jobProcessor = createJobProcessor(executionPersistence);

			let resolveRun!: (run: IRun) => void;
			processRunExecutionDataMock.mockReturnValue(new Promise<IRun>((r) => (resolveRun = r)));

			const job = mock<Job>({
				id: 'job-1',
				data: {
					executionId: 'exec-1',
					loadStaticData: false,
					streamingEnabled: false,
					isMcpExecution: false,
					callerAwaitsOutcome: 'none',
				},
			});

			const processPromise = jobProcessor.processJob(job);

			// Shutdown arrives while the job is still in its preflight reads.
			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();

			resolveExecution(
				mock<IExecutionResponse>({
					mode: 'webhook',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>(),
				}),
			);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).not.toEqual([]));
			expect(workflowExecuteSuspendMock).toHaveBeenCalledTimes(1);

			resolveRun(successRun());
			await processPromise;
		});

		const startWebhookJob = async (
			jobData: Partial<Job['data']>,
			mode: IExecutionResponse['mode'] = 'webhook',
		) => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode,
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>(),
				}),
			);
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			const jobProcessor = createJobProcessor(executionPersistence);

			let resolveRun!: (run: IRun) => void;
			processRunExecutionDataMock.mockReturnValue(new Promise<IRun>((r) => (resolveRun = r)));

			const job = mock<Job>({
				id: 'job-1',
				data: {
					executionId: 'exec-1',
					loadStaticData: false,
					streamingEnabled: false,
					isMcpExecution: false,
					...jobData,
				},
			});
			const processPromise = jobProcessor.processJob(job);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).not.toEqual([]));

			const finish = async () => {
				resolveRun(successRun());
				await processPromise;
			};
			return { jobProcessor, hooks: additionalData.hooks!, finish };
		};

		it('should not suspend a webhook job while its response is still pending', async () => {
			const { jobProcessor, finish } = await startWebhookJob({ callerAwaitsOutcome: 'response' });

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('Requested suspension'));

			await finish();
		});

		it.each(['webhook', 'trigger'] as const)(
			'should treat a %s job without the flag (older main) as awaited to completion',
			async (mode) => {
				const { jobProcessor, hooks, finish } = await startWebhookJob(
					{ callerAwaitsOutcome: undefined },
					mode,
				);

				jobProcessor.suspendRunningJobs();
				await hooks.runHook('sendResponse', [{ body: {}, headers: {}, statusCode: 200 }]);
				expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();

				await finish();
			},
		);

		it('should suspend a webhook job once it has relayed its response', async () => {
			const { jobProcessor, hooks, finish } = await startWebhookJob({
				callerAwaitsOutcome: 'response',
			});

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();

			await hooks.runHook('sendResponse', [{ body: {}, headers: {}, statusCode: 200 }]);
			expect(workflowExecuteSuspendMock).toHaveBeenCalledTimes(1);

			await finish();
		});

		it('should not suspend a trigger job whose outcome is awaited on main', async () => {
			const { jobProcessor, finish } = await startWebhookJob(
				{ callerAwaitsOutcome: 'completion' },
				'trigger',
			);

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();

			await finish();
		});

		it('should not treat a relayed response as satisfying a trigger done promise', async () => {
			const { jobProcessor, hooks, finish } = await startWebhookJob(
				{ callerAwaitsOutcome: 'completion' },
				'trigger',
			);

			jobProcessor.suspendRunningJobs();
			await hooks.runHook('sendResponse', [{ body: {}, headers: {}, statusCode: 200 }]);
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();

			await finish();
		});

		it('should suspend a fire-and-forget trigger job', async () => {
			const { jobProcessor, finish } = await startWebhookJob(
				{ callerAwaitsOutcome: 'none' },
				'trigger',
			);

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).toHaveBeenCalledTimes(1);

			await finish();
		});

		it('should not attach a suspend handle to a non-suspendable job', async () => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode: 'webhook',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>(),
				}),
			);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const jobProcessor = createJobProcessor(executionPersistence);

			let resolveRun!: (run: IRun) => void;
			processRunExecutionDataMock.mockReturnValue(new Promise<IRun>((r) => (resolveRun = r)));

			const job = mock<Job>({
				id: 'job-1',
				data: {
					executionId: 'exec-1',
					loadStaticData: false,
					streamingEnabled: true,
					isMcpExecution: false,
				},
			});

			const processPromise = jobProcessor.processJob(job);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).not.toEqual([]));

			jobProcessor.suspendRunningJobs();
			expect(workflowExecuteSuspendMock).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('Requested suspension'));

			resolveRun(successRun());
			await processPromise;
		});

		describe('isJobSuspendable', () => {
			const jobProcessor = createJobProcessor(mock<ExecutionPersistence>());
			const cleanJob = mock<Job>({
				data: { streamingEnabled: false, isMcpExecution: false },
			});
			const cleanExecution = mock<IExecutionResponse>({
				mode: 'webhook',
				workflowData: { nodes: [] },
				data: mock<IRunExecutionData>(),
			});
			// @ts-expect-error private method
			const isJobSuspendable = jobProcessor.isJobSuspendable.bind(jobProcessor) as (
				job: Job,
				execution: IExecutionResponse,
			) => boolean;

			it.each(['webhook', 'trigger', 'retry'] as const)(
				'should allow a clean %s execution',
				(mode) => {
					expect(isJobSuspendable(cleanJob, { ...cleanExecution, mode })).toBe(true);
				},
			);

			it.each(['manual', 'evaluation', 'integrated', 'error'] as const)(
				'should refuse a %s execution',
				(mode) => {
					expect(isJobSuspendable(cleanJob, { ...cleanExecution, mode })).toBe(false);
				},
			);

			it('should refuse a streaming execution', () => {
				const job = mock<Job>({ data: { streamingEnabled: true, isMcpExecution: false } });
				expect(isJobSuspendable(job, cleanExecution)).toBe(false);
			});

			it('should refuse an MCP execution', () => {
				const job = mock<Job>({ data: { streamingEnabled: false, isMcpExecution: true } });
				expect(isJobSuspendable(job, cleanExecution)).toBe(false);
			});

			it('should refuse a workflow with a chat trigger', () => {
				const execution = {
					...cleanExecution,
					workflowData: { nodes: [{ type: CHAT_TRIGGER_NODE_TYPE, disabled: false }] },
				} as unknown as IExecutionResponse;
				expect(isJobSuspendable(cleanJob, execution)).toBe(false);
			});

			it('should refuse an execution without run state', () => {
				const execution = {
					...cleanExecution,
					data: mock<IRunExecutionData>({ executionData: undefined }),
				};
				expect(isJobSuspendable(cleanJob, execution)).toBe(false);
			});
		});
	});

	it('should send job-finished with success=false when execution has errors', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValueOnce(
			mock<IExecutionResponse>({
				mode: 'manual',
				workflowData: { nodes: [], staticData: {} },
				data: mock<IRunExecutionData>({
					executionData: undefined,
				}),
			}),
		);

		const manualExecutionService = createManualExecutionServiceMock(
			errorRun(mock<ExecutionError>()),
		);
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const job = mock<Job>();

		await jobProcessor.processJob(job);

		expect(job.progress).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: 'job-finished',
				success: false,
			}),
		);
	});

	describe('error in job-finished', () => {
		const processFailedRun = async (error: ExecutionError) => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);
			const run: IRun = {
				mode: 'trigger',
				status: 'error',
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({ resultData: { error }, executionData: null }),
			};
			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(run),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);
			const job = mock<Job>();

			await jobProcessor.processJob(job);

			return job.progress.mock.calls
				.map(([msg]) => msg as JobMessage)
				.find((msg) => msg.kind === 'job-finished') as { error?: unknown };
		};

		it('should send only the fields that the waiting process reads', async () => {
			const node: INode = {
				id: 'node-id',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [0, 0],
				parameters: { jsonBody: 'large parameter' },
			};
			const error = new NodeApiError(
				node,
				{ response: 'large response' },
				{ message: 'Request failed', httpCode: '400' },
			);
			error.context.request = { body: 'large request' };
			error.stack = 'NodeApiError: Request failed\n    at execute';

			const { error: sent } = await processFailedRun(error);

			expect(sent).toEqual({
				name: 'NodeApiError',
				message: 'Request failed',
				stack: 'NodeApiError: Request failed\n    at execute',
				httpCode: '400',
				node: { name: 'HTTP Request', type: 'n8n-nodes-base.httpRequest' },
			});
			expect(error.context.request).toEqual({ body: 'large request' });
		});

		it('should limit the length of the text', async () => {
			const error = new WorkflowOperationError('m'.repeat(10_001));
			error.stack = 's'.repeat(10_001);

			const { error: sent } = await processFailedRun(error);

			expect(sent).toEqual({
				name: 'WorkflowOperationError',
				message: `${'m'.repeat(10_000)}...`,
				stack: `${'s'.repeat(10_000)}...`,
			});
		});

		it('should send a numeric HTTP code as a string', async () => {
			const error = new NodeApiError(
				mock<INode>(),
				{},
				{ message: 'Request failed', httpCode: 400 as unknown as string },
			);

			const { error: sent } = await processFailedRun(error);

			expect(sent).toMatchObject({ httpCode: '400' });
		});

		it('should finish the job when the HTTP code is an object', async () => {
			const thrown = {
				message: 'Request failed',
				httpCode: { toString: 'unknown' },
			} as unknown as ExecutionError;

			const { error: sent } = await processFailedRun(thrown);

			expect(sent).toEqual({ message: 'Request failed' });
		});

		it('should finish the job when a node threw a value without a message', async () => {
			const thrown = { statusCode: 500 } as unknown as ExecutionError;

			const { error: sent } = await processFailedRun(thrown);

			expect(sent).toEqual({ message: '' });
		});
	});

	// A plain run, since a deep mock answers every flag with a truthy function.
	test.each(['policy', 'startFailed', undefined] as const)(
		'should report failedBeforeStart=%s in job-finished',
		async (flag) => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);
			const run: IRun = {
				mode: 'trigger',
				status: 'error',
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({
					resultData: { error: mock<ExecutionError>(), failedBeforeStart: flag },
					executionData: null,
				}),
			};

			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(run),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();

			await jobProcessor.processJob(job);

			const finished = job.progress.mock.calls
				.map(([msg]) => msg as { kind: string; failedBeforeStart?: ExecutionBlockedReason })
				.find((msg) => msg.kind === 'job-finished');
			expect(finished?.failedBeforeStart).toBe(flag);
		},
	);

	it.each(['version-a', null])(
		'passes the stored version %s to worker hooks',
		async (workflowVersionId) => {
			const executionPersistence = mock<ExecutionPersistence>();
			const workflowData = { id: 'workflow-id', nodes: [], staticData: {}, versionId: undefined };
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData,
					workflowVersionId,
					data: mock<IRunExecutionData>(),
				}),
			);
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			const processor = new JobProcessor(
				logger,
				mock(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			await processor.processJob(
				mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } }),
			);

			expect(additionalData.hooks?.workflowData.versionId).toBe(workflowVersionId ?? undefined);
			expect(workflowData.versionId).toBeUndefined();
		},
	);

	it('should pass additional data for partial executions to run', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const pinData: IPinData = { pinned: [] };
		const execution = mock<IExecutionResponse>({
			mode: 'manual',
			storedAt: 's3',
			workflowData: { id: 'workflow-id', nodes: [], pinData, staticData: {} },
			data: mock<IRunExecutionData>({
				resultData: {
					runData: {
						trigger: [mock<ITaskData>({ executionIndex: 1 })],
						node: [mock<ITaskData>({ executionIndex: 3 }), mock<ITaskData>({ executionIndex: 4 })],
					},
					pinData,
				},
				executionData: undefined,
				resumeToken: 'stored-token',
			}),
		});
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(execution);

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const executionId = 'execution-id';
		await jobProcessor.processJob(mock<Job>({ data: { executionId, loadStaticData: false } }));

		expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({
			workflowId: execution.workflowData.id,
			executionTimeoutTimestamp: undefined,
			workflowSettings: execution.workflowData.settings,
		});

		expect(manualExecutionService.runManually).toHaveBeenCalledWith(
			expect.objectContaining({
				executionMode: 'manual',
			}),
			expect.any(Workflow),
			additionalData,
			executionId,
			pinData,
			's3',
			'stored-token',
		);
	});

	it('should restore persisted binary grants for a reconstructed manual execution', async () => {
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({
				mode: 'manual',
				workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
				data: createRunExecutionData({
					binaryDataAccess: ['binary-id'],
					executionData: null,
				}),
			}),
		);
		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			mock(),
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		await jobProcessor.processJob(
			mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } }),
		);

		expect([
			...(vi.mocked(manualExecutionService.runManually).mock.calls[0][0].binaryDataAccess ?? []),
		]).toEqual(['binary-id']);
	});

	it('should set restartExecutionId on additionalData when provided in job data', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const execution = mock<IExecutionResponse>({
			mode: 'manual',
			workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
			data: mock<IRunExecutionData>({
				resultData: { runData: {} },
				executionData: undefined,
			}),
		});
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(execution);

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const executionId = 'execution-id';
		const restartExecutionId = 'restart-execution-id';
		await jobProcessor.processJob(
			mock<Job>({ data: { executionId, loadStaticData: false, restartExecutionId } }),
		);

		expect(additionalData.restartExecutionId).toBe(restartExecutionId);
	});

	it('should restore the root execution mode on additionalData from the execution data', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const execution = mock<IExecutionResponse>({
			mode: 'manual',
			workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
			data: mock<IRunExecutionData>({
				resultData: { runData: {} },
				executionData: undefined,
				rootExecutionMode: 'manual',
			}),
		});
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(execution);

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		await jobProcessor.processJob(
			mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } }),
		);

		expect(additionalData.rootExecutionMode).toBe('manual');
	});

	it('should rehydrate the manual-execution identity onto additionalData from job data', async () => {
		const executionRepository = mock<ExecutionRepository>();
		const execution = mock<IExecutionResponse>({
			mode: 'manual',
			workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
			data: mock<IRunExecutionData>({
				resultData: { runData: {} },
				executionData: undefined,
			}),
		});
		const executionPersistence = mock<ExecutionPersistence>();
		executionPersistence.findSingleExecution.mockResolvedValue(execution);

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		const manualExecutionService = createManualExecutionServiceMock();
		const jobProcessor = new JobProcessor(
			logger,
			executionRepository,
			executionPersistence,
			mock(),
			mock(),
			mock(),
			manualExecutionService,
			executionsConfig,
			mock(),
			mock(),
			mock(),
		);

		const executionId = 'execution-id';
		const encryptedRunnerIdentity = 'encrypted-identity-blob';
		await jobProcessor.processJob(
			mock<Job>({ data: { executionId, loadStaticData: false, encryptedRunnerIdentity } }),
		);

		expect(additionalData.encryptedRunnerIdentity).toBe(encryptedRunnerIdentity);
	});

	it.each(['manual', 'evaluation', 'trigger'] satisfies WorkflowExecuteMode[])(
		'should use workflowExecute to process a job with mode %p with execution data',
		async (mode) => {
			const { WorkflowExecute } = await import('n8n-core');
			// Type it correctly so we can use mock methods later
			const MockedWorkflowExecute = WorkflowExecute as MockedClass<typeof ActualWorkflowExecute>;
			MockedWorkflowExecute.mockClear();

			const executionRepository = mock<ExecutionRepository>();
			const executionData = mock<IRunExecutionData>({
				startData: undefined,
				executionData: {
					nodeExecutionStack: [
						{
							node: { name: 'node-name' },
						},
					],
				},
			});
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode,
					storedAt: 's3',
					workflowData: { nodes: [], staticData: {} },
					data: executionData,
				}),
			);

			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const manualExecutionService = createManualExecutionServiceMock();
			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			await jobProcessor.processJob(mock<Job>());

			// Assert the constructor and method were called
			expect(MockedWorkflowExecute).toHaveBeenCalledWith(additionalData, mode, executionData, 's3');
			expect(processRunExecutionDataMock).toHaveBeenCalled();
		},
	);

	describe('MCP execution support', () => {
		it('should send mcp-response message for MCP executions after job completion', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			// Second call for checking errors
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(), // workflowRepository
				mock(), // nodeTypes
				mcpInstanceSettings, // instanceSettings
				manualExecutionService,
				executionsConfig,
				mock(), // eventService
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-123',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'service',
				mcpSessionId: 'session-456',
				mcpMessageId: 'msg-789',
			};

			await jobProcessor.processJob(job);

			// Should have called progress with mcp-response
			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'mcp-response',
					executionId: 'exec-mcp-123',
					mcpType: 'service',
					sessionId: 'session-456',
					messageId: 'msg-789',
					workerId: 'worker-host-123',
				}),
			);
		});

		it('should not send mcp-response for non-MCP executions', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-regular-123',
				loadStaticData: false,
				isMcpExecution: undefined,
				mcpSessionId: undefined,
			};

			await jobProcessor.processJob(job);

			const progressCalls = (job.progress as Mock).mock.calls;
			const mcpResponseCalls = progressCalls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			expect(mcpResponseCalls).toHaveLength(0);
		});

		it('should include success=false in mcp-response when execution has errors', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock(
				errorRun({ message: 'Test error' } as ExecutionError),
			);
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(), // workflowRepository
				mock(), // nodeTypes
				mcpInstanceSettings, // instanceSettings
				manualExecutionService,
				executionsConfig,
				mock(), // eventService
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-error',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'service',
				mcpSessionId: 'session-456',
				mcpMessageId: 'msg-789',
			};

			await jobProcessor.processJob(job);

			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'mcp-response',
					response: expect.objectContaining({
						success: false,
					}),
				}),
			);
		});

		it('should send mcp-response for MCP Trigger executions without tool call', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			// Second call for fetching result
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(), // workflowRepository
				mock(), // nodeTypes
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(), // eventService
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-trigger',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger', // MCP Trigger type without tool call
				mcpSessionId: 'session-789',
				mcpMessageId: 'msg-456',
				mcpToolCall: undefined, // No tool call
			};

			await jobProcessor.processJob(job);

			// Should send mcp-response even for trigger type without tool call
			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'mcp-response',
					executionId: 'exec-mcp-trigger',
					mcpType: 'trigger',
					sessionId: 'session-789',
					messageId: 'msg-456',
					workerId: 'worker-host-123',
				}),
			);
		});

		it('should execute tool node and send result for MCP Trigger with tool call', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = { name: 'tool-node', type: 'n8n-nodes-base.tool' };
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: {
						id: 'wf-1',
						nodes: [toolNode],
						staticData: {},
					},
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			// Second call for fetching result
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			// Mock the processRunExecutionData to return tool result
			processRunExecutionDataMock.mockResolvedValue({
				data: {
					resultData: {
						runData: {
							'tool-node': [
								{
									data: {
										main: [[{ json: { toolResult: 'success' } }]],
									},
								},
							],
						},
					},
				},
			});

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(), // workflowRepository
				mock(), // nodeTypes
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(), // eventService
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-tool',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-tool',
				mcpMessageId: 'msg-tool',
				mcpToolCall: {
					toolName: 'test-tool',
					arguments: { arg1: 'value1' },
					sourceNodeName: 'tool-node',
				},
			};

			await jobProcessor.processJob(job);

			// Should send mcp-response with tool result
			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			expect(mcpResponseCalls.length).toBeGreaterThan(0);
			expect(mcpResponseCalls[mcpResponseCalls.length - 1][0]).toMatchObject({
				kind: 'mcp-response',
				executionId: 'exec-mcp-tool',
				mcpType: 'trigger',
				sessionId: 'session-tool',
				messageId: 'msg-tool',
				toolName: 'test-tool',
				workerId: 'worker-host-123',
			});
		});

		it('should handle tool execution errors gracefully', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: {
						id: 'wf-1',
						nodes: [], // Missing tool node will cause error
						staticData: {},
					},
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-error',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-error',
				mcpMessageId: 'msg-error',
				mcpToolCall: {
					toolName: 'missing-tool',
					arguments: {},
					sourceNodeName: 'nonexistent-node',
				},
			};

			await jobProcessor.processJob(job);

			// Should send mcp-response with error (error object without stack trace)
			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'mcp-response',
					response: expect.objectContaining({
						error: expect.objectContaining({
							message: expect.any(String),
						}),
					}),
				}),
			);

			// Verify no stack trace is exposed
			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			const lastResponse = mcpResponseCalls[mcpResponseCalls.length - 1][0] as {
				response: { error?: { stack?: string } };
			};
			expect(lastResponse.response.error?.stack).toBeUndefined();
		});

		it('should invoke tool via execute for tool wrapper nodes without supplyData', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequestTool',
				typeVersion: 4.4,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: {
						id: 'wf-1',
						nodes: [toolNode],
						staticData: {},
					},
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			// Mock nodeTypes to return a node without supplyData but with AiTool output
			const mockExecuteFn = vi
				.fn()
				.mockResolvedValue([[{ json: { result: 'tool response data' } }]]);
			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'httpRequestTool',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: mockExecuteFn,
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-tool-wrapper',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-tool',
				mcpMessageId: 'msg-tool',
				mcpToolCall: {
					toolName: 'HTTP Request',
					arguments: { url: 'https://example.com' },
					sourceNodeName: 'HTTP Request',
				},
			};

			await jobProcessor.processJob(job);

			// execute should have been called (not supplyData)
			expect(mockExecuteFn).toHaveBeenCalled();

			// Should send mcp-response with tool result
			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			expect(mcpResponseCalls.length).toBeGreaterThan(0);
			const lastResponse = mcpResponseCalls[mcpResponseCalls.length - 1][0] as {
				kind: string;
				mcpType: string;
				response: unknown;
			};
			expect(lastResponse).toMatchObject({
				kind: 'mcp-response',
				mcpType: 'trigger',
			});
			// Response should contain the tool's output data
			expect(lastResponse.response).toEqual([{ result: 'tool response data' }]);
		});

		it('should relay a tool result too large for the queue as an error', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequestTool',
				typeVersion: 4.4,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'httpRequestTool',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockResolvedValue([[{ json: { blob: 'x'.repeat(64) } }]]),
			} as never);

			const relay = mock<WebhookResponseRelay>();
			relay.assertFitsInline.mockImplementation(() => {
				throw new WebhookResponseTooLargeError(
					'The response is too large to be sent back from the worker (limit is 1 MiB)',
					{ description: 'Raise N8N_WEBHOOK_RESPONSE_RELAY_SIZE_MAX.' },
				);
			});

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				{ hostId: 'worker-host-123' } as unknown as InstanceSettings,
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				relay,
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-tool-oversized',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-tool',
				mcpMessageId: 'msg-tool',
				mcpToolCall: {
					toolName: 'HTTP Request',
					arguments: { url: 'https://example.com' },
					sourceNodeName: 'HTTP Request',
				},
			};

			await jobProcessor.processJob(job);

			expect(relay.assertFitsInline).toHaveBeenCalledWith([{ blob: 'x'.repeat(64) }]);

			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			const lastResponse = mcpResponseCalls[mcpResponseCalls.length - 1][0] as {
				response: { error?: { message?: string } };
			};
			expect(lastResponse.response.error?.message).toContain('too large');
		});

		describe('expression isolate for tool calls', () => {
			const toolNode = {
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequestTool',
				typeVersion: 4.4,
				parameters: {},
				position: [0, 0] as [number, number],
			};

			const setupToolJob = (executeFn: Mock) => {
				const executionPersistence = mock<ExecutionPersistence>();
				executionPersistence.findSingleExecution.mockResolvedValueOnce(
					mock<IExecutionResponse>({
						mode: 'trigger',
						workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
						data: mock<IRunExecutionData>({ executionData: undefined }),
					}),
				);
				executionPersistence.findSingleExecution.mockResolvedValueOnce(
					mock<IExecutionResponse>({
						status: 'success',
						workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
						data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
					}),
				);

				const nodeTypes = mock<NodeTypes>();
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						name: 'httpRequestTool',
						outputs: [NodeConnectionTypes.AiTool],
						properties: [],
					},
					execute: executeFn,
				} as never);

				const jobProcessor = new JobProcessor(
					logger,
					mock(), // executionRepository
					executionPersistence,
					mock(), // workflowRepository
					nodeTypes,
					{ hostId: 'worker-host-123' } as unknown as InstanceSettings,
					createManualExecutionServiceMock(),
					executionsConfig,
					mock(), // eventService
					mock(),
					mock(),
				);

				const job = mock<Job>();
				job.data = {
					workflowId: 'wf-1',
					executionId: 'exec-mcp-isolate',
					loadStaticData: false,
					isMcpExecution: true,
					mcpType: 'trigger',
					mcpSessionId: 'session-isolate',
					mcpMessageId: 'msg-isolate',
					mcpToolCall: {
						toolName: 'HTTP Request',
						arguments: { url: 'https://example.com' },
						sourceNodeName: 'HTTP Request',
					},
				};

				return { jobProcessor, job };
			};

			let acquireSpy: MockInstance;
			let releaseSpy: MockInstance;

			beforeEach(() => {
				acquireSpy = vi
					.spyOn(WorkflowExpression.prototype, 'acquireIsolate')
					.mockResolvedValue(true);
				releaseSpy = vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockResolvedValue();
			});

			afterEach(() => {
				acquireSpy.mockRestore();
				releaseSpy.mockRestore();
			});

			it('should acquire an isolate around the tool invocation and release it after', async () => {
				const executeFn = vi.fn().mockResolvedValue([[{ json: { ok: true } }]]);
				const { jobProcessor, job } = setupToolJob(executeFn);

				await jobProcessor.processJob(job);

				expect(acquireSpy).toHaveBeenCalledTimes(1);
				expect(releaseSpy).toHaveBeenCalledTimes(1);
				// The tool must run inside the acquire/release window
				expect(acquireSpy.mock.invocationCallOrder[0]).toBeLessThan(
					executeFn.mock.invocationCallOrder[0],
				);
				expect(releaseSpy.mock.invocationCallOrder[0]).toBeGreaterThan(
					executeFn.mock.invocationCallOrder[0],
				);
			});

			it('should release the isolate when the tool invocation throws', async () => {
				const executeFn = vi.fn().mockRejectedValue(new Error('tool failed'));
				const { jobProcessor, job } = setupToolJob(executeFn);

				await jobProcessor.processJob(job);

				expect(acquireSpy).toHaveBeenCalledTimes(1);
				expect(releaseSpy).toHaveBeenCalledTimes(1);
			});

			it('should not release an isolate it did not newly acquire', async () => {
				acquireSpy.mockResolvedValue(false);
				const executeFn = vi.fn().mockResolvedValue([[{ json: { ok: true } }]]);
				const { jobProcessor, job } = setupToolJob(executeFn);

				await jobProcessor.processJob(job);

				expect(acquireSpy).toHaveBeenCalledTimes(1);
				expect(releaseSpy).not.toHaveBeenCalled();
			});
		});

		it('should invoke tool via supplyData for nodes with supplyData method', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Tool HTTP Request',
				type: 'n8n-nodes-base.httpRequestTool',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: {
						id: 'wf-1',
						nodes: [toolNode],
						staticData: {},
					},
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = {
				hostId: 'worker-host-123',
			} as unknown as InstanceSettings;

			// Mock a tool that supplyData returns
			const mockTool = { invoke: vi.fn().mockResolvedValue('supply data tool result') };
			const mockSupplyData = vi.fn().mockResolvedValue({ response: mockTool });

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'httpRequestTool',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				supplyData: mockSupplyData,
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-supply-data',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-supply',
				mcpMessageId: 'msg-supply',
				mcpToolCall: {
					toolName: 'Tool HTTP Request',
					arguments: { query: 'test' },
					sourceNodeName: 'Tool HTTP Request',
				},
			};

			await jobProcessor.processJob(job);

			// supplyData path should have been used
			expect(mockSupplyData).toHaveBeenCalled();
			expect(mockTool.invoke).toHaveBeenCalledWith({ query: 'test' });

			// Should send mcp-response with tool result
			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			expect(mcpResponseCalls.length).toBeGreaterThan(0);
			const lastResponse = mcpResponseCalls[mcpResponseCalls.length - 1][0] as {
				response: unknown;
			};
			expect(lastResponse.response).toBe('supply data tool result');
		});

		describe('MCP toolkit execution on the worker', () => {
			const toolNode = {
				name: 'Remote Tools',
				type: '@n8n/n8n-nodes-langchain.mcpClientTool',
				typeVersion: 1.4,
				parameters: {},
				position: [0, 0] as [number, number],
			};

			const setupToolkitJob = (toolName: string) => {
				const firstCall = vi.fn().mockResolvedValue('first result');
				const secondCall = vi.fn().mockResolvedValue('second result');
				const closeFunction = vi.fn().mockResolvedValue(undefined);
				const toolkit = new StructuredToolkit(
					[firstCall, secondCall].map(
						(func, index) =>
							new DynamicStructuredTool({
								name: `Remote_Tools_${index === 0 ? 'first' : 'second'}`,
								description: 'Search remote data',
								schema: z.object({ query: z.string() }),
								func,
							}),
					),
				);

				const executionPersistence = mock<ExecutionPersistence>();
				executionPersistence.findSingleExecution.mockResolvedValue(
					mock<IExecutionResponse>({
						mode: 'trigger',
						status: 'success',
						workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
						data: mock<IRunExecutionData>({ executionData: undefined }),
					}),
				);

				const nodeTypes = mock<NodeTypes>();
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						name: 'mcpClientTool',
						outputs: [NodeConnectionTypes.AiTool],
						properties: [],
					},
					supplyData: vi.fn().mockResolvedValue({ response: toolkit, closeFunction }),
				} as never);

				const jobProcessor = new JobProcessor(
					logger,
					mock(),
					executionPersistence,
					mock(),
					nodeTypes,
					mock<InstanceSettings>({ hostId: 'worker-host-123' }),
					createManualExecutionServiceMock(),
					executionsConfig,
					mock(),
					mock(),
					mock(),
				);

				const job = mock<Job>();
				job.data = {
					workflowId: 'wf-1',
					executionId: 'exec-mcp-toolkit',
					loadStaticData: false,
					isMcpExecution: true,
					mcpType: 'trigger',
					mcpSessionId: 'session-toolkit',
					mcpMessageId: 'msg-toolkit',
					mcpToolCall: {
						toolName,
						arguments: { query: 'test' },
						sourceNodeName: toolNode.name,
					},
				};

				return { jobProcessor, job, firstCall, secondCall, closeFunction };
			};

			it('should invoke only the requested toolkit member and close the connection', async () => {
				const { jobProcessor, job, firstCall, secondCall, closeFunction } =
					setupToolkitJob('Remote_Tools_second');

				await jobProcessor.processJob(job);

				expect(firstCall).not.toHaveBeenCalled();
				expect(secondCall).toHaveBeenCalledTimes(1);
				expect(secondCall.mock.calls[0][0]).toEqual({ query: 'test' });
				expect(job.progress).toHaveBeenCalledWith(
					expect.objectContaining({ kind: 'mcp-response', response: 'second result' }),
				);
				expect(closeFunction).toHaveBeenCalledTimes(1);
			});

			it('should report an unknown member and close the connection without invoking a tool', async () => {
				const { jobProcessor, job, firstCall, secondCall, closeFunction } =
					setupToolkitJob('Remote_Tools_missing');

				await jobProcessor.processJob(job);

				expect(firstCall).not.toHaveBeenCalled();
				expect(secondCall).not.toHaveBeenCalled();
				expect(job.progress).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: 'mcp-response',
						response: {
							error: expect.objectContaining({
								message:
									'Tool "Remote_Tools_missing" not found in toolkit from node "Remote Tools"',
							}),
						},
					}),
				);
				expect(closeFunction).toHaveBeenCalledTimes(1);
			});

			it('should return the tool error and close the connection when invocation fails', async () => {
				const { jobProcessor, job, firstCall, secondCall, closeFunction } =
					setupToolkitJob('Remote_Tools_second');
				secondCall.mockRejectedValue(new Error('Remote tool failed'));

				await jobProcessor.processJob(job);

				expect(firstCall).not.toHaveBeenCalled();
				expect(secondCall).toHaveBeenCalledTimes(1);
				expect(job.progress).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: 'mcp-response',
						response: { error: { message: 'Remote tool failed', name: 'Error' } },
					}),
				);
				expect(closeFunction).toHaveBeenCalledTimes(1);
			});
		});

		describe('MCP request context on the worker', () => {
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};

			const mcpToolInput = { method: 'tools/call', headers: { 'x-user-id': 'user-1' } };

			/** `triggerNames` is in connection order; only `triggerThatRan` gets run data. */
			const runToolCall = async ({
				triggerNames,
				triggerThatRan,
				toolInput,
			}: {
				triggerNames: string[];
				triggerThatRan: string;
				toolInput?: IDataObject;
			}) => {
				const workflowData = {
					id: 'wf-1',
					nodes: [
						...triggerNames.map((name) => ({
							name,
							type: '@n8n/n8n-nodes-langchain.mcpTrigger',
							typeVersion: 2,
							parameters: {},
							position: [0, 0] as [number, number],
						})),
						toolNode,
					],
					connections: {
						[toolNode.name]: {
							[NodeConnectionTypes.AiTool]: [
								triggerNames.map((node) => ({ node, type: NodeConnectionTypes.AiTool, index: 0 })),
							],
						},
					},
					staticData: {},
				};

				const executionPersistence = mock<ExecutionPersistence>();
				executionPersistence.findSingleExecution.mockResolvedValueOnce(
					mock<IExecutionResponse>({
						mode: 'trigger',
						workflowData,
						data: mock<IRunExecutionData>({ executionData: undefined }),
					}),
				);
				executionPersistence.findSingleExecution.mockResolvedValueOnce(
					mock<IExecutionResponse>({ status: 'success', workflowData }),
				);

				// Real (mutable) run-execution-data, not a mock, so the tool node's own run
				// lands in `resultData.runData` next to the trigger's.
				const run: IRun = {
					mode: 'trigger',
					status: 'success',
					finished: true,
					startedAt: new Date(),
					stoppedAt: new Date(),
					storedAt: 'db',
					data: createRunExecutionData({
						resultData: { runData: { [triggerThatRan]: [mock<ITaskData>()] } },
					}),
				};

				let toolNodeInput: INodeExecutionData[] | undefined;
				const nodeTypes = mock<NodeTypes>();
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						name: 'toolCalculator',
						outputs: [NodeConnectionTypes.AiTool],
						properties: [],
					},
					execute: vi.fn().mockImplementation(function (this: ISupplyDataFunctions) {
						toolNodeInput = this.getInputData(0, NodeConnectionTypes.Main);
						return [[{ json: { response: 42 } }]];
					}),
				} as never);

				const jobProcessor = new JobProcessor(
					logger,
					mock(), // executionRepository
					executionPersistence,
					mock(), // workflowRepository
					nodeTypes,
					{ hostId: 'worker-host-123' } as unknown as InstanceSettings,
					createManualExecutionServiceMock(run),
					executionsConfig,
					mock(), // eventService
					mock(), // webhookResponseRelay
					mock(), // subExecutionTracker
				);

				const job = mock<Job>();
				job.data = {
					workflowId: 'wf-1',
					executionId: 'exec-mcp-input',
					loadStaticData: false,
					isMcpExecution: true,
					mcpType: 'trigger',
					mcpSessionId: 'session-input',
					mcpMessageId: 'msg-1',
					mcpToolCall: {
						toolName: toolNode.name,
						arguments: { input: '2 + 2' },
						sourceNodeName: toolNode.name,
					},
					mcpToolInput: toolInput,
				};

				await jobProcessor.processJob(job);

				return { toolNodeInput, toolRun: run.data.resultData.runData[toolNode.name]?.[0], job };
			};

			it.each(['input', 'output'] as const)(
				'should return the tool result when %s logging fails',
				async (failedType) => {
					const original = SupplyDataContext.prototype.addExecutionDataFunctions;
					const record = vi
						.spyOn(SupplyDataContext.prototype, 'addExecutionDataFunctions')
						.mockImplementation(async function (
							this: SupplyDataContext,
							...args: Parameters<SupplyDataContext['addExecutionDataFunctions']>
						) {
							if (args[0] === failedType) throw new Error('hook failed');
							return await original.apply(this, args);
						});
					try {
						const { toolNodeInput, job } = await runToolCall({
							triggerNames: ['MCP Server Trigger'],
							triggerThatRan: 'MCP Server Trigger',
						});

						expect(toolNodeInput).toEqual([{ json: {} }]);
						expect(job.progress).toHaveBeenCalledWith(
							expect.objectContaining({ kind: 'mcp-response', response: [{ response: 42 }] }),
						);
						expect(logger.warn).toHaveBeenCalledWith(
							`There was a problem logging ${failedType} data of node "Calculator": hook failed`,
						);
					} finally {
						record.mockRestore();
					}
				},
			);

			it.each([
				{ toolInput: mcpToolInput, expected: mcpToolInput },
				{ toolInput: undefined, expected: {} },
			])('should give the tool node $toolInput as input data', async ({ toolInput, expected }) => {
				const { toolNodeInput } = await runToolCall({
					triggerNames: ['MCP Server Trigger'],
					triggerThatRan: 'MCP Server Trigger',
					toolInput,
				});

				expect(toolNodeInput).toEqual([{ json: expected }]);
			});

			it.each(['MCP Trigger A', 'MCP Trigger B'])(
				'should record the tool run against the trigger that ran (%s)',
				async (triggerThatRan) => {
					const { toolRun } = await runToolCall({
						triggerNames: ['MCP Trigger A', 'MCP Trigger B'],
						triggerThatRan,
						toolInput: mcpToolInput,
					});

					expect(toolRun?.source?.[0]?.previousNode).toBe(triggerThatRan);
				},
			);
		});

		it('should expose the established execution context to the tool node', async () => {
			// Regression: in queue mode the tool runs on the worker, where dynamic
			// (private) credentials resolve from the node's execution context. The
			// context established on the main travels with the loaded execution and
			// must be threaded into the tool node, or resolution fails with
			// MissingExecutionContextError.
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Tool HTTP Request',
				type: 'n8n-nodes-base.httpRequestTool',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};

			const runtimeContext = {
				version: 1,
				establishedAt: 0,
				source: 'webhook',
				credentials: 'encrypted-identity-blob',
			};

			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: { runtimeData: runtimeContext } as never,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			let capturedContext: unknown;
			const mockTool = { invoke: vi.fn().mockResolvedValue('ok') };
			const mockSupplyData = vi.fn().mockImplementation(function (this: {
				getExecutionContext: () => unknown;
			}) {
				capturedContext = this.getExecutionContext();
				return { response: mockTool };
			});

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'httpRequestTool',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				supplyData: mockSupplyData,
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-ctx',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-ctx',
				mcpMessageId: 'msg-ctx',
				mcpToolCall: {
					toolName: 'Tool HTTP Request',
					arguments: { query: 'x' },
					sourceNodeName: 'Tool HTTP Request',
				},
			};

			await jobProcessor.processJob(job);

			expect(mockSupplyData).toHaveBeenCalled();
			expect(capturedContext).toEqual(runtimeContext);
		});

		it('persists the tool node run data into the execution after a tool call', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			const triggerNode = {
				name: 'MCP Server Trigger',
				type: '@n8n/n8n-nodes-langchain.mcpTrigger',
				typeVersion: 1,
				parameters: {},
				position: [200, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: {
						id: 'wf-1',
						nodes: [toolNode, triggerNode],
						connections: {
							Calculator: {
								[NodeConnectionTypes.AiTool]: [
									[{ node: 'MCP Server Trigger', type: NodeConnectionTypes.AiTool, index: 0 }],
								],
							},
						},
						staticData: {},
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			// The completed workflow run must carry a real (mutable) run-execution-data
			// object, so the tool node's input/output actually land in resultData.runData.
			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({}),
			};
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockResolvedValue([[{ json: { response: 42 } }]]),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-record',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-record',
				mcpMessageId: 'msg-record',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: '2 + 2' },
					sourceNodeName: 'Calculator',
				},
			};

			await jobProcessor.processJob(job);

			expect(run.data.resultData.runData.Calculator?.[0]?.executionStatus).toBe('success');
			expect(run.data.resultData.runData.Calculator?.[0]?.source?.[0]?.previousNode).toBe(
				'MCP Server Trigger',
			);
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
				'exec-mcp-record',
				expect.objectContaining({
					data: expect.objectContaining({
						resultData: expect.objectContaining({
							runData: expect.objectContaining({ Calculator: expect.any(Array) }),
						}),
					}),
					usedPrivateCredentials: false,
				}),
				// A cancel racing the tool call must keep its status.
				{ requireNotCanceled: true },
			);
		});

		it('records the tool node as errored when the tool call fails', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({}),
			};
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockRejectedValue(new Error('boom')),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-error',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-error',
				mcpMessageId: 'msg-error',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: 'bad' },
					sourceNodeName: 'Calculator',
				},
			};

			await jobProcessor.processJob(job);

			expect(run.data.resultData.runData.Calculator?.[0]?.executionStatus).toBe('error');
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
				'exec-mcp-error',
				expect.objectContaining({
					data: expect.objectContaining({
						resultData: expect.objectContaining({
							runData: expect.objectContaining({ Calculator: expect.any(Array) }),
						}),
					}),
				}),
				{ requireNotCanceled: true },
			);
		});

		it('persists run data for a supplyData tool that records via its context', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({}),
			};
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			// Native langchain tools return a `logWrapper`-wrapped tool from supplyData that
			// records into the bound context on invoke. Simulate that here to prove the
			// supplyData branch's recording lands in the threaded run data (not a throwaway).
			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				supplyData: vi.fn(async function (this: ISupplyDataFunctions) {
					return {
						response: {
							invoke: async (args: IDataObject) => {
								const { index } = this.addInputData(NodeConnectionTypes.AiTool, [[{ json: args }]]);
								this.addOutputData(NodeConnectionTypes.AiTool, index, [
									[{ json: { response: 4 } }],
								]);
								return '4';
							},
						},
					};
				}),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-supply',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-supply',
				mcpMessageId: 'msg-supply',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: '2 + 2' },
					sourceNodeName: 'Calculator',
				},
			};

			await jobProcessor.processJob(job);

			expect(run.data.resultData.runData.Calculator?.[0]?.executionStatus).toBe('success');
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
				'exec-mcp-supply',
				expect.objectContaining({
					data: expect.objectContaining({
						resultData: expect.objectContaining({
							runData: expect.objectContaining({ Calculator: expect.any(Array) }),
						}),
					}),
				}),
				{ requireNotCanceled: true },
			);
		});

		it('still returns the tool result to the client when persisting the run data fails', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);
			executionPersistence.updateExistingExecution.mockRejectedValueOnce(new Error('db down'));

			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({}),
			};
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockResolvedValue([[{ json: { response: 42 } }]]),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-persist-fail',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-persist-fail',
				mcpMessageId: 'msg-persist-fail',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: '2 + 2' },
					sourceNodeName: 'Calculator',
				},
			};

			await expect(jobProcessor.processJob(job)).resolves.toEqual({ success: true });

			expect(logger.error).toHaveBeenCalledWith(
				'Failed to persist tool call run data for MCP Trigger',
				expect.objectContaining({
					executionId: 'exec-mcp-persist-fail',
					sourceNodeName: 'Calculator',
				}),
			);

			// The mcp-response with the tool result must still reach the client.
			const mcpResponseCalls = (job.progress as Mock).mock.calls.filter(
				(call: unknown[]) => (call[0] as { kind: string }).kind === 'mcp-response',
			);
			expect(mcpResponseCalls[mcpResponseCalls.length - 1][0]).toMatchObject({
				kind: 'mcp-response',
				executionId: 'exec-mcp-persist-fail',
			});
		});

		it('initializes execution data when the completed run lacks it', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			// `executionData: null` leaves the run without an executionData object, forcing
			// invokeTool to initialize it before recording the tool call.
			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({ executionData: null }),
			};
			expect(run.data.executionData).toBeUndefined();
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockResolvedValue([[{ json: { response: 42 } }]]),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-init-data',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-init-data',
				mcpMessageId: 'msg-init-data',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: '2 + 2' },
					sourceNodeName: 'Calculator',
				},
			};

			await jobProcessor.processJob(job);

			expect(run.data.executionData).toBeDefined();
			expect(run.data.resultData.runData.Calculator?.[0]?.executionStatus).toBe('success');
		});

		it('records a NodeOperationError from the tool without re-wrapping it', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			const toolNode = {
				id: 'calc-node',
				name: 'Calculator',
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
				parameters: {},
				position: [0, 0] as [number, number],
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'trigger',
					workflowData: { id: 'wf-1', nodes: [toolNode], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const run: IRun = {
				mode: 'trigger',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				stoppedAt: new Date(),
				storedAt: 'db',
				data: createRunExecutionData({}),
			};
			const manualExecutionService = createManualExecutionServiceMock(run);
			const mcpInstanceSettings = { hostId: 'worker-host-123' } as unknown as InstanceSettings;

			const toolError = new NodeOperationError(toolNode, 'boom');
			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					name: 'toolCalculator',
					outputs: [NodeConnectionTypes.AiTool],
					properties: [],
				},
				execute: vi.fn().mockRejectedValue(toolError),
			} as never);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				nodeTypes,
				mcpInstanceSettings,
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-mcp-node-error',
				loadStaticData: false,
				isMcpExecution: true,
				mcpType: 'trigger',
				mcpSessionId: 'session-node-error',
				mcpMessageId: 'msg-node-error',
				mcpToolCall: {
					toolName: 'Calculator',
					arguments: { input: 'bad' },
					sourceNodeName: 'Calculator',
				},
			};

			await jobProcessor.processJob(job);

			expect(run.data.resultData.runData.Calculator?.[0]?.executionStatus).toBe('error');
			expect(run.data.resultData.runData.Calculator?.[0]?.error).toBe(toolError);
		});
	});

	describe('waitTill propagation', () => {
		it('carries the recorded trigger and waitTill in the worker summary', () => {
			const waitTill = new Date(Date.now() + 60_000);
			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);
			const run = mock<IRun>({
				status: 'waiting',
				stoppedAt: new Date(),
				data: mock<IRunExecutionData>({
					startData: { triggerNodeType: 'n8n-nodes-base.webhook' },
					resultData: { runData: {}, error: undefined },
					executionData: undefined,
				}),
			});
			// set Date field after construction, else vitest-mock-extended serializes them otherwise.
			run.waitTill = waitTill;

			const props = jobProcessor['deriveJobFinishedProps'](run, new Date());

			expect(props.waitTill).toBe(waitTill);
			expect(props.status).toBe('waiting');
			expect(props.triggerNodeType).toBe('n8n-nodes-base.webhook');
		});

		it('defaults waitTill to null on JobFinishedProps when the run is not waiting', () => {
			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);
			const run = mock<IRun>({
				status: 'success',
				stoppedAt: new Date(),
				data: mock<IRunExecutionData>({
					resultData: { runData: {}, error: undefined },
					executionData: undefined,
				}),
			});
			run.waitTill = undefined;
			expect(jobProcessor['deriveJobFinishedProps'](run, new Date()).waitTill).toBeNull();
		});
	});

	describe('stopJobByExecutionId', () => {
		const createRunningJob = () => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			cancel.mockImplementation(() => resolveRun(mock<IRun>({ status: 'canceled' })));
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();
			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({
				id: 'job-1',
				data: { executionId: 'exec-1', loadStaticData: false },
			});

			return { jobProcessor, job, cancel, eventService, resolveRun };
		};

		it('cancels the running job that belongs to the execution', async () => {
			const { jobProcessor, job, cancel, eventService } = createRunningJob();

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(ManualExecutionCancelledError);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).toHaveLength(1));

			expect(jobProcessor.stopJobByExecutionId('exec-1')).toBe(true);

			// The stop itself frees the job, before the cleanup in processJob runs.
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(jobProcessor.getRunningJobsSummary()).toEqual([]);
			expect(jobProcessor.getTrackedJobIds()).toEqual([]);

			await assertion;
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-cancelled',
				expect.objectContaining({ executionId: 'exec-1', reason: 'manual' }),
			);
		});

		it('returns false and cancels nothing when no running job belongs to the execution', async () => {
			const { jobProcessor, job, cancel, resolveRun } = createRunningJob();

			const processing = jobProcessor.processJob(job);
			await vi.waitFor(() => expect(jobProcessor.getRunningJobsSummary()).toHaveLength(1));

			expect(jobProcessor.stopJobByExecutionId('other-exec')).toBe(false);
			expect(cancel).not.toHaveBeenCalled();
			expect(jobProcessor.getRunningJobsSummary()).toHaveLength(1);

			resolveRun(successRun());
			await processing;
		});
	});

	describe('node time saved propagation', () => {
		it('sums time saved minutes of all node runs on JobFinishedProps', () => {
			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);
			const runData = {
				'Track Time Saved': [{ metadata: { timeSaved: { minutes: 20 } } }],
				'Track Time Saved 2': [{ metadata: { timeSaved: { minutes: 40 } } }],
			} as unknown as IRunData;
			const run = mock<IRun>({
				status: 'success',
				stoppedAt: new Date(),
				data: mock<IRunExecutionData>({
					resultData: { runData, error: undefined },
					executionData: undefined,
				}),
			});

			const props = jobProcessor['deriveJobFinishedProps'](run, new Date());

			expect(props.nodeTimeSavedMinutes).toBe(60);
		});
	});

	describe('execution timeout watchdog', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it('cancels the job once the workflow timeout elapses, independent of node boundaries', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			// Simulate a job stuck mid-node-execution: the engine's own cooperative
			// timeout check never runs, so only the watchdog can cancel it.
			const cancel = vi.fn();
			let resolveRun: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			cancel.mockImplementation(() => {
				resolveRun(mock<IRun>({ status: 'canceled' }));
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(TimeoutExecutionCancelledError);

			await vi.advanceTimersByTimeAsync(5_000);
			await assertion;

			expect(cancel).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-cancelled',
				expect.objectContaining({ reason: 'timeout' }),
			);
		});

		it("reschedules in bounded chunks for timeouts beyond setTimeout's max delay", async () => {
			vi.useFakeTimers();

			// `setTimeout`'s delay is a 32-bit signed int; beyond ~24.8 days (2^31 - 1 ms) it
			// truncates and fires almost immediately instead of waiting the full duration.
			const thirtyDaysInSeconds = 30 * 24 * 60 * 60;
			const longExecutionsConfig = mock<ExecutionsConfig>({
				timeout: -1,
				maxTimeout: thirtyDaysInSeconds,
			});

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: thirtyDaysInSeconds },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let resolveRun: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			cancel.mockImplementation(() => {
				resolveRun(mock<IRun>({ status: 'canceled' }));
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				longExecutionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(TimeoutExecutionCancelledError);

			// A naive `setTimeout(ms)` with `ms` beyond the 32-bit limit would fire here already.
			await vi.advanceTimersByTimeAsync(2 ** 31);
			expect(cancel).not.toHaveBeenCalled();

			// Advancing past the full 30-day timeout must still cancel the job.
			await vi.advanceTimersByTimeAsync(thirtyDaysInSeconds * 1000);
			await assertion;

			expect(cancel).toHaveBeenCalledTimes(1);
		});

		it('does not cancel the job before the workflow timeout elapses', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const runPromise = new Promise<IRun>(() => {
				// never resolves within this test
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			void jobProcessor.processJob(job);

			await vi.advanceTimersByTimeAsync(4_000);

			expect(cancel).not.toHaveBeenCalled();
		});

		it('clears the watchdog and running-job entry even when the run rejects', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let rejectRun!: (error: Error) => void;
			const runPromise = new Promise<IRun>((_resolve, reject) => {
				rejectRun = reject;
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow('worker crashed');

			// Flush the microtasks processJob runs before it starts tracking the job.
			await vi.advanceTimersByTimeAsync(0);
			expect(jobProcessor.getTrackedJobIds()).toContain(String(job.id));

			rejectRun(new Error('worker crashed'));
			await assertion;

			// The running-job entry must be gone, not left dangling as still "running".
			expect(jobProcessor.getTrackedJobIds()).not.toContain(String(job.id));

			// The watchdog must be cleared too: advancing past the workflow timeout must not
			// trigger a delayed, spurious cancellation of an already-failed execution.
			await vi.advanceTimersByTimeAsync(5_000);
			expect(cancel).not.toHaveBeenCalled();
		});

		it('reports a stop as a manual cancellation while a timeout is pending', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			cancel.mockImplementation(() => {
				resolveRun(mock<IRun>({ status: 'canceled' }));
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(ManualExecutionCancelledError);

			// Flush the microtasks processJob runs before it starts tracking the job.
			await vi.advanceTimersByTimeAsync(0);
			jobProcessor.stopJob(job.id);

			await assertion;

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-cancelled',
				expect.objectContaining({ reason: 'manual' }),
			);
		});

		it('should stop counting a job as running once it is cancelled, before its run settles', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const runPromise = new Promise<IRun>(() => {});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			void jobProcessor.processJob(job);

			await vi.advanceTimersByTimeAsync(0);
			expect(jobProcessor.getTrackedJobIds()).toContain(String(job.id));

			jobProcessor.stopJob(job.id);

			expect(jobProcessor.getTrackedJobIds()).not.toContain(String(job.id));
		});

		it('keeps a stop reported as manual when the timeout elapses before the run settles', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			// `run.cancel()` is cooperative, so the run can stay pending past the deadline. The
			// watchdog then fires inside that window with the stop already recorded.
			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(ManualExecutionCancelledError);

			// Flush the microtasks processJob runs before it starts tracking the job.
			await vi.advanceTimersByTimeAsync(0);
			jobProcessor.stopJob(job.id);

			// Take the run past its deadline while it is still unwinding.
			await vi.advanceTimersByTimeAsync(5_000);
			resolveRun(mock<IRun>({ status: 'canceled' }));

			await assertion;

			const cancellations = eventService.emit.mock.calls.filter(
				([eventName]) => eventName === 'execution-cancelled',
			);
			expect(cancellations).toHaveLength(1);
			expect(cancellations[0][1]).toEqual(expect.objectContaining({ reason: 'manual' }));
		});
		it('clears the watchdog once a run finishes before its timeout', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const workflowRun = Object.assign(Promise.resolve(successRun()), {
				cancel,
			}) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			await jobProcessor.processJob(job);

			// Past the deadline the run never reached: no belated cancellation of a finished job.
			await vi.advanceTimersByTimeAsync(10_000);

			expect(cancel).not.toHaveBeenCalled();
			expect(jobProcessor.getTrackedJobIds()).not.toContain(String(job.id));
			expect(eventService.emit).not.toHaveBeenCalledWith('execution-cancelled', expect.anything());
		});

		it('schedules no watchdog when neither workflow nor instance sets a timeout', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: -1 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const runPromise = new Promise<IRun>(() => {
				// never resolves within this test
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			void jobProcessor.processJob(job);

			await vi.advanceTimersByTimeAsync(0);
			expect(vi.getTimerCount()).toBe(0);

			await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
			expect(cancel).not.toHaveBeenCalled();
		});
		it('reports a timeout when the engine cancels the run itself past the deadline', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(TimeoutExecutionCancelledError);

			await vi.advanceTimersByTimeAsync(0);

			// The engine's own between-node check cancels first: move the clock past the deadline
			// without letting the watchdog's timer run.
			vi.setSystemTime(Date.now() + 6_000);
			resolveRun(mock<IRun>({ status: 'canceled' }));

			await assertion;

			expect(cancel).not.toHaveBeenCalled();
		});

		it('reports a timeout when a run ignores the watchdog and reaches completion', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			// A node that never observes its cancel signal keeps running to completion.
			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(TimeoutExecutionCancelledError);

			await vi.advanceTimersByTimeAsync(5_000);
			expect(cancel).toHaveBeenCalled();

			resolveRun(mock<IRun>({ status: 'success' }));

			await assertion;
		});

		it('reports a manual cancellation when a stopped run reaches completion', async () => {
			vi.useFakeTimers();

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			let resolveRun!: (run: IRun) => void;
			const runPromise = new Promise<IRun>((resolve) => {
				resolveRun = resolve;
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const eventService = mock<EventService>();

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				eventService,
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			const processing = jobProcessor.processJob(job);
			const assertion = expect(processing).rejects.toThrow(ManualExecutionCancelledError);

			await vi.advanceTimersByTimeAsync(0);
			jobProcessor.stopJob(job.id);

			resolveRun(mock<IRun>({ status: 'success' }));

			await assertion;
		});

		it('unrefs the watchdog timer so it cannot hold the process open', async () => {
			vi.useFakeTimers();

			// Spy on each handle as it is handed out, before `scheduleAt` unrefs it.
			const unrefSpies: Array<MockInstance<() => NodeJS.Timeout>> = [];
			const schedule = globalThis.setTimeout;
			const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
				fn: () => void,
				delay?: number,
			) => {
				const handle = schedule(fn, delay);
				unrefSpies.push(vi.spyOn(handle, 'unref'));
				return handle;
			}) as unknown as typeof setTimeout);

			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: {
						id: 'workflow-id',
						nodes: [],
						staticData: {},
						settings: { executionTimeout: 5 },
					},
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const cancel = vi.fn();
			const runPromise = new Promise<IRun>(() => {
				// never resolves within this test
			});
			const workflowRun = Object.assign(runPromise, { cancel }) as unknown as PCancelable<IRun>;

			const manualExecutionService = mock<ManualExecutionService>();
			manualExecutionService.runManually.mockReturnValue(workflowRun);

			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>({ data: { executionId: 'execution-id', loadStaticData: false } });

			void jobProcessor.processJob(job);

			await vi.advanceTimersByTimeAsync(0);

			expect(unrefSpies).not.toHaveLength(0);
			unrefSpies.forEach((unref) => expect(unref).toHaveBeenCalled());

			setTimeoutSpy.mockRestore();
		});
	});

	describe('project info in log metadata', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});
		it('should include project info in log metadata when present in job data', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'wf-1', name: 'Test Workflow', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			// Second call for checking errors
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-1',
				loadStaticData: false,
				projectId: 'proj-123',
				projectName: 'My Project',
			};

			await jobProcessor.processJob(job);

			// "Worker started" log should include project info
			expect(logger.info).toHaveBeenCalledWith(
				expect.stringContaining('Worker started execution'),
				expect.objectContaining({
					workflowId: 'wf-1',
					workflowName: 'Test Workflow',
					projectId: 'proj-123',
					projectName: 'My Project',
				}),
			);

			// "Worker finished" log should include project info
			expect(logger.info).toHaveBeenCalledWith(
				expect.stringContaining('Worker finished execution'),
				expect.objectContaining({
					workflowId: 'wf-1',
					workflowName: 'Test Workflow',
					projectId: 'proj-123',
					projectName: 'My Project',
				}),
			);
		});

		it('should not include project info in log metadata when absent from job data', async () => {
			const executionRepository = mock<ExecutionRepository>();
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { id: 'wf-1', name: 'Test Workflow', nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({
						executionData: undefined,
					}),
				}),
			);
			executionPersistence.findSingleExecution.mockResolvedValueOnce(
				mock<IExecutionResponse>({
					status: 'success',
					data: mock<IRunExecutionData>({ resultData: { runData: {} } }),
				}),
			);

			const manualExecutionService = createManualExecutionServiceMock();
			const jobProcessor = new JobProcessor(
				logger,
				executionRepository,
				executionPersistence,
				mock(),
				mock(),
				mock(),
				manualExecutionService,
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			const job = mock<Job>();
			job.data = {
				workflowId: 'wf-1',
				executionId: 'exec-1',
				loadStaticData: false,
			};

			await jobProcessor.processJob(job);

			// "Worker started" log should not include project fields
			const startedCall = (logger.info as Mock).mock.calls.find(
				(call: unknown[]) =>
					typeof call[0] === 'string' && call[0].includes('Worker started execution'),
			) as [string, Record<string, unknown>] | undefined;
			expect(startedCall).toBeDefined();
			expect(startedCall![1].workflowId).toBe('wf-1');
			expect(startedCall![1]).not.toHaveProperty('projectId');
			expect(startedCall![1]).not.toHaveProperty('projectName');
		});
	});

	describe('webhook response relay', () => {
		const buildRelay = (webhookResponseRelaySizeMaxMiB: number, mode: BinaryDataConfig['mode']) => {
			const binaryDataService = mock<BinaryDataService>();
			binaryDataService.store.mockImplementation(async (_location, _body, binaryData) => ({
				...binaryData,
				id: `${mode}:stored-file-id`,
			}));

			const relay = new WebhookResponseRelay(
				logger,
				binaryDataService,
				mock<ExecutionsConfig>({
					webhookResponseRelaySizeMaxMiB,
					webhookResponseRelayOffloadEnabled: true,
				}),
			);

			return { relay, binaryDataService };
		};

		/** Runs a job and returns the hooks it registered, so `sendResponse` can be invoked. */
		const processJobAndCaptureHooks = async (
			webhookResponseRelaySizeMaxMiB: number,
			jobData: Partial<Job['data']> = {},
			mode: BinaryDataConfig['mode'] = 'filesystem',
		) => {
			const { relay, binaryDataService } = buildRelay(webhookResponseRelaySizeMaxMiB, mode);
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode: 'manual',
					workflowData: { nodes: [], staticData: {} },
					data: mock<IRunExecutionData>({ executionData: undefined }),
				}),
			);

			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const jobProcessor = new JobProcessor(
				logger,
				mock<ExecutionRepository>(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				relay,
				mock(),
			);

			const job = mock<Job>({
				data: {
					workflowId: 'wf-1',
					executionId: 'exec-1',
					loadStaticData: false,
					isMcpExecution: undefined,
					mcpSessionId: undefined,
					...jobData,
				},
			});
			await jobProcessor.processJob(job);

			return { hooks: additionalData.hooks!, job, binaryDataService };
		};

		it('should relay a response within the size limit, encoding a buffer body', async () => {
			const { hooks, job } = await processJobAndCaptureHooks(1);

			await hooks.runHook('sendResponse', [
				{ body: Buffer.from('hello'), headers: {}, statusCode: 200 },
			]);

			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'respond-to-webhook',
					executionId: 'exec-1',
					response: expect.objectContaining({ body: { [ENCODED_BUFFER_KEY]: 'aGVsbG8=' } }),
				}),
			);
		});

		it('should offload a response over the size limit and relay a reference', async () => {
			const { hooks, job, binaryDataService } = await processJobAndCaptureHooks(1, {}, 'database');

			await hooks.runHook('sendResponse', [
				{ body: { blob: 'x'.repeat(2 * 1024 * 1024) }, headers: {}, statusCode: 200 },
			]);

			expect(binaryDataService.store).toHaveBeenCalledTimes(1);
			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'respond-to-webhook',
					response: expect.objectContaining({
						body: expect.objectContaining({
							binaryData: expect.objectContaining({ id: 'database:stored-file-id' }),
						}),
					}),
				}),
			);
		});

		it('should offload an MCP response over the size limit and relay a reference', async () => {
			const { hooks, job, binaryDataService } = await processJobAndCaptureHooks(
				1,
				{ isMcpExecution: true, mcpSessionId: 'session-1', mcpType: 'trigger' },
				'database',
			);

			await hooks.runHook('sendResponse', [
				{ body: { blob: 'x'.repeat(2 * 1024 * 1024) }, headers: {}, statusCode: 200 },
			]);

			expect(binaryDataService.store).toHaveBeenCalledTimes(1);
			expect(job.progress).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'mcp-response',
					sessionId: 'session-1',
					response: expect.objectContaining({
						body: expect.objectContaining({
							binaryData: expect.objectContaining({ id: 'database:stored-file-id' }),
						}),
					}),
				}),
			);
		});

		it('should not relay an MCP Service response, which main reads from stored data', async () => {
			const { hooks, job } = await processJobAndCaptureHooks(1, {
				isMcpExecution: true,
				mcpSessionId: 'session-1',
				mcpType: 'service',
			});
			const relayedBefore = (job.progress as Mock).mock.calls.length;

			await hooks.runHook('sendResponse', [
				{ body: Buffer.from('hello'), headers: {}, statusCode: 200 },
			]);

			expect((job.progress as Mock).mock.calls).toHaveLength(relayedBefore);
		});

		it('should not store an MCP Service response over the size limit', async () => {
			const { hooks, job, binaryDataService } = await processJobAndCaptureHooks(
				1,
				{ isMcpExecution: true, mcpSessionId: 'session-1', mcpType: 'service' },
				'database',
			);
			const relayedBefore = (job.progress as Mock).mock.calls.length;

			await hooks.runHook('sendResponse', [
				{ body: { blob: 'x'.repeat(2 * 1024 * 1024) }, headers: {}, statusCode: 200 },
			]);

			expect(binaryDataService.store).not.toHaveBeenCalled();
			expect((job.progress as Mock).mock.calls).toHaveLength(relayedBefore);
		});

		it('should refuse to relay an oversized MCP payload with no body to offload', async () => {
			const { hooks, job, binaryDataService } = await processJobAndCaptureHooks(
				1,
				{ isMcpExecution: true, mcpSessionId: 'session-1', mcpType: 'trigger' },
				'database',
			);
			const relayedBefore = (job.progress as Mock).mock.calls.length;

			await expect(
				hooks.runHook('sendResponse', [{ toolResult: 'x'.repeat(2 * 1024 * 1024) }]),
			).rejects.toThrow(WebhookResponseTooLargeError);

			expect((job.progress as Mock).mock.calls).toHaveLength(relayedBefore);
			expect(binaryDataService.store).not.toHaveBeenCalled();
		});
	});

	describe('user of the pushRef', () => {
		const PUSH_REF = 'push-ref';
		const EDITOR_ID = 'editor';
		const push = mockInstance(Push);

		beforeEach(() => {
			push.send.mockClear();
		});

		const sendToUIFromJob = async (
			mode: WorkflowExecuteMode,
			storedData: IRunExecutionData,
			jobData: Partial<Job['data']> = {},
		) => {
			const executionPersistence = mock<ExecutionPersistence>();
			executionPersistence.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({
					mode,
					workflowData: { nodes: [], staticData: {} },
					data: storedData,
				}),
			);
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			const jobProcessor = new JobProcessor(
				logger,
				mock(),
				executionPersistence,
				mock(),
				mock(),
				mock(),
				createManualExecutionServiceMock(),
				executionsConfig,
				mock(),
				mock(),
				mock(),
			);

			await jobProcessor.processJob(
				mock<Job>({
					data: {
						executionId: 'execution-id',
						loadStaticData: false,
						pushRef: PUSH_REF,
						pushRefUserId: undefined,
						...jobData,
					},
				}),
			);
			additionalData.sendDataToUI?.('sendConsoleMessage', { message: 'hi' });
		};

		const storedRunData = (overrides: { manualUserId?: string; pushRefUserId?: string }) =>
			Object.assign(
				createRunExecutionData({
					resultData: { runData: {} },
					executionData: null,
					manualData: overrides.manualUserId ? { userId: overrides.manualUserId } : undefined,
				}),
				{ pushRefUserId: overrides.pushRefUserId },
			);

		it('uses the stored user of the pushRef on a worker', async () => {
			await sendToUIFromJob(
				'manual',
				storedRunData({ manualUserId: 'publisher', pushRefUserId: EDITOR_ID }),
			);

			expect(push.send).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'sendConsoleMessage' }),
				PUSH_REF,
				EDITOR_ID,
			);
		});

		it('uses the user of the pushRef from the job on a worker', async () => {
			await sendToUIFromJob('trigger', storedRunData({}), { pushRefUserId: EDITOR_ID });

			expect(push.send).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'sendConsoleMessage' }),
				PUSH_REF,
				EDITOR_ID,
			);
		});
	});
});
