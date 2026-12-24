import type { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { testDb, createWorkflow, mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	type User,
	type ExecutionEntity,
	type IExecutionBase,
	type IExecutionResponse,
	GLOBAL_OWNER_ROLE,
	Project,
	ExecutionRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createExecution } from '@test-integration/db/executions';
import { createUser } from '@test-integration/db/users';
import { admissionFor } from '@test/admission';
import { setupTestServer } from '@test-integration/utils';
import type { Response } from 'express';
import { DirectedGraph, StorageConfig, WorkflowExecute } from 'n8n-core';
import * as core from 'n8n-core';
import {
	type IDataObject,
	type IExecuteData,
	type IExecuteResponsePromiseData,
	type INode,
	type IObservableObject,
	type IRun,
	type IRunExecutionData,
	type ITaskData,
	type IWaitingForExecution,
	type IWaitingForExecutionSource,
	type IWorkflowBase,
	type IWorkflowExecutionDataProcess,
	type StartNodeData,
	type IWorkflowExecuteAdditionalData,
	type WorkflowExecuteMode,
	type WebhookResponseMode,
	Workflow,
	ExecutionError,
	ObservableObject,
	WorkflowOperationError,
	TimeoutExecutionCancelledError,
	createRunExecutionData,
} from 'n8n-workflow';
import PCancelable from 'p-cancelable';
import type { Mock, MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ExecutionNotFoundError } from '@/errors/execution-not-found-error';
import { MaxStalledCountError } from '@/errors/max-stalled-count.error';
import * as ExecutionLifecycleHooks from '@/execution-lifecycle/execution-lifecycle-hooks';
import { ExecutionCrashService } from '@/executions/execution-crash.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import {
	CredentialsPermissionChecker,
	WorkflowPreExecute,
} from '@/executions/pre-execution-checks';
import { ManualExecutionService } from '@/manual-execution.service';
import { Push } from '@/push';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { OwnershipService } from '@/services/ownership.service';
import { Telemetry } from '@/telemetry';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';
import { InProcessRunLeases } from '@/scaling/in-process-run-leases';
import { createErrorChunk } from '@/webhooks/streaming-webhook-response-chunk';
import type { Job, JobFinishedProps } from '@/scaling/scaling.types';
import { WorkflowRunner } from '@/workflow-runner';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

// `@/scaling/scaling.service` is dynamically imported by `enqueueExecution`.
// Define the mock at module top-level so the `vi.mock` factory (hoisted) can
// reference the class without a temporal-dead-zone error — a describe-scoped
// class isn't initialised when the hoisted factory first resolves.
const setupQueue = vi.fn();
const addJob = vi.fn();
const waitForJob = vi.fn();
const popJobResult = vi.fn();

@Service()
class MockScalingService {
	setupQueue = setupQueue;

	addJob = addJob;

	waitForJob = waitForJob;

	popJobResult = popJobResult;
}

vi.mock('@/scaling/scaling.service', () => ({
	ScalingService: MockScalingService,
}));

let owner: User;
let runner: WorkflowRunner;
const globalConfig = Container.get(GlobalConfig);
setupTestServer({ endpointGroups: [] });

const flushPromises = async () => await new Promise(setImmediate);

type WorkflowRunnerInternals = {
	runMainProcess: (...args: unknown[]) => Promise<void>;
	failExecution: (...args: unknown[]) => Promise<void>;
};

mockInstance(Telemetry);

mockInstance(OwnershipService, {
	getWorkflowProjectCached: vi.fn().mockResolvedValue(mock<Project>({ id: 'project-id' })),
});

beforeAll(async () => {
	owner = await createUser({ role: GLOBAL_OWNER_ROLE });

	runner = Container.get(WorkflowRunner);
});

afterAll(() => {
	vi.restoreAllMocks();
});

beforeEach(async () => {
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow']);
	vi.clearAllMocks();
	vi.spyOn(Container.get(ExecutionRepository), 'setRunning').mockResolvedValue(new Date());
});

