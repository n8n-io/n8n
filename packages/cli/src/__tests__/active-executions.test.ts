import { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { ExecutionsConfig } from '@n8n/config';
import type { GlobalConfig } from '@n8n/config';
import type { ExecutionRepository } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import type { Response } from 'express';
import type { InstanceSettings } from 'n8n-core';
import type {
	ExecutionStatus,
	IExecuteResponsePromiseData,
	IRun,
	IWorkflowExecutionDataProcess,
	StructuredChunk,
} from 'n8n-workflow';
import {
	createEmptyRunExecutionData,
	ManualExecutionCancelledError,
	SystemShutdownExecutionCancelledError,
} from 'n8n-workflow';
import PCancelable from 'p-cancelable';
import { v4 as uuid } from 'uuid';
import type { Mock } from 'vitest';
import { captor, mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ConcurrencyCapacityReservation } from '@/concurrency/concurrency-capacity-reservation';
import { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import type { UnsavedManualExecutionService } from '@/execution-lifecycle/unsaved-manual-execution.service';
import type { ExecutionCancelService } from '@/executions/execution-cancel.service';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { License } from '@/license';
import { ProductionHold } from '@/memory-guard/production-hold';
import type { Telemetry } from '@/telemetry';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn(),
}));

const FAKE_EXECUTION_ID = '15';
const FAKE_SECOND_EXECUTION_ID = '20';

const logger = mock<Logger>();
const executionRepository = mock<ExecutionRepository>();
const executionCancelService = mock<ExecutionCancelService>();
const executionPersistence = mock<ExecutionPersistence>();
const instanceSettings = mock<InstanceSettings>({ isWorker: false });
const unsavedManualExecutionService = mock<UnsavedManualExecutionService>();

const concurrencyControl = mockInstance(ConcurrencyControlService, {
	// @ts-expect-error Private property
	isEnabled: false,
});

const executionsConfig = mockInstance(ExecutionsConfig, {
	mode: 'regular',
	onReceivedWebhookQueueLimit: 10000,
});

const flushPromises = async () => await new Promise(setImmediate);

