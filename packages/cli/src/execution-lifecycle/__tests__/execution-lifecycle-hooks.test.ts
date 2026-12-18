import type { PushMessage } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, ExecutionRedactionServiceProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { ExecutionRepository, UserRepository } from '@n8n/db';
import { LifecycleMetadata } from '@n8n/decorators';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { QueryFailedError } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { stringify } from 'flatted';
import {
	BinaryDataService,
	ErrorReporter,
	InstanceSettings,
	ExecutionLifecycleHooks,
	BinaryDataConfig,
	collectAllowedBinaryDataIds,
} from 'n8n-core';
import { createRunExecutionData, ExpressionError, WorkflowOperationError } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type {
	IRunExecutionData,
	ITaskData,
	Workflow,
	IDataObject,
	IRun,
	IRunData,
	INode,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	WorkflowExecuteMode,
	ITaskStartedData,
	RelatedAgentRun,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	getLifecycleHooksForSubExecutions,
	getLifecycleHooksForRegularMain,
	getLifecycleHooksForScalingWorker,
	getLifecycleHooksForScalingMain,
} from '../execution-lifecycle-hooks';
import { UnsavedManualExecutionService } from '../unsaved-manual-execution.service';

import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import {
	ExecutionPersistence,
	type ExecutionOutcomeSaveResult,
} from '@/executions/execution-persistence';

import { DatabaseManager } from '@/binary-data/database.manager';
import { ExternalHooks } from '@/external-hooks';
import { MemoryStoppedExecutions } from '@/memory-guard/memory-stopped-executions';
import { Push } from '@/push';
import { ExecutionMetadataService } from '@/services/execution-metadata.service';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';
import type { RedactionContext } from '@/modules/redaction/executions/execution-redaction.interfaces';
import { FullItemRedactionStrategy } from '@/modules/redaction/executions/strategies/full-item-redaction.strategy';