describe('processError', () => {
	let workflow: IWorkflowBase;
	let execution: ExecutionEntity;
	let hooks: core.ExecutionLifecycleHooks;

	const watcher = mock<{ workflowExecuteAfter: () => Promise<void> }>();

	beforeEach(async () => {
		vi.clearAllMocks();
		globalConfig.executions.mode = 'regular';
		workflow = await createWorkflow({}, owner);
		execution = await createExecution({ status: 'success', finished: true }, workflow);
		hooks = new core.ExecutionLifecycleHooks('webhook', execution.id, workflow);
		hooks.addHandler('workflowExecuteAfter', watcher.workflowExecuteAfter);
	});

	test('processError keeps the error message out of the log and the report when the workflow redacts the run', async () => {
		const redactedWorkflow = await createWorkflow({ settings: { redactionPolicy: 'all' } }, owner);
		const redactedExecution = await createExecution(
			{ status: 'waiting', finished: false },
			redactedWorkflow,
		);
		const redactedHooks = new core.ExecutionLifecycleHooks(
			'webhook',
			redactedExecution.id,
			redactedWorkflow,
		);
		const activeExecutions = Container.get(ActiveExecutions);
		await activeExecutions.addExistingRun(
			{ executionMode: 'webhook', workflowData: redactedWorkflow },
			{ executionId: redactedExecution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(redactedExecution.id);
		// The test server replaces the logger with a deep mock, so read the runner's own
		// instances instead of spying on the container.
		const { logger, errorReporter } = runner as unknown as {
			logger: Logger;
			errorReporter: core.ErrorReporter;
		};
		const reporterSpy = vi.spyOn(errorReporter, 'error').mockImplementation(() => {});

		// `name` is writable, so the log and the report must label the error by its class.
		const error = Object.assign(new Error('secret value'), { name: 'secret name' });
		await runner.processError(
			error as ExecutionError,
			new Date(),
			'webhook',
			redactedExecution.id,
			redactedHooks,
		);
		await postExecutePromise;

		expect(logger.error).toHaveBeenCalledWith(
			`Problem with execution ${redactedExecution.id}: Error. Aborting.`,
		);
		expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('secret');
		expect(reporterSpy).toHaveBeenCalledTimes(1);
		const [reported] = reporterSpy.mock.calls[0] as [Error];
		expect(reported.name).toBe('Error');
		expect(reported.message).toBe('Error');
		expect(reported.stack).not.toContain('secret');
	});

	test('processError should return early in Bull stalled edge case', async () => {
		const workflow = await createWorkflow({ settings: { saveDataSuccessExecution: 'all' } }, owner);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const activeExecutions = Container.get(ActiveExecutions);

		await activeExecutions.addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(execution.id);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		activeExecutions.attachResponsePromise(execution.id, responsePromise);

		const successData = createRunExecutionData({
			resultData: { runData: { Start: [] }, lastNodeExecuted: 'Start' },
		});

		vi.spyOn(Container.get(ExecutionRepository), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'success', finished: true }),
		);
		const persistenceSpy = vi
			.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution')
			.mockResolvedValue(
				mock<IExecutionResponse>({
					status: 'success',
					finished: true,
					mode: 'webhook',
					data: successData,
					workflowId: workflow.id,
					workflowData: workflow,
				}),
			);
		const deleteInFlightSpy = vi.spyOn(
			Container.get(ExecutionPersistence),
			'deleteInFlightExecution',
		);

		globalConfig.executions.mode = 'queue';
		await runner.processError(
			new Error('test') as ExecutionError,
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		await expect(postExecutePromise).resolves.toEqual(
			expect.objectContaining({ status: 'success', finished: true, data: successData }),
		);
		await expect(responsePromise.promise).resolves.toBe(EXECUTION_ENDED_WITHOUT_RESPONSE);
		expect(persistenceSpy).toHaveBeenCalledWith(execution.id, {
			includeData: true,
			unflattenData: true,
		});
		expect(activeExecutions.has(execution.id)).toBe(false);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
		expect(deleteInFlightSpy).not.toHaveBeenCalled();
	});

	test('processError deletes the false-positive success when the workflow does not save successful executions', async () => {
		const workflow = await createWorkflow(
			{ settings: { saveDataSuccessExecution: 'none' } },
			owner,
		);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const activeExecutions = Container.get(ActiveExecutions);

		await activeExecutions.addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(execution.id);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		activeExecutions.attachResponsePromise(execution.id, responsePromise);

		const successData = createRunExecutionData({
			resultData: { runData: { Start: [] }, lastNodeExecuted: 'Start' },
		});

		vi.spyOn(Container.get(ExecutionRepository), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'success', finished: true }),
		);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'success',
				finished: true,
				mode: 'webhook',
				data: successData,
				workflowId: workflow.id,
				workflowData: workflow,
				storedAt: 'db',
			}),
		);
		const deleteInFlightSpy = vi
			.spyOn(Container.get(ExecutionPersistence), 'deleteInFlightExecution')
			.mockResolvedValue({ ended: false });

		globalConfig.executions.mode = 'queue';
		await runner.processError(
			new Error('test') as ExecutionError,
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		await expect(postExecutePromise).resolves.toEqual(
			expect.objectContaining({ status: 'success', finished: true, data: successData }),
		);
		await expect(responsePromise.promise).resolves.toBe(EXECUTION_ENDED_WITHOUT_RESPONSE);
		expect(deleteInFlightSpy).toHaveBeenCalledWith(
			{ workflowId: workflow.id, executionId: execution.id, storedAt: 'db' },
			expect.objectContaining({ status: 'success', finished: true }),
		);
		expect(activeExecutions.has(execution.id)).toBe(false);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test('processError soft-deletes a false-positive success for a manual execution that is not saved', async () => {
		const workflow = await createWorkflow({ settings: { saveManualExecutions: false } }, owner);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const activeExecutions = Container.get(ActiveExecutions);

		await activeExecutions.addExistingRun(
			{ executionMode: 'manual', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(execution.id);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		activeExecutions.attachResponsePromise(execution.id, responsePromise);

		const successData = createRunExecutionData({
			resultData: { runData: { Start: [] }, lastNodeExecuted: 'Start' },
		});

		vi.spyOn(Container.get(ExecutionRepository), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'success', finished: true }),
		);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'success',
				finished: true,
				mode: 'manual',
				data: successData,
				workflowId: workflow.id,
				workflowData: workflow,
			}),
		);
		const deleteInFlightSpy = vi.spyOn(
			Container.get(ExecutionPersistence),
			'deleteInFlightExecution',
		);
		const softDeleteSpy = vi
			.spyOn(Container.get(ExecutionRepository), 'softDelete')
			.mockResolvedValue({ affected: 1, raw: [], generatedMaps: [] });

		globalConfig.executions.mode = 'queue';
		await runner.processError(
			new Error('test') as ExecutionError,
			new Date(),
			'manual',
			execution.id,
			hooks,
		);

		await expect(postExecutePromise).resolves.toEqual(
			expect.objectContaining({ status: 'success', finished: true, data: successData }),
		);
		await expect(responsePromise.promise).resolves.toBe(EXECUTION_ENDED_WITHOUT_RESPONSE);
		expect(softDeleteSpy).toHaveBeenCalledWith(execution.id);
		expect(deleteInFlightSpy).not.toHaveBeenCalled();
		expect(activeExecutions.has(execution.id)).toBe(false);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test('processError prunes a false-positive success even when the stored execution carries no run data', async () => {
		const workflow = await createWorkflow(
			{ settings: { saveDataSuccessExecution: 'none' } },
			owner,
		);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const activeExecutions = Container.get(ActiveExecutions);

		await activeExecutions.addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(execution.id);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		activeExecutions.attachResponsePromise(execution.id, responsePromise);

		vi.spyOn(Container.get(ExecutionRepository), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'success', finished: true }),
		);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'success',
				finished: true,
				mode: 'webhook',
				data: undefined,
				workflowId: workflow.id,
				workflowData: workflow,
				storedAt: 'db',
			}),
		);
		const deleteInFlightSpy = vi
			.spyOn(Container.get(ExecutionPersistence), 'deleteInFlightExecution')
			.mockResolvedValue({ ended: false });

		globalConfig.executions.mode = 'queue';
		await runner.processError(
			new Error('test') as ExecutionError,
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		// The run data was still unreadable, so the waiters see the usual fallback error...
		const run = await postExecutePromise;
		expect(run).toEqual(expect.objectContaining({ status: 'error', finished: false }));
		// ...but the retention decision ran anyway, off the row that was found.
		expect(deleteInFlightSpy).toHaveBeenCalledWith(
			{ workflowId: workflow.id, executionId: execution.id, storedAt: 'db' },
			expect.objectContaining({ status: 'success', finished: true }),
		);
		expect(activeExecutions.has(execution.id)).toBe(false);
	});

	test.each([
		[
			'the stored execution cannot be found',
			() =>
				vi
					.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution')
					.mockResolvedValue(undefined),
		],
		[
			'reading the stored execution fails',
			() =>
				vi
					.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution')
					.mockRejectedValue(new Error('storage unavailable')),
		],
	])('processError finalizes the execution as failed when %s', async (_case, mockReadback) => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const activeExecutions = Container.get(ActiveExecutions);

		await activeExecutions.addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		const postExecutePromise = activeExecutions.getPostExecutePromise(execution.id);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		activeExecutions.attachResponsePromise(execution.id, responsePromise);

		vi.spyOn(Container.get(ExecutionRepository), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'success', finished: true }),
		);
		mockReadback();

		const startedAt = new Date();
		globalConfig.executions.mode = 'queue';
		await runner.processError(
			new Error('test') as ExecutionError,
			startedAt,
			'webhook',
			execution.id,
			hooks,
		);

		const run = await postExecutePromise;
		expect(run).toEqual(
			expect.objectContaining({ status: 'error', finished: false, mode: 'webhook', startedAt }),
		);
		expect(run?.data.resultData.error?.message).toBe(
			`Execution ${execution.id} succeeded, but its result could not be read`,
		);
		await expect(responsePromise.promise).resolves.toBe(EXECUTION_ENDED_WITHOUT_RESPONSE);
		expect(activeExecutions.has(execution.id)).toBe(false);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test('processError does not fail the execution when a stalled-count error precedes the success write', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');

		vi.spyOn(executionRepository, 'findSingleExecution')
			.mockResolvedValueOnce(mock<IExecutionBase>({ status: 'running' }))
			.mockResolvedValue(mock<IExecutionBase>({ status: 'success' }));
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'success',
				finished: true,
				mode: 'webhook',
				data: createRunExecutionData({ resultData: { runData: { Start: [] } } }),
			}),
		);

		globalConfig.executions.mode = 'queue';
		vi.useFakeTimers();

		try {
			const processing = runner.processError(
				new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
				new Date(),
				'webhook',
				execution.id,
				hooks,
			);
			await vi.advanceTimersByTimeAsync(60_000);
			await processing;
		} finally {
			vi.useRealTimers();
		}

		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
		expect(finalizeExecution).not.toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'error' }),
		);
	});

	test('processError stops rechecking a stalled-count error once the grace window elapses', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');

		globalConfig.executions.mode = 'queue';
		vi.useFakeTimers();

		const findSingleExecution = vi
			.spyOn(executionRepository, 'findSingleExecution')
			.mockImplementation(async () => {
				vi.setSystemTime(Date.now() + 10_000);
				return mock<IExecutionBase>({ status: 'running' });
			});

		try {
			const processing = runner.processError(
				new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
				new Date(),
				'webhook',
				execution.id,
				hooks,
			);
			await vi.runAllTimersAsync();
			await processing;
		} finally {
			vi.useRealTimers();
		}

		expect(findSingleExecution.mock.calls.length).toBeLessThan(10);
		expect(finalizeExecution).toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'crashed' }),
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(1);
	});

	test('processError runs the after hook with a crashed run when a stalled-count error claims the execution', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'new', finished: false }, workflow);
		await Container.get(ActiveExecutions).addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'new' },
		);
		const executionRepository = Container.get(ExecutionRepository);
		const announce = vi.spyOn(Container.get(ExecutionCrashService), 'announceStalledExecution');

		globalConfig.executions.mode = 'regular';
		await runner.processError(
			new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		expect(announce).toHaveBeenCalledExactlyOnceWith(execution.id, hooks.workflowData.name);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(1);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'crashed',
				data: expect.objectContaining({
					resultData: expect.objectContaining({
						error: expect.objectContaining({ name: 'MaxStalledCountError' }),
					}),
				}),
			}),
		);

		// the guarded write transitioned and persisted the execution atomically
		const stored = await executionRepository.findSingleExecution(execution.id, {});
		expect(stored?.status).toBe('crashed');
	});

	test('processError still finalizes and runs hooks when the crash announcement fails', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');
		vi.spyOn(Container.get(ExecutionCrashService), 'announceStalledExecution').mockRejectedValue(
			new Error('database connection reset'),
		);

		globalConfig.executions.mode = 'regular';
		await runner.processError(
			new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		expect(finalizeExecution).toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'crashed' }),
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(1);
	});

	test('processError finalizes without hooks when the stalled-count claim cannot persist', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');
		const announce = vi.spyOn(Container.get(ExecutionCrashService), 'announceStalledExecution');
		vi.spyOn(Container.get(ExecutionPersistence), 'updateExistingExecution').mockRejectedValue(
			new Error('stored data bundle is unreadable'),
		);

		globalConfig.executions.mode = 'regular';
		await runner.processError(
			new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		expect(finalizeExecution).toHaveBeenCalledExactlyOnceWith(execution.id);
		expect(watcher.workflowExecuteAfter).not.toHaveBeenCalled();
		expect(announce).not.toHaveBeenCalled();

		// the claim rolled back, so the row stays claimable for crash recovery
		const stored = await executionRepository.findSingleExecution(execution.id, {});
		expect(stored?.status).toBe('running');
	});

	test('processError claims an execution that is still new on a stalled-count error', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'new', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);

		globalConfig.executions.mode = 'regular';
		await runner.processError(
			new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(1);

		// `new` is crashable, so the guarded write claims it without a running transition
		const stored = await executionRepository.findSingleExecution(execution.id, {});
		expect(stored?.status).toBe('crashed');
	});

	test('processError leaves a paused execution to the wait tracker on a stalled-count error', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'waiting', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');
		const waitTill = new Date(Date.now() + 60_000);

		const findSingleExecution = vi
			.spyOn(executionRepository, 'findSingleExecution')
			.mockResolvedValue(mock<IExecutionBase>({ status: 'waiting', waitTill }));
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'waiting',
				finished: false,
				mode: 'webhook',
				waitTill,
				data: createRunExecutionData({ resultData: { runData: { Start: [] } } }),
			}),
		);

		globalConfig.executions.mode = 'queue';
		vi.useFakeTimers();

		try {
			// no timer runs here, so the call can only settle if it never waits
			await runner.processError(
				new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
				new Date(),
				'webhook',
				execution.id,
				hooks,
			);
		} finally {
			vi.useRealTimers();
		}

		expect(findSingleExecution).toHaveBeenCalledTimes(1);
		expect(finalizeExecution).toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'waiting' }),
		);
		expect(finalizeExecution).not.toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'error' }),
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);

		findSingleExecution.mockRestore();
		const stored = await executionRepository.findSingleExecution(execution.id, {});
		expect(stored?.status).toBe('waiting');
	});

	test('processError keeps a paused execution intact when its stored data cannot be read', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');

		vi.spyOn(executionRepository, 'findSingleExecution').mockResolvedValue(
			mock<IExecutionBase>({ status: 'waiting', waitTill: new Date(Date.now() + 60_000) }),
		);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockRejectedValue(
			new Error('data bundle is gone'),
		);

		globalConfig.executions.mode = 'queue';

		await runner.processError(
			new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);

		expect(finalizeExecution).toHaveBeenCalledWith(
			execution.id,
			expect.objectContaining({ status: 'waiting' }),
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test.each(['error', 'crashed'] as const)(
		'processError does not overwrite an execution already %s on a stalled-count error',
		async (status) => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecution({ status, finished: false }, workflow);
			const executionRepository = Container.get(ExecutionRepository);
			const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');

			globalConfig.executions.mode = 'queue';
			vi.useFakeTimers();

			try {
				// no timer runs here, so the call can only settle if it never waits
				await runner.processError(
					new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
					new Date(),
					'webhook',
					execution.id,
					hooks,
				);
			} finally {
				vi.useRealTimers();
			}

			// the guarded write loses to the terminal row, so nothing is persisted
			expect(finalizeExecution).toHaveBeenCalledExactlyOnceWith(execution.id);
			expect(watcher.workflowExecuteAfter).not.toHaveBeenCalled();
			const stored = await executionRepository.findSingleExecution(execution.id, {});
			expect(stored?.status).toBe(status);
		},
	);

	test('processError leaves a canceled execution alone without rechecking on a stalled-count error', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'running', finished: false }, workflow);
		const executionRepository = Container.get(ExecutionRepository);
		const finalizeExecution = vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution');

		const findSingleExecution = vi
			.spyOn(executionRepository, 'findSingleExecution')
			.mockResolvedValue(mock<IExecutionBase>({ status: 'canceled' }));

		globalConfig.executions.mode = 'queue';
		vi.useFakeTimers();

		try {
			// no timer runs here, so the call can only settle if it never waits
			await runner.processError(
				new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
				new Date(),
				'webhook',
				execution.id,
				hooks,
			);
		} finally {
			vi.useRealTimers();
		}

		expect(findSingleExecution).toHaveBeenCalledTimes(1);
		expect(finalizeExecution).not.toHaveBeenCalled();
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test('processError should return early if the error is `ExecutionNotFoundError`', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution({ status: 'success', finished: true }, workflow);
		await runner.processError(
			new ExecutionNotFoundError(execution.id),
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(0);
	});

	test('processError should process error', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecution(
			{
				status: 'waiting',
				finished: false,
			},
			workflow,
		);
		await Container.get(ActiveExecutions).addExistingRun(
			{ executionMode: 'webhook', workflowData: workflow },
			{ executionId: execution.id, expectedStatus: 'waiting' },
		);
		globalConfig.executions.mode = 'regular';
		await runner.processError(
			new Error('test') as ExecutionError,
			new Date(),
			'webhook',
			execution.id,
			hooks,
		);
		expect(watcher.workflowExecuteAfter).toHaveBeenCalledTimes(1);
	});
});