describe('ActiveExecutions', () => {
	const admission = mock<PolicyCleared<'executionAdmission'>>();
	let activeExecutions: ActiveExecutions;
	let responsePromise: IDeferredPromise<IExecuteResponsePromiseData>;
	let workflowExecution: PCancelable<IRun>;
	let postExecutePromise: Promise<IRun | undefined>;

	const fullRunData: IRun = {
		data: createEmptyRunExecutionData(),
		mode: 'manual',
		startedAt: new Date(),
		status: 'new',
		storedAt: 'db',
	};

	const executionData: IWorkflowExecutionDataProcess = {
		executionMode: 'manual',
		workflowData: {
			id: '123',
			name: 'Test workflow 1',
			active: false,
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date(),
			updatedAt: new Date(),
			nodes: [],
			connections: {},
		},
		userId: uuid(),
	};

	const webhookExecutionData: IWorkflowExecutionDataProcess = {
		...executionData,
		executionMode: 'webhook',
	};

	const buildProductionConcurrencyControl = (
		productionLimit: number,
		productionHold = new ProductionHold(mock<EventService>()),
	) =>
		new ConcurrencyControlService(
			mockLogger(),
			mock(),
			mock<Telemetry>(),
			mock<EventService>(),
			mock<GlobalConfig>({
				executions: {
					mode: 'regular',
					concurrency: { productionLimit, evaluationLimit: -1 },
				},
				deployment: { type: 'default' },
			}),
			mock<License>(),
			productionHold,
		);

	beforeEach(() => {
		executionPersistence.createForAdmittedRun.mockReset();
		executionRepository.updateExistingExecution.mockReset();
		executionRepository.setRunning.mockReset();
		concurrencyControl.throttle.mockReset();
		concurrencyControl.release.mockReset();
		concurrencyControl.disable.mockReset();
		concurrencyControl.removeAll.mockReset();

		activeExecutions = new ActiveExecutions(
			logger,
			executionRepository,
			executionPersistence,
			concurrencyControl,
			mock(),
			executionsConfig,
			instanceSettings,
			unsavedManualExecutionService,
			executionCancelService,
		);

		executionCancelService.markAsCanceled.mockResolvedValue({
			canceled: [],
			recorded: Promise.resolve(),
		});
		executionPersistence.createForAdmittedRun.mockResolvedValue(FAKE_EXECUTION_ID);
		executionPersistence.updateExistingExecution.mockResolvedValue(true);
		executionRepository.setRunning.mockResolvedValue(new Date());

		workflowExecution = new PCancelable<IRun>((resolve) => resolve());
		workflowExecution.cancel = vi.fn();
		responsePromise = mock<IDeferredPromise<IExecuteResponsePromiseData>>();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	test('Should initialize activeExecutions with empty list', () => {
		expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
	});

	test('Should add execution to active execution list', async () => {
		const executionId = await activeExecutions.addNewRun(executionData, admission);

		expect(executionId).toBe(FAKE_EXECUTION_ID);
		expect(activeExecutions.getActiveExecutions()).toHaveLength(1);
		expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledTimes(1);
		expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(0);
	});

	test('should report execution and response mode counts until execution cleanup', async () => {
		expect(activeExecutions.getDiagnosticCounts()).toEqual({ executions: 0, responseModes: 0 });

		const executionId = await activeExecutions.addNewRun(executionData, admission);
		activeExecutions.setResponseMode(executionId, 'lastNode');
		expect(activeExecutions.getDiagnosticCounts()).toEqual({ executions: 1, responseModes: 1 });

		const completed = activeExecutions.getPostExecutePromise(executionId);
		activeExecutions.finalizeExecution(executionId);
		await completed;
		expect(activeExecutions.getDiagnosticCounts()).toEqual({ executions: 0, responseModes: 0 });
	});

	test('Should create the row of a failed start without a token', async () => {
		executionPersistence.createRecordWithoutRun.mockResolvedValue(FAKE_EXECUTION_ID);

		const executionId = await activeExecutions.addFailedStart(executionData);

		expect(executionId).toBe(FAKE_EXECUTION_ID);
		expect(executionPersistence.createRecordWithoutRun).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'new' }),
			{},
			expect.anything(),
		);
		expect(executionPersistence.createForAdmittedRun).not.toHaveBeenCalled();
	});

	test('Should update execution if add is called with execution ID', async () => {
		const executionId = await activeExecutions.addExistingRun(executionData, {
			executionId: FAKE_SECOND_EXECUTION_ID,
			expectedStatus: 'waiting',
		});

		expect(executionId).toBe(FAKE_SECOND_EXECUTION_ID);
		expect(activeExecutions.getActiveExecutions()).toHaveLength(1);
		expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledTimes(0);
		expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
	});

	// CAT-3862: the claim used to be hardcoded to `waiting`, so an execution
	// enqueued before a restart (status `new`) could never be claimed.
	test.each(['waiting', 'new'] as const)(
		'Should only claim an existing execution while it is still in status %s',
		async (expectedStatus) => {
			await activeExecutions.addExistingRun(executionData, {
				executionId: FAKE_SECOND_EXECUTION_ID,
				expectedStatus,
			});

			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
				FAKE_SECOND_EXECUTION_ID,
				expect.objectContaining({
					id: FAKE_SECOND_EXECUTION_ID,
					status: 'running',
					resumeAttempts: 0,
				}),
				{ requireStatus: expectedStatus },
			);
		},
	);

	test('Should set startedAt without overwriting an existing value when claiming an enqueued execution', async () => {
		await activeExecutions.addExistingRun(executionData, {
			executionId: FAKE_SECOND_EXECUTION_ID,
			expectedStatus: 'new',
		});

		expect(executionRepository.setRunning).toHaveBeenCalledWith(FAKE_SECOND_EXECUTION_ID);
		const update = executionPersistence.updateExistingExecution.mock.calls[0][1];
		expect(update).not.toHaveProperty('startedAt');
	});

	test('Should preserve startedAt when resuming a waiting execution', async () => {
		await activeExecutions.addExistingRun(executionData, {
			executionId: FAKE_SECOND_EXECUTION_ID,
			expectedStatus: 'waiting',
		});

		expect(executionRepository.setRunning).not.toHaveBeenCalled();
		const update = executionPersistence.updateExistingExecution.mock.calls[0][1];
		expect(update).not.toHaveProperty('startedAt');
	});

	test('Should forward deduplicationKey to executionPersistence.createForAdmittedRun', async () => {
		const executionDataWithKey: IWorkflowExecutionDataProcess = {
			...executionData,
			deduplicationKey: 'wf-1:node-1:1700000000000',
		};

		await activeExecutions.addNewRun(executionDataWithKey, admission);

		expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledWith(
			expect.objectContaining({
				deduplicationKey: 'wf-1:node-1:1700000000000',
			}),
			{ policyCleared: admission },
			{ source: undefined },
		);
	});

	test('Should pass onInserted to executionPersistence.createForAdmittedRun', async () => {
		const onInserted = vi.fn();

		await activeExecutions.addNewRun(executionData, admission, onInserted);

		expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledWith(
			expect.anything(),
			{ policyCleared: admission },
			{ source: undefined, onInserted },
		);
	});

	test('Should pass the run source to executionPersistence.createForAdmittedRun for the ledger', async () => {
		await activeExecutions.addNewRun({ ...executionData, source: 'instance_ai' }, admission);

		expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledWith(
			expect.anything(),
			{ policyCleared: admission },
			{
				source: 'instance_ai',
			},
		);
	});

	test.each([
		['passes the owner project', 'trigger', 'project-1'],
		['passes no project for an error workflow run', 'error', undefined],
	] as const)(
		'%s to executionPersistence.createForAdmittedRun',
		async (_case, executionMode, expected) => {
			await activeExecutions.addNewRun(
				{ ...executionData, executionMode, projectId: 'project-1' },
				admission,
			);

			expect(executionPersistence.createForAdmittedRun.mock.calls[0][2]?.projectId).toBe(expected);
		},
	);

	const startedByIdOfCall = () =>
		executionPersistence.createForAdmittedRun.mock.calls[0][0].startedById;

	test.each(['manual', 'chat', 'retry', 'evaluation'] as const)(
		'Should store the user who starts a %s execution',
		async (executionMode) => {
			await activeExecutions.addNewRun({ ...executionData, executionMode }, admission);

			expect(startedByIdOfCall()).toBe(executionData.userId);
		},
	);

	// For these modes, `userId` can be the user who published the workflow.
	test.each(['trigger', 'webhook'] as const)(
		'Should store no account for a %s execution',
		async (executionMode) => {
			await activeExecutions.addNewRun({ ...executionData, executionMode }, admission);

			expect(startedByIdOfCall()).toBeNull();
		},
	);

	test.each([
		['the caller that a trigger verified', 'webhook'],
		['the visitor of an app', 'integrated'],
	] as const)('Should store %s', async (_case, executionMode) => {
		await activeExecutions.addNewRun(
			{ ...executionData, executionMode, triggerUserId: 'caller-1' },
			admission,
		);

		expect(startedByIdOfCall()).toBe('caller-1');
	});

	const agentToolRunData = (agentServiceAccountId?: string) => {
		const runData = createEmptyRunExecutionData();
		runData.parentAgentRun = {
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: 'thread-1',
			runId: 'run-1',
			toolCallId: 'tool-call-1',
			...(agentServiceAccountId && { agentServiceAccountId }),
		};
		return runData;
	};

	test('Should store the account of the agent whose workflow tool starts an execution', async () => {
		await activeExecutions.addNewRun(
			{
				...executionData,
				executionMode: 'integrated',
				executionData: agentToolRunData('agent-account-1'),
			},
			admission,
		);

		expect(startedByIdOfCall()).toBe('agent-account-1');
	});

	test('Should store no account for an inline agent, which has none, and not the user', async () => {
		await activeExecutions.addNewRun(
			{
				...executionData,
				executionMode: 'integrated',
				triggerUserId: 'caller-1',
				executionData: agentToolRunData(),
			},
			admission,
		);

		expect(startedByIdOfCall()).toBeNull();
	});

	test('Should store the retrier, not the agent, for a retry of an agent tool run', async () => {
		await activeExecutions.addNewRun(
			{
				...executionData,
				executionMode: 'retry',
				executionData: agentToolRunData('agent-account-1'),
			},
			admission,
		);

		expect(startedByIdOfCall()).toBe(executionData.userId);
	});

	const subExecutionRunData = () => {
		const runData = createEmptyRunExecutionData();
		runData.parentExecution = { executionId: 'parent-1', workflowId: 'parent-workflow' };
		return runData;
	};

	test('Should copy who started the parent to a sub-execution', async () => {
		executionRepository.findStartedBy.mockResolvedValueOnce({ startedById: 'agent-account-1' });

		await activeExecutions.addNewRun(
			{ ...executionData, executionMode: 'integrated', executionData: subExecutionRunData() },
			admission,
		);

		expect(executionRepository.findStartedBy).toHaveBeenCalledWith('parent-1');
		expect(startedByIdOfCall()).toBe('agent-account-1');
	});

	test('Should store nobody for a sub-execution whose parent is not found', async () => {
		executionRepository.findStartedBy.mockResolvedValueOnce(null);

		await activeExecutions.addNewRun(
			{ ...executionData, executionMode: 'integrated', executionData: subExecutionRunData() },
			admission,
		);

		expect(startedByIdOfCall()).toBeNull();
	});

	test('Should start a sub-execution with nobody as starter when the parent lookup fails', async () => {
		executionRepository.findStartedBy.mockRejectedValueOnce(new Error('connection lost'));

		const executionId = await activeExecutions.addNewRun(
			{ ...executionData, executionMode: 'integrated', executionData: subExecutionRunData() },
			admission,
		);

		expect(executionId).toBe(FAKE_EXECUTION_ID);
		expect(startedByIdOfCall()).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(
			'Could not find who started the parent execution',
			expect.objectContaining({ parentExecutionId: 'parent-1' }),
		);
	});

	test('Should record the starter of a new execution', async () => {
		await activeExecutions.addNewRun(executionData, admission);

		expect(unsavedManualExecutionService.recordStarter).toHaveBeenCalledWith(
			FAKE_EXECUTION_ID,
			executionData,
		);
	});

	test('Should not record a starter when an execution resumes', async () => {
		await activeExecutions.addExistingRun(executionData, {
			executionId: FAKE_SECOND_EXECUTION_ID,
			expectedStatus: 'waiting',
		});

		expect(unsavedManualExecutionService.recordStarter).not.toHaveBeenCalled();
	});

	test('Should throw ExecutionAlreadyResumingError when another process is resuming execution', async () => {
		// Mock updateExistingExecution to return false (status check failed)
		executionPersistence.updateExistingExecution.mockResolvedValue(false);

		await expect(
			activeExecutions.addExistingRun(executionData, {
				executionId: FAKE_SECOND_EXECUTION_ID,
				expectedStatus: 'waiting',
			}),
		).rejects.toThrow('Execution is already being resumed by another process');

		// Verify execution was NOT added to active executions
		expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
	});

	describe('add capacity release on error', () => {
		test('Should release capacity when updateExistingExecution returns false', async () => {
			// Mock updateExistingExecution to return false (another process is resuming)
			executionPersistence.updateExistingExecution.mockResolvedValue(false);

			await expect(
				activeExecutions.addExistingRun(executionData, {
					executionId: FAKE_SECOND_EXECUTION_ID,
					expectedStatus: 'waiting',
				}),
			).rejects.toThrow('Execution is already being resumed by another process');

			// Verify capacity was reserved and then released
			expect(concurrencyControl.throttle).toHaveBeenCalledWith({
				mode: 'manual',
				executionId: FAKE_SECOND_EXECUTION_ID,
			});
			expect(concurrencyControl.release).toHaveBeenCalledWith({ mode: 'manual' });
		});

		test('Should release capacity when setRunning throws after reserve', async () => {
			const dbError = new Error('Failed to set running status');
			executionRepository.setRunning.mockRejectedValue(dbError);

			await expect(activeExecutions.addNewRun(executionData, admission)).rejects.toThrow(
				'Failed to set running status',
			);

			// Verify capacity was reserved and then released
			expect(concurrencyControl.throttle).toHaveBeenCalledWith({
				mode: 'manual',
				executionId: FAKE_EXECUTION_ID,
			});
			expect(concurrencyControl.release).toHaveBeenCalledWith({ mode: 'manual' });

			// Verify execution was NOT added to active executions
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});
	});

	// TRUST-144: evaluation executions stayed in status 'new' (startedAt
	// null) and never got picked up. The test-runner fan-out already throttles
	// the shared evaluation concurrency queue before launching each case, so a
	// second reservation here consumed a second slot from the same queue for
	// the same case. Once the fan-out filled the queue up to its cap, this
	// nested reservation blocked forever — before `setRunning` ran — leaving
	// the execution stuck at status 'new'.
	describe('evaluation executions do not double-reserve concurrency (TRUST-144)', () => {
		// A real service whose evaluation queue has a single slot, already
		// taken by the test-runner fan-out for this case.
		const buildFullEvalConcurrencyControl = () => {
			const service = new ConcurrencyControlService(
				mockLogger(),
				mock(),
				mock<Telemetry>(),
				mock<EventService>(),
				mock<GlobalConfig>({
					executions: {
						mode: 'regular',
						concurrency: { productionLimit: -1, evaluationLimit: 1 },
					},
					deployment: { type: 'default' },
				}),
				mock<License>(),
				new ProductionHold(mock<EventService>()),
			);
			return service;
		};

		const evalExecutionData: IWorkflowExecutionDataProcess = {
			...executionData,
			executionMode: 'evaluation',
		};

		test('reaches setRunning even when the evaluation queue is full', async () => {
			const realConcurrencyControl = buildFullEvalConcurrencyControl();

			// The fan-out has taken the only evaluation slot for this case.
			await realConcurrencyControl.throttle({
				mode: 'evaluation',
				executionId: 'run-1-case-0',
			});

			const evalActiveExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			let resolvedId: string | undefined;
			const addPromise = evalActiveExecutions.addNewRun(evalExecutionData, admission).then((id) => {
				resolvedId = id;
				return id;
			});

			// If `add` re-reserved a slot it would block here (queue is full).
			await new Promise((resolve) => setImmediate(resolve));

			expect(resolvedId).toBe(FAKE_EXECUTION_ID);
			expect(executionRepository.setRunning).toHaveBeenCalledWith(FAKE_EXECUTION_ID);

			await addPromise;
		});

		test('does not throttle the evaluation queue', async () => {
			const realConcurrencyControl = buildFullEvalConcurrencyControl();
			const throttleSpy = vi.spyOn(realConcurrencyControl, 'throttle');

			const evalActiveExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			await evalActiveExecutions.addNewRun(evalExecutionData, admission);

			expect(throttleSpy).not.toHaveBeenCalled();
		});
	});

	describe('onReceived webhook activation', () => {
		test('returns an execution id immediately and activates in the background', async () => {
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');

			expect(executionId).toBe(FAKE_EXECUTION_ID);
			expect(activeExecutions.getStatus(executionId)).toBe('new');
			expect(executionRepository.setRunning).not.toHaveBeenCalled();

			await activeExecutions.waitForActivation(executionId);

			expect(executionRepository.setRunning).toHaveBeenCalledWith(executionId);
			expect(activeExecutions.getStatus(executionId)).toBe('running');
		});

		test('keeps a second onReceived execution new while production capacity is full', async () => {
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
			await realConcurrencyControl.throttle({ mode: 'webhook', executionId: 'running-webhook' });

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');
			const activationPromise = activeExecutions.waitForActivation(executionId);

			await flushPromises();

			expect(activeExecutions.getActiveExecutions()).toEqual([
				expect.objectContaining({ id: executionId, status: 'new', mode: 'webhook' }),
			]);
			expect(executionRepository.setRunning).not.toHaveBeenCalled();

			realConcurrencyControl.release({ mode: 'webhook' });
			await activationPromise;

			expect(activeExecutions.getStatus(executionId)).toBe('running');
			expect(executionRepository.setRunning).toHaveBeenCalledWith(executionId);
		});

		test('reports queued onReceived executions in getActiveExecutions()', async () => {
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
			await realConcurrencyControl.throttle({ mode: 'webhook', executionId: 'running-webhook' });

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');

			expect(activeExecutions.getActiveExecutions()).toEqual([
				expect.objectContaining({ id: executionId, status: 'new', mode: 'webhook' }),
			]);

			realConcurrencyControl.release({ mode: 'webhook' });
			await activeExecutions.waitForActivation(executionId);
		});

		test('rejects admission when pending onReceived executions reach the configured limit', async () => {
			const queueLimitConfig = mockInstance(ExecutionsConfig, {
				mode: 'regular',
				onReceivedWebhookQueueLimit: 1,
			});
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				queueLimitConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
			await realConcurrencyControl.throttle({ mode: 'webhook', executionId: 'running-webhook' });
			await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');

			await expect(
				activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived'),
			).rejects.toThrow('Too many pending onReceived executions');

			expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledTimes(1);
			expect(activeExecutions.getActiveExecutions()).toHaveLength(1);

			realConcurrencyControl.release({ mode: 'webhook' });
			await activeExecutions.waitForActivation(FAKE_EXECUTION_ID);
		});

		test('rejects admission atomically without creating orphaned DB records (TOCTOU fix)', async () => {
			const queueLimitConfig = mockInstance(ExecutionsConfig, {
				mode: 'regular',
				onReceivedWebhookQueueLimit: 1,
			});
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				queueLimitConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			// First request passes the limit check
			const firstPromise = activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');

			// Second concurrent request should be rejected WITHOUT creating a DB record
			const secondPromise = activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');

			// Wait for both to complete
			const [firstId] = await Promise.allSettled([firstPromise, secondPromise]).then((results) => {
				return results.map((r) => (r.status === 'fulfilled' ? r.value : null)).filter(Boolean);
			});

			// First should succeed
			expect(firstId).toBe(FAKE_EXECUTION_ID);

			// Second should be rejected
			await expect(secondPromise).rejects.toThrow('Too many pending onReceived executions');

			// Only ONE DB record should be created (no orphaned records from TOCTOU)
			expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledTimes(1);

			// Only ONE execution should be in activeExecutions
			expect(activeExecutions.getActiveExecutions()).toHaveLength(1);

			// Clean up
			realConcurrencyControl.release({ mode: 'webhook' });
			if (firstId) {
				await activeExecutions.waitForActivation(firstId);
			}
		});

		test('does not add an execution or release capacity when DB creation fails', async () => {
			executionPersistence.createForAdmittedRun.mockRejectedValueOnce(new Error('create failed'));

			await expect(
				activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived'),
			).rejects.toThrow('create failed');

			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
			expect(concurrencyControl.release).not.toHaveBeenCalled();
		});

		test('cleans up when background reservation fails', async () => {
			const releaseSpy = vi.spyOn(ConcurrencyCapacityReservation.prototype, 'release');
			concurrencyControl.throttle.mockRejectedValueOnce(new Error('reserve failed'));

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');
			void activeExecutions.getPostExecutePromise(executionId).catch(() => {});

			await expect(activeExecutions.waitForActivation(executionId)).rejects.toThrow(
				'reserve failed',
			);
			await flushPromises();

			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
			expect(executionRepository.setRunning).not.toHaveBeenCalled();
			expect(releaseSpy).toHaveBeenCalledTimes(1);
		});

		test('releases capacity once and removes the execution if setRunning fails', async () => {
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			const releaseSpy = vi.spyOn(realConcurrencyControl, 'release');
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
			executionRepository.setRunning.mockRejectedValueOnce(new Error('set running failed'));

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');
			activeExecutions.setResponseMode(executionId, 'onReceived');
			const postExecutePromise = activeExecutions.getPostExecutePromise(executionId);

			await expect(activeExecutions.waitForActivation(executionId)).rejects.toThrow(
				'set running failed',
			);
			await expect(postExecutePromise).rejects.toThrow('set running failed');

			expect(releaseSpy).toHaveBeenCalledTimes(1);
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
			expect(activeExecutions.getResponseMode(executionId)).toBeUndefined();

			const nextExecutionId = 'next-webhook';
			await realConcurrencyControl.throttle({ mode: 'webhook', executionId: nextExecutionId });
			realConcurrencyControl.release({ mode: 'webhook' });
		});

		test('shutdown removes queued onReceived executions before capacity is available', async () => {
			const realConcurrencyControl = buildProductionConcurrencyControl(1);
			const removeAllSpy = vi.spyOn(realConcurrencyControl, 'removeAll');
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
			await realConcurrencyControl.throttle({ mode: 'webhook', executionId: 'running-webhook' });

			const executionId = await activeExecutions.addNewRun(webhookExecutionData, admission, undefined, 'onReceived');
			await flushPromises();
			const activationPromise = activeExecutions.waitForActivation(executionId);
			const activationRejection = activationPromise.catch((error: unknown) => error);

			expect(activeExecutions.getActiveExecutions()).toHaveLength(1);
			await activeExecutions.shutdown();

			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
			expect(removeAllSpy).toHaveBeenCalledWith([]);
			expect(await activationRejection).toBeInstanceOf(SystemShutdownExecutionCancelledError);
		});

		test('shutdown cancels an onReceived execution held by the production memory guard', async () => {
			const productionHold = new ProductionHold(mock<EventService>());
			productionHold.start();
			const realConcurrencyControl = buildProductionConcurrencyControl(1, productionHold);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			const executionId = await activeExecutions.addNewRun(
				webhookExecutionData,
				admission,
				undefined,
				'onReceived',
			);
			await flushPromises();
			const activationRejection = activeExecutions.waitForActivation(executionId).catch((error) => error);

			expect(productionHold.has(executionId)).toBe(true);
			await activeExecutions.shutdown();

			expect(productionHold.has(executionId)).toBe(false);
			expect(await activationRejection).toBeInstanceOf(SystemShutdownExecutionCancelledError);
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('stop cancels an onReceived execution held by the production memory guard', async () => {
			const productionHold = new ProductionHold(mock<EventService>());
			productionHold.start();
			const realConcurrencyControl = buildProductionConcurrencyControl(1, productionHold);
			activeExecutions = new ActiveExecutions(
				mock(),
				executionRepository,
				executionPersistence,
				realConcurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			const executionId = await activeExecutions.addNewRun(
				webhookExecutionData,
				admission,
				undefined,
				'onReceived',
			);
			await flushPromises();
			const activationRejection = activeExecutions.waitForActivation(executionId).catch((error) => error);
			const postExecutePromise = activeExecutions.getPostExecutePromise(executionId);

			activeExecutions.stopExecution(executionId, new ManualExecutionCancelledError(executionId));

			expect(productionHold.has(executionId)).toBe(false);
			expect(await activationRejection).toBeInstanceOf(ManualExecutionCancelledError);
			await expect(postExecutePromise).rejects.toBeInstanceOf(ManualExecutionCancelledError);
		});
	});

	describe('attachWorkflowExecution', () => {
		test('Should fail attaching execution to invalid executionId', async () => {
			expect(() => {
				activeExecutions.attachWorkflowExecution(FAKE_EXECUTION_ID, workflowExecution);
			}).toThrow();
		});

		test('Should successfully attach execution to valid executionId', async () => {
			await activeExecutions.addExistingRun(executionData, {
				executionId: FAKE_EXECUTION_ID,
				expectedStatus: 'waiting',
			});

			expect(() =>
				activeExecutions.attachWorkflowExecution(FAKE_EXECUTION_ID, workflowExecution),
			).not.toThrow();
		});
	});

	test('Should attach and resolve response promise to existing execution', async () => {
		await activeExecutions.addExistingRun(executionData, {
			executionId: FAKE_EXECUTION_ID,
			expectedStatus: 'waiting',
		});
		activeExecutions.attachResponsePromise(FAKE_EXECUTION_ID, responsePromise);
		const fakeResponse = { data: { resultData: { runData: {} } } };
		activeExecutions.resolveResponsePromise(FAKE_EXECUTION_ID, fakeResponse);

		expect(responsePromise.resolve).toHaveBeenCalledWith(fakeResponse);
	});

	test('Should copy over startedAt and responsePromise when resuming a waiting execution', async () => {
		const executionId = await activeExecutions.addNewRun(executionData, admission);
		activeExecutions.setStatus(executionId, 'waiting');
		activeExecutions.attachResponsePromise(executionId, responsePromise);

		const waitingExecution = activeExecutions.getExecutionOrFail(executionId);
		expect(waitingExecution.responsePromise).toBeDefined();

		// Resume the execution
		await activeExecutions.addExistingRun(executionData, {
			executionId,
			expectedStatus: 'waiting',
		});

		const resumedExecution = activeExecutions.getExecutionOrFail(executionId);
		expect(resumedExecution.startedAt).toBe(waitingExecution.startedAt);
		expect(resumedExecution.responsePromise).toBe(responsePromise);
	});

	describe('resolveExecutionResponsePromise', () => {
		test('Should settle the response promise with the no-response sentinel', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachResponsePromise(executionId, responsePromise);

			activeExecutions.resolveExecutionResponsePromise(executionId);

			// Identity, not equality: `webhook-helpers` recognises the sentinel by reference,
			// so any other empty object would be treated as a real, empty response.
			expect(vi.mocked(responsePromise.resolve).mock.calls[0][0]).toBe(
				EXECUTION_ENDED_WITHOUT_RESPONSE,
			);
		});

		test('Should leave a waiting execution alone, so it can still respond on resume', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachResponsePromise(executionId, responsePromise);
			activeExecutions.setStatus(executionId, 'waiting');

			activeExecutions.resolveExecutionResponsePromise(executionId);

			expect(responsePromise.resolve).not.toHaveBeenCalled();
		});

		test('Should do nothing for an unknown execution', () => {
			expect(() =>
				activeExecutions.resolveExecutionResponsePromise(FAKE_EXECUTION_ID),
			).not.toThrow();
		});
	});

	describe('finalizeExecution', () => {
		describe('waiting execution cleanup', () => {
			const queueConfig = mock<ExecutionsConfig>({ mode: 'queue' });
			const regularConfig = mock<ExecutionsConfig>({ mode: 'regular' });
			const workerSettings = mock<InstanceSettings>({ isWorker: true });
			const eventService = mock<EventService>();
			const integratedExecutionData: IWorkflowExecutionDataProcess = {
				...executionData,
				executionMode: 'integrated',
			};
			const waitingRunData: IRun = {
				...fullRunData,
				mode: 'integrated',
				status: 'waiting',
				finished: false,
				waitTill: new Date('2030-01-01T00:00:00.000Z'),
			};

			beforeEach(() => {
				activeExecutions = new ActiveExecutions(
					logger,
					executionRepository,
					executionPersistence,
					concurrencyControl,
					eventService,
					queueConfig,
					workerSettings,
					unsavedManualExecutionService,
					executionCancelService,
				);
			});

			test.each(['integrated', 'webhook'] as const)(
				'removes a waiting %s execution on a worker and still delivers its result',
				async (mode) => {
					const executionId = await activeExecutions.addNewRun(
						{ ...executionData, executionMode: mode },
						admission,
					);
					const result = activeExecutions.getPostExecutePromise(executionId);
					activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
					activeExecutions.setResponseMode(executionId, 'lastNode');
					activeExecutions.setStatus(executionId, 'waiting');

					activeExecutions.finalizeExecution(executionId, { ...waitingRunData, mode });

					await expect(result).resolves.toMatchObject({ status: 'waiting', mode });
					await new Promise(setImmediate);
					expect(activeExecutions.has(executionId)).toBe(false);
					expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
					expect(activeExecutions.getResponseMode(executionId)).toBeUndefined();
					expect(concurrencyControl.release).toHaveBeenCalledExactlyOnceWith({ mode });
				},
			);

			test.each([
				{ name: 'a main in queue mode', config: queueConfig, withResponse: false },
				{
					name: 'a main in queue mode with a response promise',
					config: queueConfig,
					withResponse: true,
				},
				{ name: 'a main in regular mode', config: regularConfig, withResponse: false },
			] as const)(
				'keeps a waiting execution on $name so a resume can reuse it',
				async ({ config, withResponse }) => {
					activeExecutions = new ActiveExecutions(
						logger,
						executionRepository,
						executionPersistence,
						concurrencyControl,
						eventService,
						config,
						instanceSettings,
						unsavedManualExecutionService,
						executionCancelService,
					);
					const executionId = await activeExecutions.addNewRun(integratedExecutionData, admission);
					const waitingExecution = activeExecutions.getExecutionOrFail(executionId);
					activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
					activeExecutions.setResponseMode(executionId, 'lastNode');
					if (withResponse) activeExecutions.attachResponsePromise(executionId, responsePromise);
					activeExecutions.setStatus(executionId, 'waiting');

					activeExecutions.finalizeExecution(executionId, waitingRunData);
					await new Promise(setImmediate);

					expect(activeExecutions.getExecutionOrFail(executionId)).toBe(waitingExecution);
					expect(activeExecutions.getStatus(executionId)).toBe('waiting');
					expect(waitingExecution.workflowExecution).toBeUndefined();
					expect(activeExecutions.getResponseMode(executionId)).toBe('lastNode');

					await activeExecutions.addExistingRun(integratedExecutionData, {
						executionId,
						expectedStatus: 'waiting',
					});
					const resumedExecution = activeExecutions.getExecutionOrFail(executionId);
					expect(resumedExecution.startedAt).toBe(waitingExecution.startedAt);
					expect(resumedExecution.responsePromise).toBe(withResponse ? responsePromise : undefined);
				},
			);

			test.each(['waiting', 'success'] as const)(
				'preserves a replacement when the old %s execution settles',
				async (status) => {
					const executionId = await activeExecutions.addNewRun(integratedExecutionData, admission);
					const originalExecution = activeExecutions.getExecutionOrFail(executionId);
					activeExecutions.setStatus(executionId, status);

					await activeExecutions.addExistingRun(integratedExecutionData, {
						executionId,
						expectedStatus: 'waiting',
					});
					const resumedExecution = activeExecutions.getExecutionOrFail(executionId);
					activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
					activeExecutions.setResponseMode(executionId, 'responseNode');
					const onResumedCompletion = vi.fn();
					const resumedResult = activeExecutions.getPostExecutePromise(executionId);
					void resumedResult.then(onResumedCompletion);

					// Settle the old promise after the resumed execution owns the entry.
					originalExecution.postExecutePromise.resolve({ ...waitingRunData, status });
					await new Promise(setImmediate);

					expect(activeExecutions.getExecutionOrFail(executionId)).toBe(resumedExecution);
					expect(resumedExecution.workflowExecution).toBe(workflowExecution);
					expect(activeExecutions.getStatus(executionId)).toBe('running');
					expect(activeExecutions.getResponseMode(executionId)).toBe('responseNode');
					expect(onResumedCompletion).not.toHaveBeenCalled();
					expect(concurrencyControl.release).toHaveBeenCalledExactlyOnceWith({
						mode: 'integrated',
					});

					const completedRunData: IRun = {
						...waitingRunData,
						status: 'success',
						finished: true,
						waitTill: undefined,
					};
					activeExecutions.setStatus(executionId, 'success');
					activeExecutions.finalizeExecution(executionId, completedRunData);
					await expect(resumedResult).resolves.toBe(completedRunData);
					await new Promise(setImmediate);
					expect(activeExecutions.has(executionId)).toBe(false);
					expect(activeExecutions.getResponseMode(executionId)).toBeUndefined();
				},
			);
		});

		test('old promise cleanup leaves a replacement entry intact', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			const oldEntry = activeExecutions.getExecutionOrFail(executionId);
			await activeExecutions.addExistingRun(executionData, {
				executionId,
				expectedStatus: 'waiting',
			});
			const resumedEntry = activeExecutions.getExecutionOrFail(executionId);

			oldEntry.postExecutePromise.resolve(undefined);
			await new Promise(setImmediate);

			expect(activeExecutions.getExecutionOrFail(executionId)).toBe(resumedEntry);
		});

		test('Should not remove a waiting execution', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.setStatus(executionId, 'waiting');
			activeExecutions.finalizeExecution(executionId);

			// Wait until the next tick to ensure that the post-execution promise has settled
			await new Promise(setImmediate);

			// Execution should still be in activeExecutions
			expect(activeExecutions.getActiveExecutions()).toHaveLength(1);
			expect(activeExecutions.getStatus(executionId)).toBe('waiting');
		});

		test('Should remove an existing execution', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);

			activeExecutions.finalizeExecution(executionId);

			await new Promise(setImmediate);
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('Should not try to resolve a post-execute promise for an inactive execution', async () => {
			const getExecutionSpy = vi.spyOn(activeExecutions, 'getExecutionOrFail');

			activeExecutions.finalizeExecution('inactive-execution-id', fullRunData);

			expect(getExecutionSpy).not.toHaveBeenCalled();
		});

		test('Should resolve post execute promise on removal', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			const postExecutePromise = activeExecutions.getPostExecutePromise(executionId);

			await new Promise(setImmediate);
			activeExecutions.finalizeExecution(executionId, fullRunData);

			await expect(postExecutePromise).resolves.toEqual(fullRunData);
		});

		test('Should close response if it exists', async () => {
			executionData.httpResponse = mock<Response>();
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.finalizeExecution(executionId, fullRunData);
			expect(executionData.httpResponse.end).toHaveBeenCalled();
		});

		test('Should handle error when closing response', async () => {
			const logger = mockInstance(Logger);
			activeExecutions = new ActiveExecutions(
				logger,
				executionRepository,
				executionPersistence,
				concurrencyControl,
				mock(),
				executionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);

			executionData.httpResponse = mock<Response>();
			vi.mocked(executionData.httpResponse.end).mockImplementation(() => {
				throw new Error('Connection closed');
			});

			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.finalizeExecution(executionId, fullRunData);

			expect(logger.error).toHaveBeenCalledWith('Error closing streaming response', {
				executionId,
				error: 'Connection closed',
			});
		});
	});

	describe('getPostExecutePromise', () => {
		test('Should throw error when trying to create a promise with invalid execution', async () => {
			await expect(activeExecutions.getPostExecutePromise(FAKE_EXECUTION_ID)).rejects.toThrow();
		});
	});

	describe('sendChunk', () => {
		test('should send chunk to response', async () => {
			executionData.httpResponse = mock<Response>();
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			const testChunk: StructuredChunk = {
				content: 'test chunk',
				type: 'item',
				metadata: {
					nodeName: 'testNode',
					nodeId: uuid(),
					runIndex: 0,
					itemIndex: 0,
					timestamp: Date.now(),
				},
			};
			activeExecutions.sendChunk(executionId, testChunk);
			expect(executionData.httpResponse.write).toHaveBeenCalledWith(
				JSON.stringify(testChunk) + '\n',
			);
		});

		test('should skip sending chunk to response if response is not set', async () => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			const testChunk: StructuredChunk = {
				content: 'test chunk',
				type: 'item',
				metadata: {
					nodeName: 'testNode',
					nodeId: uuid(),
					runIndex: 0,
					itemIndex: 0,
					timestamp: Date.now(),
				},
			};
			expect(() => activeExecutions.sendChunk(executionId, testChunk)).not.toThrow();
		});
	});

	describe('stopExecution', () => {
		let executionId: string;

		beforeEach(async () => {
			executionId = await activeExecutions.addNewRun(executionData, admission);
			postExecutePromise = activeExecutions.getPostExecutePromise(executionId);

			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			activeExecutions.attachResponsePromise(executionId, responsePromise);
		});

		test('Should cancel ongoing executions', async () => {
			activeExecutions.stopExecution(executionId, new ManualExecutionCancelledError(executionId));

			expect(responsePromise.reject).toHaveBeenCalledWith(
				expect.any(ManualExecutionCancelledError),
			);
			expect(workflowExecution.cancel).toHaveBeenCalledTimes(1);
			await expect(postExecutePromise).rejects.toThrow(ManualExecutionCancelledError);
		});

		test('Should cancel waiting executions', async () => {
			activeExecutions.setStatus(executionId, 'waiting');
			activeExecutions.stopExecution(executionId, new ManualExecutionCancelledError(executionId));

			expect(responsePromise.reject).toHaveBeenCalledWith(
				expect.any(ManualExecutionCancelledError),
			);
			expect(workflowExecution.cancel).not.toHaveBeenCalled();
		});
	});

	describe('getRunningExecutionIds and cancelRunningExecutions', () => {
		const addExecutionWithStatus = async (status: ExecutionStatus) => {
			const executionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.setStatus(executionId, status);
			return executionId;
		};

		beforeEach(() => {
			let i = 2000;
			executionPersistence.createForAdmittedRun.mockImplementation(async () => `${i++}`);
		});

		test('Should list only the executions with a running status', async () => {
			const runningExecutionId = await addExecutionWithStatus('running');
			await addExecutionWithStatus('waiting');
			await addExecutionWithStatus('new');

			expect(activeExecutions.getRunningExecutionIds()).toEqual([runningExecutionId]);
		});

		test('Should not list a running execution attached as enqueued', async () => {
			const inProcessExecutionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(inProcessExecutionId, workflowExecution);

			const enqueuedExecutionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(enqueuedExecutionId, workflowExecution, {
				isQueueJob: true,
			});

			expect(activeExecutions.getRunningExecutionIds()).toEqual([inProcessExecutionId]);
		});

		test('Should cancel only the in-process execution when one is enqueued', async () => {
			const inProcessExecutionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(inProcessExecutionId, workflowExecution);
			const inProcessPostExecutePromise =
				activeExecutions.getPostExecutePromise(inProcessExecutionId);

			const enqueuedExecutionId = await addExecutionWithStatus('running');
			const enqueuedWorkflowExecution = new PCancelable<IRun>((resolve) => resolve());
			enqueuedWorkflowExecution.cancel = vi.fn();
			activeExecutions.attachWorkflowExecution(enqueuedExecutionId, enqueuedWorkflowExecution, {
				isQueueJob: true,
			});
			const enqueuedPostExecutePromise =
				activeExecutions.getPostExecutePromise(enqueuedExecutionId);

			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([
				inProcessExecutionId,
			]);

			await expect(inProcessPostExecutePromise).rejects.toThrow(
				SystemShutdownExecutionCancelledError,
			);
			expect(workflowExecution.cancel).toHaveBeenCalled();
			expect(enqueuedWorkflowExecution.cancel).not.toHaveBeenCalled();
			expect(executionCancelService.markAsCanceled).toHaveBeenCalledWith(
				[inProcessExecutionId],
				['running'],
			);
			expect(activeExecutions.has(enqueuedExecutionId)).toBe(true);

			const outcome = await Promise.race([
				enqueuedPostExecutePromise.then(() => 'settled').catch(() => 'settled'),
				new Promise((resolve) => setTimeout(() => resolve('pending'), 0)),
			]);
			expect(outcome).toBe('pending');
		});

		test('Should cancel only the executions with a running status', async () => {
			const runningExecutionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(runningExecutionId, workflowExecution);
			const runningPostExecutePromise = activeExecutions.getPostExecutePromise(runningExecutionId);

			const waitingExecutionId = await addExecutionWithStatus('waiting');

			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([
				runningExecutionId,
			]);

			await expect(runningPostExecutePromise).rejects.toThrow(
				SystemShutdownExecutionCancelledError,
			);
			expect(workflowExecution.cancel).toHaveBeenCalled();
			expect(activeExecutions.has(waitingExecutionId)).toBe(true);
		});

		test('Should not cancel a running execution with no workflow execution attached yet', async () => {
			const attachedExecutionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(attachedExecutionId, workflowExecution);
			const attachedPostExecutePromise =
				activeExecutions.getPostExecutePromise(attachedExecutionId);

			const unattachedExecutionId = await addExecutionWithStatus('running');

			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([
				attachedExecutionId,
			]);

			await expect(attachedPostExecutePromise).rejects.toThrow(
				SystemShutdownExecutionCancelledError,
			);
			expect(activeExecutions.has(unattachedExecutionId)).toBe(true);
			expect(activeExecutions.getRunningExecutionIds()).toEqual([unattachedExecutionId]);
		});

		test('Should list and cancel nothing when no execution is running', async () => {
			const waitingExecutionId = await addExecutionWithStatus('waiting');

			expect(activeExecutions.getRunningExecutionIds()).toEqual([]);
			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([]);
			expect(activeExecutions.has(waitingExecutionId)).toBe(true);
			expect(executionCancelService.markAsCanceled).not.toHaveBeenCalled();
		});

		test('Should record the executions as cancelled before returning', async () => {
			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			const postExecute = activeExecutions.getPostExecutePromise(executionId);

			let hasRecorded = false;
			executionCancelService.markAsCanceled.mockImplementation(async () => {
				hasRecorded = true;
				return { canceled: [], recorded: Promise.resolve() };
			});

			await activeExecutions.cancelRunningExecutions();

			expect(hasRecorded).toBe(true);
			expect(executionCancelService.markAsCanceled).toHaveBeenCalledWith(
				[executionId],
				['running'],
			);
			await expect(postExecute).rejects.toThrow(SystemShutdownExecutionCancelledError);
		});

		test('Should still cancel and report the executions when the recording fails', async () => {
			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			const postExecute = activeExecutions.getPostExecutePromise(executionId);

			executionCancelService.markAsCanceled.mockRejectedValue(new Error('Connection terminated'));

			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([executionId]);

			await expect(postExecute).rejects.toThrow(SystemShutdownExecutionCancelledError);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to record 1 cancelled executions: Connection terminated',
				{ executionIds: [executionId] },
			);
		});

		test('Should give up on a recording that does not settle within its deadline', async () => {
			vi.useFakeTimers();

			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);

			executionCancelService.markAsCanceled.mockReturnValue(new Promise(() => {}));

			let hasCancelled = false;
			const cancelling = activeExecutions.cancelRunningExecutions().then((ids) => {
				hasCancelled = true;
				return ids;
			});

			await vi.advanceTimersByTimeAsync(2_999);

			expect(hasCancelled).toBe(false);

			await vi.advanceTimersByTimeAsync(1);

			await expect(cancelling).resolves.toEqual([executionId]);
			expect(workflowExecution.cancel).toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to record 1 cancelled executions: Timed out writing the cancelled status',
				{ executionIds: [executionId] },
			);

			vi.useRealTimers();
		});

		test('Should wait for the ledger rows within the same deadline', async () => {
			vi.useFakeTimers();

			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			executionCancelService.markAsCanceled.mockResolvedValue({
				canceled: [],
				recorded: new Promise(() => {}),
			});

			let hasCancelled = false;
			const cancelling = activeExecutions.cancelRunningExecutions().then(() => {
				hasCancelled = true;
			});

			await vi.advanceTimersByTimeAsync(2_999);
			expect(hasCancelled).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			await cancelling;
			expect(hasCancelled).toBe(true);

			vi.useRealTimers();
		});

		test('Should give up on a recording that outlives the deadline the caller passed', async () => {
			vi.useFakeTimers();

			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);

			executionCancelService.markAsCanceled.mockReturnValue(new Promise(() => {}));

			let hasCancelled = false;
			const cancelling = activeExecutions.cancelRunningExecutions(1_000).then((ids) => {
				hasCancelled = true;
				return ids;
			});

			await vi.advanceTimersByTimeAsync(999);

			expect(hasCancelled).toBe(false);

			await vi.advanceTimersByTimeAsync(1);

			await expect(cancelling).resolves.toEqual([executionId]);
			expect(workflowExecution.cancel).toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to record 1 cancelled executions: Timed out writing the cancelled status',
				{ executionIds: [executionId] },
			);

			vi.useRealTimers();
		});

		test('Should stop the engine before it waits for the cancellation to be recorded', async () => {
			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			let finishRecording = () => {};
			executionCancelService.markAsCanceled.mockReturnValueOnce(
				new Promise((resolve) => {
					finishRecording = () => resolve({ canceled: [], recorded: Promise.resolve() });
				}),
			);

			const cancelling = activeExecutions.cancelRunningExecutions(1_000);
			await new Promise((resolve) => setTimeout(resolve, 0));

			// While the write is pending, the engine must not run its next node.
			expect(workflowExecution.cancel).toHaveBeenCalled();

			finishRecording();
			await expect(cancelling).resolves.toEqual([executionId]);
		});

		test('Should still cancel an execution that starts to wait while its cancellation is recorded', async () => {
			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			const postExecute = activeExecutions.getPostExecutePromise(executionId);

			let finishRecording = () => {};
			executionCancelService.markAsCanceled.mockReturnValueOnce(
				new Promise((resolve) => {
					finishRecording = () => resolve({ canceled: [], recorded: Promise.resolve() });
				}),
			);

			const cancelling = activeExecutions.cancelRunningExecutions();
			// A Wait node puts the in-process execution to wait while the write is pending.
			activeExecutions.setStatus(executionId, 'waiting');
			finishRecording();
			await cancelling;

			expect(workflowExecution.cancel).toHaveBeenCalled();
			await expect(postExecute).rejects.toThrow(SystemShutdownExecutionCancelledError);
		});

		// A draining worker sweeps repeatedly, so a later sweep must not cancel the same run again.
		test('Should not cancel an execution again in a later sweep', async () => {
			const executionId = await addExecutionWithStatus('running');
			activeExecutions.attachWorkflowExecution(executionId, workflowExecution);
			const postExecute = activeExecutions.getPostExecutePromise(executionId);

			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([executionId]);
			await expect(activeExecutions.cancelRunningExecutions()).resolves.toEqual([]);

			expect(executionCancelService.markAsCanceled).toHaveBeenCalledTimes(1);
			expect(workflowExecution.cancel).toHaveBeenCalledTimes(1);
			await expect(postExecute).rejects.toThrow(SystemShutdownExecutionCancelledError);
		});
	});

	// A worker at its drain deadline must not let a parent job start a new in-process run that
	// then runs until the force exit (CET-593).
	describe('refuseNewInProcessExecutions', () => {
		test('Should not refuse new in-process executions before it is called', () => {
			expect(activeExecutions.isRefusingNewInProcessExecutions()).toBe(false);
		});

		test('Should refuse new in-process executions once it is called', () => {
			activeExecutions.refuseNewInProcessExecutions();

			expect(activeExecutions.isRefusingNewInProcessExecutions()).toBe(true);
		});
	});

	const raceShutdownAgainstTimeout = async (shutdown: Promise<void>) => {
		return await Promise.race([
			shutdown.then(() => 'shutdown'),
			new Promise((resolve) => setTimeout(() => resolve('timeout'), 50)),
		]);
	};

	/** Park an execution the way a Wait node does: set the status, then let the run settle. */
	const parkExecution = async (instance: ActiveExecutions, executionId: string) => {
		instance.setStatus(executionId, 'waiting');
		instance.finalizeExecution(executionId, fullRunData);
		await new Promise(setImmediate);
	};

	describe('shutdown', () => {
		let newExecutionId1: string, newExecutionId2: string;
		let waitingExecutionId1: string, waitingExecutionId2: string;

		beforeEach(async () => {
			let i = 1000;
			executionPersistence.createForAdmittedRun.mockImplementation(async () => `${i++}`);

			(sleep as Mock).mockImplementation(async () => await new Promise(setImmediate));

			newExecutionId1 = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.setStatus(newExecutionId1, 'new');
			activeExecutions.attachResponsePromise(newExecutionId1, responsePromise);

			newExecutionId2 = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.setStatus(newExecutionId2, 'new');

			waitingExecutionId1 = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachResponsePromise(waitingExecutionId1, responsePromise);
			await parkExecution(activeExecutions, waitingExecutionId1);

			waitingExecutionId2 = await activeExecutions.addNewRun(executionData, admission);
			await parkExecution(activeExecutions, waitingExecutionId2);
		});

		afterEach(() => {
			(sleep as Mock).mockReset();
		});

		test('Should wait for all running executions including those with response promises', async () => {
			const stopExecutionSpy = vi.spyOn(activeExecutions, 'stopExecution');

			expect(activeExecutions.getActiveExecutions()).toHaveLength(4);

			await activeExecutions.shutdown();

			expect(concurrencyControl.disable).toHaveBeenCalled();

			expect(stopExecutionSpy).not.toHaveBeenCalled();

			expect(concurrencyControl.removeAll).toHaveBeenCalledWith([]);

			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('Should reject postExecutePromise for status=new executions so getPostExecutePromise callers are unblocked', async () => {
			// Callers (e.g. executeWebhook parentExecution chain) await getPostExecutePromise.
			// Before the fix, shutdown() deleted the entry without settling the promise,
			// leaving those callers hung indefinitely. Now it rejects with
			// SystemShutdownExecutionCancelledError, which triggers attachCleanupHandlers to
			// fire, release capacity, and remove the entry.

			// Grab post-execute promises BEFORE shutdown so we hold a reference even
			// after the entry is removed from activeExecutions.
			const promise1 = activeExecutions.getPostExecutePromise(newExecutionId1);
			const promise2 = activeExecutions.getPostExecutePromise(newExecutionId2);
			const rejection1 = promise1.catch((error: unknown) => error);
			const rejection2 = promise2.catch((error: unknown) => error);

			await activeExecutions.shutdown();

			// Both promises must reject (not hang) with the shutdown cancellation error.
			expect(await rejection1).toBeInstanceOf(SystemShutdownExecutionCancelledError);
			expect(await rejection2).toBeInstanceOf(SystemShutdownExecutionCancelledError);

			// After microtasks flush the .finally() cleanup, the entries must be gone.
			await new Promise(setImmediate);
			expect(activeExecutions.has(newExecutionId1)).toBe(false);
			expect(activeExecutions.has(newExecutionId2)).toBe(false);
		});

		test('Should cancel all executions when cancelAll is true', async () => {
			const stopExecutionSpy = vi.spyOn(activeExecutions, 'stopExecution');

			expect(activeExecutions.getActiveExecutions()).toHaveLength(4);

			await activeExecutions.shutdown(true);

			expect(concurrencyControl.disable).toHaveBeenCalled();

			const removeAllCaptor = captor<string[]>();
			expect(concurrencyControl.removeAll).toHaveBeenCalledWith(removeAllCaptor);
			expect(removeAllCaptor.value.sort()).toEqual(
				[newExecutionId1, newExecutionId2, waitingExecutionId1, waitingExecutionId2].sort(),
			);

			expect(stopExecutionSpy).toHaveBeenCalledTimes(4);
			expect(stopExecutionSpy).toHaveBeenCalledWith(
				newExecutionId1,
				expect.any(SystemShutdownExecutionCancelledError),
			);
			expect(stopExecutionSpy).toHaveBeenCalledWith(
				waitingExecutionId1,
				expect.any(SystemShutdownExecutionCancelledError),
			);
			expect(stopExecutionSpy).toHaveBeenCalledWith(
				newExecutionId2,
				expect.any(SystemShutdownExecutionCancelledError),
			);
			expect(stopExecutionSpy).toHaveBeenCalledWith(
				waitingExecutionId2,
				expect.any(SystemShutdownExecutionCancelledError),
			);
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('keeps waiting while a running execution has not finished', async () => {
			const runningExecutionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachWorkflowExecution(runningExecutionId, workflowExecution);

			const shutdown = activeExecutions.shutdown();

			expect(await raceShutdownAgainstTimeout(shutdown)).toBe('timeout');
			expect(activeExecutions.getActiveExecutions()).toHaveLength(1);

			// Let the drain end so it does not keep polling after the test
			activeExecutions.finalizeExecution(runningExecutionId, fullRunData);
			await shutdown;
		});

		test('resolves once a running execution finishes', async () => {
			const runningExecutionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachWorkflowExecution(runningExecutionId, workflowExecution);

			const shutdown = activeExecutions.shutdown();
			activeExecutions.finalizeExecution(runningExecutionId, fullRunData);

			expect(await raceShutdownAgainstTimeout(shutdown)).toBe('shutdown');
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('resolves when a running execution parks while shutdown waits', async () => {
			const runningExecutionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachWorkflowExecution(runningExecutionId, workflowExecution);
			activeExecutions.attachResponsePromise(runningExecutionId, responsePromise);

			const shutdown = activeExecutions.shutdown();
			await parkExecution(activeExecutions, runningExecutionId);

			expect(await raceShutdownAgainstTimeout(shutdown)).toBe('shutdown');
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});

		test('keeps waiting for an execution whose status is waiting but whose run has not settled', async () => {
			const parkingExecutionId = await activeExecutions.addNewRun(executionData, admission);
			activeExecutions.attachWorkflowExecution(parkingExecutionId, workflowExecution);
			activeExecutions.setStatus(parkingExecutionId, 'waiting');

			const shutdown = activeExecutions.shutdown();

			expect(await raceShutdownAgainstTimeout(shutdown)).toBe('timeout');
			expect(activeExecutions.has(parkingExecutionId)).toBe(true);

			activeExecutions.finalizeExecution(parkingExecutionId, fullRunData);

			expect(await raceShutdownAgainstTimeout(shutdown)).toBe('shutdown');
			expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
		});
	});

	describe('shutdown with an execution enqueued as a Bull job', () => {
		const buildActiveExecutions = (instanceType: InstanceSettings['instanceType']) => {
			const queueExecutionsConfig = mock<ExecutionsConfig>({ mode: 'queue' });
			const instanceSettings = mock<InstanceSettings>({ instanceType });
			return new ActiveExecutions(
				logger,
				executionRepository,
				executionPersistence,
				concurrencyControl,
				mock(),
				queueExecutionsConfig,
				instanceSettings,
				unsavedManualExecutionService,
				executionCancelService,
			);
		};

		beforeEach(() => {
			(sleep as Mock).mockImplementation(async () => await new Promise(() => {}));
		});

		afterEach(() => {
			(sleep as Mock).mockReset();
		});

		test('resolves promptly on a worker instance', async () => {
			const workerActiveExecutions = buildActiveExecutions('worker');
			const executionId = await workerActiveExecutions.addNewRun(executionData, admission);
			workerActiveExecutions.attachWorkflowExecution(executionId, workflowExecution, {
				isQueueJob: true,
			});
			const cancel = vi.spyOn(workflowExecution, 'cancel');

			const outcome = await raceShutdownAgainstTimeout(workerActiveExecutions.shutdown());

			expect(outcome).toBe('shutdown');
			expect(workerActiveExecutions.getActiveExecutions()).toHaveLength(0);
			expect(cancel).not.toHaveBeenCalled();
		});

		test('keeps waiting on a main instance', async () => {
			const mainActiveExecutions = buildActiveExecutions('main');
			const executionId = await mainActiveExecutions.addNewRun(executionData, admission);
			mainActiveExecutions.attachWorkflowExecution(executionId, workflowExecution, {
				isQueueJob: true,
			});

			const outcome = await raceShutdownAgainstTimeout(mainActiveExecutions.shutdown());

			expect(outcome).toBe('timeout');
		});

		test('resolves on a worker instance when an execution is enqueued while shutdown waits', async () => {
			(sleep as Mock).mockImplementation(
				async () => await new Promise((resolve) => setTimeout(resolve, 0)),
			);
			const workerActiveExecutions = buildActiveExecutions('worker');
			const inProcessExecutionId = await workerActiveExecutions.addNewRun(executionData, admission);
			workerActiveExecutions.attachWorkflowExecution(inProcessExecutionId, workflowExecution);

			const shutdown = workerActiveExecutions.shutdown();

			executionPersistence.createForAdmittedRun.mockResolvedValueOnce(FAKE_SECOND_EXECUTION_ID);
			const enqueuedExecutionId = await workerActiveExecutions.addNewRun(executionData, admission);
			workerActiveExecutions.attachWorkflowExecution(enqueuedExecutionId, workflowExecution, {
				isQueueJob: true,
			});
			const cancel = vi.spyOn(workflowExecution, 'cancel');
			workerActiveExecutions.finalizeExecution(inProcessExecutionId, fullRunData);

			const outcome = await raceShutdownAgainstTimeout(shutdown);

			expect(outcome).toBe('shutdown');
			expect(workerActiveExecutions.getActiveExecutions()).toHaveLength(0);
			expect(cancel).not.toHaveBeenCalled();
		});

		test('shutdown with queued onReceived execution does not cause unhandled promise rejections', async () => {
			const unhandledRejections: unknown[] = [];
			const onUnhandledRejection = (reason: unknown) => {
				unhandledRejections.push(reason);
			};
			process.on('unhandledRejection', onUnhandledRejection);

			try {
				const realConcurrencyControl = buildProductionConcurrencyControl(1);
				const removeAllSpy = vi.spyOn(realConcurrencyControl, 'removeAll');
				activeExecutions = new ActiveExecutions(
					mock(),
					executionRepository,
					executionPersistence,
					realConcurrencyControl,
					mock(),
					executionsConfig,
					instanceSettings,
					unsavedManualExecutionService,
					executionCancelService,
				);
				await realConcurrencyControl.throttle({ mode: 'webhook', executionId: 'running-webhook' });

				await activeExecutions.addNewRun(
					webhookExecutionData,
					admission,
					undefined,
					'onReceived',
				);
				await flushPromises();

				expect(activeExecutions.getActiveExecutions()).toHaveLength(1);

				// Trigger shutdown while execution is queued without attaching any promise handlers
				vi.mocked(sleep).mockResolvedValue();
				await activeExecutions.shutdown();
				await flushPromises();

				expect(unhandledRejections).toEqual([]);
				expect(activeExecutions.getActiveExecutions()).toHaveLength(0);
				expect(removeAllSpy).toHaveBeenCalledWith([]);
			} finally {
				process.off('unhandledRejection', onUnhandledRejection);
			}
		});
	});
});