describe('Execution Lifecycle Hooks', () => {
	mockInstance(Logger);
	mockInstance(InstanceSettings);
	const errorReporter = mockInstance(ErrorReporter);
	const eventService = mockInstance(EventService);
	const executionRepository = mockInstance(ExecutionRepository);
	const executionPersistence = mockInstance(ExecutionPersistence);
	const unsavedManualExecutionService = mockInstance(UnsavedManualExecutionService);
	const executionMetadataService = mockInstance(ExecutionMetadataService);
	const externalHooks = mockInstance(ExternalHooks);
	const push = mockInstance(Push);
	const workflowStaticDataService = mockInstance(WorkflowStaticDataService);
	const workflowStatisticsService = mockInstance(WorkflowStatisticsService);
	const binaryDataService = mockInstance(BinaryDataService);
	const binaryDataAccessService = mockInstance(BinaryDataAccessService);
	const databaseManager = mockInstance(DatabaseManager);
	const databaseFileId = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';
	const runDataWithBinary = (binaryDataId: string): IRunData => ({
		[nodeName]: [
			{
				startTime: 1,
				executionIndex: 0,
				executionTime: 1,
				source: [],
				data: {
					main: [
						[
							{
								json: {},
								binary: { data: { id: binaryDataId, data: '', mimeType: 'text/plain' } },
							},
						],
					],
				},
			},
		],
	});
	const ownershipService = mockInstance(OwnershipService);
	const workflowExecutionService = mockInstance(WorkflowExecutionService);
	const userRepository = mockInstance(UserRepository);
	const redactionProxy = mockInstance(ExecutionRedactionServiceProxy);
	const workflowHookContext = mockInstance(WorkflowHookContextService);

	/**
	 * The error-workflow dispatch is deliberately fire-and-forget: the hook does
	 * not await it, and it resolves `WorkflowExecutionService` through a lazy
	 * import. Drain the microtask queue (this suite fakes timers, so `nextTick`
	 * rather than `setImmediate`) before asserting on it.
	 */
	const flushErrorWorkflowDispatch = async () => await new Promise(process.nextTick);

	const nodeName = 'Test Node';
	const nodeType = 'n8n-nodes-base.testNode';
	const nodeId = 'test-node-id';
	const node = mock<INode>();
	const workflowId = 'test-workflow-id';
	const executionId = 'test-execution-id';
	const stoppedAt = new Date('2025-01-13T18:25:51.267Z');
	const workflowData: IWorkflowBase = {
		id: workflowId,
		name: 'Test Workflow',
		active: true,
		activeVersionId: 'some-version-id',
		isArchived: false,
		connections: {},
		nodes: [
			{
				id: nodeId,
				name: nodeName,
				type: nodeType,
				typeVersion: 1,
				position: [100, 200],
				parameters: {},
			},
		],
		settings: {},
		createdAt: new Date(),
		updatedAt: new Date(),
	};
	const workflow = mock<Workflow>();
	const staticData = mock<IDataObject>();
	const taskStartedData = mock<ITaskStartedData>();
	const taskData = mock<ITaskData>();
	const runExecutionData = mock<IRunExecutionData>();

	const successfulRunWithRewiredDestination = mock<IRun>({
		status: 'success',
		finished: true,
		waitTill: undefined,
		storedAt: 'db',
	});
	const successfulRun = mock<IRun>({
		status: 'success',
		finished: true,
		waitTill: undefined,
		stoppedAt,
		storedAt: 'db',
	});
	const failedRun = mock<IRun>({
		status: 'error',
		finished: false,
		waitTill: undefined,
		stoppedAt,
		storedAt: 'db',
	});
	const waitingRun = mock<IRun>({
		finished: true,
		status: 'waiting',
		waitTill: new Date(),
		storedAt: 'db',
		data: {
			resultData: {
				lastNodeExecuted: undefined,
				runData: {},
			},
		},
	});
	const successfulRunWithMetadata = mock<IRun>({
		status: 'success',
		finished: true,
		waitTill: undefined,
		stoppedAt,
		storedAt: 'db',
		data: {
			resultData: {
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		},
	});
	const failedRunWithMetadata = mock<IRun>({
		status: 'error',
		finished: false,
		waitTill: undefined,
		stoppedAt,
		storedAt: 'db',
		data: {
			resultData: {
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		},
	});
	const crashedRunWithMetadata = mock<IRun>({
		status: 'crashed',
		finished: false,
		waitTill: undefined,
		storedAt: 'db',
		data: {
			resultData: {
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		},
	});
	const canceledRunWithMetadata = mock<IRun>({
		status: 'canceled',
		finished: false,
		waitTill: undefined,
		storedAt: 'db',
		data: {
			resultData: {
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		},
	});
	const expressionError = new ExpressionError('Error');
	const pushRef = 'test-push-ref';
	const retryOf = 'test-retry-of';
	const userId = 'test-user-id';

	const now = new Date('2025-01-13T18:25:50.267Z');
	vi.useFakeTimers({ now });

	let lifecycleHooks: ExecutionLifecycleHooks;

	beforeEach(() => {
		vi.clearAllMocks();
		executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });
		executionPersistence.deleteInFlightExecution.mockResolvedValue({ ended: true });
		executionPersistence.softDeleteWithOutcome.mockResolvedValue({ ended: true });
		userRepository.findOne.mockResolvedValue(mock<User>());
		redactionProxy.processExecution.mockImplementation(async (execution) => execution);
		workflowData.settings = {};
		successfulRun.data = createRunExecutionData({
			resultData: {
				runData: {},
			},
		});
		failedRun.data = createRunExecutionData({
			resultData: {
				runData: {},
				error: expressionError,
			},
		});
		successfulRunWithRewiredDestination.data = createRunExecutionData({
			startData: {
				destinationNode: { nodeName: 'PartialExecutionToolExecutor', mode: 'inclusive' },
				originalDestinationNode: { nodeName, mode: 'inclusive' },
			},
			resultData: {
				runData: {},
			},
		});
		successfulRunWithMetadata.data = createRunExecutionData({
			resultData: {
				runData: {},
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		});
		failedRunWithMetadata.data = createRunExecutionData({
			resultData: {
				runData: {},
				error: expressionError,
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		});
		crashedRunWithMetadata.data = createRunExecutionData({
			resultData: {
				runData: {},
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		});
		canceledRunWithMetadata.data = createRunExecutionData({
			resultData: {
				runData: {},
				metadata: {
					testKey1: 'testValue1',
					testKey2: 'testValue2',
				},
			},
		});
	});

	const workflowEventTests = (expectedUserId?: string) => {
		describe('workflowExecuteBefore', () => {
			it('should emit workflow-pre-execute events', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(eventService.emit).toHaveBeenCalledWith('workflow-pre-execute', {
					executionId,
					userId: expectedUserId,
					data: workflowData,
					mode: 'manual',
				});
			});
		});

		describe('workflowExecuteAfter', () => {
			it('should emit workflow-post-execute events', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(eventService.emit).toHaveBeenCalledWith('workflow-post-execute', {
					executionId,
					runData: successfulRun,
					workflow: workflowData,
					userId: expectedUserId,
				});
			});

			it('should not emit workflow-post-execute events for waiting executions', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				expect(eventService.emit).not.toHaveBeenCalledWith('workflow-post-execute');
			});

			describe('execution-waiting audit event', () => {
				it('should emit execution-waiting when the last node is waiting for a webhook', async () => {
					const webhookWaitingRun = mock<IRun>({
						finished: true,
						status: 'waiting',
						waitTill: new Date(),
						storedAt: 'db',
					});
					// Assigning `data` outside the `mock()` call to avoid vitest-mock-extended wrapping it in a DeepMockProxy
					webhookWaitingRun.data = createRunExecutionData({
						resultData: {
							lastNodeExecuted: 'wait',
							runData: {
								wait: [
									{ metadata: { resumeUrl: 'https://example.test/webhook/abc' } },
								] as ITaskData[],
							},
						},
					});
					await lifecycleHooks.runHook('workflowExecuteAfter', [webhookWaitingRun, {}]);

					expect(eventService.emit).toHaveBeenCalledWith('execution-waiting', {
						executionId,
						workflowId,
					});
					expect(eventService.emit).not.toHaveBeenCalledWith(
						'workflow-post-execute',
						expect.anything(),
					);
				});

				it('should not emit execution-waiting when no node was executed', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

					expect(eventService.emit).not.toHaveBeenCalledWith(
						'execution-waiting',
						expect.anything(),
					);
				});

				it('should not emit execution-waiting when the last node is not waiting for a webhook', async () => {
					const nonWebhookWaitingRun = mock<IRun>({
						finished: true,
						status: 'waiting',
						waitTill: new Date(),
						storedAt: 'db',
					});
					nonWebhookWaitingRun.data = createRunExecutionData({
						resultData: {
							lastNodeExecuted: 'sendAndWait',
							runData: {
								sendAndWait: [{ metadata: {} }] as ITaskData[],
							},
						},
					});
					await lifecycleHooks.runHook('workflowExecuteAfter', [nonWebhookWaitingRun, {}]);

					expect(eventService.emit).not.toHaveBeenCalledWith(
						'execution-waiting',
						expect.anything(),
					);
				});

				it('should use the latest task run to determine webhook wait status', async () => {
					const latestTaskWebhookWaitingRun = mock<IRun>({
						finished: true,
						status: 'waiting',
						waitTill: new Date(),
						storedAt: 'db',
					});
					latestTaskWebhookWaitingRun.data = createRunExecutionData({
						resultData: {
							lastNodeExecuted: 'wait',
							runData: {
								wait: [
									{ metadata: {} },
									{ metadata: { resumeUrl: 'https://example.test/webhook/xyz' } },
								] as ITaskData[],
							},
						},
					});
					await lifecycleHooks.runHook('workflowExecuteAfter', [latestTaskWebhookWaitingRun, {}]);

					expect(eventService.emit).toHaveBeenCalledWith('execution-waiting', {
						executionId,
						workflowId,
					});
				});
			});

			it('should reset destination node to original destination', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [
					successfulRunWithRewiredDestination,
					{},
				]);

				expect(eventService.emit).toHaveBeenCalledWith('workflow-post-execute', {
					executionId,
					runData: successfulRunWithRewiredDestination,
					workflow: workflowData,
					userId: expectedUserId,
				});

				expect(successfulRunWithRewiredDestination.data.startData?.destinationNode).toEqual({
					nodeName,
					mode: 'inclusive',
				});
				expect(
					successfulRunWithRewiredDestination.data.startData?.originalDestinationNode,
				).toBeUndefined();
			});
		});
	};

	const nodeEventsTests = () => {
		describe('nodeExecuteBefore', () => {
			it('should emit node-pre-execute event', async () => {
				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);

				expect(eventService.emit).toHaveBeenCalledWith('node-pre-execute', {
					executionId,
					workflow: workflowData,
					nodeName,
					nodeType,
					nodeId,
				});
			});
		});

		describe('nodeExecuteAfter', () => {
			it('should emit node-post-execute event', async () => {
				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(eventService.emit).toHaveBeenCalledWith('node-post-execute', {
					executionId,
					workflow: workflowData,
					nodeName,
					nodeType,
					nodeId,
				});
			});
		});
	};

	const externalHooksTests = () => {
		describe('workflowExecuteBefore', () => {
			it('should not run workflow.preExecute hook', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(externalHooks.run).not.toHaveBeenCalled();
			});
		});

		describe('workflowExecuteAfter', () => {
			it('should run workflow.postExecute hook', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(externalHooks.run).toHaveBeenCalledWith('workflow.postExecute', [
					successfulRun,
					workflowData,
					executionId,
					workflowHookContext,
				]);
			});
		});
	};

	const statisticsTests = () => {
		describe('statistics events', () => {
			it('workflowExecuteAfter should emit workflowExecutionCompleted statistics event', async () => {
				executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
					updated: true,
					ended: true,
				});

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(workflowStatisticsService.emit).toHaveBeenCalledWith('workflowExecutionCompleted', {
					workflowData,
					fullRunData: successfulRun,
				});
			});

			it('nodeFetchedData should handle nodeFetchedData statistics event', async () => {
				await lifecycleHooks.runHook('nodeFetchedData', [workflowId, node]);

				expect(workflowStatisticsService.emit).toHaveBeenCalledWith('nodeFetchedData', {
					workflowId,
					node,
				});
			});
		});
	};

	describe('module lifecycle handlers', () => {
		const vetoed = new UnexpectedError('vetoed by a module');

		type HandlerClass = Parameters<LifecycleMetadata['register']>[0]['handlerClass'];

		class ThrowingHandler {
			async onWorkflowExecuteBefore() {
				throw vetoed;
			}
		}

		let registered: LifecycleMetadata;

		beforeEach(() => {
			// A fresh registry, so this handler is not visible to the handler-count assertions
			// in the other suites.
			registered = new LifecycleMetadata();
			registered.register({
				handlerClass: ThrowingHandler as unknown as HandlerClass,
				methodName: 'onWorkflowExecuteBefore',
				eventName: 'workflowExecuteBefore',
			});
			Container.set(ThrowingHandler, new ThrowingHandler());
		});

		it('lets a throw abort the hook run instead of swallowing it', async () => {
			const original = Container.get(LifecycleMetadata);
			Container.set(LifecycleMetadata, registered);

			try {
				const hooks = getLifecycleHooksForRegularMain(
					{ executionMode: 'manual', workflowData },
					executionId,
				);

				await expect(
					hooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]),
				).rejects.toThrow(vetoed);
			} finally {
				Container.set(LifecycleMetadata, original);
			}
		});

		describe('executedInThisProcess', () => {
			class RecordingHandler {
				contexts: WorkflowExecuteAfterContext[] = [];

				async onWorkflowExecuteAfter(ctx: WorkflowExecuteAfterContext) {
					this.contexts.push(ctx);
				}
			}

			const recorder = new RecordingHandler();

			const runModuleHandler = async (hooks: ExecutionLifecycleHooks) => {
				await hooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
				return recorder.contexts.at(-1);
			};

			let original: LifecycleMetadata;

			beforeEach(() => {
				recorder.contexts = [];
				const recording = new LifecycleMetadata();
				recording.register({
					handlerClass: RecordingHandler as unknown as HandlerClass,
					methodName: 'onWorkflowExecuteAfter',
					eventName: 'workflowExecuteAfter',
				});
				Container.set(RecordingHandler, recorder);
				original = Container.get(LifecycleMetadata);
				Container.set(LifecycleMetadata, recording);
			});

			afterEach(() => {
				Container.set(LifecycleMetadata, original);
			});

			it.each([
				['regular', getLifecycleHooksForRegularMain],
				['worker', getLifecycleHooksForScalingWorker],
			] as const)(
				'runs module completion handlers after the %s save finishes',
				async (_mode, createHooks) => {
					workflowData.settings = { saveDataErrorExecution: 'all' };
					const saveStarted = createDeferredPromise();
					const saveFinished = createDeferredPromise<ExecutionOutcomeSaveResult>();
					executionPersistence.saveExecutionOutcome.mockImplementationOnce(async () => {
						saveStarted.resolve();
						return await saveFinished.promise;
					});
					const hooks = createHooks({ executionMode: 'trigger', workflowData }, executionId);

					const completion = hooks.runHook('workflowExecuteAfter', [failedRun, {}]);
					await saveStarted.promise;

					expect(recorder.contexts).toHaveLength(0);

					saveFinished.resolve({ updated: true, ended: true });
					await completion;

					expect(recorder.contexts).toHaveLength(1);
					expect(recorder.contexts[0]).toMatchObject({
						executionId,
						mode: 'trigger',
						runData: { status: 'error' },
					});
				},
			);

			it.each([
				['regular', getLifecycleHooksForRegularMain],
				['worker', getLifecycleHooksForScalingWorker],
				['queue main', getLifecycleHooksForScalingMain],
			] as const)(
				'preserves the saved source in %s callbacks with no run-data source',
				async (_mode, createHooks) => {
					const hooks = createHooks(
						{
							executionMode: 'trigger',
							workflowData,
							executionData: createRunExecutionData({ manualData: { source: 'instance_ai' } }),
						},
						executionId,
					);

					expect(await runModuleHandler(hooks)).toMatchObject({ source: 'instance_ai' });
				},
			);

			it('should be false for the hooks of a process that only enqueued the run', async () => {
				const hooks = getLifecycleHooksForScalingMain(
					{ executionMode: 'manual', workflowData },
					executionId,
				);

				expect(await runModuleHandler(hooks)).toMatchObject({ executedInThisProcess: false });
			});

			it('should be true for the hooks of a process that runs the execution', async () => {
				const workerHooks = getLifecycleHooksForScalingWorker(
					{ executionMode: 'manual', workflowData },
					executionId,
				);
				const regularHooks = getLifecycleHooksForRegularMain(
					{ executionMode: 'manual', workflowData },
					executionId,
				);

				expect(await runModuleHandler(workerHooks)).toMatchObject({ executedInThisProcess: true });
				expect(await runModuleHandler(regularHooks)).toMatchObject({
					executedInThisProcess: true,
				});
			});

			describe('endedByThisSave', () => {
				it.each([
					[
						'regular',
						() =>
							getLifecycleHooksForRegularMain(
								{ executionMode: 'trigger', workflowData },
								executionId,
							),
					],
					[
						'worker',
						() =>
							getLifecycleHooksForScalingWorker(
								{ executionMode: 'trigger', workflowData },
								executionId,
							),
					],
					[
						'sub-execution',
						() => getLifecycleHooksForSubExecutions('integrated', executionId, workflowData),
					],
				] as const)('should follow the result of the %s save', async (_mode, createHooks) => {
					workflowData.settings = { saveDataSuccessExecution: 'all' };
					const hooks = createHooks();

					expect(await runModuleHandler(hooks)).toMatchObject({ endedByThisSave: true });

					executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
						updated: true,
						ended: false,
					});
					expect(await runModuleHandler(hooks)).toMatchObject({ endedByThisSave: false });
				});

				it('should follow the result of deleting a run that is not saved', async () => {
					workflowData.settings = { saveDataSuccessExecution: 'none' };
					const hooks = getLifecycleHooksForRegularMain(
						{ executionMode: 'trigger', workflowData },
						executionId,
					);
					executionPersistence.deleteInFlightExecution.mockResolvedValueOnce({ ended: false });

					expect(await runModuleHandler(hooks)).toMatchObject({ endedByThisSave: false });
				});

				describe('when a save loses its connection after the commit', () => {
					const connectionLost = () =>
						new QueryFailedError('COMMIT', [], new Error('Connection terminated unexpectedly'));

					const lostCommitRun = mock<IRun>({
						status: 'success',
						finished: true,
						waitTill: undefined,
						stoppedAt,
						storedAt: 'db',
					});

					beforeEach(() => {
						lostCommitRun.data = createRunExecutionData({ resultData: { runData: {} } });
					});

					afterEach(() => vi.setSystemTime(now));

					const runModuleHandlerThroughRetry = async (hooks: ExecutionLifecycleHooks) => {
						const handled = hooks.runHook('workflowExecuteAfter', [lostCommitRun, {}]);
						await vi.advanceTimersByTimeAsync(1000);
						await handled;
						return recorder.contexts.at(-1);
					};

					it.each([
						{ row: 'holds', heldByRow: true },
						{ row: 'does not hold', heldByRow: false },
					])(
						'should set endedByThisSave to $heldByRow when the row $row the outcome of the lost attempt',
						async ({ heldByRow }) => {
							workflowData.settings = { saveDataSuccessExecution: 'all' };
							const hooks = getLifecycleHooksForRegularMain(
								{ executionMode: 'trigger', workflowData },
								executionId,
							);
							executionPersistence.saveExecutionOutcome
								.mockRejectedValueOnce(connectionLost())
								.mockResolvedValueOnce({ updated: true, ended: false });
							executionPersistence.isEndedWith.mockResolvedValueOnce(heldByRow);

							expect(await runModuleHandlerThroughRetry(hooks)).toMatchObject({
								endedByThisSave: heldByRow,
							});
							expect(executionPersistence.isEndedWith).toHaveBeenCalledWith(
								executionId,
								expect.objectContaining({
									status: 'success',
									stoppedAt: lostCommitRun.stoppedAt,
								}),
							);
						},
					);

					it('should set endedByThisSave when the lost attempt deleted a run that is not saved', async () => {
						workflowData.settings = { saveDataSuccessExecution: 'none' };
						const hooks = getLifecycleHooksForRegularMain(
							{ executionMode: 'trigger', workflowData },
							executionId,
						);
						executionPersistence.deleteInFlightExecution
							.mockRejectedValueOnce(connectionLost())
							.mockResolvedValueOnce({ ended: false });
						executionPersistence.isEndedWith.mockResolvedValueOnce(true);

						expect(await runModuleHandlerThroughRetry(hooks)).toMatchObject({
							endedByThisSave: true,
						});
						expect(executionPersistence.isEndedWith).toHaveBeenCalledWith(executionId, {
							status: 'success',
							finished: true,
							stoppedAt: lostCommitRun.stoppedAt,
						});
					});
				});

				it('should be false for a process that only enqueued the run', async () => {
					const hooks = getLifecycleHooksForScalingMain(
						{ executionMode: 'trigger', workflowData },
						executionId,
					);

					expect(await runModuleHandler(hooks)).toMatchObject({ endedByThisSave: false });
				});
			});
		});
	});

	describe('getLifecycleHooksForRegularMain', () => {
		const createHooks = (
			executionMode: WorkflowExecuteMode = 'manual',
			suppressErrorWorkflow?: boolean,
		) =>
			getLifecycleHooksForRegularMain(
				{ executionMode, workflowData, pushRef, retryOf, userId, suppressErrorWorkflow },
				executionId,
			);

		/** Mirrors wait resume / crash recovery: run data rebuilt from the persisted execution. */
		const createHooksFromPersistedExecution = (
			executionMode: WorkflowExecuteMode,
			suppressErrorWorkflow?: boolean,
		) =>
			getLifecycleHooksForRegularMain(
				{
					executionMode,
					workflowData,
					executionData: createRunExecutionData({
						resultData: { runData: {} },
						manualData: { suppressErrorWorkflow },
					}),
				},
				executionId,
			);

		beforeEach(() => {
			lifecycleHooks = createHooks();
		});

		workflowEventTests(userId);
		nodeEventsTests();
		externalHooksTests();
		statisticsTests();

		describe('memory guard stops', () => {
			const memoryStoppedExecutions = Container.get(MemoryStoppedExecutions);
			const stopError = new WorkflowOperationError(
				'Execution stopped because the instance was running out of memory.',
			);
			const stoppedRun = () =>
				mock<IRun>({
					status: 'canceled',
					finished: false,
					waitTill: undefined,
					storedAt: 'db',
					data: createRunExecutionData({
						resultData: { runData: { [nodeName]: [taskData] }, lastNodeExecuted: 'Earlier Node' },
					}),
				});

			beforeEach(() => {
				memoryStoppedExecutions.enabled = true;
				memoryStoppedExecutions.markStopped(executionId, {
					error: stopError,
					runningNode: nodeName,
				});
			});

			afterEach(() => {
				memoryStoppedExecutions.forget(executionId);
				memoryStoppedExecutions.enabled = false;
			});

			it('should save a stopped execution as failed, without run data', async () => {
				lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [stoppedRun(), {}]);

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					executionId,
					expect.objectContaining({
						status: 'error',
						data: expect.objectContaining({
							resultData: expect.objectContaining({
								runData: {},
								lastNodeExecuted: nodeName,
								error: stopError,
							}),
						}),
					}),
					{ requireNotCanceled: true },
				);
			});

			it('should report a stopped execution as failed to later handlers', async () => {
				lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [stoppedRun(), {}]);

				expect(eventService.emit).toHaveBeenCalledWith(
					'workflow-post-execute',
					expect.objectContaining({ runData: expect.objectContaining({ status: 'error' }) }),
				);
			});

			it('should not save progress of a node that returns after the stop', async () => {
				workflowData.settings = { saveExecutionProgress: true };
				lifecycleHooks = createHooks();

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(executionPersistence.saveExecutionOutcome).not.toHaveBeenCalled();
				workflowData.settings = {};
			});

			it('should push nothing for a node that returns after the stop', async () => {
				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(push.send).not.toHaveBeenCalled();
			});

			it('should leave a run that was not stopped unchanged', async () => {
				memoryStoppedExecutions.forget(executionId);

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					executionId,
					expect.objectContaining({ status: 'success' }),
					{ requireNotCanceled: true },
				);
				expect(memoryStoppedExecutions.isFinishing(executionId)).toBe(true);
			});

			it('should not push the output when the stop comes while the push is prepared', async () => {
				memoryStoppedExecutions.forget(executionId);
				redactionProxy.processExecution.mockImplementation(async (execution) => {
					memoryStoppedExecutions.markStopped(executionId, {
						error: stopError,
						runningNode: nodeName,
					});
					return execution;
				});

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				const dataPushes = vi
					.mocked(push.send)
					.mock.calls.filter(([message]) => message.type === 'nodeExecuteAfterData');
				expect(dataPushes).toEqual([]);
			});

			it('should save progress only while the execution is running', async () => {
				memoryStoppedExecutions.forget(executionId);
				workflowData.settings = { saveExecutionProgress: true };
				lifecycleHooks = createHooks();

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
					executionId,
					expect.objectContaining({ status: 'running' }),
					{ requireNotFinished: true, requireStatus: 'running' },
				);
				workflowData.settings = {};
			});

			it.each(['workflowExecuteBefore', 'workflowExecuteResume'] as const)(
				'should clear the finishing mark when the execution starts again with %s',
				async (hookName) => {
					memoryStoppedExecutions.forget(executionId);
					lifecycleHooks = createHooks('trigger');
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
					expect(memoryStoppedExecutions.isFinishing(executionId)).toBe(true);

					lifecycleHooks = createHooks('trigger');
					await lifecycleHooks.runHook(hookName, [workflow, runExecutionData]);

					expect(memoryStoppedExecutions.isFinishing(executionId)).toBe(false);
				},
			);
		});

		it('should include execution source and telemetry metadata in workflow-post-execute events', async () => {
			const telemetryMetadata = {
				mockDataSources: ['trigger_input' as const],
			};
			const lifecycleHooks = getLifecycleHooksForRegularMain(
				{
					executionMode: 'manual',
					workflowData,
					pushRef,
					retryOf,
					userId,
					source: 'instance_ai',
					telemetryMetadata,
				},
				executionId,
			);

			await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

			expect(eventService.emit).toHaveBeenCalledWith('workflow-post-execute', {
				executionId,
				runData: successfulRun,
				workflow: workflowData,
				userId,
				source: 'instance_ai',
				telemetryMetadata,
			});
		});

		it('should setup the correct set of hooks', () => {
			expect(lifecycleHooks).toBeInstanceOf(ExecutionLifecycleHooks);
			expect(lifecycleHooks.mode).toBe('manual');
			expect(lifecycleHooks.executionId).toBe(executionId);
			expect(lifecycleHooks.workflowData).toEqual(workflowData);

			const { handlers } = lifecycleHooks;
			expect(handlers.nodeExecuteBefore).toHaveLength(2);
			expect(handlers.nodeExecuteAfter).toHaveLength(2);
			expect(handlers.workflowExecuteBefore).toHaveLength(3);
			expect(handlers.workflowExecuteAfter).toHaveLength(6);
			expect(handlers.workflowExecuteResume).toHaveLength(1);
			expect(handlers.nodeFetchedData).toHaveLength(1);
			expect(handlers.sendResponse).toHaveLength(0);
			expect(handlers.sendChunk).toHaveLength(0);
		});

		describe('nodeExecuteBefore', () => {
			it('should send nodeExecuteBefore push event', async () => {
				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);

				expect(push.send).toHaveBeenCalledWith(
					{
						type: 'nodeExecuteBefore',
						data: { executionId, nodeName, sequenceNumber: 0, data: taskStartedData },
					},
					pushRef,
					userId,
				);
			});
		});

		describe('node event sequencing', () => {
			it('assigns a strictly increasing sequence number across the whole execution', async () => {
				const secondNode = 'Second Node';

				// Two nodes run start-to-finish on a single execution's hooks.
				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);
				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);
				await lifecycleHooks.runHook('nodeExecuteBefore', [secondNode, taskStartedData]);
				await lifecycleHooks.runHook('nodeExecuteAfter', [secondNode, taskData, runExecutionData]);

				const isNodeEvent = (
					message: PushMessage,
				): message is Extract<PushMessage, { type: 'nodeExecuteBefore' | 'nodeExecuteAfter' }> =>
					message.type === 'nodeExecuteBefore' || message.type === 'nodeExecuteAfter';

				const sequenceNumbers = push.send.mock.calls
					.map(([message]) => message)
					.filter(isNodeEvent)
					.map((message) => message.data.sequenceNumber);

				// One counter for the whole execution, spanning both node boundaries
				// and both event kinds: before(A) < after(A) < before(B) < after(B).
				expect(sequenceNumbers).toEqual([0, 1, 2, 3]);
			});
		});

		describe('nodeExecuteAfter', () => {
			it('should send nodeExecuteAfter and nodeExecuteAfterData push events', async () => {
				const mockTaskData: ITaskData = {
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					source: [],
					data: {
						main: [
							[
								{
									json: { key: 'value' },
									binary: {
										data: {
											id: '123',
											data: '',
											mimeType: 'text/plain',
										},
									},
								},
							],
						],
					},
				};

				await lifecycleHooks.runHook('nodeExecuteAfter', [
					nodeName,
					mockTaskData,
					runExecutionData,
				]);

				const { data: _, ...taskDataWithoutData } = mockTaskData;

				expect(push.send).toHaveBeenNthCalledWith(
					1,
					{
						type: 'nodeExecuteAfter',
						data: {
							executionId,
							nodeName,
							sequenceNumber: 0,
							itemCountByConnectionType: {
								main: [1],
							},
							data: taskDataWithoutData,
						},
					},
					pushRef,
					userId,
				);

				expect(push.send).toHaveBeenNthCalledWith(
					2,
					{
						type: 'nodeExecuteAfterData',
						data: {
							executionId,
							nodeName,
							itemCountByConnectionType: {
								main: [1],
							},
							data: mockTaskData,
						},
					},
					pushRef,
					userId,
					true,
				);
			});

			it('should save execution progress when enabled', async () => {
				workflowData.settings = { saveExecutionProgress: true };
				lifecycleHooks = createHooks();

				expect(lifecycleHooks.handlers.nodeExecuteAfter).toHaveLength(3);

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(executionRepository.findSingleExecution).not.toHaveBeenCalled();
				expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
					executionId,
					{ data: runExecutionData, status: 'running' },
					{ requireNotFinished: true, requireNotCanceled: true },
				);
			});

			it('should not save execution progress when disabled', async () => {
				workflowData.settings = { saveExecutionProgress: false };
				lifecycleHooks = createHooks();

				expect(lifecycleHooks.handlers.nodeExecuteAfter).toHaveLength(2);

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(executionRepository.findSingleExecution).not.toHaveBeenCalled();
			});

			it('should send redacted data in nodeExecuteAfterData when redaction modifies it', async () => {
				const mockTaskData: ITaskData = {
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					source: [],
					data: {
						main: [[{ json: { secret: 'original-value' } }]],
					},
				};

				const redactedTaskData: ITaskData = {
					...mockTaskData,
					data: { main: [[{ json: { secret: 'REDACTED' } }]] },
				};

				redactionProxy.processExecution.mockImplementation(async (execution) => ({
					...execution,
					data: {
						...execution.data,
						resultData: { runData: { [nodeName]: [redactedTaskData] } },
					},
				}));

				await lifecycleHooks.runHook('nodeExecuteAfter', [
					nodeName,
					mockTaskData,
					runExecutionData,
				]);

				expect(redactionProxy.processExecution).toHaveBeenCalledTimes(1);
				const [redactableExec, options] = redactionProxy.processExecution.mock.calls[0];
				expect(redactableExec).toHaveProperty('workflowId', workflowId);
				expect(options.keepOriginal).toBe(true);
				expect(options.user).toBeDefined();

				// nodeExecuteAfter (metadata-only) comes from the same redacted task data
				const { data: _, ...redactedMetadata } = redactedTaskData;
				expect(push.send).toHaveBeenNthCalledWith(
					1,
					expect.objectContaining({
						type: 'nodeExecuteAfter',
						data: expect.objectContaining({ data: redactedMetadata }),
					}),
					pushRef,
					userId,
				);

				// nodeExecuteAfterData contains redacted data
				expect(push.send).toHaveBeenNthCalledWith(
					2,
					{
						type: 'nodeExecuteAfterData',
						data: {
							executionId,
							nodeName,
							itemCountByConnectionType: { main: [1] },
							data: redactedTaskData,
						},
					},
					pushRef,
					userId,
					true,
				);
			});

			it('should invoke processExecution for nodeExecuteAfterData', async () => {
				const mockTaskData: ITaskData = {
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: { key: 'value' } }]] },
				};

				await lifecycleHooks.runHook('nodeExecuteAfter', [
					nodeName,
					mockTaskData,
					runExecutionData,
				]);

				expect(userRepository.findOne).toHaveBeenCalled();
				expect(redactionProxy.processExecution).toHaveBeenCalledTimes(1);
			});

			it('should redact data for the user who owns the push reference', async () => {
				const pushRefUserId = 'push-owner';
				const pushOwner = mock<User>({ id: pushRefUserId });
				userRepository.findOne.mockResolvedValue(pushOwner);
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{
						executionMode: 'manual',
						workflowData,
						pushRef,
						pushRefUserId,
						userId: 'run-user',
					},
					executionId,
				);

				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

				expect(userRepository.findOne).toHaveBeenCalledWith({
					where: { id: pushRefUserId },
					relations: ['role'],
				});
				expect(redactionProxy.processExecution).toHaveBeenCalledWith(expect.anything(), {
					user: pushOwner,
					keepOriginal: true,
				});
				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'nodeExecuteAfterData' }),
					pushRef,
					pushRefUserId,
					true,
				);
			});

			it('should skip nodeExecuteAfterData push when userId is not provided (e.g. webhook execution missing userId)', async () => {
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{ executionMode: 'manual', workflowData, pushRef, retryOf, userId: undefined },
					executionId,
				);

				const mockTaskData: ITaskData = {
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: { key: 'value' } }]] },
				};

				await lifecycleHooks.runHook('nodeExecuteAfter', [
					nodeName,
					mockTaskData,
					runExecutionData,
				]);

				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'nodeExecuteAfter' }),
					pushRef,
					undefined,
				);

				const dataPushes = vi
					.mocked(push.send)
					.mock.calls.filter(([message]) => message.type === 'nodeExecuteAfterData');
				expect(dataPushes).toEqual([]);
			});

			it('should skip nodeExecuteAfterData push when user cannot be resolved', async () => {
				userRepository.findOne.mockResolvedValue(null);
				lifecycleHooks = createHooks();

				const mockTaskData: ITaskData = {
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: { key: 'value' } }]] },
				};

				await lifecycleHooks.runHook('nodeExecuteAfter', [
					nodeName,
					mockTaskData,
					runExecutionData,
				]);

				// nodeExecuteAfter (metadata-only) is still sent
				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'nodeExecuteAfter' }),
					pushRef,
					userId,
				);

				// nodeExecuteAfterData is NOT sent
				const dataPushes = vi
					.mocked(push.send)
					.mock.calls.filter(([message]) => message.type === 'nodeExecuteAfterData');
				expect(dataPushes).toEqual([]);

				expect(redactionProxy.processExecution).not.toHaveBeenCalled();
			});

			describe('node metadata push', () => {
				const errorTaskData = (): ITaskData => ({
					startTime: 1,
					executionTime: 1,
					executionIndex: 0,
					executionStatus: 'error',
					source: [],
					data: { main: [[{ json: { key: 'value' } }]] },
					inputOverride: { ai_languageModel: [[{ json: { prompt: 'input-value' } }]] },
					error: {
						name: 'NodeApiError',
						message: 'error-message',
						description: 'details',
						httpCode: '401',
					} as unknown as ITaskData['error'],
					metadata: {
						subNodeExecutionData: { actions: [], metadata: {} },
					},
				});

				const metadataPush = () =>
					vi.mocked(push.send).mock.calls.find(([message]) => message.type === 'nodeExecuteAfter');

				const redactionCases: Array<[string, Partial<RedactionContext>]> = [
					['the policy redacts and the user cannot reveal', {}],
					['a credential is inaccessible', { enforceCredentialUsabilityRedaction: true }],
					['dynamic credentials ran as another user', { enforceDynCredRedaction: true }],
				];

				it.each(redactionCases)(
					'should send redacted error and input in node metadata push when %s',
					async (_reason, contextOverrides) => {
						const strategy = new FullItemRedactionStrategy();
						redactionProxy.processExecution.mockImplementation(async (execution) => {
							const copy = {
								...execution,
								data: {
									...execution.data,
									resultData: { runData: structuredClone(execution.data.resultData.runData) },
								},
							};
							await strategy.apply(copy, {
								redactExecutionData: undefined,
								userCanReveal: false,
								enforceDynCredRedaction: false,
								enforceCredentialUsabilityRedaction: false,
								inaccessibleCredentialIds: [],
								redactedBySubWorkflow: false,
								memo: new Map(),
								...contextOverrides,
							} as RedactionContext);
							return copy;
						});

						await lifecycleHooks.runHook('nodeExecuteAfter', [
							nodeName,
							errorTaskData(),
							runExecutionData,
						]);

						const pushed = metadataPush()?.[0].data as { data: ITaskData };
						expect(pushed.data).not.toHaveProperty('error');
						expect(pushed.data.redactedError).toEqual({ type: 'NodeApiError', httpCode: '401' });
						expect(pushed.data.executionStatus).toBe('error');
						expect(pushed.data.inputOverride).toEqual({
							ai_languageModel: [[expect.objectContaining({ json: {} })]],
						});
						expect(pushed.data.metadata).not.toHaveProperty('subNodeExecutionData');
						expect(JSON.stringify(pushed)).not.toContain('error-message');
						expect(JSON.stringify(pushed)).not.toContain('input-value');

						// The metadata push still goes before the data push
						expect(vi.mocked(push.send).mock.calls.map(([message]) => message.type)).toEqual([
							'nodeExecuteAfter',
							'nodeExecuteAfterData',
						]);
					},
				);

				it('should send full error and input in node metadata push when nothing is redacted', async () => {
					const taskData = errorTaskData();

					await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);

					const { data: _, ...expected } = taskData;
					expect(metadataPush()?.[0].data).toEqual(expect.objectContaining({ data: expected }));
				});

				it('should send minimal node metadata when user cannot be resolved', async () => {
					userRepository.findOne.mockResolvedValue(null);
					lifecycleHooks = createHooks();

					await lifecycleHooks.runHook('nodeExecuteAfter', [
						nodeName,
						errorTaskData(),
						runExecutionData,
					]);

					const pushed = metadataPush()?.[0].data as { data: ITaskData };
					expect(pushed.data).not.toHaveProperty('error');
					expect(pushed.data).not.toHaveProperty('inputOverride');
					expect(pushed.data.metadata).toEqual({});
					expect(pushed.data.redactedError).toEqual({ type: 'NodeApiError', httpCode: '401' });
					expect(pushed.data.executionStatus).toBe('error');
				});

				it('should send minimal node metadata when redaction fails', async () => {
					redactionProxy.processExecution.mockRejectedValue(new Error('redaction failed'));

					await lifecycleHooks.runHook('nodeExecuteAfter', [
						nodeName,
						errorTaskData(),
						runExecutionData,
					]);

					const pushed = metadataPush()?.[0].data as { data: ITaskData };
					expect(pushed.data).not.toHaveProperty('error');
					expect(pushed.data).not.toHaveProperty('inputOverride');
					expect(pushed.data.redactedError).toEqual({ type: 'NodeApiError', httpCode: '401' });
					const dataPushes = vi
						.mocked(push.send)
						.mock.calls.filter(([message]) => message.type === 'nodeExecuteAfterData');
					expect(dataPushes).toEqual([]);
				});
			});
		});

		describe('workflowExecuteBefore', () => {
			it('should send executionStarted push event', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(push.send).toHaveBeenCalledWith(
					{
						type: 'executionStarted',
						data: {
							executionId,
							mode: 'manual',
							retryOf,
							workflowId: 'test-workflow-id',
							workflowName: 'Test Workflow',
							startedAt: now,
							flattedRunData: '[{}]',
						},
					},
					pushRef,
					userId,
				);
			});

			it('should not run workflow.preExecute on workflowExecuteBefore', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(externalHooks.run).not.toHaveBeenCalled();
			});

			it('should send redacted flattedRunData when redaction modifies it', async () => {
				const originalRunData = {
					[nodeName]: [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: { main: [[{ json: { secret: 'original' } }]] },
						} as ITaskData,
					],
				};
				const redactedRunData = {
					[nodeName]: [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: { main: [[{ json: { secret: 'REDACTED' } }]] },
						} as ITaskData,
					],
				};

				const execData = createRunExecutionData({
					resultData: { runData: originalRunData },
				});

				redactionProxy.processExecution.mockImplementation(async (execution) => ({
					...execution,
					data: {
						...execution.data,
						resultData: { runData: redactedRunData },
					},
				}));

				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, execData]);

				expect(redactionProxy.processExecution).toHaveBeenCalledTimes(1);
				const [redactableExec, options] = redactionProxy.processExecution.mock.calls[0];
				expect(redactableExec).toHaveProperty('workflowId', workflowId);
				expect(options.keepOriginal).toBe(true);
				expect(options.user).toBeDefined();

				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'executionStarted',
						data: expect.objectContaining({
							flattedRunData: stringify(redactedRunData),
						}),
					}),
					pushRef,
					userId,
				);
			});

			it('should send executionStarted with empty runData when user cannot be resolved (fail-closed)', async () => {
				userRepository.findOne.mockResolvedValue(null);
				lifecycleHooks = createHooks();

				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'executionStarted',
						data: expect.objectContaining({
							flattedRunData: '[{}]',
						}),
					}),
					pushRef,
					userId,
				);
				expect(redactionProxy.processExecution).not.toHaveBeenCalled();
			});

			it('should not call processExecution when runData is empty', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(redactionProxy.processExecution).not.toHaveBeenCalled();
				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'executionStarted',
						data: expect.objectContaining({
							flattedRunData: '[{}]',
						}),
					}),
					pushRef,
					userId,
				);
			});
		});

		describe('workflowExecuteAfter', () => {
			it('should send executionFinished push event', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
				expect(push.send).toHaveBeenCalledWith(
					{
						type: 'executionFinished',
						data: {
							executionId,
							status: 'success',
							workflowId: 'test-workflow-id',
						},
					},
					pushRef,
					userId,
				);
			});

			it('should send executionWaiting push event', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				expect(push.send).toHaveBeenCalledWith(
					{
						type: 'executionWaiting',
						data: { executionId },
					},
					pushRef,
					userId,
				);
			});

			describe('saving static data', () => {
				it('should skip saving static data for manual executions', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

					expect(workflowStaticDataService.saveStaticDataById).not.toHaveBeenCalled();
				});

				it('should save static data for prod executions', async () => {
					lifecycleHooks = createHooks('trigger');

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

					expect(workflowStaticDataService.saveStaticDataById).toHaveBeenCalledWith(
						workflowId,
						staticData,
					);
				});

				it('should handle static data saving errors', async () => {
					lifecycleHooks = createHooks('trigger');

					const error = new Error('Static data save failed');
					workflowStaticDataService.saveStaticDataById.mockRejectedValueOnce(error);

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

					expect(errorReporter.error).toHaveBeenCalledWith(error);
				});
			});

			describe('saving execution data', () => {
				it('should update execution with proper data', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
						executionId,
						expect.objectContaining({
							finished: true,
							status: 'success',
						}),
						{ requireNotCanceled: true },
					);
				});

				it.each([
					{ settings: { saveDataSuccessExecution: 'none' as const }, run: successfulRun },
					{ settings: { saveDataErrorExecution: 'none' as const }, run: failedRun },
				])(
					'should pass the final $run.status state when deleting an unsaved execution',
					async ({ settings, run }) => {
						workflowData.settings = settings;
						lifecycleHooks = createHooks('trigger');

						await lifecycleHooks.runHook('workflowExecuteAfter', [run, {}]);

						expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledWith(
							{ workflowId, executionId, storedAt: 'db' },
							{ status: run.status, finished: run.finished, stoppedAt: run.stoppedAt },
						);
						expect(executionPersistence.saveExecutionOutcome).not.toHaveBeenCalled();
					},
				);

				it('should not delete unfinished executions', async () => {
					const unfinishedRun = mock<IRun>({ finished: false, status: 'running' });

					await lifecycleHooks.runHook('workflowExecuteAfter', [unfinishedRun, {}]);

					expect(executionPersistence.hardDelete).not.toHaveBeenCalled();
				});

				it('should not delete waiting executions', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

					expect(executionPersistence.hardDelete).not.toHaveBeenCalled();
				});

				describe('when manual saving is disabled', () => {
					beforeEach(() => {
						workflowData.settings = { saveManualExecutions: false };
						lifecycleHooks = createHooks();
						unsavedManualExecutionService.keep.mockResolvedValue(true);
					});

					it('should soft delete the execution, then keep its run data for its starter', async () => {
						await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

						expect(executionRepository.softDelete).toHaveBeenCalledWith(executionId);
						expect(unsavedManualExecutionService.keep).toHaveBeenCalledWith(executionId);
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
							executionId,
							expect.objectContaining({ status: 'error', data: failedRun.data }),
							{ requireNotCanceled: true, includeDeleted: true },
						);
						const [deleteOrder] = executionRepository.softDelete.mock.invocationCallOrder;
						const [writeOrder] = executionPersistence.saveExecutionOutcome.mock.invocationCallOrder;
						expect(deleteOrder).toBeLessThan(writeOrder);
					});

					it('should keep the data of a canceled run without the cancel guard', async () => {
						const canceledRun = mock<IRun>({
							status: 'canceled',
							finished: false,
							waitTill: undefined,
							storedAt: 'db',
							data: failedRun.data,
						});

						await lifecycleHooks.runHook('workflowExecuteAfter', [canceledRun, {}]);

						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
							executionId,
							expect.objectContaining({ status: 'canceled' }),
							{ includeDeleted: true },
						);
					});

					it('should soft delete with the final state in one write when no user can read the execution', async () => {
						unsavedManualExecutionService.keep.mockResolvedValue(false);

						await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

						expect(executionPersistence.softDeleteWithOutcome).toHaveBeenCalledWith(executionId, {
							status: 'success',
							finished: true,
							stoppedAt: successfulRun.stoppedAt,
						});
						expect(executionRepository.softDelete).not.toHaveBeenCalled();
						expect(executionPersistence.saveExecutionOutcome).not.toHaveBeenCalled();
					});

					it('should not fail the run when keeping its data fails', async () => {
						executionPersistence.saveExecutionOutcome.mockRejectedValueOnce(
							new Error('Storage unavailable'),
						);

						await expect(
							lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]),
						).resolves.not.toThrow();
					});
				});

				it('should not soft delete manual executions with waitTill', async () => {
					lifecycleHooks.workflowData.settings = { saveManualExecutions: false };
					lifecycleHooks = createHooks();

					await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

					expect(executionRepository.softDelete).not.toHaveBeenCalled();
					expect(unsavedManualExecutionService.keep).not.toHaveBeenCalled();
				});

				describe('when the database is unreachable', () => {
					const connectionRefused = () =>
						Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
							code: 'ECONNREFUSED',
						});

					afterEach(() => vi.setSystemTime(now));

					it('should save the outcome once the database is reachable again', async () => {
						executionPersistence.saveExecutionOutcome
							.mockRejectedValueOnce(connectionRefused())
							.mockRejectedValueOnce(connectionRefused());

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
						await vi.advanceTimersByTimeAsync(3000);
						await hookRun;

						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(3);
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenLastCalledWith(
							executionId,
							expect.objectContaining({ status: 'success', finished: true }),
							{ requireNotCanceled: true },
						);
						expect(push.send).toHaveBeenCalledWith(
							expect.objectContaining({ type: 'executionFinished' }),
							pushRef,
							userId,
						);
					});

					it('should save a waiting run with its wait time', async () => {
						executionPersistence.saveExecutionOutcome.mockRejectedValueOnce(connectionRefused());

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);
						await vi.advanceTimersByTimeAsync(1000);
						await hookRun;

						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(2);
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenLastCalledWith(
							executionId,
							expect.objectContaining({ status: 'waiting', waitTill: waitingRun.waitTill }),
							{ requireNotCanceled: true },
						);
					});

					it('should start the error workflow once, after the failed run is saved', async () => {
						lifecycleHooks = createHooks('trigger');
						workflowData.settings = { errorWorkflow: 'error-workflow-id' };
						ownershipService.getWorkflowProjectCached
							.calledWith(workflowId)
							.mockResolvedValue(mock<Project>());
						executionPersistence.saveExecutionOutcome.mockRejectedValueOnce(connectionRefused());

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);
						await flushErrorWorkflowDispatch();
						expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();

						await vi.advanceTimersByTimeAsync(1000);
						await hookRun;
						await flushErrorWorkflowDispatch();

						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(2);
						expect(workflowExecutionService.executeErrorWorkflow).toHaveBeenCalledTimes(1);
						expect(workflowStatisticsService.emit).toHaveBeenCalledTimes(1);
					});

					it('should delete an execution that is not saved once the database is reachable again', async () => {
						workflowData.settings = { saveDataSuccessExecution: 'none' };
						lifecycleHooks = createHooks('trigger');
						executionPersistence.deleteInFlightExecution.mockRejectedValueOnce(
							new QueryFailedError(
								'UPDATE',
								[],
								Object.assign(new Error('terminating connection due to administrator command'), {
									code: '57P01',
								}),
							),
						);

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
						await vi.advanceTimersByTimeAsync(1000);
						await hookRun;

						expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledTimes(2);
						expect(executionPersistence.saveExecutionOutcome).not.toHaveBeenCalled();
					});

					it('should soft delete an unsaved manual execution once the database is reachable again', async () => {
						workflowData.settings = { saveManualExecutions: false };
						lifecycleHooks = createHooks();
						unsavedManualExecutionService.keep.mockResolvedValue(false);
						executionPersistence.softDeleteWithOutcome.mockRejectedValueOnce(
							new Error('Connection terminated unexpectedly'),
						);

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
						await vi.advanceTimersByTimeAsync(1000);
						await hookRun;

						expect(executionPersistence.softDeleteWithOutcome).toHaveBeenCalledTimes(2);
					});

					it('should soft delete a kept manual execution once the database is reachable again', async () => {
						workflowData.settings = { saveManualExecutions: false };
						lifecycleHooks = createHooks();
						unsavedManualExecutionService.keep.mockResolvedValue(true);
						executionRepository.softDelete.mockRejectedValueOnce(connectionRefused());

						const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
						await vi.advanceTimersByTimeAsync(1000);
						await hookRun;

						expect(executionRepository.softDelete).toHaveBeenCalledTimes(2);
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1);
					});

					it('should not retry a save that fails for another reason', async () => {
						const error = new RangeError('Invalid string length');
						executionPersistence.saveExecutionOutcome.mockRejectedValueOnce(error);

						await expect(
							lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]),
						).rejects.toThrow(error);
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1);
					});
				});
			});

			describe('saving metadata', () => {
				it('should save metadata in regular main mode', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
				});

				it('should not save metadata if execution has none', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(executionMetadataService.save).not.toHaveBeenCalled();
				});

				it('should save metadata even if execution will be kept (not deleted)', async () => {
					lifecycleHooks = createHooks('trigger');
					workflowData.settings = {
						saveDataSuccessExecution: 'all',
					};

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
					expect(executionPersistence.hardDelete).not.toHaveBeenCalled();
				});
			});

			describe('error workflow', () => {
				it('should not execute error workflow for manual executions', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

					expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
				});

				it('should execute error workflow for failed non-manual executions', async () => {
					lifecycleHooks = createHooks('trigger');

					const errorWorkflow = 'error-workflow-id';
					workflowData.settings = { errorWorkflow };
					const project = mock<Project>();
					ownershipService.getWorkflowProjectCached
						.calledWith(workflowId)
						.mockResolvedValue(project);

					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

					await flushErrorWorkflowDispatch();
					expect(workflowExecutionService.executeErrorWorkflow).toHaveBeenCalledWith(
						errorWorkflow,
						{
							workflow: {
								id: workflowId,
								name: workflowData.name,
							},
							execution: {
								id: executionId,
								error: expressionError,
								mode: 'trigger',
								retryOf,
								lastNodeExecuted: undefined,
								url: `http://localhost:5678/workflow/${workflowId}/executions/${executionId}`,
							},
						},
						project,
					);
				});

				it('should not execute error workflow when the run opts out of it', async () => {
					lifecycleHooks = createHooks('trigger', true);

					workflowData.settings = { errorWorkflow: 'error-workflow-id' };
					ownershipService.getWorkflowProjectCached
						.calledWith(workflowId)
						.mockResolvedValue(mock<Project>());

					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

					expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
				});

				it('should honour the opt-out when run data is rebuilt from a persisted execution', async () => {
					lifecycleHooks = createHooksFromPersistedExecution('trigger', true);

					workflowData.settings = { errorWorkflow: 'error-workflow-id' };
					ownershipService.getWorkflowProjectCached
						.calledWith(workflowId)
						.mockResolvedValue(mock<Project>());

					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

					expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
				});

				it('should still execute error workflow when a persisted execution did not opt out', async () => {
					lifecycleHooks = createHooksFromPersistedExecution('trigger');

					const errorWorkflow = 'error-workflow-id';
					workflowData.settings = { errorWorkflow };
					ownershipService.getWorkflowProjectCached
						.calledWith(workflowId)
						.mockResolvedValue(mock<Project>());

					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

					await flushErrorWorkflowDispatch();
					expect(workflowExecutionService.executeErrorWorkflow).toHaveBeenCalledWith(
						errorWorkflow,
						expect.objectContaining({ workflow: { id: workflowId, name: workflowData.name } }),
						expect.anything(),
					);
				});
			});

			it('should restore binary data IDs after workflow execution for webhooks', async () => {
				mockInstance(BinaryDataConfig, { mode: 'filesystem' });
				lifecycleHooks = createHooks('webhook');

				(successfulRun.data.resultData.runData = {
					[nodeName]: [
						{
							startTime: 1,
							executionIndex: 0,
							executionTime: 1,
							source: [],
							data: {
								main: [
									[
										{
											json: {},
											binary: {
												data: {
													id: `filesystem-v2:workflows/${workflowId}/executions/temp/binary_data/123`,
													data: '',
													mimeType: 'text/plain',
												},
											},
										},
									],
								],
							},
						},
					],
				}),
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(binaryDataService.rename).toHaveBeenCalledWith(
					'workflows/test-workflow-id/executions/temp/binary_data/123',
					'workflows/test-workflow-id/executions/test-execution-id/binary_data/123',
				);
			});

			it.each(['webhook', 'manual', 'trigger'] as const)(
				'should assign database binary data to the execution before the save in %s mode',
				async (mode) => {
					lifecycleHooks = createHooks(mode);
					successfulRun.data.resultData.runData = runDataWithBinary(`database:${databaseFileId}`);

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(databaseManager.assignToExecution).toHaveBeenCalledWith(
						[databaseFileId],
						executionId,
					);
					expect(databaseManager.assignToExecution.mock.invocationCallOrder[0]).toBeLessThan(
						executionPersistence.saveExecutionOutcome.mock.invocationCallOrder[0],
					);
				},
			);
		});

		describe('user of the pushRef', () => {
			const EDITOR_ID = 'editor';

			it('sends push events to the stored user of the pushRef', async () => {
				const executionData = Object.assign(
					createRunExecutionData({ resultData: { runData: {} } }),
					{
						pushRefUserId: EDITOR_ID,
					},
				);
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{
						executionMode: 'manual',
						workflowData,
						pushRef,
						retryOf,
						userId: 'publisher',
						executionData,
					},
					executionId,
				);

				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);

				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'nodeExecuteBefore' }),
					pushRef,
					EDITOR_ID,
				);
			});

			it('sends push events to the stored manual run user when no pushRef user is stored', async () => {
				const executionData = createRunExecutionData({
					resultData: { runData: {} },
					manualData: { userId: EDITOR_ID },
				});
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{
						executionMode: 'manual',
						workflowData,
						pushRef,
						retryOf,
						userId: undefined,
						executionData,
					},
					executionId,
				);

				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);

				expect(push.send).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'nodeExecuteBefore' }),
					pushRef,
					EDITOR_ID,
				);
			});

			it('stores the user of the pushRef when a manual run goes to waiting', async () => {
				lifecycleHooks = createHooks();

				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				const payload = executionPersistence.saveExecutionOutcome.mock.calls[0][1];
				expect(payload.data?.pushRefUserId).toBe(userId);
			});

			it('stores no user of the pushRef when a manual run without a pushRef goes to waiting', async () => {
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{ executionMode: 'manual', workflowData, retryOf, userId },
					executionId,
				);

				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				const payload = executionPersistence.saveExecutionOutcome.mock.calls[0][1];
				expect(payload.data?.pushRefUserId).toBeUndefined();
			});
		});

		describe("when pushRef isn't set", () => {
			beforeEach(() => {
				lifecycleHooks = getLifecycleHooksForRegularMain(
					{ executionMode: 'manual', workflowData, retryOf },
					executionId,
				);
			});

			it('should not setup any push hooks', async () => {
				const { handlers } = lifecycleHooks;
				expect(handlers.nodeExecuteBefore).toHaveLength(1);
				expect(handlers.nodeExecuteAfter).toHaveLength(1);
				expect(handlers.workflowExecuteBefore).toHaveLength(2);
				expect(handlers.workflowExecuteAfter).toHaveLength(5);

				await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);
				await lifecycleHooks.runHook('nodeExecuteAfter', [nodeName, taskData, runExecutionData]);
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);
				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(push.send).not.toHaveBeenCalled();
			});
		});
	});

	describe('the agent tool call on workflow events', () => {
		const parentAgentRun: RelatedAgentRun = {
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: 'thread-1',
			runId: 'run-1',
			toolCallId: 'call-1',
			agentServiceAccountId: 'sa-1',
		};
		const executionData = () =>
			createRunExecutionData({ resultData: { runData: {} }, parentAgentRun });

		it.each([
			{
				hooks: 'regular main',
				create: () =>
					getLifecycleHooksForRegularMain(
						{ executionMode: 'manual', workflowData, executionData: executionData() },
						executionId,
					),
			},
			{
				hooks: 'scaling main',
				create: () =>
					getLifecycleHooksForScalingMain(
						{ executionMode: 'manual', workflowData, executionData: executionData() },
						executionId,
					),
			},
		])('passes the marker of the run data to both workflow events ($hooks)', async ({ create }) => {
			const hooks = create();

			await hooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);
			// The run that main gets back from a worker can be a slim summary without the marker.
			await hooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-pre-execute',
				expect.objectContaining({ parentAgentRun }),
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-post-execute',
				expect.objectContaining({ parentAgentRun, runData: successfulRun }),
			);
		});

		it('passes no marker to the workflow events of a sub-execution', async () => {
			const hooks = getLifecycleHooksForSubExecutions('integrated', executionId, workflowData);

			await hooks.runHook('workflowExecuteBefore', [workflow, executionData()]);

			const preExecute = eventService.emit.mock.calls.find(
				([eventName]) => eventName === 'workflow-pre-execute',
			);
			expect(preExecute).toBeDefined();
			expect(preExecute?.[1]).not.toHaveProperty('parentAgentRun');
		});
	});

	describe('the recorded trigger on workflow events', () => {
		it.each([
			{ hooks: 'regular main', create: getLifecycleHooksForRegularMain },
			{ hooks: 'scaling main', create: getLifecycleHooksForScalingMain },
		])(
			'keeps the recorded trigger when an early failure returns new run data ($hooks)',
			async ({ create: createHooks }) => {
				const hooks = createHooks(
					{
						executionMode: 'webhook',
						workflowData,
						executionData: createRunExecutionData({
							startData: { triggerNodeType: 'n8n-nodes-base.webhook' },
						}),
					},
					executionId,
				);
				const run = { ...successfulRun, data: createRunExecutionData() };

				await hooks.runHook('workflowExecuteAfter', [run, {}]);

				expect(run.data.startData?.triggerNodeType).toBe('n8n-nodes-base.webhook');
				expect(eventService.emit).toHaveBeenCalledWith(
					'workflow-post-execute',
					expect.objectContaining({ runData: run }),
				);
			},
		);
	});

	describe('getLifecycleHooksForScalingMain', () => {
		beforeEach(() => {
			lifecycleHooks = getLifecycleHooksForScalingMain(
				{
					executionMode: 'manual',
					workflowData,
					pushRef,
					retryOf,
					userId,
				},
				executionId,
			);
		});

		workflowEventTests(userId);
		externalHooksTests();

		it('should setup the correct set of hooks', () => {
			expect(lifecycleHooks).toBeInstanceOf(ExecutionLifecycleHooks);
			expect(lifecycleHooks.mode).toBe('manual');
			expect(lifecycleHooks.executionId).toBe(executionId);
			expect(lifecycleHooks.workflowData).toEqual(workflowData);

			const { handlers } = lifecycleHooks;
			expect(handlers.nodeExecuteBefore).toHaveLength(0);
			expect(handlers.nodeExecuteAfter).toHaveLength(0);
			expect(handlers.workflowExecuteBefore).toHaveLength(1);
			expect(handlers.workflowExecuteAfter).toHaveLength(4);
			expect(handlers.workflowExecuteResume).toHaveLength(0);
			expect(handlers.nodeFetchedData).toHaveLength(0);
			expect(handlers.sendResponse).toHaveLength(0);
			expect(handlers.sendChunk).toHaveLength(0);
		});

		describe('workflowExecuteBefore', () => {
			it('should not run the workflow.preExecute external hook', async () => {
				await lifecycleHooks.runHook('workflowExecuteBefore', [workflow, runExecutionData]);

				expect(externalHooks.run).not.toHaveBeenCalled();
			});
		});

		describe('workflowExecuteAfter', () => {
			it('should soft delete unsaved manual executions', async () => {
				workflowData.settings = { saveManualExecutions: false };
				const testHooks = getLifecycleHooksForScalingMain(
					{ executionMode: 'manual', workflowData, pushRef, retryOf, userId },
					executionId,
				);

				await testHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(executionRepository.softDelete).toHaveBeenCalledWith(executionId);
				expect(unsavedManualExecutionService.keep).toHaveBeenCalledWith(executionId);
				expect(executionPersistence.deleteInFlightExecution).not.toHaveBeenCalled();
			});

			it('should delete unsaved successful executions when success saving is disabled', async () => {
				workflowData.settings = {
					saveDataSuccessExecution: 'none',
					saveDataErrorExecution: 'all',
				};
				const testHooks = getLifecycleHooksForScalingMain(
					{
						executionMode: 'webhook',
						workflowData,
						pushRef,
						retryOf,
					},
					executionId,
				);

				await testHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledWith(
					{ workflowId, executionId, storedAt: 'db' },
					{ status: 'success', finished: true, stoppedAt: successfulRun.stoppedAt },
				);
			});

			it('should delete unsaved failed executions when error saving is disabled', async () => {
				workflowData.settings = {
					saveDataSuccessExecution: 'all',
					saveDataErrorExecution: 'none',
				};
				const testHooks = getLifecycleHooksForScalingMain(
					{
						executionMode: 'webhook',
						workflowData,
						pushRef,
						retryOf,
					},
					executionId,
				);

				await testHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledWith(
					{ workflowId, executionId, storedAt: 'db' },
					{ status: 'error', finished: false, stoppedAt: failedRun.stoppedAt },
				);
			});

			describe('metadata handling', () => {
				it('should save metadata in scaling main mode when execution is kept', async () => {
					// Test that scaling main saves metadata when execution is not deleted
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
				});

				it('should NOT save metadata in scaling main mode when execution is deleted', async () => {
					workflowData.settings = {
						saveDataSuccessExecution: 'none' as const,
						saveDataErrorExecution: 'all' as const,
					};
					const testLifecycleHooks = getLifecycleHooksForScalingMain(
						{
							executionMode: 'webhook',
							workflowData,
							pushRef,
							retryOf,
						},
						executionId,
					);

					await testLifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

					// Metadata should not be saved before deletion
					expect(executionMetadataService.save).not.toHaveBeenCalled();
					// Execution should be deleted
					expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledWith(
						{ workflowId, executionId, storedAt: 'db' },
						{ status: 'success', finished: true, stoppedAt: successfulRunWithMetadata.stoppedAt },
					);
				});

				it('should NOT save metadata when execution has none', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(executionMetadataService.save).not.toHaveBeenCalled();
				});

				it('should save metadata for failed executions when error saving is enabled', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [failedRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
				});

				it('should NOT save metadata for failed executions when error saving is disabled', async () => {
					workflowData.settings = {
						saveDataSuccessExecution: 'all' as const,
						saveDataErrorExecution: 'none' as const,
					};
					const testLifecycleHooks = getLifecycleHooksForScalingMain(
						{
							executionMode: 'webhook',
							workflowData,
							pushRef,
							retryOf,
						},
						executionId,
					);

					await testLifecycleHooks.runHook('workflowExecuteAfter', [failedRunWithMetadata, {}]);

					expect(executionMetadataService.save).not.toHaveBeenCalled();
					expect(executionPersistence.deleteInFlightExecution).toHaveBeenCalledWith(
						{ workflowId, executionId, storedAt: 'db' },
						{ status: 'error', finished: false, stoppedAt: failedRunWithMetadata.stoppedAt },
					);
				});

				it('should save metadata for crashed executions when error saving is enabled', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [crashedRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
				});

				it('should save metadata for canceled executions when error saving is enabled', async () => {
					await lifecycleHooks.runHook('workflowExecuteAfter', [canceledRunWithMetadata, {}]);

					expect(executionMetadataService.save).toHaveBeenCalledWith(executionId, {
						testKey1: 'testValue1',
						testKey2: 'testValue2',
					});
				});
			});
		});
	});

	describe('getLifecycleHooksForScalingWorker', () => {
		const createHooks = (
			executionMode: WorkflowExecuteMode = 'manual',
			suppressErrorWorkflow?: boolean,
		) =>
			getLifecycleHooksForScalingWorker(
				{ executionMode, workflowData, pushRef, retryOf, suppressErrorWorkflow },
				executionId,
			);

		/** Mirrors the main-process cancel / stalled-job paths in queue mode. */
		const createHooksFromPersistedExecution = (
			executionMode: WorkflowExecuteMode,
			suppressErrorWorkflow?: boolean,
		) =>
			getLifecycleHooksForScalingWorker(
				{
					executionMode,
					workflowData,
					executionData: createRunExecutionData({
						resultData: { runData: {} },
						manualData: { suppressErrorWorkflow },
					}),
				},
				executionId,
			);

		beforeEach(() => {
			lifecycleHooks = createHooks();
		});

		nodeEventsTests();
		externalHooksTests();
		statisticsTests();

		it('should setup the correct set of hooks', () => {
			expect(lifecycleHooks).toBeInstanceOf(ExecutionLifecycleHooks);
			expect(lifecycleHooks.mode).toBe('manual');
			expect(lifecycleHooks.executionId).toBe(executionId);
			expect(lifecycleHooks.workflowData).toEqual(workflowData);

			const { handlers } = lifecycleHooks;
			expect(handlers.nodeExecuteBefore).toHaveLength(2);
			expect(handlers.nodeExecuteAfter).toHaveLength(2);
			expect(handlers.workflowExecuteBefore).toHaveLength(1);
			expect(handlers.workflowExecuteAfter).toHaveLength(4);
			expect(handlers.workflowExecuteResume).toHaveLength(0);
			expect(handlers.nodeFetchedData).toHaveLength(1);
			expect(handlers.sendResponse).toHaveLength(0);
			expect(handlers.sendChunk).toHaveLength(0);
		});

		describe('when the database is unreachable', () => {
			afterEach(() => vi.setSystemTime(now));

			it('should save the outcome once the database is reachable again', async () => {
				executionPersistence.saveExecutionOutcome.mockRejectedValueOnce(
					Object.assign(new Error('the database system is starting up'), { code: '57P03' }),
				);

				const hookRun = lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);
				await vi.advanceTimersByTimeAsync(1000);
				await hookRun;

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(2);
				expect(workflowStatisticsService.emit).toHaveBeenCalledWith(
					'workflowExecutionCompleted',
					expect.objectContaining({ fullRunData: successfulRun }),
				);
			});
		});

		it.each(['webhook', 'manual', 'trigger'] as const)(
			'should assign database binary data to the execution before the save in %s mode',
			async (mode) => {
				lifecycleHooks = createHooks(mode);
				successfulRun.data.resultData.runData = runDataWithBinary(`database:${databaseFileId}`);

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(databaseManager.assignToExecution).toHaveBeenCalledWith(
					[databaseFileId],
					executionId,
				);
				expect(databaseManager.assignToExecution.mock.invocationCallOrder[0]).toBeLessThan(
					executionPersistence.saveExecutionOutcome.mock.invocationCallOrder[0],
				);
			},
		);

		it('should restore binary data IDs before the save for webhooks', async () => {
			mockInstance(BinaryDataConfig, { mode: 'filesystem' });
			lifecycleHooks = createHooks('webhook');
			successfulRun.data.resultData.runData = runDataWithBinary(
				`filesystem-v2:workflows/${workflowId}/executions/temp/binary_data/123`,
			);

			await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

			expect(binaryDataService.rename).toHaveBeenCalledWith(
				`workflows/${workflowId}/executions/temp/binary_data/123`,
				`workflows/${workflowId}/executions/${executionId}/binary_data/123`,
			);
			expect(binaryDataService.rename.mock.invocationCallOrder[0]).toBeLessThan(
				executionPersistence.saveExecutionOutcome.mock.invocationCallOrder[0],
			);
		});

		describe('user of the pushRef', () => {
			const createHooksWithUser = () =>
				getLifecycleHooksForScalingWorker(
					{ executionMode: 'manual', workflowData, pushRef, retryOf, userId },
					executionId,
				);

			it('stores the user of the pushRef when a manual run goes to waiting', async () => {
				lifecycleHooks = createHooksWithUser();

				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				const payload = executionPersistence.saveExecutionOutcome.mock.calls[0][1];
				expect(payload.data?.pushRefUserId).toBe(userId);
			});

			describe('on a worker process', () => {
				beforeEach(() => {
					mockInstance(InstanceSettings, { isWorker: true });
				});

				afterEach(() => {
					mockInstance(InstanceSettings);
				});

				it('sends push events to the user of the pushRef on a worker', async () => {
					lifecycleHooks = createHooksWithUser();

					await lifecycleHooks.runHook('nodeExecuteBefore', [nodeName, taskStartedData]);

					expect(push.send).toHaveBeenCalledWith(
						expect.objectContaining({ type: 'nodeExecuteBefore' }),
						pushRef,
						userId,
					);
				});
			});
		});

		describe('saving static data', () => {
			it('should skip saving static data for manual executions', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

				expect(workflowStaticDataService.saveStaticDataById).not.toHaveBeenCalled();
			});

			it('should save static data for prod executions', async () => {
				lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

				expect(workflowStaticDataService.saveStaticDataById).toHaveBeenCalledWith(
					workflowId,
					staticData,
				);
			});

			it('should handle static data saving errors', async () => {
				lifecycleHooks = createHooks('trigger');
				const error = new Error('Static data save failed');
				workflowStaticDataService.saveStaticDataById.mockRejectedValueOnce(error);

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, staticData]);

				expect(errorReporter.error).toHaveBeenCalledWith(error);
			});
		});

		describe('error workflow', () => {
			it('should not execute error workflow for manual executions', async () => {
				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
			});

			it('should execute error workflow for failed non-manual executions', async () => {
				lifecycleHooks = createHooks('trigger');
				const errorWorkflow = 'error-workflow-id';
				workflowData.settings = { errorWorkflow };
				const project = mock<Project>();
				ownershipService.getWorkflowProjectCached.calledWith(workflowId).mockResolvedValue(project);

				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				await flushErrorWorkflowDispatch();
				expect(workflowExecutionService.executeErrorWorkflow).toHaveBeenCalledWith(
					errorWorkflow,
					{
						workflow: {
							id: workflowId,
							name: workflowData.name,
						},
						execution: {
							id: executionId,
							error: expressionError,
							mode: 'trigger',
							retryOf,
							lastNodeExecuted: undefined,
							url: `http://localhost:5678/workflow/${workflowId}/executions/${executionId}`,
						},
					},
					project,
				);
			});

			it('should not execute error workflow when the run opts out of it', async () => {
				lifecycleHooks = createHooks('trigger', true);
				workflowData.settings = { errorWorkflow: 'error-workflow-id' };
				ownershipService.getWorkflowProjectCached
					.calledWith(workflowId)
					.mockResolvedValue(mock<Project>());

				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
			});

			it('should honour the opt-out when run data is rebuilt from a persisted execution', async () => {
				lifecycleHooks = createHooksFromPersistedExecution('trigger', true);
				workflowData.settings = { errorWorkflow: 'error-workflow-id' };
				ownershipService.getWorkflowProjectCached
					.calledWith(workflowId)
					.mockResolvedValue(mock<Project>());

				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				expect(workflowExecutionService.executeErrorWorkflow).not.toHaveBeenCalled();
			});

			it('should still execute error workflow when a persisted execution did not opt out', async () => {
				lifecycleHooks = createHooksFromPersistedExecution('trigger');
				const errorWorkflow = 'error-workflow-id';
				workflowData.settings = { errorWorkflow };
				ownershipService.getWorkflowProjectCached
					.calledWith(workflowId)
					.mockResolvedValue(mock<Project>());

				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				await flushErrorWorkflowDispatch();
				expect(workflowExecutionService.executeErrorWorkflow).toHaveBeenCalledWith(
					errorWorkflow,
					expect.objectContaining({ workflow: { id: workflowId, name: workflowData.name } }),
					expect.anything(),
				);
			});
		});

		describe('metadata handling', () => {
			it('should NOT save metadata in scaling worker mode', async () => {
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

				// Worker should never save metadata - that's main's responsibility
				expect(executionMetadataService.save).not.toHaveBeenCalled();
			});

			it('should still update execution data in scaling worker mode, guarded against overwriting a canceled execution', async () => {
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					executionId,
					expect.objectContaining({
						finished: true,
						status: 'success',
					}),
					{ requireNotCanceled: true },
				);
			});

			it('should update execution data without a guard condition when the worker itself reports canceled', async () => {
				const lifecycleHooks = createHooks('trigger');
				executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
					updated: true,
					ended: true,
				});

				await lifecycleHooks.runHook('workflowExecuteAfter', [canceledRunWithMetadata, {}]);

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					executionId,
					expect.objectContaining({
						finished: false,
						status: 'canceled',
					}),
					undefined,
				);
				expect(workflowStatisticsService.emit).toHaveBeenCalledWith('workflowExecutionCompleted', {
					workflowData,
					fullRunData: canceledRunWithMetadata,
				});
			});

			it('should not emit workflowExecutionCompleted when the guarded update is blocked', async () => {
				const lifecycleHooks = createHooks('trigger');
				executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
					updated: false,
					ended: false,
				});

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

				expect(workflowStatisticsService.emit).not.toHaveBeenCalledWith(
					'workflowExecutionCompleted',
					expect.anything(),
				);
			});

			it('should still emit workflowExecutionCompleted when the update succeeds', async () => {
				const lifecycleHooks = createHooks('trigger');
				executionPersistence.saveExecutionOutcome.mockResolvedValueOnce({
					updated: true,
					ended: true,
				});

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRunWithMetadata, {}]);

				expect(workflowStatisticsService.emit).toHaveBeenCalledWith('workflowExecutionCompleted', {
					workflowData,
					fullRunData: successfulRunWithMetadata,
				});
			});
		});

		describe('discarding run data for unsaved successful executions', () => {
			const getUpdatePayload = () => {
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1);
				return executionPersistence.saveExecutionOutcome.mock.calls[0][1];
			};

			afterEach(() => {
				workflowData.settings = {};
			});

			it('should skip writing run data when a successful execution will be discarded', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeUndefined();
				expect(payload.workflowData).toBeUndefined();
				expect(payload.status).toBe('success');
			});

			it('should write run data when successful executions are saved', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'all' };
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data for failed executions even when successes are discarded', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [failedRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data for waiting executions', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [waitingRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data for webhook executions', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('webhook');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data for integrated executions so the parent workflow can read it', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('integrated');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data for manual executions so the editor can read it back', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				const lifecycleHooks = createHooks('manual');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});

			it('should write run data when a workflow.postExecute external hook is registered', async () => {
				workflowData.settings = { saveDataSuccessExecution: 'none' };
				externalHooks.hasHook.mockReturnValueOnce(true);
				const lifecycleHooks = createHooks('trigger');

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				const payload = getUpdatePayload();
				expect(payload.data).toBeDefined();
				expect(payload.workflowData).toBeDefined();
			});
		});
	});

	describe('getLifecycleHooksForSubExecutions', () => {
		beforeEach(() => {
			lifecycleHooks = getLifecycleHooksForSubExecutions(
				'manual',
				executionId,
				workflowData,
				undefined,
			);
		});

		workflowEventTests();
		nodeEventsTests();
		externalHooksTests();
		statisticsTests();

		it('should setup the correct set of hooks', () => {
			expect(lifecycleHooks).toBeInstanceOf(ExecutionLifecycleHooks);
			expect(lifecycleHooks.mode).toBe('manual');
			expect(lifecycleHooks.executionId).toBe(executionId);
			expect(lifecycleHooks.workflowData).toEqual(workflowData);

			const { handlers } = lifecycleHooks;
			expect(handlers.nodeExecuteBefore).toHaveLength(1);
			expect(handlers.nodeExecuteAfter).toHaveLength(1);
			expect(handlers.workflowExecuteBefore).toHaveLength(2);
			expect(handlers.workflowExecuteAfter).toHaveLength(5);
			expect(handlers.workflowExecuteResume).toHaveLength(1);
			expect(handlers.nodeFetchedData).toHaveLength(1);
			expect(handlers.sendResponse).toHaveLength(0);
			expect(handlers.sendChunk).toHaveLength(0);
		});

		it('should emit telemetry metadata that was filled in after the hooks were created', async () => {
			const telemetryMetadata: NonNullable<IWorkflowExecutionDataProcess['telemetryMetadata']> = {};
			lifecycleHooks = getLifecycleHooksForSubExecutions(
				'integrated',
				executionId,
				workflowData,
				undefined,
				undefined,
				undefined,
				undefined,
				telemetryMetadata,
			);

			telemetryMetadata.personalCredentialsCount = 2;
			await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-post-execute',
				expect.objectContaining({ telemetryMetadata: { personalCredentialsCount: 2 } }),
			);
		});

		describe('when parentExecution is provided', () => {
			const parentWorkflowId = 'parent-workflow-id';
			const parentExecutionId = 'parent-execution-id';
			const parentExecution = {
				workflowId: parentWorkflowId,
				executionId: parentExecutionId,
			};

			beforeEach(() => {
				lifecycleHooks = getLifecycleHooksForSubExecutions(
					'integrated',
					executionId,
					workflowData,
					undefined,
					parentExecution,
				);
			});

			it('should duplicate binary data to parent execution', async () => {
				const binaryDataId = `filesystem:workflows/${workflowId}/executions/${executionId}/binary_data/123`;
				const duplicatedBinaryDataId = `filesystem:workflows/${parentWorkflowId}/executions/${parentExecutionId}/binary_data/456`;

				const mainOutputData = [
					[
						{
							json: {},
							binary: {
								data: {
									id: binaryDataId,
									data: '',
									mimeType: 'text/plain',
								},
							},
						},
					],
				];

				successfulRun.data.resultData.runData = {
					[nodeName]: [
						{
							startTime: 1,
							executionIndex: 0,
							executionTime: 1,
							source: [],
							data: {
								main: mainOutputData,
							},
						},
					],
				};
				successfulRun.data.resultData.lastNodeExecuted = nodeName;

				binaryDataService.duplicateBinaryData.mockResolvedValue([
					[
						{
							json: {},
							binary: {
								data: {
									id: duplicatedBinaryDataId,
									data: '',
									mimeType: 'text/plain',
								},
							},
						},
					],
				]);

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(binaryDataService.duplicateBinaryData).toHaveBeenCalledWith(
					{ type: 'execution', workflowId: parentWorkflowId, executionId: parentExecutionId },
					mainOutputData,
					{ shouldDuplicate: expect.any(Function) },
				);
			});

			describe('shouldDuplicate', () => {
				const getShouldDuplicate = async () => {
					successfulRun.data.resultData.runData = {
						[nodeName]: [
							{
								startTime: 1,
								executionIndex: 0,
								executionTime: 1,
								source: [],
								data: { main: [[{ json: {} }]] },
							},
						],
					};
					successfulRun.data.resultData.lastNodeExecuted = nodeName;
					binaryDataService.duplicateBinaryData.mockResolvedValue([[{ json: {} }]]);

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					const options = binaryDataService.duplicateBinaryData.mock.calls[0][2];
					return options!.shouldDuplicate!;
				};

				it('should duplicate binary data that the parent passed to the subworkflow', async () => {
					successfulRun.data.binaryDataAccess = ['filesystem:granted-id'];

					const shouldDuplicate = await getShouldDuplicate();

					await expect(shouldDuplicate('filesystem:granted-id')).resolves.toBe(true);
					expect(binaryDataAccessService.isOwnedByWorkflow).not.toHaveBeenCalled();
				});

				it('should duplicate binary data that belongs to the subworkflow', async () => {
					binaryDataAccessService.isOwnedByWorkflow.mockResolvedValue(true);

					const shouldDuplicate = await getShouldDuplicate();

					await expect(shouldDuplicate('filesystem:own-id')).resolves.toBe(true);
					expect(binaryDataAccessService.isOwnedByWorkflow).toHaveBeenCalledWith(
						workflowId,
						'filesystem:own-id',
					);
				});

				it('should not duplicate binary data that the subworkflow may not read', async () => {
					binaryDataAccessService.isOwnedByWorkflow.mockResolvedValue(false);

					const shouldDuplicate = await getShouldDuplicate();

					await expect(shouldDuplicate('filesystem:other-id')).resolves.toBe(false);
				});
			});

			it.each(
				[false, true, undefined].flatMap((lastRunOnly) =>
					['subexecution', 'regular', 'worker'].map((hookType) => ({ lastRunOnly, hookType })),
				),
			)(
				'copies returned binaries for $hookType hooks when lastRunOnly is $lastRunOnly',
				async ({ lastRunOnly, hookType }) => {
					const childBinaryId = (index: number) =>
						`filesystem:workflows/${workflowId}/executions/${executionId}/binary_data/${index}`;
					const parentBinaryId = (index: number) =>
						`filesystem:workflows/${parentWorkflowId}/executions/${parentExecutionId}/binary_data/${index}`;
					const runs = [0, 1].map((executionIndex) => ({
						startTime: 0,
						executionTime: 0,
						executionIndex,
						source: [],
						data: {
							main: [
								[],
								[
									{
										json: { index: executionIndex },
										binary: {
											file: { id: childBinaryId(executionIndex), data: '', mimeType: 'text/plain' },
										},
									},
								],
							],
						},
					}));
					successfulRun.data.resultData.runData = { [nodeName]: runs };
					successfulRun.data.resultData.lastNodeExecuted = nodeName;
					successfulRun.data.parentExecution = parentExecution;
					if (lastRunOnly !== undefined) successfulRun.data.subWorkflowOutput = { lastRunOnly };
					if (hookType !== 'subexecution') {
						workflowData.settings = { saveDataSuccessExecution: 'all' };
						const createHooks =
							hookType === 'worker'
								? getLifecycleHooksForScalingWorker
								: getLifecycleHooksForRegularMain;
						lifecycleHooks = createHooks(
							mock<IWorkflowExecutionDataProcess>({ executionMode: 'integrated', workflowData }),
							executionId,
						);
					}
					binaryDataService.duplicateBinaryData.mockImplementation(async (_location, outputs) =>
						outputs.map(
							(branch) =>
								branch?.map((item) => ({
									...item,
									binary: {
										file: { ...item.binary!.file, id: parentBinaryId(Number(item.json.index)) },
									},
								})) ?? [],
						),
					);

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(runs.map((run) => run.data.main[1][0].binary.file.id)).toEqual([
						lastRunOnly === false ? parentBinaryId(0) : childBinaryId(0),
						parentBinaryId(1),
					]);
					expect(binaryDataService.duplicateBinaryData).toHaveBeenCalledTimes(
						lastRunOnly === false ? 2 : 1,
					);
					expect(
						binaryDataService.duplicateBinaryData.mock.invocationCallOrder.at(-1),
					).toBeLessThan(executionPersistence.saveExecutionOutcome.mock.invocationCallOrder[0]);
				},
			);

			it.each(['subexecution', 'worker'] as const)(
				'should not assign database binary data to a %s that has a parent',
				async (hookType) => {
					if (hookType === 'worker') {
						lifecycleHooks = getLifecycleHooksForScalingWorker(
							mock<IWorkflowExecutionDataProcess>({ executionMode: 'integrated', workflowData }),
							executionId,
						);
					}
					successfulRun.data.resultData.runData = runDataWithBinary(`database:${databaseFileId}`);
					successfulRun.data.parentExecution = parentExecution;
					binaryDataService.duplicateBinaryData.mockResolvedValue([]);

					await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

					expect(databaseManager.assignToExecution).not.toHaveBeenCalled();
				},
			);

			it.each(['subexecution', 'regular', 'worker'] as const)(
				'should keep the binary data ids of a waiting %s that has a parent',
				async (hookType) => {
					if (hookType !== 'subexecution') {
						const createHooks =
							hookType === 'worker'
								? getLifecycleHooksForScalingWorker
								: getLifecycleHooksForRegularMain;
						lifecycleHooks = createHooks(
							mock<IWorkflowExecutionDataProcess>({ executionMode: 'integrated', workflowData }),
							executionId,
						);
					}
					const ownBinaryDataId = `database:${databaseFileId}`;
					const waitingSubRun = mock<IRun>({
						status: 'waiting',
						finished: false,
						waitTill: new Date(),
						storedAt: 'db',
					});
					waitingSubRun.data = createRunExecutionData({
						resultData: { runData: runDataWithBinary(ownBinaryDataId), lastNodeExecuted: nodeName },
						parentExecution,
					});
					binaryDataService.duplicateBinaryData.mockResolvedValue([
						[
							{
								json: {},
								binary: { data: { id: 'database:parent-copy', data: '', mimeType: 'text/plain' } },
							},
						],
					]);

					await lifecycleHooks.runHook('workflowExecuteAfter', [waitingSubRun, {}]);

					expect(binaryDataService.duplicateBinaryData).not.toHaveBeenCalled();
					expect(databaseManager.assignToExecution).not.toHaveBeenCalled();
					const [item] = waitingSubRun.data.resultData.runData[nodeName][0].data!.main[0]!;
					expect(item.binary!.data.id).toBe(ownBinaryDataId);
				},
			);

			it('should not duplicate binary data when there is no output data', async () => {
				successfulRun.data.resultData.runData = {};
				successfulRun.data.resultData.lastNodeExecuted = undefined;

				await lifecycleHooks.runHook('workflowExecuteAfter', [successfulRun, {}]);

				expect(binaryDataService.duplicateBinaryData).not.toHaveBeenCalled();
			});
		});
	});

	describe('a file of a webhook run, read by a sub-workflow that the run does not wait for', () => {
		const parentExecutionId = '135';
		const subWorkflowId = 'sub-workflow-id';
		const triggerNodeName = 'Webhook';
		const triggerNode: INode = {
			id: 'webhook-node-id',
			name: triggerNodeName,
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 0],
			parameters: {},
		};
		const tempBinaryDataId = `filesystem-v2:workflows/${workflowId}/executions/temp/binary_data/5f1c3a7e-2b8d-4c6a-9e0f-1d2c3b4a5e6f`;

		/** Mirrors `WorkflowExecute.initializeExecution`: the hooks it fires at the start of a run. */
		const fireStartHooks = async (
			hooks: ExecutionLifecycleHooks,
			data: IRunExecutionData,
			isResume: boolean,
		) => {
			await hooks.runHook('workflowExecuteStart', [workflow, data]);
			if (isResume) {
				await hooks.runHook('workflowExecuteResume', [workflow, data]);
			} else {
				await hooks.runHook('workflowExecuteBefore', [workflow, data]);
			}
		};

		/** A webhook run as it starts: the trigger item is on the stack, the run data is empty. */
		const createStartData = (binaryDataId: string) => {
			const item = {
				json: {},
				binary: {
					attachment_0: { id: binaryDataId, data: '', mimeType: 'application/pdf' },
				},
			};
			const runData = createRunExecutionData({
				executionData: {
					nodeExecutionStack: [{ node: triggerNode, data: { main: [[item]] }, source: null }],
				},
				resultData: { runData: {} },
				binaryDataAccess: [binaryDataId],
			});
			return { item, runData };
		};

		it.each([
			{ hooksType: 'regular main', createHooks: getLifecycleHooksForRegularMain },
			{ hooksType: 'scaling worker', createHooks: getLifecycleHooksForScalingWorker },
		])(
			'does not save the execution when the run holds no temporary file ($hooksType)',
			async ({ createHooks }) => {
				const hooks = createHooks({ executionMode: 'webhook', workflowData }, parentExecutionId);
				const { runData } = createStartData(
					`filesystem-v2:workflows/${workflowId}/executions/${parentExecutionId}/binary_data/5f1c3a7e`,
				);

				await fireStartHooks(hooks, runData, false);

				expect(binaryDataService.rename).not.toHaveBeenCalled();
				expect(executionPersistence.updateExistingExecution).not.toHaveBeenCalled();
			},
		);

		it.each([
			{ hooksType: 'regular main', createHooks: getLifecycleHooksForRegularMain },
			{ hooksType: 'scaling worker', createHooks: getLifecycleHooksForScalingWorker },
		])(
			'starts the run when the save after the move fails ($hooksType)',
			async ({ createHooks }) => {
				const hooks = createHooks({ executionMode: 'webhook', workflowData }, parentExecutionId);
				const { item, runData } = createStartData(tempBinaryDataId);
				executionPersistence.updateExistingExecution.mockRejectedValueOnce(
					new Error('connection lost'),
				);

				await expect(fireStartHooks(hooks, runData, false)).resolves.toBeUndefined();

				expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
				expect(item.binary.attachment_0.id).toBe(
					tempBinaryDataId.replace('/executions/temp/', `/executions/${parentExecutionId}/`),
				);
			},
		);

		it.each([
			{ hooksType: 'regular main', createHooks: getLifecycleHooksForRegularMain, isResume: false },
			{ hooksType: 'regular main', createHooks: getLifecycleHooksForRegularMain, isResume: true },
			{
				hooksType: 'scaling worker',
				createHooks: getLifecycleHooksForScalingWorker,
				isResume: false,
			},
			{
				hooksType: 'scaling worker',
				createHooks: getLifecycleHooksForScalingWorker,
				isResume: true,
			},
		])(
			'stays readable to the sub-workflow after the run ends ($hooksType, resume: $isResume)',
			async ({ createHooks, isResume }) => {
				mockInstance(BinaryDataConfig, { mode: 'filesystem' });
				const hooks = createHooks({ executionMode: 'webhook', workflowData }, parentExecutionId);

				const { item, runData } = createStartData(tempBinaryDataId);

				await fireStartHooks(hooks, runData, isResume);

				const tempFileId = tempBinaryDataId.slice('filesystem-v2:'.length);
				expect(binaryDataService.rename).toHaveBeenCalledWith(
					tempFileId,
					tempFileId.replace('/executions/temp/', `/executions/${parentExecutionId}/`),
				);
				expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
				expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith(
					parentExecutionId,
					{ data: runData },
					{ requireNotFinished: true, requireStatus: 'running' },
				);

				// The engine passes the webhook items through to the trigger's run data.
				runData.resultData.runData = {
					[triggerNodeName]: [
						{
							startTime: 1,
							executionIndex: 0,
							executionTime: 1,
							source: [],
							data: { main: [[item]] },
						},
					],
				};

				const executions = mock<ExecutionRepository>();
				executions.existsForAccessibleWorkflows.mockImplementation(
					async (id, workflowIds) => id === parentExecutionId && workflowIds.includes(workflowId),
				);
				const accessService = new BinaryDataAccessService(mock(), executions, mock(), mock());

				// Execute Workflow grants the sub-workflow the ids of its input items.
				const grants = await collectAllowedBinaryDataIds(
					[item],
					{
						grant: () => {},
						isGranted: () => false,
						isAllowed: async (id, executingWorkflowId, grantedIds) =>
							grantedIds?.includes(id) === true ||
							(await accessService.isOwnedByWorkflow(executingWorkflowId, id)),
					},
					{ id: workflowId, settings: {} },
					runData.binaryDataAccess,
				);

				const run: IRun = {
					data: runData,
					mode: 'webhook',
					status: 'success',
					finished: true,
					startedAt: now,
					stoppedAt,
					storedAt: 'db',
				};
				await hooks.runHook('workflowExecuteAfter', [run, {}]);

				await expect(
					accessService.assertIsAllowed(item.binary.attachment_0.id, subWorkflowId, grants),
				).resolves.toBeUndefined();
			},
		);
	});
});