describe('run', () => {
	it('reloads static data for a new queued execution', async () => {
		globalConfig.executions.mode = 'queue';
		try {
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined);
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock(),
				workflow: mock<Workflow>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(Container.get(ActiveExecutions), 'addNewRun').mockResolvedValue('1');
			const enqueueExecution = vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

			const data = mock<IWorkflowExecutionDataProcess>({
				executionMode: 'trigger',
				workflowData: { id: 'workflow-id', nodes: [], staticData: {} },
				// A deep mock would invent this hook, and a run with it stays on main.
				configureAdditionalData: undefined,
			});

			await runner.run(data, true);

			expect(enqueueExecution).toHaveBeenCalledWith(
				'1',
				'workflow-id',
				data,
				true,
				undefined,
				undefined,
			);
		} finally {
			globalConfig.executions.mode = 'regular';
		}
	});

	it('carries the personal credentials count from the credential check to telemetry', async () => {
		globalConfig.executions.mode = 'queue';
		try {
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined);
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock(),
				workflow: mock<Workflow>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 2,
			});
			vi.spyOn(Container.get(ActiveExecutions), 'addNewRun').mockResolvedValue('1');
			vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

			const data: IWorkflowExecutionDataProcess = {
				executionMode: 'trigger',
				workflowData: mock<IWorkflowExecutionDataProcess['workflowData']>({
					id: 'workflow-id',
					nodes: [],
					staticData: {},
				}),
				telemetryMetadata: { mockDataSources: ['trigger_input'] },
			};

			await runner.run(data, true);

			expect(data.telemetryMetadata).toEqual({
				mockDataSources: ['trigger_input'],
				personalCredentialsCount: 2,
			});
		} finally {
			globalConfig.executions.mode = 'regular';
		}
	});

	it('replaces the personal credentials count of an earlier run', async () => {
		globalConfig.executions.mode = 'queue';
		try {
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined);
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock(),
				workflow: mock<Workflow>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(Container.get(ActiveExecutions), 'addNewRun').mockResolvedValue('1');
			vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

			const data: IWorkflowExecutionDataProcess = {
				executionMode: 'trigger',
				workflowData: mock<IWorkflowExecutionDataProcess['workflowData']>({
					id: 'workflow-id',
					nodes: [],
					staticData: {},
				}),
				telemetryMetadata: { personalCredentialsCount: 2 },
			};

			await runner.run(data, true);

			expect(data.telemetryMetadata).toEqual({ personalCredentialsCount: 0 });
		} finally {
			globalConfig.executions.mode = 'regular';
		}
	});

	it('records how the run started in its telemetry metadata', async () => {
		globalConfig.executions.mode = 'queue';
		try {
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined);
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock(),
				workflow: mock<Workflow>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(Container.get(ActiveExecutions), 'addNewRun').mockResolvedValue('1');
			vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

			const data: IWorkflowExecutionDataProcess = {
				executionMode: 'webhook',
				workflowData: mock<IWorkflowExecutionDataProcess['workflowData']>({
					id: 'workflow-id',
					nodes: [],
					staticData: {},
				}),
				executionData: createRunExecutionData({
					parentAgentRun: {
						agentId: 'agent1',
						projectId: 'project1',
						threadId: 'thread1',
						runId: 'run1',
						toolCallId: 'toolCall1',
					},
				}),
			};

			await runner.run(data, true);

			expect(data.telemetryMetadata).toEqual({
				origin: { caller: 'agent' },
				personalCredentialsCount: 0,
			});
		} finally {
			globalConfig.executions.mode = 'regular';
		}
	});

	it('replaces the caller of an earlier run', async () => {
		globalConfig.executions.mode = 'queue';
		try {
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined);
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock(),
				workflow: mock<Workflow>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValue({
				personalCredentialsCount: 0,
			});
			vi.spyOn(Container.get(ActiveExecutions), 'addNewRun').mockResolvedValue('1');
			vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

			const data: IWorkflowExecutionDataProcess = {
				executionMode: 'webhook',
				workflowData: mock<IWorkflowExecutionDataProcess['workflowData']>({
					id: 'workflow-id',
					nodes: [],
					staticData: {},
				}),
				executionData: createRunExecutionData({
					parentExecution: { executionId: 'parent1', workflowId: 'parentWorkflow1' },
				}),
			};

			await runner.run(data, true);
			expect(data.telemetryMetadata?.origin).toEqual({ caller: 'workflow' });

			data.executionData = createRunExecutionData({});
			await runner.run(data, true);

			expect(data.telemetryMetadata?.origin).toBeUndefined();
		} finally {
			globalConfig.executions.mode = 'regular';
		}
	});

	it('uses recreateNodeExecutionStack to create a partial execution if a triggerToStartFrom with data is sent', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		vi.spyOn(WorkflowExecute.prototype, 'processRunExecutionData').mockReturnValueOnce(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		vi.spyOn(Workflow.prototype, 'getNode').mockReturnValueOnce(mock<INode>());
		vi.spyOn(DirectedGraph, 'fromWorkflow').mockReturnValueOnce(new DirectedGraph());
		const recreateNodeExecutionStackSpy = vi
			.spyOn(core, 'recreateNodeExecutionStack')
			.mockReturnValueOnce({
				nodeExecutionStack: mock<IExecuteData[]>(),
				waitingExecution: mock<IWaitingForExecution>(),
				waitingExecutionSource: mock<IWaitingForExecutionSource>(),
			});

		const data = mock<IWorkflowExecutionDataProcess>({
			triggerToStartFrom: { name: 'trigger', data: mock<ITaskData>() },

			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			startNodes: [mock<StartNodeData>()],
			destinationNode: undefined,
		});

		// ACT
		await runner.run(data);

		// ASSERT
		expect(recreateNodeExecutionStackSpy).toHaveBeenCalled();
	});

	it('does not use recreateNodeExecutionStack to create a partial execution if a triggerToStartFrom without data is sent', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		vi.spyOn(WorkflowExecute.prototype, 'run').mockReturnValueOnce(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		const recreateNodeExecutionStackSpy = vi.spyOn(core, 'recreateNodeExecutionStack');

		const data = mock<IWorkflowExecutionDataProcess>({
			triggerToStartFrom: { name: 'trigger', data: undefined },

			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			startNodes: [mock<StartNodeData>()],
			destinationNode: undefined,
			runData: undefined,
		});

		// ACT
		await runner.run(data);

		// ASSERT
		expect(recreateNodeExecutionStackSpy).not.toHaveBeenCalled();
	});

	it.each([
		{ existingExecution: { executionId: '42', expectedStatus: 'waiting' as const } },
		{ existingExecution: { executionId: '42', expectedStatus: 'new' as const } },
	])('claims $existingExecution without a new row', async ({ existingExecution }) => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		const addNewRun = vi.spyOn(activeExecutions, 'addNewRun');
		const addExistingRun = vi.spyOn(activeExecutions, 'addExistingRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });
		vi.spyOn(WorkflowExecute.prototype, 'run').mockReturnValueOnce(
			new PCancelable(() => mock<IRun>()),
		);

		const data = mock<IWorkflowExecutionDataProcess>({
			triggerToStartFrom: undefined,
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			startNodes: undefined,
			destinationNode: undefined,
			runData: undefined,
		});

		// ACT
		await runner.run(data, undefined, false, existingExecution);

		// ASSERT
		expect(addExistingRun).toHaveBeenCalledWith(data, existingExecution);
		expect(addNewRun).not.toHaveBeenCalled();
	});

	it('creates a new run with the admission token from preExecute', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		const addNewRun = vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const admission = mock<PolicyCleared<'executionAdmission'>>();
		vi.spyOn(runner, 'prepareNewExecution').mockResolvedValueOnce({ admission });
		vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
			personalCredentialsCount: 0,
		});
		vi.spyOn(WorkflowExecute.prototype, 'run').mockReturnValueOnce(
			new PCancelable(() => mock<IRun>()),
		);

		const data = mock<IWorkflowExecutionDataProcess>({
			triggerToStartFrom: undefined,
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			startNodes: undefined,
			destinationNode: undefined,
			runData: undefined,
		});

		// ACT
		await runner.run(data);

		// ASSERT
		// No lease callback: outside queue mode, queue recovery does not run.
		expect(addNewRun).toHaveBeenCalledWith(data, admission, undefined, undefined);
	});

	describe('storedAt', () => {
		function arrangeRun() {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
			vi.spyOn(activeExecutions, 'addExistingRun').mockResolvedValue('1');
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const processRunExecutionData = vi
				.spyOn(WorkflowExecute.prototype, 'processRunExecutionData')
				.mockReturnValueOnce(new PCancelable(() => mock<IRun>()));

			const data = mock<IWorkflowExecutionDataProcess>({
				executionMode: 'webhook',
				workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
				executionData: createRunExecutionData({}),
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
			});

			return {
				data,
				getStoredAt: () => {
					const [workflowExecute] = processRunExecutionData.mock.contexts as WorkflowExecute[];
					return workflowExecute.getFullRunData(new Date()).storedAt;
				},
			};
		}

		it('passes the storedAt of a resumed execution into WorkflowExecute', async () => {
			const { data, getStoredAt } = arrangeRun();

			await runner.run(data, undefined, false, {
				executionId: '1',
				expectedStatus: 'waiting',
				storedAt: 'fs',
			});

			expect(getStoredAt()).toBe('fs');
		});

		it('passes the configured mode into WorkflowExecute for a new execution', async () => {
			const storageConfig = Container.get(StorageConfig);
			storageConfig.mode = 's3';
			try {
				const { data, getStoredAt } = arrangeRun();

				await runner.run(data);

				expect(getStoredAt()).toBe('s3');
			} finally {
				storageConfig.mode = 'database';
			}
		});
	});

	describe('static data of a new execution that waits for a concurrency slot', () => {
		// These spies have persistent implementations. Restore them so that later tests use the real ones.
		const spies: Array<MockInstance<(...args: never[]) => unknown>> = [];

		afterEach(() => {
			for (const spy of spies.splice(0)) spy.mockRestore();
		});

		function arrangeRun() {
			// Another execution of the workflow saves its static data while the run waits for its slot.
			let storedStaticData: IDataObject = { global: { counter: 1 } };
			const activeExecutions = Container.get(ActiveExecutions);
			spies.push(
				vi
					.spyOn(Container.get(WorkflowStaticDataService), 'getStaticDataById')
					.mockImplementation(async () => storedStaticData),
				vi.spyOn(activeExecutions, 'addNewRun').mockImplementation(async () => {
					storedStaticData = { global: { counter: 2 } };
					return '1';
				}),
				vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValue(undefined),
			);
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const processRunExecutionData = vi
				.spyOn(WorkflowExecute.prototype, 'processRunExecutionData')
				.mockReturnValueOnce(new PCancelable(() => mock<IRun>()));

			const data = mock<IWorkflowExecutionDataProcess>({
				executionMode: 'webhook',
				workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
				executionData: createRunExecutionData({}),
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
			});

			return {
				data,
				getExecutedWorkflow: () => processRunExecutionData.mock.calls[0][0],
			};
		}

		it('runs with the static data saved during the wait', async () => {
			const { data, getExecutedWorkflow } = arrangeRun();

			await runner.run(data, true);

			expect(getExecutedWorkflow().staticData).toMatchObject({ global: { counter: 2 } });
		});

		it('replaces the static data of the workflow built before the wait without marking it as changed', async () => {
			const { data, getExecutedWorkflow } = arrangeRun();
			const prebuiltWorkflow = new Workflow({
				id: 'workflow-id',
				nodes: [],
				connections: {},
				active: true,
				nodeTypes: mock(),
				staticData: { global: { counter: 1 } },
			});
			vi.spyOn(Container.get(WorkflowPreExecute), 'run').mockResolvedValueOnce({
				admission: mock(),
				workflow: prebuiltWorkflow,
			});

			await runner.run(data, true);

			const executedWorkflow = getExecutedWorkflow();
			expect(executedWorkflow).toBe(prebuiltWorkflow);
			expect(executedWorkflow.staticData).toMatchObject({ global: { counter: 2 } });
			expect(executedWorkflow.staticData.__dataChanged).toBeFalsy();
		});
	});

	describe('engine v2 dispatch', () => {
		it('hands the run to the dispatcher without registering a control-plane execution', async () => {
			// ARRANGE
			const dispatcher = Container.get(EngineV2Dispatcher);
			vi.spyOn(dispatcher, 'routesToEngineV2').mockReturnValueOnce(true);
			const startSpy = vi.spyOn(dispatcher, 'start').mockResolvedValueOnce('dp-uuid');
			const addSpy = vi.spyOn(Container.get(ActiveExecutions), 'addNewRun');

			const data = mock<IWorkflowExecutionDataProcess>();

			// ACT
			const executionId = await runner.run(data);

			// ASSERT
			expect(executionId).toBe('dp-uuid');
			expect(startSpy).toHaveBeenCalledWith(data);
			expect(addSpy).not.toHaveBeenCalled();
		});

		it('hands a v2 resume to the dispatcher without taking over a control-plane row', async () => {
			// ARRANGE
			const dispatcher = Container.get(EngineV2Dispatcher);
			vi.spyOn(dispatcher, 'routesToEngineV2').mockReturnValueOnce(false);
			const resumeSpy = vi.spyOn(dispatcher, 'resume').mockResolvedValueOnce('dp-uuid');
			const addSpy = vi.spyOn(Container.get(ActiveExecutions), 'addNewRun');
			const data = mock<IWorkflowExecutionDataProcess>();
			const existingExecution = {
				executionId: 'dp-uuid',
				expectedStatus: 'waiting' as const,
				engineResume: { stepId: 'step-1', token: 't' },
			};

			// ACT
			const executionId = await runner.run(data, true, true, existingExecution);

			// ASSERT
			expect(executionId).toBe('dp-uuid');
			expect(resumeSpy).toHaveBeenCalledWith(existingExecution, data);
			expect(addSpy).not.toHaveBeenCalled();
		});

		it('leaves the v1 path alone when the run does not route to engine v2', async () => {
			// ARRANGE
			const dispatcher = Container.get(EngineV2Dispatcher);
			vi.spyOn(dispatcher, 'routesToEngineV2').mockReturnValueOnce(false);
			const startSpy = vi.spyOn(dispatcher, 'start');
			const activeExecutions = Container.get(ActiveExecutions);
			const addSpy = vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecute.prototype, 'run').mockReturnValueOnce(
				new PCancelable(() => mock<IRun>()),
			);

			const data = mock<IWorkflowExecutionDataProcess>({
				triggerToStartFrom: undefined,
				workflowData: { nodes: [], staticData: {} },
				executionData: undefined,
				startNodes: undefined,
				destinationNode: undefined,
				runData: undefined,
			});

			// ACT
			const executionId = await runner.run(data);

			// ASSERT
			expect(executionId).toBe('1');
			expect(startSpy).not.toHaveBeenCalled();
			expect(addSpy).toHaveBeenCalledWith(data, expect.anything(), undefined, undefined);
		});
	});

	describe('webhook response modes', () => {
		beforeEach(() => {
			vi.spyOn(Container.get(ActiveExecutions), 'has').mockReturnValue(true);
		});
		const buildWebhookRunData = () =>
			mock<IWorkflowExecutionDataProcess>({
				executionMode: 'webhook',
				workflowData: {
					id: 'workflow-id',
					name: 'Webhook workflow',
					nodes: [],
					connections: {},
					active: true,
					activeVersionId: null,
					isArchived: false,
					createdAt: new Date(),
					updatedAt: new Date(),
					settings: undefined,
				},
				executionData: undefined,
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
				userId: 'mock-user-id',
			});

		const mockRunnerStartDeps = () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('execution-id');
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock<PolicyCleared<'executionAdmission'>>(),
			});
			vi.spyOn(activeExecutions, 'waitForActivation').mockResolvedValue();
			vi.spyOn(activeExecutions, 'getPostExecutePromise').mockResolvedValue(undefined);
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValue({
				personalCredentialsCount: 0,
			});

			return { activeExecutions };
		};

		it('returns immediately for onReceived before activation completes', async () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('execution-id');
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock<PolicyCleared<'executionAdmission'>>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValue({
				personalCredentialsCount: 0,
			});
			vi.spyOn(activeExecutions, 'waitForActivation').mockReturnValue(new Promise<void>(() => {}));
			const data = buildWebhookRunData();

			await expect(
				runner.run(data, false, false, undefined, undefined, 'onReceived'),
			).resolves.toBe('execution-id');

			expect(activeExecutions.addNewRun).toHaveBeenCalledWith(
				data,
				expect.anything(),
				undefined,
				'onReceived',
			);
		});

		it('starts an onReceived execution after activation completes', async () => {
			mockRunnerStartDeps();
			const runMainProcessSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'runMainProcess')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			await expect(
				runner.run(data, false, false, undefined, undefined, 'onReceived'),
			).resolves.toBe('execution-id');
			await flushPromises();

			expect(runMainProcessSpy).toHaveBeenCalledTimes(1);
		});

		it('fails an onReceived execution when background activation rejects', async () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('execution-id');
			vi.spyOn(runner, 'prepareNewExecution').mockResolvedValue({
				admission: mock<PolicyCleared<'executionAdmission'>>(),
			});
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValue({
				personalCredentialsCount: 0,
			});
			const activationError = new Error('set running failed');
			vi.spyOn(activeExecutions, 'waitForActivation').mockRejectedValue(activationError);
			const failExecutionSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'failExecution')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			await expect(
				runner.run(data, false, false, undefined, undefined, 'onReceived'),
			).resolves.toBe('execution-id');
			await flushPromises();

			expect(failExecutionSpy).toHaveBeenCalledWith(
				data,
				'execution-id',
				activationError,
				'startFailed',
				undefined,
			);
		});

		it.each<WebhookResponseMode>(['responseNode', 'lastNode', 'formPage'])(
			'keeps %s execution startup synchronous',
			async (responseMode) => {
				mockRunnerStartDeps();
				let resolveRunMainProcess: () => void;
				const runMainProcessPromise = new Promise<void>((resolve) => {
					resolveRunMainProcess = resolve;
				});
				const runMainProcessSpy = vi
					.spyOn(runner as unknown as WorkflowRunnerInternals, 'runMainProcess')
					.mockReturnValue(runMainProcessPromise);

				const runPromise = runner.run(
					buildWebhookRunData(),
					false,
					false,
					undefined,
					undefined,
					responseMode,
				);

				await flushPromises();
				let didResolve = false;
				void runPromise.then(() => {
					didResolve = true;
				});
				await flushPromises();

				expect(didResolve).toBe(false);
				expect(runMainProcessSpy).toHaveBeenCalledTimes(1);

				resolveRunMainProcess!();

				await expect(runPromise).resolves.toBe('execution-id');
			},
		);

		it('fails a lastNode execution when credentials validation fails', async () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addFailedStart').mockResolvedValue('execution-id');
			const error = new Error('credentials denied');
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockRejectedValue(error);
			const failExecutionSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'failExecution')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			await expect(runner.run(data, false, false, undefined, undefined, 'lastNode')).resolves.toBe(
				'execution-id',
			);

			await flushPromises();

			expect(failExecutionSpy).toHaveBeenCalledWith(
				data,
				'execution-id',
				error,
				'credentialAccess',
				undefined,
				undefined,
			);
		});

		it('fails an onReceived execution when credentials validation fails', async () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addFailedStart').mockResolvedValue('execution-id');
			const error = new Error('credentials denied');
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockRejectedValue(error);
			const failExecutionSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'failExecution')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			await expect(
				runner.run(data, false, false, undefined, undefined, 'onReceived'),
			).resolves.toBe('execution-id');

			expect(failExecutionSpy).toHaveBeenCalledWith(
				data,
				'execution-id',
				error,
				'credentialAccess',
				undefined,
				undefined,
			);
		});

		it('fails the onReceived run when workflow preparation throws', async () => {
			mockRunnerStartDeps();
			const error = new Error('invalid workflow data');
			vi.spyOn(runner, 'prepareNewExecution').mockRejectedValue(error);
			const failExecutionSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'failExecution')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			// Preparation (including admission) stays synchronous, so its failure
			// propagates to executeWebhook instead of being recorded after the ack.
			await expect(
				runner.run(data, false, false, undefined, undefined, 'onReceived'),
			).rejects.toThrow(error);
			expect(failExecutionSpy).not.toHaveBeenCalled();
		});

		it('fails the execution when workflow startup throws', async () => {
			mockRunnerStartDeps();
			const error = new Error('start failed');
			vi.spyOn(runner as unknown as WorkflowRunnerInternals, 'runMainProcess').mockRejectedValue(
				error,
			);
			const failExecutionSpy = vi
				.spyOn(runner as unknown as WorkflowRunnerInternals, 'failExecution')
				.mockResolvedValue();
			const data = buildWebhookRunData();

			// lastNode is synchronous: startup errors propagate so executeWebhook
			// can respond with an error response. See webhook-helpers.ts.
			await expect(
				runner.run(data, false, false, undefined, undefined, 'lastNode'),
			).rejects.toThrow(error);

			expect(failExecutionSpy).not.toHaveBeenCalled();
		});

		it('does not set an already activated onReceived execution running a second time', async () => {
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'getStatus').mockReturnValue('running');
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
			const setRunningSpy = vi.spyOn(Container.get(ExecutionRepository), 'setRunning');
			setRunningSpy.mockClear();

			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(
				mock<core.ExecutionLifecycleHooks>(),
			);
			vi.spyOn(Container.get(ManualExecutionService), 'runManually').mockReturnValue(
				new PCancelable(() => mock<IRun>()),
			);

			const plainWorkflowData: IWorkflowBase = {
				id: 'workflow-id',
				name: 'Webhook workflow',
				nodes: [],
				connections: {},
				active: true,
				activeVersionId: null,
				isArchived: false,
				createdAt: new Date(),
				updatedAt: new Date(),
				settings: {},
			};

			const data = {
				...buildWebhookRunData(),
				workflowData: plainWorkflowData,
			};

			await (runner as unknown as WorkflowRunnerInternals).runMainProcess(
				'execution-id',
				data,
				undefined,
				undefined,
				undefined,
				true,
			);

			expect(setRunningSpy).not.toHaveBeenCalled();
		});
	});

	it('run partial execution with additional data', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });
		vi.spyOn(WorkflowExecute.prototype, 'processRunExecutionData').mockReturnValueOnce(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		vi.spyOn(Workflow.prototype, 'getNode').mockReturnValueOnce(mock<INode>());
		vi.spyOn(DirectedGraph, 'fromWorkflow').mockReturnValueOnce(new DirectedGraph());

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
		vi.spyOn(ManualExecutionService.prototype, 'runManually');
		vi.spyOn(core, 'recreateNodeExecutionStack').mockReturnValueOnce({
			nodeExecutionStack: mock<IExecuteData[]>(),
			waitingExecution: mock<IWaitingForExecution>(),
			waitingExecutionSource: mock<IWaitingForExecutionSource>(),
		});

		const data = mock<IWorkflowExecutionDataProcess>({
			triggerToStartFrom: { name: 'trigger', data: mock<ITaskData>() },

			workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
			executionData: undefined,
			startNodes: [mock<StartNodeData>()],
			destinationNode: undefined,
			runData: {
				trigger: [mock<ITaskData>({ executionIndex: 7 })],
				otherNode: [mock<ITaskData>({ executionIndex: 8 }), mock<ITaskData>({ executionIndex: 9 })],
			},
			userId: 'mock-user-id',
		});

		// ACT
		await runner.run(data);

		// ASSERT
		expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({
			userId: data.userId,
			workflowId: 'workflow-id',
			executionTimeoutTimestamp: undefined,
			workflowSettings: {},
		});
		expect(ManualExecutionService.prototype.runManually).toHaveBeenCalledWith(
			data,
			expect.any(Workflow),
			additionalData,
			'1',
			undefined,
		);
	});

	describe('configureAdditionalData hook', () => {
		function arrangeRunDeps(executionData?: IRunExecutionData) {
			const activeExecutions = Container.get(ActiveExecutions);
			// Like the insert: `onInserted` runs before the row is saved.
			vi.spyOn(activeExecutions, 'addNewRun').mockImplementation(
				async (_data, _admission, onInserted) => {
					await onInserted?.('1');
					return '1';
				},
			);
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecute.prototype, 'processRunExecutionData').mockReturnValueOnce(
				new PCancelable(() => mock<IRun>()),
			);

			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const data = mock<IWorkflowExecutionDataProcess>({
				workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
				executionData: executionData ?? createRunExecutionData({}),
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
				userId: 'mock-user-id',
			});
			return { data, additionalData };
		}

		it('invokes the callback with additionalData once lifecycle hooks are wired', async () => {
			const { data, additionalData } = arrangeRunDeps();
			const configureAdditionalData = vi.fn((ad: IWorkflowExecuteAdditionalData) => {
				// Hooks must already be attached when the callback fires.
				expect(ad.hooks).toBeDefined();
			});
			data.configureAdditionalData = configureAdditionalData;

			await runner.run(data);

			expect(configureAdditionalData).toHaveBeenCalledTimes(1);
			expect(configureAdditionalData).toHaveBeenCalledWith(additionalData);
		});

		it('passes additionalData mutated by the callback into WorkflowExecute', async () => {
			const { data, additionalData } = arrangeRunDeps();
			const sentinel = vi.fn();
			data.configureAdditionalData = (ad: IWorkflowExecuteAdditionalData) => {
				ad.evalLlmMockHandler = sentinel;
			};

			await runner.run(data);

			// processRunExecutionData receives the WorkflowExecute instance, but
			// the constructor was given additionalData by reference — assert the
			// mutation landed on the same object the engine sees.
			expect(additionalData.evalLlmMockHandler).toBe(sentinel);
		});

		it('restores the root execution mode from the execution data', async () => {
			const { data, additionalData } = arrangeRunDeps({
				...createRunExecutionData({}),
				rootExecutionMode: 'manual',
			});

			await runner.run(data);

			expect(additionalData.rootExecutionMode).toBe('manual');
		});

		it('is a no-op when not provided', async () => {
			const { data } = arrangeRunDeps();
			// Not setting data.configureAdditionalData

			await expect(runner.run(data)).resolves.toBe('1');
		});

		describe('in queue mode', () => {
			const leases = mockInstance(InProcessRunLeases);

			beforeEach(() => {
				globalConfig.executions.mode = 'queue';
			});

			afterEach(() => {
				globalConfig.executions.mode = 'regular';
			});

			it.each(['manual', 'integrated'] as const)(
				'keeps a %s run with the callback on this main instead of a worker',
				async (executionMode) => {
					const { data, additionalData } = arrangeRunDeps();
					data.executionMode = executionMode;
					const configureAdditionalData = vi.fn();
					data.configureAdditionalData = configureAdditionalData;
					const enqueueExecution = vi.spyOn(runner, 'enqueueExecution');

					await runner.run(data);

					// A queue job carries no closure, so a worker would run without the hooks.
					expect(enqueueExecution).not.toHaveBeenCalled();
					expect(configureAdditionalData).toHaveBeenCalledExactlyOnceWith(additionalData);
				},
			);

			it('runs a run with runInCurrentProcess in this process, under a lease', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = undefined;
				data.runInCurrentProcess = true;
				const enqueueExecution = vi.spyOn(runner, 'enqueueExecution');
				const runMainProcess = vi.spyOn(runner, 'runMainProcess');

				const executionId = await runner.run(data);

				// The caller holds a queue slot, so a queued run could wait for that same slot.
				expect(enqueueExecution).not.toHaveBeenCalled();
				expect(runMainProcess).toHaveBeenCalledOnce();
				expect(leases.acquire).toHaveBeenCalledExactlyOnceWith(executionId);
			});

			it('holds a lease for a run on this main until the run settles', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				const postExecute = createDeferredPromise<IRun | undefined>();
				vi.spyOn(Container.get(ActiveExecutions), 'getPostExecutePromise').mockReturnValue(
					postExecute.promise,
				);

				const executionId = await runner.run(data);

				// Queue recovery on the leader skips a run with a lease.
				expect(leases.acquire).toHaveBeenCalledExactlyOnceWith(executionId);
				expect(leases.release).not.toHaveBeenCalled();

				postExecute.resolve(undefined);

				await vi.waitFor(() => expect(leases.release).toHaveBeenCalledExactlyOnceWith(executionId));
			});

			it('releases the lease when the run fails to start', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				vi.spyOn(runner, 'runMainProcess').mockRejectedValueOnce(new Error('start failed'));

				await expect(runner.run(data)).rejects.toThrow('start failed');

				expect(leases.acquire).toHaveBeenCalledExactlyOnceWith('1');
				expect(leases.release).toHaveBeenCalledExactlyOnceWith('1');
			});

			it('releases the lease when the row fails to save after the lease', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				vi.mocked(Container.get(ActiveExecutions).addNewRun).mockImplementationOnce(
					async (_data, _admission, onInserted) => {
						await onInserted?.('1');
						throw new Error('insert rolled back');
					},
				);

				await expect(runner.run(data)).rejects.toThrow('insert rolled back');

				expect(leases.acquire).toHaveBeenCalledExactlyOnceWith('1');
				expect(leases.release).toHaveBeenCalledExactlyOnceWith('1');
			});

			it('does not start a new run when the lease is not saved', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				const leaseError = new Error('lease not saved');
				leases.acquire.mockRejectedValueOnce(leaseError);
				const runMainProcess = vi.spyOn(runner, 'runMainProcess');

				// The error leaves the insert callback, so the insert rolls back.
				await expect(runner.run(data)).rejects.toBe(leaseError);

				expect(runMainProcess).not.toHaveBeenCalled();
				expect(leases.release).toHaveBeenCalledExactlyOnceWith('1');
			});

			it('fails a claimed run instead of starting it when the lease is not saved', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				const existingExecution = { executionId: '1', expectedStatus: 'waiting' as const };
				const activeExecutions = Container.get(ActiveExecutions);
				vi.spyOn(activeExecutions, 'addExistingRun').mockResolvedValueOnce('1');
				const leaseError = new Error('lease not saved');
				leases.acquire.mockRejectedValueOnce(leaseError);
				const failExecution = vi
					.spyOn(runner as unknown as { failExecution: () => Promise<void> }, 'failExecution')
					.mockResolvedValueOnce();
				const runMainProcess = vi.spyOn(runner, 'runMainProcess');
				const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

				await expect(
					runner.run(data, undefined, false, existingExecution, responsePromise),
				).rejects.toBe(leaseError);

				// The claim moved the row to `running`, so it must end here and not wait for recovery.
				expect(failExecution).toHaveBeenCalledExactlyOnceWith(
					data,
					'1',
					leaseError,
					'startFailed',
					responsePromise,
					existingExecution,
				);
				expect(runMainProcess).not.toHaveBeenCalled();
				expect(leases.release).toHaveBeenCalledExactlyOnceWith('1');
			});

			it('still ends a claimed run when the lease is not saved and a hook fails', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				const existingExecution = { executionId: '1', expectedStatus: 'waiting' as const };
				const activeExecutions = Container.get(ActiveExecutions);
				vi.spyOn(activeExecutions, 'addExistingRun').mockResolvedValueOnce('1');
				const finalizeExecution = vi
					.spyOn(activeExecutions, 'finalizeExecution')
					.mockReturnValueOnce();
				const leaseError = new Error('lease not saved');
				leases.acquire.mockRejectedValueOnce(leaseError);
				vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValueOnce(
					mock<core.ExecutionLifecycleHooks>({
						runHook: vi.fn().mockRejectedValue(new Error('execution not saved')),
					}),
				);
				const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

				await expect(
					runner.run(data, undefined, false, existingExecution, responsePromise),
				).rejects.toBe(leaseError);

				// Otherwise the run stays in activeExecutions and its caller waits for ever.
				expect(finalizeExecution).toHaveBeenCalledExactlyOnceWith('1');
				await expect(responsePromise.promise).rejects.toBe(leaseError);
				expect(leases.release).toHaveBeenCalledExactlyOnceWith('1');
			});

			it('takes no lease when the run is blocked before its row exists', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = vi.fn();
				vi.spyOn(runner, 'prepareNewExecution').mockRejectedValueOnce(new Error('blocked'));

				await expect(runner.run(data)).rejects.toThrow('blocked');

				expect(leases.acquire).not.toHaveBeenCalled();
				expect(leases.release).not.toHaveBeenCalled();
			});

			it('still sends a run without the callback to a worker', async () => {
				const { data } = arrangeRunDeps();
				data.configureAdditionalData = undefined;
				const enqueueExecution = vi.spyOn(runner, 'enqueueExecution').mockResolvedValue();

				await runner.run(data);

				expect(enqueueExecution).toHaveBeenCalledOnce();
				expect(WorkflowExecute.prototype.processRunExecutionData).not.toHaveBeenCalled();
				// The Bull job is what queue recovery looks for.
				expect(leases.acquire).not.toHaveBeenCalled();
			});
		});
	});

	describe('user of the pushRef', () => {
		it('binds sendDataToUI to the user of the pushRef', async () => {
			const push = mockInstance(Push);
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecute.prototype, 'processRunExecutionData').mockReturnValueOnce(
				new PCancelable(() => mock<IRun>()),
			);
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			const data = mock<IWorkflowExecutionDataProcess>({
				workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
				executionData: Object.assign(createRunExecutionData({}), { pushRefUserId: undefined }),
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
				pushRef: 'push-ref',
				pushRefUserId: undefined,
				userId: 'editor',
			});

			await runner.run(data);
			additionalData.sendDataToUI?.('sendConsoleMessage', { message: 'hi' });

			expect(push.send).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'sendConsoleMessage' }),
				'push-ref',
				'editor',
			);
		});
	});

	describe('startup failure', () => {
		it('rejects on startup errors', async () => {
			const error = new Error('boom');
			const activeExecutions = Container.get(ActiveExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
			vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockResolvedValueOnce({
				personalCredentialsCount: 0,
			});
			vi.spyOn(WorkflowExecute.prototype, 'processRunExecutionData').mockImplementationOnce(() => {
				throw error;
			});
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const processError = vi.spyOn(runner, 'processError').mockResolvedValueOnce();
			const data = mock<IWorkflowExecutionDataProcess>({
				workflowData: { nodes: [], id: 'workflow-id', settings: undefined, staticData: {} },
				executionData: createRunExecutionData({}),
				triggerToStartFrom: undefined,
				startNodes: undefined,
				destinationNode: undefined,
				userId: 'mock-user-id',
			});

			await expect(runner.run(data)).rejects.toThrowError(error);

			expect(processError).toHaveBeenCalled();
		});
	});
});

