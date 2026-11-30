/* eslint-disable @typescript-eslint/unbound-method */
import type { Logger } from '@n8n/backend-common';
import type {
	EventService,
	PublishedWorkflowDataForExecution,
	WorkflowPublishedDataService,
} from '@n8n/backend-services';
import type { Project, WorkflowEntity } from '@n8n/db';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import type {
	BinaryDataService,
	ErrorReporter,
	IGetExecutePollFunctions,
	StorageConfig,
} from 'n8n-core';
import { Workflow } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import type {
	Cron,
	CronExpression,
	EmitDeduplication,
	ExecutionError,
	IBinaryData,
	IConnections,
	IExecuteResponsePromiseData,
	INode,
	INodeExecutionData,
	IPollFunctions,
	IRun,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	TriggerEventDuplicate,
	WorkflowActivateMode,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import { DuplicateExecutionError } from '@/errors/duplicate-execution.error';
import { ExecutionAlreadyResumingError } from '@/errors/execution-already-resuming.error';
import { TriggerEventDuplicateError } from '@/errors/trigger-event-duplicate.error';
import { executeErrorWorkflow } from '@/execution-lifecycle/execute-error-workflow';
import type { ExecutionService } from '@/executions/execution.service';
import type {
	ScheduleTriggerCollectionSession,
	ScheduleTriggerJobRegistrar,
} from '@/scheduling/schedule-trigger-node/schedule-trigger-job-registrar';
import type { OwnershipService } from '@/services/ownership.service';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import type { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { EngineV2PayloadFiles } from '@/services/engine-v2-payload-files.service';
import { EngineV2ActiveTriggers } from '@/workflows/triggers/engine-v2-active-triggers';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { createNodeTypes } from './trigger-test-utils';
import type { PollCursorService } from '../poll-cursor.service';
import {
	TriggerExecutionContextFactory,
	type TriggerFailureHandler,
} from '../trigger-execution-context.factory';

vi.mock('@/execution-lifecycle/execute-error-workflow');

describe('TriggerExecutionContextFactory', () => {
	const workflowStaticDataService = mock<WorkflowStaticDataService>();
	const workflowExecutionService = mock<WorkflowExecutionService>();
	const eventService = mock<EventService>();
	const executionService = mock<ExecutionService>();
	const activeExecutions = mock<ActiveExecutions>();
	const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
	const storageConfig = mock<StorageConfig>({ modeTag: 'db' }) as unknown as StorageConfig;
	const scheduleTriggerJobRegistrar = mock<ScheduleTriggerJobRegistrar>();
	const scheduleCollectionSession = mock<ScheduleTriggerCollectionSession>();
	const ownershipService = mock<OwnershipService>();
	const workflowPublisherService = mock<WorkflowPublisherService>();
	const nodeTypes = createNodeTypes();
	// The real service over a mocked dispatcher: `engineV2Dispatcher.handlesWorkflow`
	// is the only input, and the refusals under test stay the production ones.
	const engineV2Dispatcher = mock<EngineV2Dispatcher>();
	const binaryDataService = mock<BinaryDataService>();
	const engineV2ActiveTriggers = new EngineV2ActiveTriggers(
		engineV2Dispatcher,
		new EngineV2PayloadFiles(binaryDataService, mock<Logger>()),
	);

	let factory: TriggerExecutionContextFactory;
	let errorReporter: ErrorReporter;
	let pollCursorService: MockProxy<PollCursorService>;
	let scopedLogger: MockProxy<Logger>;

	beforeEach(() => {
		vi.clearAllMocks();
		pollCursorService = mock<PollCursorService>({ enabled: false });
		workflowStaticDataService.saveStaticData.mockResolvedValue(undefined);
		workflowExecutionService.runWorkflow.mockResolvedValue('exec-123');
		executionService.createErrorExecution.mockResolvedValue(undefined);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Test Project' }),
		);

		scheduleTriggerJobRegistrar.interceptsNode.mockReturnValue(false);
		engineV2Dispatcher.handlesWorkflow.mockReturnValue(false);
		workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);
		scopedLogger = mock<Logger>();
		const rootLogger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });
		errorReporter = mock<ErrorReporter>();

		factory = new TriggerExecutionContextFactory(
			rootLogger,
			errorReporter,
			activeExecutions,
			eventService,
			executionService,
			workflowStaticDataService,
			workflowExecutionService,
			storageConfig,
			workflowPublishedDataService,
			scheduleTriggerJobRegistrar,
			ownershipService,
			nodeTypes,
			pollCursorService,
			engineV2ActiveTriggers,
			workflowPublisherService,
		);
	});

	describe('getExecuteTriggerFunctions', () => {
		describe('emit', () => {
			test('saves static data, runs workflow, and emits workflow-executed', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });
				const triggerData: INodeExecutionData[][] = [[]];

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

				context.emit(triggerData);
				await sleep(0);

				expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledWith(workflow);
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					workflowData,
					node,
					triggerData,
					expect.objectContaining({ userId: undefined }),
					mode,
					undefined,
					undefined,
					'none',
				);
				expect(eventService.emit).toHaveBeenCalledWith('workflow-executed', {
					workflowId: workflowData.id,
					workflowName: workflowData.name,
					executionId: 'exec-123',
					projectId: 'project-1',
					projectName: 'Test Project',
					source: 'trigger',
				});
			});

			// A registration outlives republishes: `resolveWorkflowData` re-reads the
			// published version at every emit, so the publisher has to be read on the
			// same beat or the run is attributed to whoever published at registration.
			test('attributes the run to the publisher of the version the emit resolves', async () => {
				const registeredData = mock<WorkflowEntity>({
					id: 'wf-1',
					name: 'Test Workflow',
					versionId: 'version-at-registration',
				});
				const republishedData = mock<WorkflowEntity>({
					id: 'wf-1',
					name: 'Test Workflow',
					versionId: 'version-now-live',
					// Publication updates the row before it swaps the published version,
					// so the pointer can already name the next one. It is not the key.
					activeVersionId: 'version-publishing',
				});
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				workflowPublisherService.findPublisherUserId.mockResolvedValue('publisher-of-live-version');

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					registeredData,
					additionalData,
					'trigger',
					'activate',
					async () => republishedData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(
					mock<Workflow>(),
					mock<INode>({ name: 'Trigger Node' }),
					additionalData,
					'trigger',
					'activate',
				);

				context.emit([[]]);
				await sleep(0);

				expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(
					'wf-1',
					'version-now-live',
				);
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					republishedData,
					expect.anything(),
					[[]],
					expect.objectContaining({ userId: 'publisher-of-live-version' }),
					'trigger',
					undefined,
					undefined,
					'none',
				);
			});

			// The FK nulls the column, and IAM-1384 requires the run to stay unattributed.
			test('leaves the run unattributed when the publisher was deleted after registration', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', versionId: 'v1' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					userId: 'deleted-publisher',
				});
				workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					'trigger',
					'activate',
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(
					mock<Workflow>(),
					mock<INode>({ name: 'Trigger Node' }),
					additionalData,
					'trigger',
					'activate',
				);

				context.emit([[]]);
				await sleep(0);

				// Asserted as well as the empty attribution, so this still fails if the
				// emit ever stops asking and hardcodes an unattributed run.
				expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith('wf-1', 'v1');
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					[[]],
					expect.objectContaining({ userId: undefined }),
					'trigger',
					undefined,
					undefined,
					'none',
				);
			});

			test('forwards deduplicationKey to runWorkflow', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node', id: 'node-1' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

				context.emit([[]], undefined, undefined, 'wf-1:node-1:1700000000000');
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					workflowData,
					node,
					[[]],
					expect.objectContaining({ userId: undefined }),
					mode,
					undefined,
					'wf-1:node-1:1700000000000',
					'none',
				);
			});

			test('resolves donePromise via getPostExecutePromise', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });
				const runResult = mock<IRun>();
				activeExecutions.getPostExecutePromise.mockResolvedValue(runResult);

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);
				const donePromise = createDeferredPromise<IRun>();

				context.emit([[]], undefined, donePromise);
				await sleep(0);

				expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledWith('exec-123');
				await expect(donePromise.promise).resolves.toBe(runResult);
				// The node waits for the run's end, so the run must not be parked at worker shutdown.
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					workflowData,
					node,
					[[]],
					expect.anything(),
					mode,
					undefined,
					undefined,
					'completion',
				);
			});

			test('marks a run as awaited for its response when the trigger passes only a response promise', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);
				const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

				context.emit([[]], responsePromise);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					workflowData,
					node,
					[[]],
					expect.anything(),
					mode,
					responsePromise,
					undefined,
					'response',
				);
			});

			test('does not emit workflow-executed on DuplicateExecutionError', async () => {
				workflowExecutionService.runWorkflow.mockRejectedValueOnce(
					new DuplicateExecutionError('wf-1:node-1:1700000000000'),
				);

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node', id: 'node-1' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

				context.emit([[]], undefined, undefined, 'wf-1:node-1:1700000000000');
				await sleep(0);

				expect(eventService.emit).not.toHaveBeenCalled();
			});

			test('resolves donePromise with undefined on DuplicateExecutionError', async () => {
				workflowExecutionService.runWorkflow.mockRejectedValueOnce(
					new DuplicateExecutionError('wf-1:node-1:1700000000000'),
				);

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node', id: 'node-1' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);
				const donePromise = createDeferredPromise<IRun>();

				context.emit([[]], undefined, donePromise, 'wf-1:node-1:1700000000000');

				await expect(donePromise.promise).resolves.toBeUndefined();
			});

			describe('with emit deduplication options', () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node', id: 'node-1' });
				const deduplication: EmitDeduplication = {
					key: 't1:wf-1:node-1:message:secret-event-id',
					windowSeconds: 600,
					acceptedStatuses: ['success'],
					redelivered: false,
				};

				const triggerFunctions = () =>
					factory.getExecuteTriggerFunctions(
						workflowData,
						additionalData,
						mode,
						activation,
						async () => workflowData,
						vi.fn(),
						scheduleCollectionSession,
					)(workflow, node, additionalData, mode, activation);

				test('forwards the options object to runWorkflow', async () => {
					triggerFunctions().emit([[]], undefined, undefined, deduplication);
					await sleep(0);

					expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
						workflowData,
						node,
						[[]],
						expect.anything(),
						mode,
						undefined,
						deduplication,
						'none',
					);
				});

				test.each(['in-progress', 'succeeded'] as const)(
					'resolves both promises with a %s duplicate',
					async (outcome) => {
						workflowExecutionService.runWorkflow.mockRejectedValueOnce(
							new TriggerEventDuplicateError(outcome),
						);
						const donePromise = createDeferredPromise<IRun | TriggerEventDuplicate>();
						const responsePromise = createDeferredPromise<
							IExecuteResponsePromiseData | TriggerEventDuplicate
						>();

						triggerFunctions().emit([[]], responsePromise, donePromise, deduplication);

						await expect(donePromise.promise).resolves.toEqual({ kind: 'duplicate', outcome });
						await expect(responsePromise.promise).resolves.toEqual({
							kind: 'duplicate',
							outcome,
						});
					},
				);

				test('does not emit workflow-executed for a duplicate', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(
						new TriggerEventDuplicateError('succeeded'),
					);

					triggerFunctions().emit([[]], undefined, undefined, deduplication);
					await sleep(0);

					expect(eventService.emit).not.toHaveBeenCalledWith(
						'workflow-executed',
						expect.anything(),
					);
				});

				test('logs a duplicate at debug without the key, counts it and reports no error', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(
						new TriggerEventDuplicateError('succeeded'),
					);

					triggerFunctions().emit([[]], undefined, undefined, deduplication);
					await sleep(0);

					expect(scopedLogger.debug).toHaveBeenCalledWith(
						expect.any(String),
						expect.objectContaining({
							workflowId: 'wf-1',
							nodeId: 'node-1',
							outcome: 'succeeded',
						}),
					);
					expect(JSON.stringify(scopedLogger.debug.mock.calls)).not.toContain('secret-event-id');
					expect(eventService.emit).toHaveBeenCalledWith('trigger-event-key-duplicate', {
						outcome: 'succeeded',
					});
					expect(errorReporter.error).not.toHaveBeenCalled();
					expect(errorReporter.warn).not.toHaveBeenCalled();
					expect(scopedLogger.warn).not.toHaveBeenCalled();
					expect(scopedLogger.error).not.toHaveBeenCalled();
				});

				test('settles the promises with in-progress when the run start is already resuming', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(
						new ExecutionAlreadyResumingError('exec-1'),
					);
					const donePromise = createDeferredPromise<IRun | TriggerEventDuplicate>();
					const responsePromise = createDeferredPromise<
						IExecuteResponsePromiseData | TriggerEventDuplicate
					>();

					triggerFunctions().emit([[]], responsePromise, donePromise, deduplication);

					await expect(donePromise.promise).resolves.toEqual({
						kind: 'duplicate',
						outcome: 'in-progress',
					});
					await expect(responsePromise.promise).resolves.toEqual({
						kind: 'duplicate',
						outcome: 'in-progress',
					});
					expect(errorReporter.error).not.toHaveBeenCalled();
				});

				test('does not turn a resuming rejection into a duplicate when no key was sent', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(
						new ExecutionAlreadyResumingError('exec-1'),
					);
					const donePromise = createDeferredPromise<IRun>();

					triggerFunctions().emit([[]], undefined, donePromise);

					await expect(donePromise.promise).rejects.toBeInstanceOf(ExecutionAlreadyResumingError);
				});

				describe.each([
					['a plain Error', () => new Error('start failed')],
					['a UserError', () => new UserError('start failed')],
				])('when the run fails to start with %s', (_label, makeError) => {
					test('rejects the response promise of an emit without a fourth argument', async () => {
						const error = makeError();
						workflowExecutionService.runWorkflow.mockRejectedValueOnce(error);
						const donePromise = createDeferredPromise<IRun>();
						const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

						triggerFunctions().emit([[]], responsePromise, donePromise);

						await expect(responsePromise.promise).rejects.toBe(error);
						await expect(donePromise.promise).rejects.toBe(error);
					});

					test('rejects the response promise of an emit with a string key', async () => {
						const error = makeError();
						workflowExecutionService.runWorkflow.mockRejectedValueOnce(error);
						const donePromise = createDeferredPromise<IRun>();
						const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

						triggerFunctions().emit(
							[[]],
							responsePromise,
							donePromise,
							'wf-1:node-1:1700000000000',
						);

						await expect(responsePromise.promise).rejects.toBe(error);
						await expect(donePromise.promise).rejects.toBe(error);
					});

					test('rejects the response promise of a keyed emit', async () => {
						const error = makeError();
						workflowExecutionService.runWorkflow.mockRejectedValueOnce(error);
						const donePromise = createDeferredPromise<IRun | TriggerEventDuplicate>();
						const responsePromise = createDeferredPromise<
							IExecuteResponsePromiseData | TriggerEventDuplicate
						>();

						triggerFunctions().emit([[]], responsePromise, donePromise, deduplication);

						await expect(responsePromise.promise).rejects.toBe(error);
						await expect(donePromise.promise).rejects.toBe(error);
					});
				});

				test('forwards the run response to the response promise and resolves the done promise with the run', async () => {
					const runResult = mock<IRun>();
					const response = { statusCode: 200 };
					workflowExecutionService.runWorkflow.mockImplementationOnce(
						async (_workflow, _node, _data, _additionalData, _mode, runResponsePromise) => {
							runResponsePromise?.resolve(response);
							return 'exec-1';
						},
					);
					activeExecutions.getPostExecutePromise.mockResolvedValueOnce(runResult);
					const donePromise = createDeferredPromise<IRun | TriggerEventDuplicate>();
					const responsePromise = createDeferredPromise<
						IExecuteResponsePromiseData | TriggerEventDuplicate
					>();

					triggerFunctions().emit([[]], responsePromise, donePromise, deduplication);

					await expect(responsePromise.promise).resolves.toBe(response);
					await expect(donePromise.promise).resolves.toBe(runResult);
					expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledWith('exec-1');
				});

				test('rejects the response promise when the run response rejects', async () => {
					workflowExecutionService.runWorkflow.mockImplementationOnce(
						async (_workflow, _node, _data, _additionalData, _mode, runResponsePromise) => {
							runResponsePromise?.reject(new Error('response failed'));
							return 'exec-1';
						},
					);
					const responsePromise = createDeferredPromise<
						IExecuteResponsePromiseData | TriggerEventDuplicate
					>();

					triggerFunctions().emit([[]], responsePromise, undefined, deduplication);

					await expect(responsePromise.promise).rejects.toThrow('response failed');
				});

				test('hands runWorkflow a response promise other than the node own', async () => {
					const responsePromise = createDeferredPromise<
						IExecuteResponsePromiseData | TriggerEventDuplicate
					>();

					triggerFunctions().emit([[]], responsePromise, undefined, deduplication);
					await sleep(0);

					const runResponsePromise = workflowExecutionService.runWorkflow.mock.calls[0][5];
					expect(runResponsePromise).toBeDefined();
					expect(runResponsePromise).not.toBe(responsePromise);
				});

				test('keeps the legacy string key path unchanged', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(
						new DuplicateExecutionError('wf-1:node-1:1700000000000'),
					);
					const donePromise = createDeferredPromise<IRun>();

					triggerFunctions().emit([[]], undefined, donePromise, 'wf-1:node-1:1700000000000');

					await expect(donePromise.promise).resolves.toBeUndefined();
					expect(eventService.emit).not.toHaveBeenCalledWith(
						'trigger-event-key-duplicate',
						expect.anything(),
					);
				});
			});

			describe('when the execution fails', () => {
				// A trigger fires on a timer, so nothing is awaiting `emit`. Any promise
				// it derives without a terminal handler surfaces as an unhandled
				// rejection, which fails the whole vitest run even though every
				// assertion passed. See DEVP-687.
				const unhandled: unknown[] = [];
				const captureUnhandled = (reason: unknown) => unhandled.push(reason);

				beforeEach(() => {
					unhandled.length = 0;
					process.on('unhandledRejection', captureUnhandled);
				});

				afterEach(() => {
					process.off('unhandledRejection', captureUnhandled);
				});

				/** Let Node reach the checkpoint where it reports unhandled rejections. */
				const flush = async () => {
					await sleep(0);
					await new Promise((resolve) => setImmediate(resolve));
				};

				const emitWith = (
					donePromise?: IDeferredPromise<IRun>,
					responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
				) => {
					const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
					const additionalData = mock<IWorkflowExecuteAdditionalData>();
					const mode: WorkflowExecuteMode = 'trigger';
					const activation: WorkflowActivateMode = 'activate';
					const workflow = mock<Workflow>({ name: 'Test Workflow' });
					const node = mock<INode>({ name: 'Trigger Node', id: 'node-1' });

					const getTriggerFunctions = factory.getExecuteTriggerFunctions(
						workflowData,
						additionalData,
						mode,
						activation,
						async () => workflowData,
						vi.fn(),
						scheduleCollectionSession,
					);
					const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

					context.emit([[]], responsePromise, donePromise);
					return context;
				};

				test('logs the error and does not emit workflow-executed', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(new UnexpectedError('boom'));

					emitWith();
					await flush();

					expect(unhandled).toEqual([]);
					expect(scopedLogger.error).toHaveBeenCalledWith('boom', expect.objectContaining({}));
					expect(eventService.emit).not.toHaveBeenCalled();
				});

				test('rejects donePromise instead of leaving it pending', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(new UnexpectedError('boom'));
					const donePromise = createDeferredPromise<IRun>();

					emitWith(donePromise);

					await expect(donePromise.promise).rejects.toThrow('boom');
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('rejects the response promise when the run is refused', async () => {
					const refusal = new UserError('Execution limit reached');
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(refusal);
					const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

					emitWith(undefined, responsePromise);

					await expect(responsePromise.promise).rejects.toBe(refusal);
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('runs the next emit after a refused one', async () => {
					workflowExecutionService.runWorkflow
						.mockRejectedValueOnce(new UserError('Execution limit reached'))
						.mockResolvedValueOnce('exec-2');

					const context = emitWith();
					await flush();
					context.emit([[]], undefined, undefined, 'wf-1:node-1:1700000060000');
					await flush();

					expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(2);
					expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
						'workflow-executed',
						expect.objectContaining({ executionId: 'exec-2' }),
					);
					expect(unhandled).toEqual([]);
				});

				test('rejects donePromise when the workflow data cannot be resolved', async () => {
					const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
					const donePromise = createDeferredPromise<IRun>();

					const getTriggerFunctions = factory.getExecuteTriggerFunctions(
						workflowData,
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
						async () => {
							throw new UnexpectedError('Published version not found for workflow');
						},
						vi.fn(),
						scheduleCollectionSession,
					);
					const context = getTriggerFunctions(
						mock<Workflow>({ name: 'Test Workflow' }),
						mock<INode>({ name: 'Trigger Node' }),
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
					);

					context.emit([[]], undefined, donePromise);

					await expect(donePromise.promise).rejects.toThrow('Published version not found');
					await flush();
					expect(unhandled).toEqual([]);
					expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
				});

				test('rejects donePromise with an Error when the failure is not one', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce('just a string');
					const donePromise = createDeferredPromise<IRun>();

					emitWith(donePromise);

					await expect(donePromise.promise).rejects.toBeInstanceOf(Error);
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('rejects donePromise when the post-execute promise fails', async () => {
					activeExecutions.getPostExecutePromise.mockRejectedValueOnce(
						new UnexpectedError('execution gone'),
					);
					const donePromise = createDeferredPromise<IRun>();

					emitWith(donePromise);

					await expect(donePromise.promise).rejects.toThrow('execution gone');
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('does not report an unhandled rejection on the happy path', async () => {
					activeExecutions.getPostExecutePromise.mockResolvedValue(mock<IRun>());
					const donePromise = createDeferredPromise<IRun>();

					emitWith(donePromise);
					await flush();

					expect(unhandled).toEqual([]);
					expect(eventService.emit).toHaveBeenCalledTimes(1);
				});

				test('logs when the failed execution cannot be recorded', async () => {
					vi.spyOn(factory, 'executeErrorWorkflow').mockImplementation(() => {});
					executionService.createErrorExecution.mockRejectedValueOnce(
						new UnexpectedError('db down'),
					);

					const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
					const getTriggerFunctions = factory.getExecuteTriggerFunctions(
						workflowData,
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
						async () => workflowData,
						vi.fn(),
						scheduleCollectionSession,
					);
					const context = getTriggerFunctions(
						mock<Workflow>({ name: 'Test Workflow' }),
						mock<INode>({ name: 'Trigger Node' }),
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
					);

					context.saveFailedExecution(mock<ExecutionError>());
					await flush();

					expect(unhandled).toEqual([]);
					expect(errorReporter.error).toHaveBeenCalled();
				});
			});
		});

		describe('emitError', () => {
			test('delegates to the injected onTriggerFailure callback with the registration check', () => {
				const onTriggerFailure =
					vi.fn<(...args: Parameters<TriggerFailureHandler>) => () => void>();
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					onTriggerFailure,
					scheduleCollectionSession,
				);
				const isCurrentRegistration = () => true;
				const context = getTriggerFunctions(
					workflow,
					node,
					additionalData,
					mode,
					activation,
					isCurrentRegistration,
				);

				const error = new Error('Trigger connection failed');
				context.emitError(error);

				expect(onTriggerFailure).toHaveBeenCalledWith({
					error,
					node,
					workflowData,
					mode,
					activation,
					isCurrentRegistration,
				});
			});

			test('treats the registration as current when the caller passes no registration check', () => {
				const onTriggerFailure =
					vi.fn<(...args: Parameters<TriggerFailureHandler>) => () => void>();
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					onTriggerFailure,
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(
					mock<Workflow>({ name: 'Test Workflow' }),
					mock<INode>({ name: 'Trigger Node' }),
					additionalData,
					mode,
					activation,
				);

				context.emitError(new Error('Trigger connection failed'));

				expect(onTriggerFailure.mock.calls[0][0].isCurrentRegistration()).toBe(true);
			});
		});

		describe('schedule trigger interception', () => {
			test('hands the registrar collector to the trigger context of an intercepted node', () => {
				scheduleTriggerJobRegistrar.interceptsNode.mockReturnValue(true);
				const registerCron = vi.fn();
				scheduleCollectionSession.createCollector.mockReturnValue({ registerCron });

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Schedule Trigger Node' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

				expect(scheduleTriggerJobRegistrar.interceptsNode).toHaveBeenCalledWith(node);
				expect(scheduleCollectionSession.createCollector).toHaveBeenCalledWith(workflow, node);

				// The node's registerCron calls must reach the collector, not the
				// in-memory scheduler.
				const cron: Cron = { expression: '0 0 9 * * *' as CronExpression };
				const onTick = vi.fn();
				context.helpers.registerCron(cron, onTick);

				expect(registerCron).toHaveBeenCalledWith(cron, onTick);
			});

			test('keeps the in-memory scheduling functions for a non-intercepted node', () => {
				// interceptsNode returns false by default in this suite.
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);

				expect(scheduleCollectionSession.createCollector).not.toHaveBeenCalled();
				// The context still exposes the default in-memory scheduling helper.
				expect(typeof context.helpers.registerCron).toBe('function');
			});
		});

		describe('saveFailedExecution', () => {
			test('calls createErrorExecution then executeErrorWorkflow', async () => {
				const executeErrorWorkflowSpy = vi
					.spyOn(factory, 'executeErrorWorkflow')
					.mockImplementation(() => {});

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Trigger Node' });

				const getTriggerFunctions = factory.getExecuteTriggerFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
					vi.fn(),
					scheduleCollectionSession,
				);
				const context = getTriggerFunctions(workflow, node, additionalData, mode, activation);
				const executionError = mock<ExecutionError>();

				context.saveFailedExecution(executionError);
				await sleep(0);

				expect(executionService.createErrorExecution).toHaveBeenCalledWith(
					executionError,
					node,
					workflowData,
					workflow,
					mode,
				);
				expect(executeErrorWorkflowSpy).toHaveBeenCalledWith(executionError, workflowData, mode);
			});
		});
	});

	describe('getExecutePollFunctions', () => {
		describe('__emit', () => {
			test('runs the workflow', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Poll Node' });
				const pollData: INodeExecutionData[][] = [[{ json: {} }]];

				const getPollFunctions = factory.getExecutePollFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
				);
				const context = getPollFunctions(workflow, node, additionalData, mode, activation);

				context.__emit(pollData);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					workflowData,
					node,
					pollData,
					expect.objectContaining({ userId: undefined }),
					mode,
					undefined,
					undefined,
					'none',
				);
			});

			// The poll emit has its own run-dispatch branches, so the attribution the
			// trigger emit is covered for has to be pinned here separately.
			test('attributes a polled run to the publisher of the version the emit resolves', async () => {
				const registeredData = mock<WorkflowEntity>({
					id: 'wf-1',
					versionId: 'version-at-registration',
				});
				const republishedData = mock<WorkflowEntity>({
					id: 'wf-1',
					versionId: 'version-now-live',
					// Publication updates the row before it swaps the published version,
					// so the pointer can already name the next one. It is not the key.
					activeVersionId: 'version-publishing',
				});
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				workflowPublisherService.findPublisherUserId.mockResolvedValue('publisher-of-live-version');

				const getPollFunctions = factory.getExecutePollFunctions(
					registeredData,
					additionalData,
					'trigger',
					'activate',
					async () => republishedData,
				);
				const context = getPollFunctions(
					mock<Workflow>({ id: 'wf-1' }),
					mock<INode>({ name: 'Poll Node' }),
					additionalData,
					'trigger',
					'activate',
				);

				context.__emit([[{ json: {} }]]);
				await sleep(0);

				expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(
					'wf-1',
					'version-now-live',
				);
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					republishedData,
					expect.anything(),
					[[{ json: {} }]],
					expect.objectContaining({ userId: 'publisher-of-live-version' }),
					'trigger',
					undefined,
					undefined,
					'none',
				);
			});

			// The FK nulls the column, and IAM-1384 requires the run to stay unattributed.
			test('leaves a polled run unattributed when the publisher was deleted', async () => {
				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', versionId: 'v1' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					userId: 'deleted-publisher',
				});
				workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);

				const getPollFunctions = factory.getExecutePollFunctions(
					workflowData,
					additionalData,
					'trigger',
					'activate',
					async () => workflowData,
				);
				const context = getPollFunctions(
					mock<Workflow>({ id: 'wf-1' }),
					mock<INode>({ name: 'Poll Node' }),
					additionalData,
					'trigger',
					'activate',
				);

				context.__emit([[{ json: {} }]]);
				await sleep(0);

				// Asserted as well as the empty attribution, so this still fails if the
				// emit ever stops asking and hardcodes an unattributed run.
				expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith('wf-1', 'v1');
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					[[{ json: {} }]],
					expect.objectContaining({ userId: undefined }),
					'trigger',
					undefined,
					undefined,
					'none',
				);
			});

			test('resolves donePromise via getPostExecutePromise', async () => {
				const runResult = mock<IRun>();
				activeExecutions.getPostExecutePromise.mockResolvedValue(runResult);

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Poll Node' });

				const getPollFunctions = factory.getExecutePollFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
				);
				const context = getPollFunctions(workflow, node, additionalData, mode, activation);
				const donePromise = createDeferredPromise<IRun>();

				context.__emit([[]], undefined, donePromise);
				await sleep(0);

				expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledWith('exec-123');
				await expect(donePromise.promise).resolves.toBe(runResult);
			});

			describe('when the execution fails', () => {
				// See the equivalent block for `emit` — a poll fires on a timer too.
				const unhandled: unknown[] = [];
				const captureUnhandled = (reason: unknown) => unhandled.push(reason);

				beforeEach(() => {
					unhandled.length = 0;
					process.on('unhandledRejection', captureUnhandled);
				});

				afterEach(() => {
					process.off('unhandledRejection', captureUnhandled);
				});

				const flush = async () => {
					await sleep(0);
					await new Promise((resolve) => setImmediate(resolve));
				};

				const pollEmitWith = (
					donePromise?: IDeferredPromise<IRun>,
					responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
				) => {
					const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
					const additionalData = mock<IWorkflowExecuteAdditionalData>();

					const getPollFunctions = factory.getExecutePollFunctions(
						workflowData,
						additionalData,
						'trigger',
						'activate',
						async () => workflowData,
					);
					const context = getPollFunctions(
						mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' }),
						mock<INode>({ name: 'Poll Node' }),
						additionalData,
						'trigger',
						'activate',
					);

					context.__emit([[]], responsePromise, donePromise);
				};

				test('logs the error without a donePromise', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(new UnexpectedError('boom'));

					pollEmitWith();
					await flush();

					expect(unhandled).toEqual([]);
					expect(scopedLogger.error).toHaveBeenCalledWith('boom', expect.objectContaining({}));
				});

				test('rejects donePromise instead of leaving it pending', async () => {
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(new UnexpectedError('boom'));
					const donePromise = createDeferredPromise<IRun>();

					pollEmitWith(donePromise);

					await expect(donePromise.promise).rejects.toThrow('boom');
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('rejects the response promise when the run is refused', async () => {
					const refusal = new UserError('Execution limit reached');
					workflowExecutionService.runWorkflow.mockRejectedValueOnce(refusal);
					const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

					pollEmitWith(undefined, responsePromise);

					await expect(responsePromise.promise).rejects.toBe(refusal);
					await flush();
					expect(unhandled).toEqual([]);
				});

				test('logs when the failed execution cannot be recorded', async () => {
					vi.spyOn(factory, 'executeErrorWorkflow').mockImplementation(() => {});
					executionService.createErrorExecution.mockRejectedValueOnce(
						new UnexpectedError('db down'),
					);

					const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
					const getPollFunctions = factory.getExecutePollFunctions(
						workflowData,
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
						async () => workflowData,
					);
					const context = getPollFunctions(
						mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' }),
						mock<INode>({ name: 'Poll Node' }),
						mock<IWorkflowExecuteAdditionalData>(),
						'trigger',
						'activate',
					);

					context.__emitError(mock<ExecutionError>());
					await flush();

					expect(unhandled).toEqual([]);
					expect(errorReporter.error).toHaveBeenCalled();
				});
			});
		});

		describe('__emitError', () => {
			test('calls createErrorExecution then executeErrorWorkflow', async () => {
				const executeErrorWorkflowSpy = vi
					.spyOn(factory, 'executeErrorWorkflow')
					.mockImplementation(() => {});

				const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				const mode: WorkflowExecuteMode = 'trigger';
				const activation: WorkflowActivateMode = 'activate';
				const workflow = mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' });
				const node = mock<INode>({ name: 'Poll Node' });

				const getPollFunctions = factory.getExecutePollFunctions(
					workflowData,
					additionalData,
					mode,
					activation,
					async () => workflowData,
				);
				const context = getPollFunctions(workflow, node, additionalData, mode, activation);
				const executionError = mock<ExecutionError>();

				context.__emitError(executionError);
				await sleep(0);

				expect(executionService.createErrorExecution).toHaveBeenCalledWith(
					executionError,
					node,
					workflowData,
					workflow,
					mode,
				);
				expect(executeErrorWorkflowSpy).toHaveBeenCalledWith(executionError, workflowData, mode);
			});
		});
	});

	describe('durable poll cursors', () => {
		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		const mode: WorkflowExecuteMode = 'trigger';
		const activation: WorkflowActivateMode = 'activate';
		const pollData: INodeExecutionData[][] = [[{ json: { id: 1 } }]];

		type RunnablePollFunctions = IPollFunctions &
			Required<Pick<IPollFunctions, '__runPoll' | '__commitCursor'>>;

		const buildWorkflow = () => {
			const workflow = mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' });
			workflow.getStaticData.mockReturnValue({});
			return workflow;
		};

		const buildContext = (
			workflow: Workflow,
			node: INode,
			prefetchedCursor?: Record<string, unknown>,
		): RunnablePollFunctions => {
			const getPollFunctions = factory.getExecutePollFunctions(
				mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
				additionalData,
				mode,
				activation,
				async () => mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
				undefined,
				prefetchedCursor,
			);
			return getPollFunctions(
				workflow,
				node,
				additionalData,
				mode,
				activation,
			) as RunnablePollFunctions;
		};

		let workflow: MockProxy<Workflow>;
		let node: INode;
		let context: RunnablePollFunctions;

		beforeEach(() => {
			pollCursorService.resolveCursor.mockResolvedValue({ migrated: true, cursor: {} });
			pollCursorService.commitCursorOnly.mockResolvedValue(true);
			workflowExecutionService.runPolledWorkflow.mockResolvedValue('exec-polled');

			workflow = buildWorkflow();
			node = mock<INode>({ id: 'node-1', name: 'Poll Node' });
			context = buildContext(workflow, node);
		});

		test('seeds the node static data from the stored cursor for the duration of one poll', async () => {
			workflow.getStaticData.mockReturnValue({ lastItemId: 'from-static-data' });
			pollCursorService.resolveCursor.mockResolvedValue({
				migrated: true,
				cursor: { lastItemId: 'from-db' },
			});

			await context.__runPoll(async () => {
				expect(context.getWorkflowStaticData('node')).toEqual({ lastItemId: 'from-db' });
			});

			expect(pollCursorService.resolveCursor).toHaveBeenCalledWith(
				'wf-1',
				'node-1',
				{ lastItemId: 'from-static-data' },
				undefined,
			);
		});

		test('falls back to the real static data when the node has never migrated and the flag is off', async () => {
			pollCursorService.resolveCursor.mockResolvedValue({ migrated: false });
			workflow.getStaticData.mockReturnValue({ lastItemId: 'legacy' });

			await context.__runPoll(async () => {
				const nodeStaticData = context.getWorkflowStaticData('node');
				expect(nodeStaticData).toEqual({ lastItemId: 'legacy' });
				nodeStaticData.lastItemId = 'mutated';
				context.__emit(pollData);
			});
			await sleep(0);

			expect(workflow.getStaticData).toHaveBeenCalledWith('node', node);
			expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(1);
			expect(workflowExecutionService.runPolledWorkflow).not.toHaveBeenCalled();
			expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
			// An unmigrated node's mutation lands in the real static-data bucket, so
			// this save is the only thing that persists it.
			expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledWith(workflow);
		});

		test('keeps an unmigrated poll on the node static data it started with when the bucket is replaced', async () => {
			pollCursorService.resolveCursor.mockResolvedValue({ migrated: false });
			const startBucket = { lastItemId: 'old' };
			const replacementBucket = { lastItemId: 'old' };
			workflow.getStaticData.mockReturnValueOnce(startBucket).mockReturnValue(replacementBucket);

			await context.__runPoll(async () => {
				// A publication installs new node data while this poll awaits.
				await sleep(0);
				context.getWorkflowStaticData('node').lastItemId = 'handled-by-old-poll';
			});

			expect(startBucket.lastItemId).toBe('handled-by-old-poll');
			expect(replacementBucket.lastItemId).toBe('old');
		});

		test('migrates on the next poll once resolveCursor reports a row, seeded from what an earlier unmigrated poll mutated', async () => {
			pollCursorService.resolveCursor.mockResolvedValueOnce({ migrated: false });
			workflow.getStaticData.mockReturnValue({ lastItemId: 'legacy' });

			await context.__runPoll(async () => {
				context.getWorkflowStaticData('node').lastItemId = 'mutated-before-migration';
			});

			pollCursorService.resolveCursor.mockResolvedValueOnce({
				migrated: true,
				cursor: { lastItemId: 'mutated-before-migration' },
			});

			await context.__runPoll(async () => {
				expect(context.getWorkflowStaticData('node')).toEqual({
					lastItemId: 'mutated-before-migration',
				});
			});

			expect(pollCursorService.resolveCursor).toHaveBeenLastCalledWith(
				'wf-1',
				'node-1',
				{ lastItemId: 'mutated-before-migration' },
				undefined,
			);
		});

		test('threads a prefetched cursor into resolveCursor so it can skip its own read', async () => {
			workflow.getStaticData.mockReturnValue({ lastItemId: 'from-static-data' });
			const prefetched = { lastItemId: 'prefetched' };
			const prefetchedContext = buildContext(workflow, node, prefetched);

			await prefetchedContext.__runPoll(async () => {});

			expect(pollCursorService.resolveCursor).toHaveBeenCalledWith(
				'wf-1',
				'node-1',
				{ lastItemId: 'from-static-data' },
				prefetched,
			);
		});

		test('routes to runWorkflow, not runPolledWorkflow, when the node leaves its static data unchanged', async () => {
			await context.__runPoll(async () => {
				context.__emit(pollData);
			});
			await sleep(0);

			expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(1);
			expect(workflowExecutionService.runPolledWorkflow).not.toHaveBeenCalled();
		});

		test('routes to runPolledWorkflow with the mutated state when the node changes its static data', async () => {
			const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				context.__emit(pollData, responsePromise);
			});
			await sleep(0);

			expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				node,
				pollData,
				expect.objectContaining({ userId: undefined }),
				mode,
				{ lastItemId: 'a' },
				responsePromise,
				undefined,
				'response',
				false,
			);
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
		});

		test.each([
			{ hasResponse: false, hasDone: false, callerAwaitsOutcome: 'none' },
			{ hasResponse: false, hasDone: true, callerAwaitsOutcome: 'completion' },
			{ hasResponse: true, hasDone: true, callerAwaitsOutcome: 'completion' },
		])(
			'passes $callerAwaitsOutcome for a cursor-backed poll with response=$hasResponse and done=$hasDone',
			async ({ hasResponse, hasDone, callerAwaitsOutcome }) => {
				const responsePromise = hasResponse
					? createDeferredPromise<IExecuteResponsePromiseData>()
					: undefined;
				const donePromise = hasDone ? createDeferredPromise<IRun>() : undefined;

				await context.__runPoll(async () => {
					context.getWorkflowStaticData('node').lastItemId = 'a';
					context.__emit(pollData, responsePromise, donePromise);
				});
				await sleep(0);

				expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledWith(
					expect.anything(),
					node,
					pollData,
					expect.anything(),
					mode,
					{ lastItemId: 'a' },
					responsePromise,
					undefined,
					callerAwaitsOutcome,
					false,
				);
			},
		);

		test.each([
			{ declares: true, pollIsBounded: true },
			{ declares: false, pollIsBounded: false },
		])(
			"passes the poll's bounded declaration to the polled run (declares=$declares)",
			async ({ declares, pollIsBounded }) => {
				await context.__runPoll(async () => {
					if (declares) context.declareBoundedPoll?.();
					context.getWorkflowStaticData('node').lastItemId = 'a';
					context.__emit(pollData);
				});
				await sleep(0);

				expect(workflowExecutionService.runPolledWorkflow.mock.calls[0]?.[9]).toBe(pollIsBounded);
			},
		);

		test('routes to runPolledWorkflowV2, not the transactional runPolledWorkflow, on engine v2', async () => {
			engineV2Dispatcher.handlesWorkflow.mockReturnValue(true);
			workflowExecutionService.runPolledWorkflowV2.mockResolvedValue('exec-v2');
			const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				context.__emit(pollData, responsePromise);
			});
			await sleep(0);

			expect(workflowExecutionService.runPolledWorkflowV2).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				node,
				pollData,
				expect.objectContaining({ userId: undefined }),
				mode,
				{ lastItemId: 'a' },
				responsePromise,
				undefined,
			);
			expect(workflowExecutionService.runPolledWorkflow).not.toHaveBeenCalled();
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
		});

		test('runs a migrated poll that carries a file on engine v2, and keeps the file', async () => {
			engineV2Dispatcher.handlesWorkflow.mockReturnValue(true);
			workflowExecutionService.runPolledWorkflowV2.mockResolvedValue('exec-v2');
			const storedFile = mock<IBinaryData>({ id: 'filesystem:abc', mimeType: 'text/plain' });
			const fileData: INodeExecutionData[][] = [[{ json: {}, binary: { attachment: storedFile } }]];

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				context.__emit(fileData);
			});
			await sleep(0);

			expect(workflowExecutionService.runPolledWorkflowV2).toHaveBeenCalledOnce();
			expect(workflowExecutionService.runPolledWorkflowV2.mock.calls[0][2]).toBe(fileData);
			expect(binaryDataService.deleteManyByBinaryDataId).not.toHaveBeenCalled();
		});

		// A poll that neither emitted nor committed leaves its mutation behind; the next
		// poll must not pick it up and commit an advance past items nobody carried.
		const abandonedStaging = [
			{
				title: 'a poll that threw',
				stage: async () => {
					await expect(
						context.__runPoll(async () => {
							Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
							throw new Error('poll source unreachable');
						}),
					).rejects.toThrow('poll source unreachable');
				},
			},
			{
				title: 'an activation poll that skipped the commit',
				stage: async () => {
					await context.__runPoll(async () => {
						Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
					});
				},
			},
		];

		test.each(abandonedStaging)(
			'does not commit on a later poll a mutation left by $title',
			async ({ stage }) => {
				await stage();

				await context.__runPoll(async () => {
					await context.__commitCursor();
				});

				expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
			},
		);

		test.each(abandonedStaging)(
			'does not emit on a later poll a mutation left by $title',
			async ({ stage }) => {
				await stage();

				await context.__runPoll(async () => {
					context.__emit(pollData);
				});
				await sleep(0);

				expect(workflowExecutionService.runPolledWorkflow).not.toHaveBeenCalled();
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(1);
			},
		);

		test('gives each of two overlapping polls of one node the snapshot it mutated itself', async () => {
			const slowPoll = context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'slow' });
				await sleep(10);
				context.__emit(pollData);
			});

			const fastPoll = context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'fast' });
				context.__emit(pollData);
			});

			await Promise.all([slowPoll, fastPoll]);
			await sleep(0);

			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
			expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledTimes(2);
			const cursors = workflowExecutionService.runPolledWorkflow.mock.calls.map((call) => call[5]);
			expect(cursors).toEqual([{ lastItemId: 'fast' }, { lastItemId: 'slow' }]);
		});

		describe('getPollBudgetMs', () => {
			const NOW = 1_000_000;

			beforeEach(() => {
				vi.spyOn(performance, 'now').mockReturnValue(NOW);
			});

			const buildBudgetContext = (
				timeoutSeconds?: number,
				deadline = NOW + (timeoutSeconds ?? 0) * 1_000,
			) => {
				const budgetFactory = new TriggerExecutionContextFactory(
					mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) }),
					errorReporter,
					activeExecutions,
					eventService,
					executionService,
					workflowStaticDataService,
					workflowExecutionService,
					storageConfig,
					workflowPublishedDataService,
					scheduleTriggerJobRegistrar,
					ownershipService,
					nodeTypes,
					pollCursorService,
					engineV2ActiveTriggers,
					mock(),
				);
				const getPollFunctions = budgetFactory.getExecutePollFunctions(
					mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
					additionalData,
					mode,
					activation,
					async () => mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
					timeoutSeconds === undefined
						? undefined
						: {
								fence: { taskId: 'task-1', leaseEpoch: 1 },
								timeoutSeconds,
								remainingMs: () => deadline - performance.now(),
							},
				);
				return getPollFunctions(workflow, node, additionalData, mode, activation);
			};

			// Budget = the timeout of the occurrence minus a margin of max(20%, 5s), so
			// a node that exhausts it still finishes its in-flight batch before the
			// executor aborts the run. The lease is renewed, so it does not cap it.
			test.each([
				{ timeoutSeconds: 45, expected: 36_000 },
				{ timeoutSeconds: 100, expected: 80_000 },
				// The margin never eats more than half the ceiling, so a tiny (but
				// schema-valid) timeout still yields a positive budget.
				{ timeoutSeconds: 4, expected: 2_000 },
			])(
				'derives $expected ms from an occurrence timeout of $timeoutSeconds s',
				({ timeoutSeconds, expected }) => {
					const budgetContext = buildBudgetContext(timeoutSeconds);
					expect(budgetContext.getPollBudgetMs()).toBe(expected);
				},
			);

			test('subtracts the time that setup used before the poll', () => {
				const budgetContext = buildBudgetContext(45, NOW + 45_000);
				vi.mocked(performance.now).mockReturnValue(NOW + 10_000);
				expect(budgetContext.getPollBudgetMs()).toBe(26_000);
			});

			test('returns 0 once setup has used the whole budget', () => {
				const budgetContext = buildBudgetContext(45, NOW + 45_000);
				vi.mocked(performance.now).mockReturnValue(NOW + 40_000);
				expect(budgetContext.getPollBudgetMs()).toBe(0);
			});

			test('keeps the generous PollContext default for a poll that runs without a lease', () => {
				// The legacy in-memory path has no occurrence and no lease, so the
				// scheduler-derived budget must not apply there.
				const budgetContext = buildBudgetContext();
				expect(budgetContext.getPollBudgetMs()).toBe(300_000);
			});
		});

		test('throws when the node reads its static data outside of a poll', () => {
			expect(() => context.getWorkflowStaticData('node')).toThrow(UnexpectedError);
		});

		test('keeps the mutations of two poll nodes built from one factory apart', async () => {
			const firstNode = mock<INode>({ id: 'node-1', name: 'First Poll Node' });
			const secondNode = mock<INode>({ id: 'node-2', name: 'Second Poll Node' });

			const getPollFunctions = factory.getExecutePollFunctions(
				mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
				additionalData,
				mode,
				activation,
				async () => mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
			);
			const firstContext = getPollFunctions(
				workflow,
				firstNode,
				additionalData,
				mode,
				activation,
			) as RunnablePollFunctions;
			const secondContext = getPollFunctions(
				workflow,
				secondNode,
				additionalData,
				mode,
				activation,
			) as RunnablePollFunctions;

			await firstContext.__runPoll(async () => {
				Object.assign(firstContext.getWorkflowStaticData('node'), { lastItemId: 'first-only' });

				await secondContext.__runPoll(async () => {
					secondContext.__emit(pollData);
				});
				await sleep(0);

				expect(workflowExecutionService.runPolledWorkflow).not.toHaveBeenCalled();
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(1);

				firstContext.__emit(pollData);
			});
			await sleep(0);

			expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledTimes(1);
			expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledWith(
				expect.anything(),
				firstNode,
				pollData,
				expect.objectContaining({ userId: undefined }),
				mode,
				{ lastItemId: 'first-only' },
				undefined,
				undefined,
				'none',
				false,
			);
		});

		test('keeps the committed cursor safe from a later mutation of the node static data', async () => {
			await context.__runPoll(async () => {
				const nodeStaticData = context.getWorkflowStaticData('node');
				Object.assign(nodeStaticData, { lastItemId: 'a' });
				await context.__commitCursor();
				nodeStaticData.lastItemId = 'mutated-after-commit';
			});

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith(
				expect.objectContaining({ cursor: { lastItemId: 'a' } }),
			);
		});

		test.each([
			{ title: 'left the static data unchanged', stage: () => {}, committed: null },
			{
				title: 'mutated then reverted the static data to its seeded value',
				stage: () => {
					const nodeStaticData = context.getWorkflowStaticData('node');
					nodeStaticData.lastItemId = 'a';
					delete nodeStaticData.lastItemId;
				},
				committed: null,
			},
			{
				title: 'mutated the static data',
				stage: () => Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' }),
				committed: { lastItemId: 'a' },
			},
		])('commits $committed when the poll $title', async ({ stage, committed }) => {
			await context.__runPoll(async () => {
				stage();
				await context.__commitCursor();
			});

			if (committed === null) {
				expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
			} else {
				expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith({
					workflowId: 'wf-1',
					nodeId: 'node-1',
					cursor: committed,
				});
			}
		});

		test('detects a nested mutation of the seeded static data and commits an independent copy', async () => {
			pollCursorService.resolveCursor.mockResolvedValue({
				migrated: true,
				cursor: { page: { offset: 1 }, seenIds: ['a'] },
			});

			await context.__runPoll(async () => {
				const nodeStaticData = context.getWorkflowStaticData('node') as {
					page: { offset: number };
					seenIds: string[];
				};
				nodeStaticData.page.offset = 2;
				nodeStaticData.seenIds.push('b');
				await context.__commitCursor();
				nodeStaticData.seenIds.push('mutated-after-commit');
			});

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith({
				workflowId: 'wf-1',
				nodeId: 'node-1',
				cursor: { page: { offset: 2 }, seenIds: ['a', 'b'] },
			});
		});

		test.each([
			{
				title: 'a second commit in the same poll',
				carry: async () => {
					await context.__commitCursor();
					await context.__commitCursor();
				},
				commits: 1,
				polledRuns: 0,
				legacyRuns: 0,
			},
			{
				title: 'a commit after an emit already carried it',
				carry: async () => {
					context.__emit(pollData);
					await sleep(0);
					await context.__commitCursor();
				},
				commits: 0,
				polledRuns: 1,
				legacyRuns: 0,
			},
			{
				title: 'an emit after a commit already carried it',
				carry: async () => {
					await context.__commitCursor();
					context.__emit(pollData);
					await sleep(0);
				},
				commits: 1,
				polledRuns: 0,
				legacyRuns: 1,
			},
		])(
			'carries a mutation exactly once, given $title',
			async ({ carry, commits, polledRuns, legacyRuns }) => {
				await context.__runPoll(async () => {
					Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
					await carry();
				});
				await sleep(0);

				expect(pollCursorService.commitCursorOnly).toHaveBeenCalledTimes(commits);
				expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledTimes(polledRuns);
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledTimes(legacyRuns);
			},
		);

		test('propagates a failing cursor commit to the engine that called it', async () => {
			const commitError = new Error('poller state write failed');
			pollCursorService.commitCursorOnly.mockRejectedValue(commitError);

			await expect(
				context.__runPoll(async () => {
					Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
					await context.__commitCursor();
				}),
			).rejects.toThrow(commitError);
		});

		test('logs a failing polled run rather than leaving the rejection unhandled', async () => {
			const runError = new Error('the polled run could not be committed');
			workflowExecutionService.runPolledWorkflow.mockRejectedValue(runError);

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				context.__emit(pollData);
			});
			await sleep(0);

			expect(scopedLogger.error).toHaveBeenCalledWith(
				runError.message,
				expect.objectContaining({ error: runError }),
			);
		});

		test('resolves donePromise with undefined when the polled run is fenced out', async () => {
			workflowExecutionService.runPolledWorkflow.mockResolvedValue(undefined);
			const donePromise = createDeferredPromise<IRun>();

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				context.__emit(pollData, undefined, donePromise);
			});

			await expect(donePromise.promise).resolves.toBeUndefined();
			expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
		});

		test('does not throw and logs when a fenced cursor-only commit is rejected', async () => {
			pollCursorService.commitCursorOnly.mockResolvedValue(false);

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				await context.__commitCursor();
			});

			expect(scopedLogger.debug).toHaveBeenCalledWith(
				expect.stringContaining('the poll no longer holds its lease'),
				{ workflowId: 'wf-1', nodeId: 'node-1', nodeName: 'Poll Node' },
			);
		});

		test('does not retry a fenced-out cursor advance, while a later poll still commits its own', async () => {
			pollCursorService.commitCursorOnly.mockResolvedValue(false);

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'a' });
				await context.__commitCursor();
				await context.__commitCursor();
			});

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledTimes(1);

			await context.__runPoll(async () => {
				Object.assign(context.getWorkflowStaticData('node'), { lastItemId: 'b' });
				await context.__commitCursor();
			});

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledTimes(2);
			expect(pollCursorService.commitCursorOnly).toHaveBeenLastCalledWith(
				expect.objectContaining({ cursor: { lastItemId: 'b' } }),
			);
		});

		test('threads a fence through to both the polled run and the cursor-only commit', async () => {
			const fence = { taskId: 'task-1', leaseEpoch: 3 };
			const getPollFunctions = factory.getExecutePollFunctions(
				mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
				additionalData,
				mode,
				activation,
				async () => mock<IWorkflowBase>({ id: 'wf-1', name: 'Test Workflow' }),
				{ fence, timeoutSeconds: 45, remainingMs: () => 45_000 },
			);
			const fencedContext = getPollFunctions(
				workflow,
				node,
				additionalData,
				mode,
				activation,
			) as RunnablePollFunctions;

			await fencedContext.__runPoll(async () => {
				Object.assign(fencedContext.getWorkflowStaticData('node'), { lastItemId: 'a' });
				fencedContext.__emit(pollData);
			});
			await sleep(0);

			expect(workflowExecutionService.runPolledWorkflow).toHaveBeenCalledWith(
				expect.anything(),
				node,
				pollData,
				expect.objectContaining({ userId: undefined }),
				mode,
				{ lastItemId: 'a' },
				undefined,
				fence,
				'none',
				false,
			);

			await fencedContext.__runPoll(async () => {
				Object.assign(fencedContext.getWorkflowStaticData('node'), { lastItemId: 'b' });
				await fencedContext.__commitCursor();
			});

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith(
				expect.objectContaining({ fence }),
			);
		});
	});

	describe('createPollExecutionContext', () => {
		const pollNode: INode = {
			id: 'node-1',
			name: 'Poll Trigger',
			type: 'poll',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};

		const buildWorkflowData = (): IWorkflowBase =>
			({
				id: 'wf-1',
				name: 'My Polling Workflow',
				active: true,
				nodes: [pollNode],
				connections: {},
				settings: { timezone: 'Europe/Berlin' },
				staticData: {},
			}) as IWorkflowBase;

		test('builds the workflow and poll context with the activation path modes', async () => {
			const workflowData = buildWorkflowData();
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const pollFunctions = mock<IPollFunctions>();
			const getPollFunctions = vi.fn().mockReturnValue(pollFunctions);
			const getExecutePollFunctionsSpy = vi
				.spyOn(factory, 'getExecutePollFunctions')
				.mockReturnValue(getPollFunctions as unknown as IGetExecutePollFunctions);

			const result = await factory.createPollExecutionContext(workflowData, pollNode);

			expect(result.workflow).toBeInstanceOf(Workflow);
			expect(result.pollFunctions).toBe(pollFunctions);

			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({
				workflowId: 'wf-1',
				workflowSettings: { timezone: 'Europe/Berlin' },
			});

			// Built with the activation path's execution/activation modes ('trigger'/'update').
			// No per-occurrence deduplication key is threaded; the trailing arguments are the
			// lease fence and the prefetched cursor, which this path has neither of.
			expect(getExecutePollFunctionsSpy).toHaveBeenCalledWith(
				workflowData,
				additionalData,
				'trigger',
				'update',
				expect.any(Function),
				undefined,
				undefined,
			);

			expect(getPollFunctions).toHaveBeenCalledWith(
				result.workflow,
				pollNode,
				additionalData,
				'trigger',
				'update',
			);
		});

		test('threads a given fence through to getExecutePollFunctions', async () => {
			const workflowData = buildWorkflowData();
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const pollFunctions = mock<IPollFunctions>();
			const getPollFunctions = vi.fn().mockReturnValue(pollFunctions);
			const getExecutePollFunctionsSpy = vi
				.spyOn(factory, 'getExecutePollFunctions')
				.mockReturnValue(getPollFunctions as unknown as IGetExecutePollFunctions);
			const leasedPoll = {
				fence: { taskId: 'task-1', leaseEpoch: 3 },
				timeoutSeconds: 45,
				remainingMs: () => 45_000,
			};

			await factory.createPollExecutionContext(workflowData, pollNode, leasedPoll);

			expect(getExecutePollFunctionsSpy).toHaveBeenCalledWith(
				workflowData,
				additionalData,
				'trigger',
				'update',
				expect.any(Function),
				leasedPoll,
				undefined,
			);
		});

		test('threads a prefetched cursor through to getExecutePollFunctions', async () => {
			const workflowData = buildWorkflowData();
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			const pollFunctions = mock<IPollFunctions>();
			const getPollFunctions = vi.fn().mockReturnValue(pollFunctions);
			const getExecutePollFunctionsSpy = vi
				.spyOn(factory, 'getExecutePollFunctions')
				.mockReturnValue(getPollFunctions as unknown as IGetExecutePollFunctions);
			const leasedPoll = {
				fence: { taskId: 'task-1', leaseEpoch: 3 },
				timeoutSeconds: 45,
				remainingMs: () => 45_000,
			};
			const prefetched = { lastItemId: 'prefetched' };

			await factory.createPollExecutionContext(workflowData, pollNode, leasedPoll, prefetched);

			expect(getExecutePollFunctionsSpy).toHaveBeenCalledWith(
				workflowData,
				additionalData,
				'trigger',
				'update',
				expect.any(Function),
				leasedPoll,
				prefetched,
			);
		});

		test('binds a fresh (non-cached) resolver so the poll cursor is never stale', async () => {
			const workflowData = buildWorkflowData();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const getExecutePollFunctionsSpy = vi
				.spyOn(factory, 'getExecutePollFunctions')
				.mockReturnValue(vi.fn() as unknown as IGetExecutePollFunctions);

			workflowPublishedDataService.getPublishedWorkflowDataForExecution.mockResolvedValue(
				mock<PublishedWorkflowDataForExecution>(),
			);

			await factory.createPollExecutionContext(workflowData, pollNode);

			// The __emit -> runWorkflow closure must resolve fresh data, never the cache.
			const resolveWorkflowData = getExecutePollFunctionsSpy.mock.calls[0][4];
			await resolveWorkflowData();

			expect(
				workflowPublishedDataService.getPublishedWorkflowDataForExecution,
			).toHaveBeenCalledWith('wf-1');
			expect(
				workflowPublishedDataService.getCachedPublishedWorkflowDataForExecution,
			).not.toHaveBeenCalled();
		});
	});

	describe('executeErrorWorkflow', () => {
		test('calls the standalone function with a correctly shaped IRun', () => {
			const workflowData = mock<IWorkflowBase>();
			const error = mock<ExecutionError>();
			const mode: WorkflowExecuteMode = 'trigger';

			factory.executeErrorWorkflow(error, workflowData, mode);

			expect(executeErrorWorkflow).toHaveBeenCalledWith(
				workflowData,
				expect.objectContaining({
					mode,
					finished: false,
					status: 'running',
					storedAt: 'db',
				}),
				mode,
			);
		});
	});

	const buildPublishedWorkflowData = (
		overrides: Partial<PublishedWorkflowDataForExecution> = {},
	): PublishedWorkflowDataForExecution => ({
		id: 'wf-1',
		name: 'My workflow',
		description: null,
		active: true,
		isArchived: false,
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-02T00:00:00.000Z'),
		settings: { timezone: 'Europe/Berlin' },
		staticData: { foo: 'bar' },
		activeVersionId: 'published-version',
		versionCounter: 3,
		versionId: 'published-version',
		nodes: [{ id: 'n1' } as INode],
		connections: {} as IConnections,
		nodeGroups: [],
		...overrides,
	});

	describe('loadPublishedWorkflowData', () => {
		test('sources nodes/connections/versionId from the published version and other fields from the workflow projection', async () => {
			const publishedNodes: INode[] = [{ id: 'n1' } as INode];
			const publishedConnections: IConnections = {};
			const publishedNodeGroups = [{ id: 'g1', name: 'Group', nodeIds: ['n1'] }];
			const workflowData = buildPublishedWorkflowData({
				nodes: publishedNodes,
				connections: publishedConnections,
				nodeGroups: publishedNodeGroups,
			});

			workflowPublishedDataService.getCachedPublishedWorkflowDataForExecution.mockResolvedValue(
				workflowData,
			);

			const result = await factory.loadPublishedWorkflowData('wf-1');

			// Topology + version that actually ran come from the published snapshot.
			expect(result.nodes).toBe(publishedNodes);
			expect(result.connections).toBe(publishedConnections);
			expect(result.nodeGroups).toBe(publishedNodeGroups);
			expect(result.versionId).toBe('published-version');

			// Other execution-relevant fields come from the live workflow entity.
			expect(result.id).toBe('wf-1');
			expect(result.name).toBe('My workflow');
			expect(result.active).toBe(true);
			expect(result.settings).toEqual({ timezone: 'Europe/Berlin' });
			expect(result.staticData).toEqual({ foo: 'bar' });
			expect(result.activeVersionId).toBe('published-version');
			expect(result.versionCounter).toBe(3);

			// Deliberately excluded from a production trigger execution.
			expect(result.pinData).toBeUndefined();
			expect(result.meta).toBeUndefined();
		});

		test('bypasses the cache and reads fresh from the database when bypassCache is true', async () => {
			const workflowData = buildPublishedWorkflowData();
			workflowPublishedDataService.getPublishedWorkflowDataForExecution.mockResolvedValue(
				workflowData,
			);

			const result = await factory.loadPublishedWorkflowData('wf-1', { bypassCache: true });

			expect(result.staticData).toEqual({ foo: 'bar' });
			// The poll path must never read through the publish-time cache.
			expect(
				workflowPublishedDataService.getPublishedWorkflowDataForExecution,
			).toHaveBeenCalledWith('wf-1');
			expect(
				workflowPublishedDataService.getCachedPublishedWorkflowDataForExecution,
			).not.toHaveBeenCalled();
		});

		it.each([
			{
				description: 'default (cached) path',
				options: undefined,
				calledMethod: 'getCachedPublishedWorkflowDataForExecution' as const,
				skippedMethod: 'getPublishedWorkflowDataForExecution' as const,
			},
			{
				description: 'bypassCache path',
				options: { bypassCache: true },
				calledMethod: 'getPublishedWorkflowDataForExecution' as const,
				skippedMethod: 'getCachedPublishedWorkflowDataForExecution' as const,
			},
		])(
			'throws UnexpectedError when the service returns null ($description)',
			async ({ options, calledMethod, skippedMethod }) => {
				workflowPublishedDataService[calledMethod].mockResolvedValue(null);

				await expect(factory.loadPublishedWorkflowData('wf-1', options)).rejects.toThrow(
					UnexpectedError,
				);
				// Confirms the null came back from the branch bypassCache actually
				// selects, not merely that some unmocked call returned undefined.
				expect(workflowPublishedDataService[calledMethod]).toHaveBeenCalledWith('wf-1');
				expect(workflowPublishedDataService[skippedMethod]).not.toHaveBeenCalled();
			},
		);
	});

	describe('findPublishedWorkflowData', () => {
		it.each([
			{
				description: 'default (cached) path',
				options: undefined,
				calledMethod: 'getCachedPublishedWorkflowDataForExecution' as const,
				skippedMethod: 'getPublishedWorkflowDataForExecution' as const,
			},
			{
				description: 'bypassCache path',
				options: { bypassCache: true },
				calledMethod: 'getPublishedWorkflowDataForExecution' as const,
				skippedMethod: 'getCachedPublishedWorkflowDataForExecution' as const,
			},
		])(
			'returns null instead of throwing when the service returns null ($description)',
			async ({ options, calledMethod, skippedMethod }) => {
				workflowPublishedDataService[calledMethod].mockResolvedValue(null);

				await expect(factory.findPublishedWorkflowData('wf-1', options)).resolves.toBeNull();
				expect(workflowPublishedDataService[calledMethod]).toHaveBeenCalledWith('wf-1');
				expect(workflowPublishedDataService[skippedMethod]).not.toHaveBeenCalled();
			},
		);

		test('returns the published workflow data when it exists', async () => {
			const workflowData = buildPublishedWorkflowData();
			workflowPublishedDataService.getCachedPublishedWorkflowDataForExecution.mockResolvedValue(
				workflowData,
			);

			await expect(factory.findPublishedWorkflowData('wf-1')).resolves.toBe(workflowData);
		});
	});

	describe('on engine v2', () => {
		/** An attachment already written to storage, so it has an id to delete. */
		const storedFile = mock<IBinaryData>({ id: 'filesystem:abc', mimeType: 'text/plain' });

		const workflowData = mock<WorkflowEntity>({ id: 'wf-1', name: 'Test Workflow' });
		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		const mode: WorkflowExecuteMode = 'trigger';
		const activation: WorkflowActivateMode = 'activate';
		const workflow = mock<Workflow>({ id: 'wf-1', name: 'Test Workflow' });

		const triggerContext = () => {
			const getTriggerFunctions = factory.getExecuteTriggerFunctions(
				workflowData,
				additionalData,
				mode,
				activation,
				async () => workflowData,
				mock<TriggerFailureHandler>(),
				scheduleCollectionSession,
			);
			return getTriggerFunctions(
				workflow,
				mock<INode>({ name: 'Trigger Node' }),
				additionalData,
				mode,
				activation,
			);
		};

		const pollContext = () => {
			const getPollFunctions = factory.getExecutePollFunctions(
				workflowData,
				additionalData,
				mode,
				activation,
				async () => workflowData,
			);
			return getPollFunctions(
				workflow,
				mock<INode>({ name: 'Poll Node' }),
				additionalData,
				mode,
				activation,
			);
		};

		describe('an active trigger', () => {
			beforeEach(() => {
				engineV2Dispatcher.handlesWorkflow.mockReturnValue(true);
			});

			test('hands a plain emit to the runner, which dispatches it', async () => {
				triggerContext().emit([[{ json: {} }]]);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalled();
			});

			test('drops the key of a keyed emit and never skips', async () => {
				triggerContext().emit([[{ json: {} }]], undefined, undefined, {
					key: 't1:wf-1:node-1:message:event-1',
					windowSeconds: 600,
				});
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.anything(),
					expect.anything(),
					mode,
					undefined,
					undefined,
					'none',
				);
			});

			test('drops a legacy string key and never skips', async () => {
				triggerContext().emit([[{ json: {} }]], undefined, undefined, 'wf-1:node-1:1700000000000');
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.anything(),
					expect.anything(),
					mode,
					undefined,
					undefined,
					'none',
				);
			});

			test('refuses an emit that waits for its run, and starts nothing', async () => {
				const donePromise = createDeferredPromise<IRun>();

				triggerContext().emit([[{ json: {} }]], undefined, donePromise);
				// Attached before the flush, as the nodes do: they await the promise on the
				// line after `emit`, so the rejection is never unhandled.
				const refused = expect(donePromise.promise).rejects.toThrow(
					'Engine v2 cannot run a trigger that waits for its execution to finish yet',
				);

				await sleep(0);

				expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
				await refused;
			});

			test('runs an emit carrying a file, and keeps what it stored', async () => {
				const data: INodeExecutionData[][] = [[{ json: {}, binary: { attachment: storedFile } }]];

				triggerContext().emit(data);
				await sleep(0);

				// The dispatcher moves the file under the run; nothing here touches it.
				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledOnce();
				expect(workflowExecutionService.runWorkflow.mock.calls[0][2]).toBe(data);
				expect(binaryDataService.deleteManyByBinaryDataId).not.toHaveBeenCalled();
			});

			test('deletes the files even when the emit is refused for waiting on its run', async () => {
				const data: INodeExecutionData[][] = [[{ json: {}, binary: { attachment: storedFile } }]];
				const donePromise = createDeferredPromise<IRun>();

				triggerContext().emit(data, undefined, donePromise);
				const refused = expect(donePromise.promise).rejects.toThrow(UserError);

				await sleep(0);

				expect(binaryDataService.deleteManyByBinaryDataId).toHaveBeenCalledExactlyOnceWith([
					'filesystem:abc',
				]);
				await refused;
			});

			test('rejects the response promise too, so the node does not wait forever', async () => {
				const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
				const donePromise = createDeferredPromise<IRun>();

				triggerContext().emit([[{ json: {} }]], responsePromise, donePromise);
				const refused = Promise.all([
					expect(responsePromise.promise).rejects.toThrow(
						'Engine v2 cannot run a trigger that waits for its execution to finish yet',
					),
					expect(donePromise.promise).rejects.toThrow(UserError),
				]);

				await sleep(0);
				await refused;
			});
		});

		describe('a poll trigger', () => {
			beforeEach(() => {
				engineV2Dispatcher.handlesWorkflow.mockReturnValue(true);
			});

			test('runs a poll emit carrying a file, and keeps what it stored', async () => {
				const data: INodeExecutionData[][] = [[{ json: {}, binary: { attachment: storedFile } }]];

				pollContext().__emit(data);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalledOnce();
				expect(workflowExecutionService.runWorkflow.mock.calls[0][2]).toBe(data);
				expect(binaryDataService.deleteManyByBinaryDataId).not.toHaveBeenCalled();
			});

			test('hands an unmigrated emit to the plain runner, which dispatches it', async () => {
				pollContext().__emit([[{ json: {} }]]);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalled();
				expect(workflowExecutionService.runPolledWorkflowV2).not.toHaveBeenCalled();
			});
		});

		describe('a workflow that did not opt in', () => {
			test('runs an emit that waits for its run, as it does today', async () => {
				const donePromise = createDeferredPromise<IRun>();

				triggerContext().emit([[{ json: {} }]], undefined, donePromise);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalled();
			});

			test('runs a polled emit, as it does today', async () => {
				pollContext().__emit([[{ json: {} }]]);
				await sleep(0);

				expect(workflowExecutionService.runWorkflow).toHaveBeenCalled();
			});
		});
	});
});