describe('enqueueExecution', () => {
	it('should setup queue when scalingService is not initialized', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
		vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
		});
		const error = new Error('stop for test purposes');

		// mock a rejection to stop execution flow before we create the PCancelable promise,
		// so that Vitest does not move on to tear down the suite until the PCancelable settles
		addJob.mockRejectedValueOnce(error);

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrowError(error);

		expect(setupQueue).toHaveBeenCalledTimes(1);
	});

	it('keeps the completed segment status when the DB row already resumed', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		let workflowExecution: PCancelable<IRun> | undefined;
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockImplementation((_, execution) => {
			workflowExecution = execution;
		});
		const finalize = vi.spyOn(activeExecutions, 'finalizeExecution');
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
			mock<core.ExecutionLifecycleHooks>(),
		);
		const data = mock<IWorkflowExecutionDataProcess>({
			executionMode: 'trigger',
			workflowData: { nodes: [], staticData: {} },
			forceFullExecutionData: true,
		});
		const waitTill = new Date();
		addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-old', data: { executionId: '1' } }));
		waitForJob.mockResolvedValueOnce(undefined);
		popJobResult.mockReturnValueOnce(mock<JobFinishedProps>({ status: 'waiting', waitTill }));
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValueOnce(
			mock<IExecutionResponse>({ status: 'running', waitTill: null }),
		);

		// @ts-expect-error Private method
		await runner.enqueueExecution('1', 'workflow-xyz', data);
		await workflowExecution;

		expect(finalize).toHaveBeenCalledWith(
			'1',
			expect.objectContaining({ status: 'waiting', waitTill: expect.anything() }),
		);
	});

	it('enqueues the job only after workflowExecuteBefore has finished', async () => {
		vi.spyOn(runner, 'processError').mockResolvedValue();
		let startHookDone = false;
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
			mock<core.ExecutionLifecycleHooks>({
				runHook: vi.fn(async () => {
					await new Promise(setImmediate);
					startHookDone = true;
				}),
			}),
		);
		let startHookDoneAtEnqueue: boolean | undefined;
		addJob.mockImplementationOnce(async () => {
			startHookDoneAtEnqueue = startHookDone;
			throw new Error('stop for test purposes');
		});
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
		});

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrow(
			'stop for test purposes',
		);

		expect(startHookDoneAtEnqueue).toBe(true);
	});

	describe('when the start fails on main', () => {
		const runHook = vi.fn().mockResolvedValue(undefined);
		const data = mock<IWorkflowExecutionDataProcess>({
			executionMode: 'webhook',
			workflowData: { nodes: [], staticData: {} },
			executionData: createRunExecutionData({}),
		});

		const finishedRun = () => {
			const call = runHook.mock.calls.find(([name]) => name === 'workflowExecuteAfter');
			return (call?.[1] as [IRun])[0];
		};

		beforeEach(() => {
			runHook.mockClear();
			vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution').mockReturnValue();
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingWorker').mockReturnValueOnce(
				mock<core.ExecutionLifecycleHooks>({ runHook }),
			);
		});

		it('flags the run as failed before start when the job cannot be enqueued', async () => {
			addJob.mockRejectedValueOnce(new Error('queue unavailable'));

			// @ts-expect-error Private method
			await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrow(
				'queue unavailable',
			);

			expect(finishedRun().data.resultData.failedBeforeStart).toBe('startFailed');
		});

		it('flags the run as failed before start and does not enqueue the job when workflowExecuteBefore fails', async () => {
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
				mock<core.ExecutionLifecycleHooks>({
					runHook: vi.fn().mockRejectedValue(new Error('hook failed')),
				}),
			);

			// @ts-expect-error Private method
			await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrow(
				'hook failed',
			);

			expect(addJob).not.toHaveBeenCalled();
			expect(finishedRun().data.resultData.failedBeforeStart).toBe('startFailed');
		});
	});

	it('sends the workflow end event after the start event when the job cannot be enqueued', async () => {
		vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution').mockReturnValue();
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const data = mock<IWorkflowExecutionDataProcess>({
			executionMode: 'webhook',
			workflowData: { id: 'workflow-xyz', nodes: [], staticData: {} },
			executionData: undefined,
		});
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingWorker').mockReturnValueOnce(
			new core.ExecutionLifecycleHooks('webhook', '1', data.workflowData),
		);
		addJob.mockRejectedValueOnce(new Error('queue unavailable'));

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrow(
			'queue unavailable',
		);

		const workflowEvents = emit.mock.calls
			.map(([name]) => name)
			.filter((name) => name === 'workflow-pre-execute' || name === 'workflow-post-execute');
		expect(workflowEvents).toEqual(['workflow-pre-execute', 'workflow-post-execute']);
		expect(emit).toHaveBeenCalledWith(
			'workflow-post-execute',
			expect.objectContaining({
				executionId: '1',
				runData: expect.objectContaining({ status: 'error' }),
			}),
		);
	});

	it('keeps the recorded trigger and failedBeforeStart in the job result', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		let workflowExecution: PCancelable<IRun> | undefined;
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockImplementation((_, execution) => {
			workflowExecution = execution;
		});
		vi.spyOn(activeExecutions, 'getResponseMode').mockReturnValue(undefined);
		const finalize = vi.spyOn(activeExecutions, 'finalizeExecution');
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
			mock<core.ExecutionLifecycleHooks>(),
		);
		const data = mock<IWorkflowExecutionDataProcess>({
			executionMode: 'trigger',
			workflowData: { nodes: [], staticData: {} },
			forceFullExecutionData: false,
		});
		addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-1', data: { executionId: '1' } }));
		waitForJob.mockResolvedValueOnce(undefined);
		popJobResult.mockReturnValueOnce({
			success: false,
			status: 'error',
			startedAt: new Date(),
			stoppedAt: new Date(),
			failedBeforeStart: 'startFailed',
			triggerNodeType: 'n8n-nodes-base.scheduleTrigger',
		} satisfies JobFinishedProps);

		// @ts-expect-error Private method
		await runner.enqueueExecution('1', 'workflow-xyz', data);
		await workflowExecution;

		const [, run] = finalize.mock.calls.at(-1)!;
		expect(run?.data.resultData.failedBeforeStart).toBe('startFailed');
		expect(run?.data.startData?.triggerNodeType).toBe('n8n-nodes-base.scheduleTrigger');
	});

	it.each([
		{
			path: 'without the DB row',
			forceFullExecutionData: false,
			jobResult: mock<JobFinishedProps>({
				status: 'success',
				waitTill: null,
				nodeTimeSavedMinutes: 60,
			}),
			row: undefined,
			expected: 60,
		},
		{
			path: 'from the DB row',
			forceFullExecutionData: true,
			jobResult: mock<JobFinishedProps>({
				status: 'success',
				waitTill: null,
				nodeTimeSavedMinutes: 60,
			}),
			row: mock<IExecutionResponse>({ status: 'success', waitTill: null }),
			expected: 60,
		},
		{
			path: 'from the DB row without a job result',
			forceFullExecutionData: false,
			jobResult: undefined,
			row: mock<IExecutionResponse>({ status: 'success', waitTill: null }),
			expected: undefined,
		},
	])(
		'sets the node time saved minutes on the run built $path',
		async ({ forceFullExecutionData, jobResult, row, expected }) => {
			const activeExecutions = Container.get(ActiveExecutions);
			let workflowExecution: PCancelable<IRun> | undefined;
			vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockImplementation((_, execution) => {
				workflowExecution = execution;
			});
			const finalize = vi.spyOn(activeExecutions, 'finalizeExecution');
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
				mock<core.ExecutionLifecycleHooks>(),
			);
			const data = mock<IWorkflowExecutionDataProcess>({
				executionMode: 'trigger',
				workflowData: { nodes: [], staticData: {} },
				forceFullExecutionData,
			});
			addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-1', data: { executionId: '1' } }));
			waitForJob.mockResolvedValueOnce(undefined);
			popJobResult.mockReturnValueOnce(jobResult);
			const findSingleExecution = vi.spyOn(
				Container.get(ExecutionPersistence),
				'findSingleExecution',
			);
			if (row) findSingleExecution.mockResolvedValueOnce(row);

			// @ts-expect-error Private method
			await runner.enqueueExecution('1', 'workflow-xyz', data);
			await workflowExecution;

			expect(findSingleExecution).toHaveBeenCalledTimes(row ? 1 : 0);
			expect(finalize).toHaveBeenCalledWith(
				'1',
				expect.objectContaining({ nodeTimeSavedMinutes: expected }),
			);
		},
	);

	it('should fail the execution when the result cannot be read from the DB after the job ended', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		let workflowExecution: PCancelable<IRun> | undefined;
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockImplementation((_, execution) => {
			workflowExecution = execution;
		});
		const processError = vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
		});
		const readError = new Error('db unavailable');
		addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-1', data: { executionId: '1' } }));
		waitForJob.mockResolvedValueOnce(undefined);
		popJobResult.mockReturnValueOnce(undefined);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockRejectedValueOnce(
			readError,
		);

		// @ts-expect-error Private method
		await runner.enqueueExecution('1', 'workflow-xyz', data);

		await expect(workflowExecution).rejects.toThrowError(readError);
		// A failed run makes the webhook answer with an error instead of a success without data
		expect(processError).toHaveBeenCalledWith(
			readError,
			expect.any(Date),
			data.executionMode,
			'1',
			expect.anything(),
		);
	});

	it('should fail the execution when its record is gone after the job ended', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		let workflowExecution: PCancelable<IRun> | undefined;
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockImplementation((_, execution) => {
			workflowExecution = execution;
		});
		const processError = vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
		});
		addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-1', data: { executionId: '1' } }));
		waitForJob.mockResolvedValueOnce(undefined);
		popJobResult.mockReturnValueOnce(undefined);
		vi.spyOn(Container.get(ExecutionPersistence), 'findSingleExecution').mockResolvedValueOnce(
			undefined,
		);

		// @ts-expect-error Private method
		await runner.enqueueExecution('1', 'workflow-xyz', data);

		// An unsaved execution is deleted by the worker, so a missing record is not a bug
		await expect(workflowExecution).rejects.toThrowError('Could not find execution with id "1"');
		expect(processError).toHaveBeenCalledWith(
			expect.any(WorkflowOperationError),
			expect.any(Date),
			data.executionMode,
			'1',
			expect.anything(),
		);
	});
	it('should finalize the execution when pool resolution fails', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
		const processError = vi.spyOn(runner, 'processError').mockResolvedValueOnce();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
		});
		const error = new Error('pool resolution failed');
		const { PoolConfigService } = await import('@/scaling/pool-config.service.ee.js');
		vi.spyOn(Container.get(PoolConfigService), 'resolvePoolForExecution').mockRejectedValueOnce(
			error,
		);

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrowError(error);

		expect(processError).toHaveBeenCalledWith(
			error,
			expect.any(Date),
			data.executionMode,
			'1',
			expect.anything(),
			undefined,
			'startFailed',
		);
		expect(addJob).not.toHaveBeenCalled();
	});

	it('should include restartExecutionId in job data when provided', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
		vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			pushRef: 'push-ref',
			streamingEnabled: true,
			callerAwaitsOutcome: 'response',
		});
		const error = new Error('stop for test purposes');

		// mock a rejection to stop execution flow before we create the PCancelable promise,
		// so that Vitest does not move on to tear down the suite until the PCancelable settles
		addJob.mockRejectedValueOnce(error);

		const restartExecutionId = 'restart-execution-id';

		await expect(
			// @ts-expect-error Private method
			runner.enqueueExecution('1', 'workflow-xyz', data, false, false, restartExecutionId),
		).rejects.toThrowError(error);

		expect(addJob).toHaveBeenCalledWith(
			expect.objectContaining({
				workflowId: 'workflow-xyz',
				executionId: '1',
				restartExecutionId,
				callerAwaitsOutcome: 'response',
			}),
			expect.any(Object),
		);
	});

	it.each([
		{ encryptedRunnerIdentity: 'encrypted-identity-blob' },
		{ mcpToolInput: { method: 'tools/call', headers: { 'x-user-id': 'user-1' } } },
	])('should carry %o into job data', async (processData) => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
		vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			...processData,
		});
		const error = new Error('stop for test purposes');

		// mock a rejection to stop execution flow before we create the PCancelable promise,
		// so that Vitest does not move on to tear down the suite until the PCancelable settles
		addJob.mockRejectedValueOnce(error);

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrowError(error);

		expect(addJob).toHaveBeenCalledWith(expect.objectContaining(processData), expect.any(Object));
	});

	it('enqueues the user of the pushRef with the job', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValue();
		vi.spyOn(runner, 'processError').mockResolvedValue();
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			executionMode: 'trigger',
			pushRef: 'push-ref',
			pushRefUserId: undefined,
			userId: 'editor',
		});
		const error = new Error('stop for test purposes');
		addJob.mockRejectedValueOnce(error);

		// @ts-expect-error Private method
		await expect(runner.enqueueExecution('1', 'workflow-xyz', data)).rejects.toThrowError(error);

		expect(addJob).toHaveBeenCalledWith(
			expect.objectContaining({ pushRefUserId: 'editor' }),
			expect.any(Object),
		);
	});

	it('excludes the execution from getRunningExecutionIds once enqueued', async () => {
		const workflow = await createWorkflow({}, owner);
		const activeExecutions = Container.get(ActiveExecutions);
		const data: IWorkflowExecutionDataProcess = {
			executionMode: 'trigger',
			workflowData: workflow,
		};
		const executionId = await activeExecutions.addNewRun(data, await admissionFor(workflow.id));

		const job = mock<Job>({ id: '1', data: { executionId, workflowId: workflow.id } });
		addJob.mockResolvedValueOnce(job);
		waitForJob.mockReturnValueOnce(new Promise(() => {}));

		// @ts-expect-error Private method
		await runner.enqueueExecution(executionId, workflow.id, data);

		expect(activeExecutions.getRunningExecutionIds()).not.toContain(executionId);
	});
});

describe('workflow timeout with startedAt', () => {
	let mockSetTimeout: MockInstance;
	let recordedTimeout: number | undefined = undefined;

	beforeEach(() => {
		mockSetTimeout = vi.spyOn(global, 'setTimeout').mockImplementation((_fn, timeout) => {
			// There can be multiple calls to setTimeout with 60000ms, these happen
			// when accessing the database, we only capture the first one not equal to 60000ms
			if (timeout !== 60000) {
				recordedTimeout = timeout; // Capture the timeout value for assertions
			}
			return {} as NodeJS.Timeout;
		});
	});

	it('should calculate timeout based on startedAt date when provided', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		const mockStopExecution = vi.spyOn(activeExecutions, 'stopExecution');

		// Mock config to return a workflow timeout of 10 seconds
		Container.get(GlobalConfig).executions.timeout = 10;

		const startedAt = new Date(Date.now() - 5000); // 5 seconds ago
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: {
				nodes: [],
				staticData: {},
				settings: { executionTimeout: 10 }, // 10 seconds timeout
			},
			executionData: undefined,
			executionMode: 'webhook',
			startedAt,
		});

		const mockHooks = mock<core.ExecutionLifecycleHooks>();
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(mockHooks);

		const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(mockAdditionalData);

		const manualExecutionService = Container.get(ManualExecutionService);
		vi.spyOn(manualExecutionService, 'runManually').mockReturnValue(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		// ACT
		await runner.run(data);

		// ASSERT
		// The timeout should be adjusted: 10 seconds - 5 seconds elapsed = ~5 seconds remaining
		expect(mockSetTimeout).toHaveBeenCalledWith(expect.any(Function), expect.any(Number));

		// Should be approximately 5000ms (5 seconds remaining), allowing for timing differences
		expect(recordedTimeout).toBeLessThan(6000);
		expect(recordedTimeout).toBeGreaterThan(4000);

		recordedTimeout = undefined; // Reset for next test

		// Execution should not be stopped immediately
		expect(mockStopExecution).not.toHaveBeenCalled();
	});

	it('should stop execution immediately when timeout has already elapsed', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		const mockStopExecution = vi.spyOn(activeExecutions, 'stopExecution');

		// Mock config to return a workflow timeout of 10 seconds
		Container.get(GlobalConfig).executions.timeout = 10;

		const startedAt = new Date(Date.now() - 15000); // 15 seconds ago (timeout already elapsed)
		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: {
				nodes: [],
				staticData: {},
				settings: { executionTimeout: 10 }, // 10 seconds timeout
			},
			executionData: undefined,
			executionMode: 'webhook',
			startedAt,
		});

		const mockHooks = mock<core.ExecutionLifecycleHooks>();
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(mockHooks);

		const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(mockAdditionalData);

		const manualExecutionService = Container.get(ManualExecutionService);
		vi.spyOn(manualExecutionService, 'runManually').mockReturnValue(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		// ACT
		await runner.run(data);

		// ASSERT
		// The execution should be stopped immediately because the timeout has already elapsed
		expect(mockStopExecution).toHaveBeenCalledWith('1', expect.any(TimeoutExecutionCancelledError));
	});

	it('should use original timeout logic when startedAt is not provided', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		const mockStopExecution = vi.spyOn(activeExecutions, 'stopExecution');

		// Mock config to return a workflow timeout of 10 seconds
		Container.get(GlobalConfig).executions.timeout = 10;

		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: {
				nodes: [],
				staticData: {},
				settings: { executionTimeout: 10 }, // 10 seconds timeout
			},
			executionData: undefined,
			executionMode: 'webhook',
			// No startedAt provided
		});

		const mockHooks = mock<core.ExecutionLifecycleHooks>();
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(mockHooks);

		const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(mockAdditionalData);

		const manualExecutionService = Container.get(ManualExecutionService);
		vi.spyOn(manualExecutionService, 'runManually').mockReturnValue(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		// ACT
		await runner.run(data);

		// ASSERT
		// The execution should not be stopped immediately (original timeout logic)
		expect(mockStopExecution).not.toHaveBeenCalled();
	});

	it('should call stopExecution when the timeout callback is executed', async () => {
		// ARRANGE
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		const mockStopExecution = vi.spyOn(activeExecutions, 'stopExecution');

		// Mock config to return a workflow timeout of 10 seconds
		Container.get(GlobalConfig).executions.timeout = 10;

		let timeoutCallback: (() => void) | undefined;
		vi.spyOn(global, 'setTimeout').mockImplementation((fn) => {
			if (typeof fn === 'function') {
				timeoutCallback = fn;
			}
			return {} as NodeJS.Timeout;
		});

		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: {
				nodes: [],
				staticData: {},
				settings: { executionTimeout: 10 }, // 10 seconds timeout
			},
			executionData: undefined,
			executionMode: 'webhook',
		});

		const mockHooks = mock<core.ExecutionLifecycleHooks>();
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(mockHooks);

		const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(mockAdditionalData);

		const manualExecutionService = Container.get(ManualExecutionService);
		vi.spyOn(manualExecutionService, 'runManually').mockReturnValue(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		// ACT
		await runner.run(data);

		// Execute the timeout callback
		expect(timeoutCallback).toBeDefined();
		timeoutCallback!();

		// ASSERT
		// The execution should be stopped when the timeout callback is executed
		expect(mockStopExecution).toHaveBeenCalledWith('1', expect.any(TimeoutExecutionCancelledError));
	});
});

describe('needsFullExecutionData', () => {
	it('should return true when forceFullExecutionData is true', () => {
		// @ts-expect-error Private method
		const result = runner.needsFullExecutionData('evaluation', 'exec-id', true);

		expect(result).toBe(true);
	});

	it('should return false when forceFullExecutionData is undefined and mode is not integrated', () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'getResponseMode').mockReturnValue('responseNode');

		// @ts-expect-error Private method
		const result = runner.needsFullExecutionData('webhook', 'exec-id', undefined);

		expect(result).toBe(false);
	});

	it('should return true when mode is integrated', () => {
		// @ts-expect-error Private method
		const result = runner.needsFullExecutionData('integrated', 'exec-id', undefined);

		expect(result).toBe(true);
	});
});

describe('pre-persist context establishment', () => {
	const callOrder: string[] = [];
	let establishSpy: MockInstance;
	let addSpy: Mock<(data: IWorkflowExecutionDataProcess) => Promise<string>>;
	let registrationSpies: MockInstance[];
	let gateSpy: MockInstance | undefined;
	let capturedAddData: IWorkflowExecutionDataProcess | undefined;

	const buildRunData = (
		executionData: IRunExecutionData | undefined,
		executionMode: WorkflowExecuteMode = 'webhook',
	): IWorkflowExecutionDataProcess =>
		mock<IWorkflowExecutionDataProcess>({
			executionMode,
			workflowData: {
				id: 'wf-1',
				name: 'Test',
				nodes: [],
				connections: {},
				settings: undefined,
				staticData: {},
			},
			executionData,
			userId: 'u1',
		});

	const buildExecutionDataWithHeader = (): IRunExecutionData =>
		createRunExecutionData({
			executionData: {
				contextData: {},
				nodeExecutionStack: [
					{
						node: {
							id: 'n1',
							name: 'Webhook',
							type: 'n8n-nodes-base.webhook',
							typeVersion: 2,
							position: [0, 0],
							parameters: {},
						},
						data: {
							main: [[{ json: { headers: { authorization: 'Bearer eyJtest' } } }]],
						},
						source: null,
					},
				],
				metadata: {},
				waitingExecution: {},
				waitingExecutionSource: {},
			},
		});

	beforeEach(() => {
		callOrder.length = 0;
		capturedAddData = undefined;

		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValue({ personalCredentialsCount: 0 });

		establishSpy = vi
			.spyOn(core, 'establishExecutionContext')
			.mockImplementation(async (_workflow, runExecutionData) => {
				callOrder.push('establishExecutionContext');
				// Simulate real behaviour: mask header, set runtimeData.
				const stack = runExecutionData.executionData?.nodeExecutionStack;
				const item = stack?.[0]?.data?.main?.[0]?.[0];
				const headers = item && (item.json as { headers?: Record<string, string> }).headers;
				if (headers && typeof headers.authorization === 'string') {
					headers.authorization = '**********';
				}
				if (runExecutionData.executionData) {
					(runExecutionData.executionData as { runtimeData?: unknown }).runtimeData = {
						version: 1,
						establishedAt: Date.now(),
						source: 'webhook',
					};
				}
			});

		const activeExecutions = Container.get(ActiveExecutions);
		addSpy = vi.fn(async (data: IWorkflowExecutionDataProcess) => {
			capturedAddData = data;
			callOrder.push('activeExecutions.add');
			throw new Error('short-circuit for test');
		});
		const register = async (data: IWorkflowExecutionDataProcess) => await addSpy(data);
		registrationSpies = [
			vi.spyOn(activeExecutions, 'addNewRun').mockImplementation(register),
			vi.spyOn(activeExecutions, 'addExistingRun').mockImplementation(register),
			vi.spyOn(activeExecutions, 'addFailedStart').mockImplementation(register),
		];
	});

	afterEach(() => {
		establishSpy.mockRestore();
		for (const spy of registrationSpies) spy.mockRestore();
		gateSpy?.mockRestore();
		gateSpy = undefined;
	});

	it('calls establishExecutionContext before activeExecutions.add', async () => {
		const data = buildRunData(buildExecutionDataWithHeader());

		await expect(runner.run(data)).rejects.toThrow('short-circuit for test');

		expect(callOrder).toEqual(['establishExecutionContext', 'activeExecutions.add']);
	});

	it('passes masked executionData to activeExecutions.add', async () => {
		const data = buildRunData(buildExecutionDataWithHeader());

		await expect(runner.run(data)).rejects.toThrow('short-circuit for test');

		expect(capturedAddData).toBeDefined();
		const stack = capturedAddData!.executionData!.executionData!.nodeExecutionStack;
		expect(stack[0].data.main[0]![0].json).toMatchObject({
			headers: { authorization: '**********' },
		});
		expect(capturedAddData!.executionData!.executionData!.runtimeData).toBeDefined();
	});

	it('does not clear the change flag of the static data the caller has written to', async () => {
		// A webhook writes node static data through its own Workflow, which marks the
		// shared object as changed. That flag is what makes the caller save the write
		// after run() returns, so establishing the context must leave it set.
		const staticData: IDataObject = {};
		ObservableObject.create(staticData).count = 1;
		expect((staticData as unknown as IObservableObject).__dataChanged).toBe(true);

		const data = buildRunData(buildExecutionDataWithHeader());
		data.workflowData.staticData = staticData;

		await expect(runner.run(data)).rejects.toThrow('short-circuit for test');

		expect((staticData as unknown as IObservableObject).__dataChanged).toBe(true);
	});

	it('does not persist when preExecute blocks the run', async () => {
		const workflowPreExecute = Container.get(WorkflowPreExecute);
		gateSpy = vi.spyOn(workflowPreExecute, 'run').mockRejectedValue(new Error('blocked'));

		const data = buildRunData(buildExecutionDataWithHeader());

		await expect(runner.run(data)).rejects.toThrow('blocked');

		expect(addSpy).not.toHaveBeenCalled();
	});

	it('passes the project id and type of the run to preExecute', async () => {
		const workflowPreExecute = Container.get(WorkflowPreExecute);
		gateSpy = vi.spyOn(workflowPreExecute, 'run').mockRejectedValue(new Error('blocked'));

		const data = buildRunData(buildExecutionDataWithHeader());
		data.projectId = 'project-1';
		data.projectType = 'personal';

		await expect(runner.run(data)).rejects.toThrow('blocked');

		expect(gateSpy.mock.calls[0][4]).toBe('project-1');
		expect(gateSpy.mock.calls[0][5]).toBe('personal');
	});

	it('passes no project id or type to preExecute on an error workflow run', async () => {
		const workflowPreExecute = Container.get(WorkflowPreExecute);
		gateSpy = vi.spyOn(workflowPreExecute, 'run').mockRejectedValue(new Error('blocked'));

		const data = buildRunData(buildExecutionDataWithHeader(), 'error');
		data.projectId = 'project-1';
		data.projectType = 'personal';

		await expect(runner.run(data)).rejects.toThrow('blocked');

		expect(gateSpy.mock.calls[0][4]).toBeUndefined();
		expect(gateSpy.mock.calls[0][5]).toBeUndefined();
	});

	it('does not run preExecute when credential authorization fails', async () => {
		const unauthorized = new Error('unauthorized');
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockRejectedValueOnce(unauthorized);

		addSpy.mockReset();
		addSpy.mockResolvedValue('exec-1');
		const failExecution = vi.spyOn(runner, 'failExecution').mockResolvedValueOnce();

		const workflowPreExecute = Container.get(WorkflowPreExecute);
		gateSpy = vi.spyOn(workflowPreExecute, 'run');

		const data = buildRunData(buildExecutionDataWithHeader());

		await expect(runner.run(data)).resolves.toBe('exec-1');

		expect(gateSpy).not.toHaveBeenCalled();
		expect(Container.get(ActiveExecutions).addFailedStart).toHaveBeenCalledWith(data);
		expect(Container.get(ActiveExecutions).addNewRun).not.toHaveBeenCalled();
		expect(failExecution).toHaveBeenCalledWith(
			data,
			'exec-1',
			unauthorized,
			'credentialAccess',
			undefined,
			undefined,
		);
	});

	it('flags the run as failed before start when credential authorization fails', async () => {
		vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockRejectedValueOnce(
			new Error('unauthorized'),
		);
		addSpy.mockReset();
		addSpy.mockResolvedValue('exec-1');
		const runHook = vi.fn().mockResolvedValue(undefined);
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValueOnce(
			mock<core.ExecutionLifecycleHooks>({ runHook }),
		);
		vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution').mockReturnValue();

		await runner.run(buildRunData(buildExecutionDataWithHeader()));

		const [, [run]] = runHook.mock.calls.find(([name]) => name === 'workflowExecuteAfter') as [
			string,
			[IRun],
		];
		expect(run.data.resultData.failedBeforeStart).toBe('credentialAccess');
	});

	it('skips the preExecute gate when claiming an existing execution', async () => {
		const workflowPreExecute = Container.get(WorkflowPreExecute);
		gateSpy = vi.spyOn(workflowPreExecute, 'run');

		const data = buildRunData(buildExecutionDataWithHeader());

		await expect(
			runner.run(data, undefined, undefined, { executionId: 'e1', expectedStatus: 'waiting' }),
		).rejects.toThrow('short-circuit for test');

		expect(gateSpy).not.toHaveBeenCalled();
		expect(Container.get(ActiveExecutions).addExistingRun).toHaveBeenCalled();
	});

	it('skips establishExecutionContext when data.executionData is undefined', async () => {
		const data = buildRunData(undefined);

		await expect(runner.run(data)).rejects.toThrow('short-circuit for test');

		expect(establishSpy).not.toHaveBeenCalled();
		expect(callOrder).toEqual(['activeExecutions.add']);
	});

	it('skips establishExecutionContext when nodeExecutionStack has not been populated yet', async () => {
		// Queue mode creates
		// the outer IRunExecutionData with `executionData: null`, which
		// `createRunExecutionData` normalises to an object whose inner
		// `.executionData` is undefined. The worker establishes context
		// later, once it populates the trigger-item stack.
		const data = buildRunData(createRunExecutionData({ executionData: null }), 'manual');

		await expect(runner.run(data)).rejects.toThrow('short-circuit for test');

		expect(establishSpy).not.toHaveBeenCalled();
		expect(callOrder).toEqual(['activeExecutions.add']);
	});

	describe('when establishExecutionContext throws', () => {
		const lifecycleRunHook = vi.fn().mockResolvedValue(undefined);
		const responseReject = vi.fn();

		beforeEach(() => {
			establishSpy.mockReset();
			establishSpy.mockImplementation(async () => {
				callOrder.push('establishExecutionContext');
				throw new Error('hook augmentation failed');
			});

			addSpy.mockReset();
			addSpy.mockImplementation(async (data: IWorkflowExecutionDataProcess) => {
				capturedAddData = data;
				callOrder.push('activeExecutions.add');
				return 'exec-1';
			});

			lifecycleRunHook.mockClear();
			responseReject.mockClear();
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(
				mock<core.ExecutionLifecycleHooks>({ runHook: lifecycleRunHook }),
			);
			vi.spyOn(Container.get(ActiveExecutions), 'finalizeExecution').mockReturnValue();
		});

		it('clears the trigger-item stack so raw headers do not get persisted', async () => {
			const data = buildRunData(buildExecutionDataWithHeader());

			await runner.run(
				data,
				undefined,
				undefined,
				undefined,
				mock<IDeferredPromise<IExecuteResponsePromiseData>>({ reject: responseReject }),
			);

			expect(capturedAddData?.executionData?.executionData?.nodeExecutionStack).toEqual([]);
		});

		it('creates a failed-execution record and rejects the responsePromise', async () => {
			const data = buildRunData(buildExecutionDataWithHeader());

			const executionId = await runner.run(
				data,
				undefined,
				undefined,
				undefined,
				mock<IDeferredPromise<IExecuteResponsePromiseData>>({ reject: responseReject }),
			);

			expect(executionId).toBe('exec-1');
			expect(lifecycleRunHook).toHaveBeenCalledWith('workflowExecuteBefore', [
				undefined,
				data.executionData,
			]);
			expect(lifecycleRunHook).toHaveBeenCalledWith('workflowExecuteAfter', [expect.any(Object)]);
			expect(responseReject).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'hook augmentation failed' }),
			);
		});

		it('does not run preExecute when context establishment failed', async () => {
			const workflowPreExecute = Container.get(WorkflowPreExecute);
			gateSpy = vi.spyOn(workflowPreExecute, 'run');

			const data = buildRunData(buildExecutionDataWithHeader());

			await runner.run(data);

			expect(gateSpy).not.toHaveBeenCalled();
			expect(Container.get(ActiveExecutions).addFailedStart).toHaveBeenCalledWith(data);
		});

		const finishedRun = () => {
			const call = lifecycleRunHook.mock.calls.find(([name]) => name === 'workflowExecuteAfter');
			return (call?.[1] as [IRun])[0];
		};

		it('flags the failed run as failed before start', async () => {
			await runner.run(buildRunData(buildExecutionDataWithHeader()));

			expect(finishedRun().data.resultData.failedBeforeStart).toBe('contextHook');
		});

		const withEarlierRunData = () => {
			const executionData = buildExecutionDataWithHeader();
			executionData.resultData.runData = {
				Earlier: [{ startTime: 0, executionIndex: 0, executionTime: 0, source: [] }],
			};
			return executionData;
		};

		it('flags a retry that carries the run data of the original execution', async () => {
			await runner.run(buildRunData(withEarlierRunData(), 'retry'));

			expect(finishedRun().data.resultData.failedBeforeStart).toBe('contextHook');
		});

		it('flags a claimed new execution', async () => {
			await runner.run(buildRunData(buildExecutionDataWithHeader()), undefined, undefined, {
				executionId: 'exec-1',
				expectedStatus: 'new',
			});

			expect(finishedRun().data.resultData.failedBeforeStart).toBe('contextHook');
		});

		it('does not flag a resumed run whose nodes ran before it waited', async () => {
			await runner.run(buildRunData(withEarlierRunData()), undefined, undefined, {
				executionId: 'exec-1',
				expectedStatus: 'waiting',
			});

			expect(finishedRun().data.resultData.failedBeforeStart).toBeUndefined();
		});
	});
});

describe('streaming functionality', () => {
	type StreamingResponse = Response & { flush: () => void };

	afterEach(() => {
		vi.useRealTimers();
	});

	it('should setup a v1 heartbeat interval and sendChunk handler when streaming is enabled', async () => {
		// ARRANGE
		vi.useFakeTimers();
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'addNewRun').mockResolvedValue('1');
		vi.spyOn(activeExecutions, 'attachWorkflowExecution').mockReturnValueOnce();
		vi.spyOn(activeExecutions, 'getPostExecutePromise').mockReturnValue(new Promise(() => {}));
		const permissionChecker = Container.get(CredentialsPermissionChecker);
		vi.spyOn(permissionChecker, 'check').mockResolvedValueOnce({ personalCredentialsCount: 0 });

		const mockResponse = mock<StreamingResponse>({ writableEnded: false });
		const mockSetInterval = vi.spyOn(global, 'setInterval');

		const data = mock<IWorkflowExecutionDataProcess>({
			workflowData: { nodes: [], staticData: {} },
			executionData: undefined,
			executionMode: 'webhook',
			streamingEnabled: true,
			httpResponse: mockResponse,
		});

		const mockHooks = mock<core.ExecutionLifecycleHooks>();
		vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForRegularMain').mockReturnValue(mockHooks);

		const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(mockAdditionalData);

		const manualExecutionService = Container.get(ManualExecutionService);
		vi.spyOn(manualExecutionService, 'runManually').mockReturnValue(
			new PCancelable(() => {
				return mock<IRun>();
			}),
		);

		// ACT
		await runner.run(data);

		// ASSERT
		// Heartbeat interval is set up in run() before queue/local decision
		expect(mockSetInterval).toHaveBeenCalledWith(expect.any(Function), 30_000);
		// sendChunk handler is still registered on lifecycle hooks
		expect(mockHooks.addHandler).toHaveBeenCalledWith('sendChunk', expect.any(Function));

		const sendChunk = mockHooks.addHandler.mock.calls.find(([name]) => name === 'sendChunk')?.[1] as
			| core.ExecutionLifecycleHooks['handlers']['sendChunk'][number]
			| undefined;
		const chunk = createErrorChunk('The run failed', 'node-1', 'Webhook');
		await sendChunk?.call(mockHooks, chunk);
		expect(mockResponse.write).toHaveBeenCalledWith(`${JSON.stringify(chunk)}\n`);
		expect(mockResponse.flush).toHaveBeenCalled();

		const closeHandler = mockResponse.once.mock.calls.find(([event]) => event === 'close')?.[1];
		closeHandler?.();
		mockSetInterval.mockRestore();
	});

	it('does not manage the response lifecycle for a v2 run', async () => {
		const dispatcher = Container.get(EngineV2Dispatcher);
		vi.spyOn(dispatcher, 'routesToEngineV2').mockReturnValueOnce(true);
		vi.spyOn(dispatcher, 'start').mockResolvedValueOnce('dp-uuid');
		const setIntervalSpy = vi.spyOn(global, 'setInterval');

		await runner.run(
			mock<IWorkflowExecutionDataProcess>({
				streamingEnabled: true,
				httpResponse: mock<StreamingResponse>({ writableEnded: false }),
			}),
		);

		expect(setIntervalSpy).not.toHaveBeenCalled();
	});
});
