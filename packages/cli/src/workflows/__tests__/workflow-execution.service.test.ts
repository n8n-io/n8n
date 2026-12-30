import type { Logger, ModuleName, ModuleRegistry } from '@n8n/backend-common';
import {
	type EventService,
	type InstanceWriteAccessService,
	type WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import type { GlobalConfig, WorkflowsConfig } from '@n8n/config';
import type {
	CreateExecutionPayload,
	OperationContext,
	Project,
	Transaction,
	TransactionRunner,
	User,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { LeaseFence } from '@n8n/leases';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { toITaskData } from '@test/helpers';
import type { ErrorReporter } from 'n8n-core';
import {
	NodeConnectionTypes,
	BINARY_MODE_COMBINED,
	type IConnections,
	type INode,
	type INodeExecutionData,
	type INodeType,
	type IWorkflowBase,
	type IWorkflowExecuteAdditionalData,
	type ExecutionError,
	type IExecuteResponsePromiseData,
	type IRun,
	createRunExecutionData,
} from 'n8n-workflow';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import type { WorkflowRequest } from '../workflow.request';

import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { DuplicateExecutionError } from '@/errors/duplicate-execution.error';
import { ExecutionAlreadyResumingError } from '@/errors/execution-already-resuming.error';
import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';
import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import { ForbiddenError } from '@n8n/errors';
import type { ExecutionCrashService } from '@/executions/execution-crash.service';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { FailedRunFactory } from '@/executions/failed-run-factory';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { IWorkflowErrorData } from '@/interfaces';
import type { NodeTypes } from '@/node-types';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { OwnershipService } from '@/services/ownership.service';
import type { TestWebhooks } from '@/webhooks/test-webhooks';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { WorkflowRunner } from '@/workflow-runner';
import type { EngineV2ActiveTriggers } from '@/workflows/triggers/engine-v2-active-triggers';
import type { PollCursorService } from '@/workflows/triggers/poll-cursor.service';
import {
	TRIGGER_EVENT_REQUIRED_MESSAGE,
	WorkflowExecutionService,
} from '@/workflows/workflow-execution.service';

const webhookNode: INode = {
	name: 'Webhook',
	type: 'n8n-nodes-base.webhook',
	id: '111f1db0-e7be-44c5-9ce9-3e35362490f0',
	parameters: {},
	typeVersion: 1,
	position: [0, 0],
	webhookId: 'de0f8dcb-7b64-4f22-b66d-d8f74d6aefb7',
};

const secondWebhookNode = {
	...webhookNode,
	name: 'Webhook 2',
	id: '222f1db0-e7be-44c5-9ce9-3e35362490f1',
};

const executeWorkflowTriggerNode: INode = {
	name: 'Execute Workflow Trigger',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	id: '78d63bca-bb6c-4568-948f-8ed9aacb1fe9',
	parameters: {},
	typeVersion: 1,
	position: [0, 0],
};

const respondToWebhookNode: INode = {
	name: 'Respond to Webhook',
	type: 'n8n-nodes-base.respondToWebhook',
	id: '66d63bca-bb6c-4568-948f-8ed9aacb1fe9',
	parameters: {},
	typeVersion: 1,
	position: [0, 0],
};

const hackerNewsNode: INode = {
	name: 'Hacker News',
	type: 'n8n-nodes-base.hackerNews',
	id: '55d63bca-bb6c-4568-948f-8ed9aacb1fe9',
	parameters: {},
	typeVersion: 1,
	position: [0, 0],
};

const secondHackerNewsNode: INode = {
	name: 'Hacker News 2',
	type: 'n8n-nodes-base.hackerNews',
	id: '55d63bca-bb6c-4568-948f-8ed9aacb1fe3',
	parameters: {},
	typeVersion: 1,
	position: [0, 0],
};

const mockOwnershipService = () => {
	const ownershipService = mock<OwnershipService>();
	ownershipService.getWorkflowProjectCached.mockResolvedValue(
		mock<Project>({ id: 'test-project-id', name: 'Test Project', type: 'team' }),
	);
	return ownershipService;
};

const versionedSettings = (eligibleModules: ModuleName[] = []) =>
	new WorkflowVersionedSettingsService(mock<ModuleRegistry>({ eligibleModules }));

describe('WorkflowExecutionService', () => {
	const nodeTypes = mock<NodeTypes>();
	const workflowRunner = mock<WorkflowRunner>();
	const pollCursorService = mock<PollCursorService>();
	const executionCrashService = mock<ExecutionCrashService>();
	const logger = mock<Logger>();
	const errorReporter = mock<ErrorReporter>();
	const defaultTestWebhooks = mock<TestWebhooks>();
	const executionPersistence = mock<ExecutionPersistence>();
	const transactionRunner = mock<TransactionRunner>();
	const engineV2ActiveTriggers = mock<EngineV2ActiveTriggers>();
	const workflowExecutionService = new WorkflowExecutionService(
		logger,
		errorReporter,
		executionPersistence,
		mock(),
		nodeTypes,
		defaultTestWebhooks,
		workflowRunner,
		mock(),
		mock(),
		mock(),
		mock(),
		mockOwnershipService(),
		mock(),
		mock(),
		mock(),
		pollCursorService,
		executionCrashService,
		mock(),
		versionedSettings(),
		transactionRunner,
		engineV2ActiveTriggers,
	);

	const additionalData = mock<IWorkflowExecuteAdditionalData>({});

	beforeEach(() => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
		defaultTestWebhooks.registerWebhooks.mockReset();
		defaultTestWebhooks.registerWebhooks.mockResolvedValue({ nodeNames: [], formTestUrls: [] });
		defaultTestWebhooks.needsTriggerEvent.mockReset();
		defaultTestWebhooks.needsTriggerEvent.mockResolvedValue(false);
	});

	describe('runWorkflow()', () => {
		test('should call `WorkflowRunner.run()`', async () => {
			const node = mock<INode>();
			const workflow = mock<IWorkflowBase>({
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [node],
			});

			workflowRunner.run.mockResolvedValue('fake-execution-id');

			await workflowExecutionService.runWorkflow(workflow, node, [[]], mock(), 'trigger');

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		});

		test('gives the runner the callback that reports the saved row', async () => {
			const onExecutionSaved = vi.fn();
			const workflow = mock<IWorkflowBase>({ id: 'wf-1', nodes: [] });

			await workflowExecutionService.runWorkflow(
				workflow,
				mock<INode>(),
				[[]],
				mock(),
				'trigger',
				undefined,
				undefined,
				'none',
				onExecutionSaved,
			);

			expect(workflowRunner.run.mock.lastCall?.[0].onExecutionSaved).toBe(onExecutionSaved);
		});

		test('still starts production trigger executions on a protected instance', async () => {
			const instanceWriteAccess = mock<InstanceWriteAccessService>();
			instanceWriteAccess.isReadOnly.mockReturnValue(true);
			const service = new WorkflowExecutionService(
				logger,
				errorReporter,
				mock(),
				mock(),
				nodeTypes,
				mock(),
				workflowRunner,
				mock(),
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock(),
				mock(),
				pollCursorService,
				executionCrashService,
				instanceWriteAccess,
				versionedSettings(),
				mock(),
				mock(),
			);
			const node = mock<INode>();
			const workflow = mock<IWorkflowBase>({
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [node],
			});

			workflowRunner.run.mockClear();
			workflowRunner.run.mockResolvedValue('fake-execution-id');

			await service.runWorkflow(workflow, node, [[]], mock(), 'trigger');

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		});

		test('should forward deduplicationKey to `WorkflowRunner.run()`', async () => {
			const node = mock<INode>();
			const workflow = mock<IWorkflowBase>({
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [node],
			});

			workflowRunner.run.mockResolvedValue('fake-execution-id');

			await workflowExecutionService.runWorkflow(
				workflow,
				node,
				[[]],
				mock(),
				'trigger',
				undefined,
				'wf-1:node-1:1700000000000',
			);

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ deduplicationKey: 'wf-1:node-1:1700000000000' }),
				true,
				undefined,
				undefined,
				undefined,
			);
		});

		test('grants only binary data that the trigger is allowed to read', async () => {
			const node = mock<INode>();
			const workflow = mock<IWorkflowBase>({ id: 'workflow-id', nodes: [node] });
			const triggerData: INodeExecutionData[][] = [
				[
					{
						json: {},
						binary: {
							created: { data: '', mimeType: 'text/plain', id: 'created-id' },
							unavailable: { data: '', mimeType: 'text/plain', id: 'unavailable-id' },
						},
					},
				],
			];
			const binaryDataAccess =
				mock<NonNullable<IWorkflowExecuteAdditionalData['binaryDataAccess']>>();
			binaryDataAccess.isAllowed.mockImplementation(async (id) => id === 'created-id');

			await workflowExecutionService.runWorkflow(
				workflow,
				node,
				triggerData,
				mock<IWorkflowExecuteAdditionalData>({ binaryDataAccess }),
				'trigger',
			);

			const runData = workflowRunner.run.mock.calls.at(-1)?.[0];
			expect(runData?.binaryDataAccess).toEqual(['created-id']);
			expect(runData?.executionData?.binaryDataAccess).toEqual(['created-id']);
		});
	});

	describe('runPolledWorkflow()', () => {
		const node = mock<INode>({ id: 'node-1', name: 'Poll Node' });
		const workflow = mock<IWorkflowBase>({
			id: 'wf-1',
			active: true,
			activeVersionId: 'some-version-id',
			nodes: [node],
		});
		const cursor = { lastItemId: 'a' };
		const pollItems = [[{ json: { id: 1 } }]];
		const admission = mock<PolicyCleared<'executionAdmission'>>();
		let responsePromise: MockProxy<IDeferredPromise<IExecuteResponsePromiseData>>;

		const runPolledWorkflow = async (items: INodeExecutionData[][] = pollItems) =>
			await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				items,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
			);

		let committedPayloads: CreateExecutionPayload[];

		const capture = (payload: CreateExecutionPayload): CreateExecutionPayload => {
			const inner = payload.data.executionData;

			return {
				...payload,
				data: {
					...payload.data,
					executionData: inner
						? { ...inner, nodeExecutionStack: [...inner.nodeExecutionStack] }
						: inner,
				},
			};
		};

		/** The payload the service handed to the cursor commit. */
		const committedPayload = () => committedPayloads[0];

		beforeEach(() => {
			vi.clearAllMocks();
			responsePromise = mock<IDeferredPromise<IExecuteResponsePromiseData>>();
			committedPayloads = [];
			pollCursorService.commitWithExecution.mockImplementation(async ({ payload }) => {
				committedPayloads.push(capture(payload));
				return { executionId: 'exec-9' };
			});
			workflowRunner.run.mockResolvedValue('exec-9');
			workflowRunner.establishContextForPersistence.mockResolvedValue(undefined);
			workflowRunner.prepareNewExecution.mockResolvedValue({ admission });
		});

		test('passes the admission token of the poll to the cursor commit', async () => {
			await runPolledWorkflow();

			expect(pollCursorService.commitWithExecution).toHaveBeenCalledWith(
				expect.objectContaining({ admission }),
			);
		});

		test('commits the poll items as the trigger data of a new execution for the polled node', async () => {
			await runPolledWorkflow();

			expect(pollCursorService.commitWithExecution).toHaveBeenCalledWith(
				expect.objectContaining({ workflowId: 'wf-1', nodeId: 'node-1', cursor }),
			);
			expect(committedPayload()).toMatchObject({
				mode: 'trigger',
				workflowId: 'wf-1',
				finished: false,
				status: 'new',
			});
			expect(committedPayload().data.executionData?.nodeExecutionStack).toEqual([
				{ node, data: { main: pollItems }, source: null },
			]);
		});

		test('commits only binary data that the poll is allowed to read', async () => {
			const binaryDataAccess =
				mock<NonNullable<IWorkflowExecuteAdditionalData['binaryDataAccess']>>();
			binaryDataAccess.isAllowed.mockImplementation(async (id) => id === 'created-id');
			const items: INodeExecutionData[][] = [
				[
					{
						json: {},
						binary: {
							created: { data: '', mimeType: 'text/plain', id: 'created-id' },
							unavailable: { data: '', mimeType: 'text/plain', id: 'unavailable-id' },
						},
					},
				],
			];

			await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				items,
				mock<IWorkflowExecuteAdditionalData>({ binaryDataAccess }),
				'trigger',
				cursor,
				responsePromise,
			);

			expect(committedPayload().data.binaryDataAccess).toEqual(['created-id']);
		});

		test('masks the trigger items before the payload is committed', async () => {
			workflowRunner.establishContextForPersistence.mockImplementation(async (data) => {
				const { executionData } = data.executionData ?? {};
				if (executionData) executionData.nodeExecutionStack = [];
				return undefined;
			});

			await runPolledWorkflow([[{ json: { authorization: 'Bearer secret' } }]]);

			expect(workflowRunner.establishContextForPersistence).toHaveBeenCalledTimes(1);
			expect(committedPayload().data.executionData?.nodeExecutionStack).toEqual([]);
		});

		test('starts the committed execution, forwarding the response promise, and returns its id', async () => {
			const returned = await runPolledWorkflow();

			expect(returned).toBe('exec-9');
			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ workflowData: workflow }),
				false,
				undefined,
				{ executionId: 'exec-9', expectedStatus: 'new' },
				responsePromise,
			);
		});

		test('marks a fire-and-forget polled run as suspendable', async () => {
			await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
			);

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ callerAwaitsOutcome: 'none' }),
				false,
				undefined,
				{ executionId: 'exec-9', expectedStatus: 'new' },
				undefined,
			);
		});

		test.each(['response', 'completion'] as const)(
			'forwards the %s caller state for a polled run',
			async (callerAwaitsOutcome) => {
				await workflowExecutionService.runPolledWorkflow(
					workflow,
					node,
					pollItems,
					additionalData,
					'trigger',
					cursor,
					responsePromise,
					undefined,
					callerAwaitsOutcome,
				);

				expect(workflowRunner.run).toHaveBeenCalledWith(
					expect.objectContaining({ callerAwaitsOutcome }),
					false,
					undefined,
					{ executionId: 'exec-9', expectedStatus: 'new' },
					responsePromise,
				);
			},
		);

		test('prepares the new execution before commit, then starts the run without reloading static data', async () => {
			const callOrder: string[] = [];
			workflowRunner.prepareNewExecution.mockImplementation(async () => {
				callOrder.push('prepare');
				return { admission };
			});
			pollCursorService.commitWithExecution.mockImplementation(async ({ payload }) => {
				callOrder.push('commit');
				committedPayloads.push(capture(payload));
				return { executionId: 'exec-9' };
			});
			workflowRunner.run.mockImplementation(async () => {
				callOrder.push('run');
				return 'exec-9';
			});

			await runPolledWorkflow();

			expect(callOrder).toEqual(['prepare', 'commit', 'run']);
			expect(workflowRunner.prepareNewExecution).toHaveBeenCalledWith(
				expect.objectContaining({ workflowData: workflow }),
				true,
			);
			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ workflowData: workflow }),
				false,
				undefined,
				{ executionId: 'exec-9', expectedStatus: 'new' },
				responsePromise,
			);
		});

		test('does not start a run when the commit is rejected as a duplicate', async () => {
			const duplicateError = new DuplicateExecutionError('dedup-key');
			pollCursorService.commitWithExecution.mockRejectedValue(duplicateError);

			await expect(runPolledWorkflow()).rejects.toBe(duplicateError);

			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test('commits neither the cursor nor an execution when establishing context errors', async () => {
			const contextError = new Error('masking failed') as ExecutionError;
			workflowRunner.establishContextForPersistence.mockResolvedValue(contextError);

			const returned = await runPolledWorkflow();

			expect(returned).toBeUndefined();
			expect(pollCursorService.commitWithExecution).not.toHaveBeenCalled();
			expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(responsePromise.reject).toHaveBeenCalledWith(contextError);
			expect(errorReporter.error).toHaveBeenCalledWith(contextError, { shouldBeLogged: false });
		});

		test('holds the cursor and logs at debug when a policy blocks a bounded poll', async () => {
			const blocked = new PolicyViolationError([
				{ kind: 'execution-limit', checkId: 'execution-limit', message: 'Execution limit reached' },
			]);
			workflowRunner.prepareNewExecution.mockRejectedValue(new PreExecuteBlockedError(blocked));

			const returned = await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
				undefined,
				'none',
				true,
			);

			expect(returned).toBeUndefined();
			expect(pollCursorService.commitWithExecution).not.toHaveBeenCalled();
			expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(responsePromise.reject).toHaveBeenCalledWith(blocked);
			expect(logger.error).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledWith(
				'Blocked a polled execution before its row was committed',
				expect.objectContaining({ workflowId: 'wf-1', pollIsBounded: true, error: blocked }),
			);
		});

		test('advances the cursor alone when preExecute blocks a poll that did not declare itself bounded', async () => {
			const fence = { taskId: 'task-1', leaseEpoch: 3 };
			const blocked = new Error('Hook blocked execution');
			workflowRunner.prepareNewExecution.mockRejectedValue(new PreExecuteBlockedError(blocked));

			await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
				fence,
			);

			expect(logger.error).toHaveBeenCalledWith(
				'Blocked a polled execution before its row was committed',
				expect.objectContaining({ workflowId: 'wf-1', pollIsBounded: false, error: blocked }),
			);
			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledExactlyOnceWith({
				workflowId: 'wf-1',
				nodeId: 'node-1',
				cursor,
				fence,
			});
			expect(pollCursorService.commitWithExecution).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test.each([true, false, new Error('database unavailable')])(
			'logs skipped items only if the cursor commit succeeds (commit result: %s)',
			async (commitResult) => {
				const blocked = new PolicyViolationError([
					{
						kind: 'execution-limit',
						checkId: 'execution-limit',
						message: 'Execution limit reached',
					},
				]);
				workflowRunner.prepareNewExecution.mockRejectedValueOnce(
					new PreExecuteBlockedError(blocked),
				);
				pollCursorService.commitCursorOnly.mockImplementationOnce(async () => {
					expect(responsePromise.reject).toHaveBeenCalledWith(blocked);
					expect(logger.info).not.toHaveBeenCalled();
					if (commitResult instanceof Error) throw commitResult;
					return commitResult;
				});

				const run = runPolledWorkflow();
				if (commitResult instanceof Error) await expect(run).rejects.toBe(commitResult);
				else await expect(run).resolves.toBeUndefined();

				if (commitResult === true) {
					expect(logger.info).toHaveBeenCalledExactlyOnceWith(
						'Skipped poll items after a policy refusal (workflowId=wf-1, nodeId=node-1)',
						{ workflowId: 'wf-1', nodeId: 'node-1', nodeName: 'Poll Node' },
					);
				} else {
					expect(logger.info).not.toHaveBeenCalled();
				}
				expect(pollCursorService.commitWithExecution).not.toHaveBeenCalled();
				expect(workflowRunner.run).not.toHaveBeenCalled();
			},
		);

		test('rethrows unexpected preExecute-gate errors so they are not treated as a hook block', async () => {
			const unexpected = new Error('failed to build workflow');
			workflowRunner.prepareNewExecution.mockRejectedValue(unexpected);

			await expect(runPolledWorkflow()).rejects.toBe(unexpected);

			expect(pollCursorService.commitWithExecution).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(responsePromise.reject).not.toHaveBeenCalled();
		});

		test('crashes the committed execution when the runner refuses to start it', async () => {
			const runError = new Error('concurrency queue torn down');
			workflowRunner.run.mockRejectedValue(runError);

			const returned = await runPolledWorkflow();

			expect(returned).toBe('exec-9');
			expect(executionCrashService.markAsCrashed).toHaveBeenCalledWith('exec-9', 'start-failure');
			expect(responsePromise.reject).toHaveBeenCalledWith(runError);
			expect(errorReporter.error).toHaveBeenCalledWith(runError, expect.anything());
		});

		test('leaves the committed execution alone when another process already claimed it', async () => {
			workflowRunner.run.mockRejectedValue(new ExecutionAlreadyResumingError('exec-9'));

			const returned = await runPolledWorkflow();

			expect(returned).toBe('exec-9');
			expect(executionCrashService.markAsCrashed).not.toHaveBeenCalled();
			expect(responsePromise.reject).not.toHaveBeenCalled();
		});

		test('passes the owner project of the workflow to the cursor commit', async () => {
			await runPolledWorkflow();

			expect(pollCursorService.commitWithExecution).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'test-project-id' }),
			);
		});

		test('passes the fence through to the cursor commit', async () => {
			const fence = { taskId: 'task-1', leaseEpoch: 3 };

			await workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
				fence,
			);

			expect(pollCursorService.commitWithExecution).toHaveBeenCalledWith(
				expect.objectContaining({ fence }),
			);
		});

		test('starts no run and rejects the response promise when the commit is fenced out', async () => {
			pollCursorService.commitWithExecution.mockResolvedValue(null);

			const returned = await runPolledWorkflow();

			expect(returned).toBeUndefined();
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(responsePromise.reject).toHaveBeenCalled();
			expect(responsePromise.resolve).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledWith(
				'Poll cursor commit skipped: the poll no longer holds its lease',
				{ workflowId: 'wf-1', nodeId: 'node-1', nodeName: 'Poll Node' },
			);
		});
	});

	describe('runFencedWorkflow()', () => {
		const node = mock<INode>({ id: 'node-1', name: 'Leased Node' });
		const workflow = mock<IWorkflowBase>({
			id: 'wf-1',
			active: true,
			activeVersionId: 'some-version-id',
			nodes: [node],
		});
		const items = [[{ json: { id: 1 } }]];
		const admission = mock<PolicyCleared<'executionAdmission'>>();
		const trx = mock<Transaction>();
		let fence: MockProxy<LeaseFence<OperationContext>>;
		let responsePromise: MockProxy<IDeferredPromise<IExecuteResponsePromiseData>>;

		const runFencedWorkflow = async (deduplicationKey?: string, onExecutionSaved?: () => void) =>
			await workflowExecutionService.runFencedWorkflow(
				fence,
				workflow,
				node,
				items,
				additionalData,
				'trigger',
				responsePromise,
				deduplicationKey,
				'none',
				onExecutionSaved,
			);

		beforeEach(() => {
			vi.clearAllMocks();
			fence = mock<LeaseFence<OperationContext>>();
			fence.isHeld.mockResolvedValue(true);
			responsePromise = mock<IDeferredPromise<IExecuteResponsePromiseData>>();
			engineV2ActiveTriggers.handles.mockReturnValue(false);
			transactionRunner.run.mockImplementation(
				async (context, fn) => await fn({ ...context, trx }),
			);
			executionPersistence.createForAdmittedRun.mockResolvedValue('exec-7');
			workflowRunner.run.mockResolvedValue('exec-7');
			workflowRunner.establishContextForPersistence.mockResolvedValue(undefined);
			workflowRunner.prepareNewExecution.mockResolvedValue({ admission });
		});

		test('commits a new execution row in the transaction that checks the lease, then starts it', async () => {
			const returned = await runFencedWorkflow('key-1');

			expect(returned).toBe('exec-7');
			expect(fence.isHeld).toHaveBeenCalledWith(expect.objectContaining({ trx }));
			expect(executionPersistence.createForAdmittedRun).toHaveBeenCalledWith(
				expect.objectContaining({
					mode: 'trigger',
					workflowId: 'wf-1',
					status: 'new',
					deduplicationKey: 'key-1',
				}),
				expect.objectContaining({ trx, policyCleared: admission }),
				{ projectId: 'test-project-id', deferUntilCommitted: expect.any(Function) },
			);
			expect(fence.isHeld.mock.invocationCallOrder[0]).toBeLessThan(
				executionPersistence.createForAdmittedRun.mock.invocationCallOrder[0],
			);
			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ workflowData: workflow, deduplicationKey: 'key-1' }),
				true,
				undefined,
				{ executionId: 'exec-7', expectedStatus: 'new' },
				responsePromise,
			);
		});

		test('runs the work the insert deferred only after the transaction commits', async () => {
			const deferredTask = vi.fn(async () => {});
			let ranInsideTransaction = false;
			executionPersistence.createForAdmittedRun.mockImplementation(async (_p, _c, options) => {
				options?.deferUntilCommitted?.(deferredTask);
				return 'exec-7';
			});
			transactionRunner.run.mockImplementation(async (context, fn) => {
				const result = await fn({ ...context, trx });
				ranInsideTransaction = deferredTask.mock.calls.length > 0;
				return result;
			});

			await runFencedWorkflow('key-1');

			expect(ranInsideTransaction).toBe(false);
			expect(deferredTask).toHaveBeenCalledTimes(1);
		});

		test('drops the work the insert deferred when the transaction fails', async () => {
			const deferredTask = vi.fn(async () => {});
			const commitError = new Error('commit failed');
			executionPersistence.createForAdmittedRun.mockImplementation(async (_p, _c, options) => {
				options?.deferUntilCommitted?.(deferredTask);
				return 'exec-7';
			});
			transactionRunner.run.mockImplementation(async (context, fn) => {
				await fn({ ...context, trx });
				throw commitError;
			});

			await expect(runFencedWorkflow('key-1')).rejects.toBe(commitError);

			expect(deferredTask).not.toHaveBeenCalled();
		});

		test('reports the saved row after the commit, while the run is still pending', async () => {
			const onExecutionSaved = vi.fn();
			let reportsBeforeCommit: number | undefined;
			transactionRunner.run.mockImplementation(async (context, fn) => {
				const result = await fn({ ...context, trx });
				reportsBeforeCommit = onExecutionSaved.mock.calls.length;
				return result;
			});
			workflowRunner.run.mockReturnValue(new Promise<string>(() => {}));

			void runFencedWorkflow(undefined, onExecutionSaved);
			await vi.waitFor(() => expect(workflowRunner.run).toHaveBeenCalled());

			expect({
				reportsBeforeCommit,
				reportsWhileRunPending: onExecutionSaved.mock.calls.length,
			}).toEqual({ reportsBeforeCommit: 0, reportsWhileRunPending: 1 });
		});

		test.each([
			{
				case: 'the lease is no longer held',
				arrange: () => fence.isHeld.mockResolvedValue(false),
			},
			{
				case: 'the transaction fails after the insert',
				arrange: () =>
					transactionRunner.run.mockImplementation(async (context, fn) => {
						await fn({ ...context, trx });
						throw new Error('commit failed');
					}),
			},
		])('reports no saved row when $case', async ({ arrange }) => {
			const onExecutionSaved = vi.fn();
			arrange();

			await expect(runFencedWorkflow(undefined, onExecutionSaved)).rejects.toThrow();

			expect(onExecutionSaved).not.toHaveBeenCalled();
		});

		test('starts no execution and rejects with a refusal when the lease is no longer held', async () => {
			fence.isHeld.mockResolvedValue(false);

			await expect(runFencedWorkflow()).rejects.toBeInstanceOf(LeasedTriggerStartRefusedError);

			expect(executionPersistence.createForAdmittedRun).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(responsePromise.reject).toHaveBeenCalledWith(
				expect.any(LeasedTriggerStartRefusedError),
			);
		});

		test('runs a v2 workflow unfenced, without checking the lease', async () => {
			engineV2ActiveTriggers.handles.mockReturnValue(true);

			const returned = await runFencedWorkflow();

			expect(returned).toBe('exec-7');
			expect(fence.isHeld).not.toHaveBeenCalled();
			expect(transactionRunner.run).not.toHaveBeenCalled();
			expect(executionPersistence.createForAdmittedRun).not.toHaveBeenCalled();
			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ workflowData: workflow }),
				true,
				undefined,
				undefined,
				responsePromise,
			);
		});

		test.each([
			{
				case: 'admission is blocked',
				failure: new Error('over the limit'),
				arrange: (failure: Error) =>
					workflowRunner.prepareNewExecution.mockRejectedValue(new PreExecuteBlockedError(failure)),
			},
			{
				case: 'the execution context cannot be established',
				failure: new Error('context failed') as ExecutionError,
				arrange: (failure: Error) =>
					workflowRunner.establishContextForPersistence.mockResolvedValue(
						failure as ExecutionError,
					),
			},
		])('rejects with the cause and inserts nothing when $case', async ({ failure, arrange }) => {
			arrange(failure);

			await expect(runFencedWorkflow()).rejects.toBe(failure);

			expect(responsePromise.reject).toHaveBeenCalledWith(failure);
			expect(executionPersistence.createForAdmittedRun).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test('propagates an insert failure without a refusal and without starting a run', async () => {
			const insertError = new Error('insert failed');
			executionPersistence.createForAdmittedRun.mockRejectedValue(insertError);

			const rejection = await runFencedWorkflow().catch((error: unknown) => error);

			expect(rejection).toBe(insertError);
			expect(rejection).not.toBeInstanceOf(LeasedTriggerStartRefusedError);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test('crashes the committed execution when the runner refuses to start it', async () => {
			const runError = new Error('concurrency queue torn down');
			workflowRunner.run.mockRejectedValue(runError);

			const returned = await runFencedWorkflow();

			expect(returned).toBe('exec-7');
			expect(executionCrashService.markAsCrashed).toHaveBeenCalledWith('exec-7', 'start-failure');
			expect(responsePromise.reject).toHaveBeenCalledWith(runError);
		});

		test('leaves the committed execution alone when another process already claimed it', async () => {
			workflowRunner.run.mockRejectedValue(new ExecutionAlreadyResumingError('exec-7'));

			const returned = await runFencedWorkflow();

			expect(returned).toBe('exec-7');
			expect(executionCrashService.markAsCrashed).not.toHaveBeenCalled();
			expect(responsePromise.reject).not.toHaveBeenCalled();
		});
	});

	describe('runPolledWorkflowV2()', () => {
		const node = mock<INode>({ id: 'node-1', name: 'Poll Node' });
		const workflow = mock<IWorkflowBase>({
			id: 'wf-1',
			active: true,
			activeVersionId: 'some-version-id',
			nodes: [node],
		});
		const cursor = { lastItemId: 'a' };
		const pollItems = [[{ json: { id: 1 } }]];
		let responsePromise: MockProxy<IDeferredPromise<IExecuteResponsePromiseData>>;

		const runPolledWorkflowV2 = async () =>
			await workflowExecutionService.runPolledWorkflowV2(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
			);

		beforeEach(() => {
			vi.clearAllMocks();
			responsePromise = mock<IDeferredPromise<IExecuteResponsePromiseData>>();
			workflowRunner.run.mockResolvedValue('exec-v2');
			pollCursorService.commitCursorOnly.mockResolvedValue(true);
		});

		test('starts the run before committing the cursor, and returns its id', async () => {
			const returned = await runPolledWorkflowV2();

			expect(returned).toBe('exec-v2');
			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({
					workflowData: workflow,
					executionData: expect.objectContaining({
						executionData: expect.objectContaining({
							nodeExecutionStack: [{ node, data: { main: pollItems }, source: null }],
						}),
					}),
				}),
				true,
				undefined,
				undefined,
				responsePromise,
			);
			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith({
				workflowId: 'wf-1',
				nodeId: 'node-1',
				cursor,
				fence: undefined,
			});
			// The cursor must not advance until the data plane has confirmed the
			// run: a commit before that could advance past items nothing carried.
			expect(workflowRunner.run.mock.invocationCallOrder[0]).toBeLessThan(
				pollCursorService.commitCursorOnly.mock.invocationCallOrder[0],
			);
		});

		test('never commits the cursor when the run fails to start', async () => {
			const runError = new Error('engine v2 rejected the run');
			workflowRunner.run.mockRejectedValue(runError);

			await expect(runPolledWorkflowV2()).rejects.toBe(runError);

			expect(pollCursorService.commitCursorOnly).not.toHaveBeenCalled();
		});

		test('logs, but does not fail the run, when the lease is gone by the time it commits', async () => {
			pollCursorService.commitCursorOnly.mockResolvedValue(false);

			const returned = await runPolledWorkflowV2();

			expect(returned).toBe('exec-v2');
			expect(logger.warn).toHaveBeenCalledWith(
				'Poll cursor commit skipped after its execution already started: the poll no longer holds its lease',
				{ workflowId: 'wf-1', nodeId: 'node-1', nodeName: 'Poll Node', executionId: 'exec-v2' },
			);
		});

		test('passes the fence through to the cursor commit', async () => {
			const fence = { taskId: 'task-1', leaseEpoch: 3 };

			await workflowExecutionService.runPolledWorkflowV2(
				workflow,
				node,
				pollItems,
				additionalData,
				'trigger',
				cursor,
				responsePromise,
				fence,
			);

			expect(pollCursorService.commitCursorOnly).toHaveBeenCalledWith(
				expect.objectContaining({ fence }),
			);
		});
	});

	describe('executeManually()', () => {
		beforeEach(() => {
			workflowRunner.run.mockClear();
			vi.mocked(nodeTypes.getByNameAndVersion).mockReset();
		});

		test('grants only readable binary data, including nested combined-mode data', async () => {
			const binaryDataAccessService = mock<BinaryDataAccessService>();
			binaryDataAccessService.hasReadAccess.mockImplementation(
				async (_user, id) => id !== 'unreadable-id',
			);
			Container.set(BinaryDataAccessService, binaryDataAccessService);
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({
				nodes: [webhookNode, hackerNewsNode],
				connections: createMainConnection(hackerNewsNode.name, webhookNode.name),
				settings: { binaryMode: BINARY_MODE_COMBINED },
			});
			const binary = (id: string) => ({ data: '', mimeType: 'text/plain', id });
			const runPayload: WorkflowRequest.PartialManualExecutionToDestinationPayload = {
				runData: {
					[webhookNode.name]: [
						{
							startTime: 0,
							executionTime: 0,
							executionIndex: 0,
							source: [],
							data: {
								main: [
									[
										{
											json: { nested: { attachment: binary('nested-id') } },
											binary: {
												readable: binary('readable-id'),
												unreadable: binary('unreadable-id'),
											},
										},
									],
								],
							},
						},
					],
				},
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
			};
			nodeTypes.getByNameAndVersion.mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);
			workflowRunner.run.mockResolvedValue('execution-id');

			await workflowExecutionService.executeManually({ workflowData, payload: runPayload, user });

			expect(workflowRunner.run.mock.calls[0][0].binaryDataAccess).toEqual([
				'readable-id',
				'nested-id',
			]);
		});

		test('does not grant binary data embedded in JSON in default mode', async () => {
			const binaryDataAccessService = mock<BinaryDataAccessService>();
			binaryDataAccessService.hasReadAccess.mockResolvedValue(true);
			Container.set(BinaryDataAccessService, binaryDataAccessService);
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({
				nodes: [webhookNode, hackerNewsNode],
				connections: createMainConnection(hackerNewsNode.name, webhookNode.name),
			});
			const binary = (id: string) => ({ data: '', mimeType: 'text/plain', id });
			const runPayload: WorkflowRequest.PartialManualExecutionToDestinationPayload = {
				runData: {
					[webhookNode.name]: [
						{
							startTime: 0,
							executionTime: 0,
							executionIndex: 0,
							source: [],
							data: {
								main: [
									[
										{
											json: { attachment: binary('json-id') },
											binary: { file: binary('binary-id') },
										},
									],
								],
							},
						},
					],
				},
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
			};
			nodeTypes.getByNameAndVersion.mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);
			workflowRunner.run.mockResolvedValue('execution-id');

			await workflowExecutionService.executeManually({ workflowData, payload: runPayload, user });

			expect(workflowRunner.run.mock.calls[0][0].binaryDataAccess).toEqual(['binary-id']);
		});

		test('should call `WorkflowRunner.run()` with correct parameters with default partial execution logic', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
			};
			const workflowData = mock<IWorkflowBase>({
				nodes: [webhookNode, hackerNewsNode],
				connections,
				pinData: undefined,
			});
			const runPayload: WorkflowRequest.PartialManualExecutionToDestinationPayload = {
				agentRequest: undefined,
				runData: { [webhookNode.name]: [toITaskData([{ data: { value: 1 } }])] },
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
				dirtyNodeNames: [],
			};

			vi.mocked(nodeTypes.getByNameAndVersion).mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith({
				destinationNode: runPayload.destinationNode,
				executionMode: 'manual',
				runData: runPayload.runData,
				pinData: undefined,
				pushRef: undefined,
				workflowData,
				userId,
				dirtyNodeNames: runPayload.dirtyNodeNames,
				projectId: 'test-project-id',
				projectName: 'Test Project',
				projectType: 'team',
			});
			expect(result).toEqual({ executionId });
		});

		test('passes undefined pinData when the stored workflow has NULL pinData', async () => {
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({
				nodes: [webhookNode, hackerNewsNode],
				connections: createMainConnection(hackerNewsNode.name, webhookNode.name),
				// The column is nullable, so the repository can return null.
				pinData: null as unknown as IWorkflowBase['pinData'],
			});
			const runPayload: WorkflowRequest.PartialManualExecutionToDestinationPayload = {
				runData: { [webhookNode.name]: [toITaskData([{ data: { value: 1 } }])] },
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
			};

			vi.mocked(nodeTypes.getByNameAndVersion).mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);
			workflowRunner.run.mockResolvedValue('fake-execution-id');

			await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({ runData: runPayload.runData, pinData: undefined }),
			);
			expect(workflowData.pinData).toBeUndefined();
		});

		test('throws ForbiddenError when the instance is in read-only (protected) mode', async () => {
			const instanceWriteAccess = mock<InstanceWriteAccessService>();
			instanceWriteAccess.isReadOnly.mockReturnValue(true);
			const service = new WorkflowExecutionService(
				logger,
				errorReporter,
				mock(),
				mock(),
				nodeTypes,
				mock(),
				workflowRunner,
				mock(),
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock(),
				mock(),
				pollCursorService,
				executionCrashService,
				instanceWriteAccess,
				versionedSettings(),
				mock(),
				mock(),
			);
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({ nodes: [webhookNode], connections: {} });
			const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
				triggerToStartFrom: { name: webhookNode.name },
			};

			await expect(
				service.executeManually({ workflowData, payload: runPayload, user }),
			).rejects.toThrow(ForbiddenError);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test('removes runData if the destination node is a trigger', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const node = mock<INode>();
			const workflowData = mock<IWorkflowBase>({ nodes: [node], connections: {} });
			const runPayload: WorkflowRequest.PartialManualExecutionToDestinationPayload = {
				destinationNode: { nodeName: node.name, mode: 'inclusive' },
				agentRequest: undefined,
				runData: { [node.name]: [toITaskData([{ data: { value: 1 } }])] },
				dirtyNodeNames: [],
			};

			vi.mocked(nodeTypes.getByNameAndVersion).mockReturnValueOnce(
				mock<INodeType>({ description: { group: ['trigger'] } }),
			);

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith({
				runData: undefined,
				destinationNode: runPayload.destinationNode,
				executionMode: 'manual',
				pinData: workflowData.pinData,
				pushRef: undefined,
				workflowData,
				userId,
				projectId: 'test-project-id',
				projectName: 'Test Project',
				projectType: 'team',
			});
			expect(result).toEqual({ executionId });
		});

		test('should start from pinned trigger', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });

			const pinnedTrigger: INode = {
				id: '1',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'pinned',
				type: 'n8n-nodes-base.airtableTrigger',
			};
			const unexecutedTrigger: INode = {
				id: '1',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'to-start-from',
				type: 'n8n-nodes-base.airtableTrigger',
			};
			const connections = {
				...createMainConnection(hackerNewsNode.name, pinnedTrigger.name),
				...createMainConnection(hackerNewsNode.name, unexecutedTrigger.name),
			};

			const workflowData: IWorkflowBase = {
				id: 'abc',
				name: 'test',
				active: false,
				activeVersionId: null,
				isArchived: false,
				pinData: {
					[pinnedTrigger.name]: [{ json: {} }],
				},
				nodes: [unexecutedTrigger, pinnedTrigger],
				connections,
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
			};

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith({
				destinationNode: runPayload.destinationNode,
				executionMode: 'manual',
				pinData: workflowData.pinData,
				pushRef: undefined,
				workflowData,
				userId,
				triggerToStartFrom: { name: pinnedTrigger.name },
				projectId: 'test-project-id',
				projectName: 'Test Project',
				projectType: 'team',
			});
			expect(result).toEqual({ executionId });
		});

		test('should ignore pinned trigger and start from unexecuted trigger', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });

			const pinnedTrigger: INode = {
				id: '1',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'pinned',
				type: 'n8n-nodes-base.airtableTrigger',
			};

			const unexecutedTrigger: INode = {
				id: '1',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'to-start-from',
				type: 'n8n-nodes-base.airtableTrigger',
			};

			const workflowData: IWorkflowBase = {
				id: 'abc',
				name: 'test',
				active: false,
				activeVersionId: null,
				isArchived: false,
				pinData: { [pinnedTrigger.name]: [{ json: {} }] },
				nodes: [unexecutedTrigger, pinnedTrigger],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
				triggerToStartFrom: { name: unexecutedTrigger.name },
			};

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith({
				destinationNode: runPayload.destinationNode,
				executionMode: 'manual',
				pinData: workflowData.pinData,
				pushRef: undefined,
				workflowData,
				userId,
				// pass unexecuted trigger to start from
				triggerToStartFrom: runPayload.triggerToStartFrom,
				projectId: 'test-project-id',
				projectName: 'Test Project',
				projectType: 'team',
			});
			expect(result).toEqual({ executionId });
		});

		test('should drop runData when triggerToStartFrom is present and execute as full known-trigger run', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const workflowData = mock<IWorkflowBase>({
				nodes: [webhookNode, hackerNewsNode],
				connections: createMainConnection(webhookNode.name, hackerNewsNode.name),
				pinData: undefined,
			});

			const runPayload = {
				triggerToStartFrom: { name: webhookNode.name },
				destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
				runData: { [webhookNode.name]: [toITaskData([{ data: { value: 1 } }])] },
			} as WorkflowRequest.ManualRunPayload;

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({
					executionMode: 'manual',
					triggerToStartFrom: { name: webhookNode.name },
					destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
					userId,
				}),
			);
			const callArgs = workflowRunner.run.mock.calls[0][0];
			expect('runData' in callArgs).toBe(false);
			expect(result).toEqual({ executionId });
		});

		test('should treat an explicitly undefined trigger as absent and execute as partial run', async () => {
			const executionId = 'fake-execution-id';
			const user = mock<User>({ id: 'user-id' });
			// Local copies: the deep mock caches auto-mocked properties onto the
			// node objects it wraps, which would pollute the shared fixtures
			const localWebhookNode = { ...webhookNode };
			const localHackerNewsNode = { ...hackerNewsNode };
			const workflowData = mock<IWorkflowBase>({
				nodes: [localWebhookNode, localHackerNewsNode],
				connections: createMainConnection(localHackerNewsNode.name, localWebhookNode.name),
				pinData: {},
			});

			// Not an object literal: widened payloads bypass excess property checks,
			// so the key can reach the service despite the union type
			const runData = { [localWebhookNode.name]: [toITaskData([{ data: { value: 1 } }])] };
			const runPayload = {
				triggerToStartFrom: undefined,
				destinationNode: { nodeName: localHackerNewsNode.name, mode: 'inclusive' },
				runData,
				dirtyNodeNames: [],
			} as WorkflowRequest.ManualRunPayload;

			nodeTypes.getByNameAndVersion.mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);
			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({
					destinationNode: { nodeName: localHackerNewsNode.name, mode: 'inclusive' },
					executionMode: 'manual',
					runData,
				}),
			);
			expect(result).toEqual({ executionId });
		});

		test('should reject a payload with neither a trigger nor a destination node', async () => {
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({ nodes: [], connections: {}, pinData: undefined });

			await expect(
				workflowExecutionService.executeManually({
					workflowData,
					payload: {} as WorkflowRequest.ManualRunPayload,
					user,
				}),
			).rejects.toThrow('`executeManually` was called with an unexpected payload');
		});

		test('should force current version for manual execution even if workflow has active version', async () => {
			const executionId = 'fake-execution-id';
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const node = mock<INode>();
			const workflowData: IWorkflowBase = {
				id: 'workflow-id',
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'version-123',
				isArchived: false,
				nodes: [node],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
				destinationNode: { nodeName: node.name, mode: 'inclusive' },
			};

			workflowRunner.run.mockResolvedValue(executionId);

			const result = await workflowExecutionService.executeManually({
				workflowData,
				payload: runPayload,
				user,
			});

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			const callArgs = workflowRunner.run.mock.calls[0][0];
			expect(callArgs.workflowData.active).toBe(false);
			expect(callArgs.workflowData.activeVersionId).toBe(null);
			expect(callArgs.executionMode).toBe('manual');
			expect(result).toEqual({ executionId });
		});

		describe('registered trigger nodes', () => {
			const user = mock<User>({ id: 'user-id' });
			const formTestUrl = 'http://localhost:5678/form-test/form-path';
			const formTriggerNode: INode = {
				id: '333f1db0-e7be-44c5-9ce9-3e35362490f2',
				name: 'Form Trigger',
				type: 'n8n-nodes-base.formTrigger',
				typeVersion: 2,
				position: [0, 0],
				parameters: {},
				webhookId: 'a9f6a2c1-0d0a-4f43-8f7e-3f0a2a6f8b11',
			};

			/** Builds a workflow where every trigger connects to the Hacker News node. */
			const toWorkflowData = (
				triggers: INode[],
				overrides: Partial<IWorkflowBase> = {},
			): IWorkflowBase => ({
				id: 'workflow-id',
				name: 'Test Workflow',
				active: false,
				activeVersionId: null,
				isArchived: false,
				nodes: [...triggers, hackerNewsNode],
				connections: triggers.reduce<IConnections>(
					(acc, trigger) => ({
						...acc,
						...createMainConnection(hackerNewsNode.name, trigger.name),
					}),
					{},
				),
				createdAt: new Date(),
				updatedAt: new Date(),
				...overrides,
			});

			test('returns the form test URLs when a known trigger waits for a webhook', async () => {
				const workflowData = toWorkflowData([formTriggerNode]);
				const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
					triggerToStartFrom: { name: formTriggerNode.name },
				};
				defaultTestWebhooks.registerWebhooks.mockResolvedValue({
					nodeNames: [formTriggerNode.name],
					formTestUrls: [formTestUrl],
				});

				const result = await workflowExecutionService.executeManually({
					workflowData,
					payload: runPayload,
					user,
				});

				expect(defaultTestWebhooks.registerWebhooks).toHaveBeenCalledWith(
					expect.objectContaining({ triggerToStartFrom: runPayload.triggerToStartFrom }),
				);
				expect(result).toEqual({ waitingForWebhook: true, formTestUrls: [formTestUrl] });
				expect(workflowRunner.run).not.toHaveBeenCalled();
			});

			test('returns the form test URLs when an unknown trigger waits for a webhook', async () => {
				const workflowData = toWorkflowData([webhookNode, formTriggerNode]);
				const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
					destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
				};
				defaultTestWebhooks.registerWebhooks.mockResolvedValue({
					nodeNames: [webhookNode.name, formTriggerNode.name],
					formTestUrls: [formTestUrl],
				});

				const result = await workflowExecutionService.executeManually({
					workflowData,
					payload: runPayload,
					user,
				});

				expect(defaultTestWebhooks.registerWebhooks).toHaveBeenCalledWith(
					expect.objectContaining({ destinationNode: runPayload.destinationNode }),
				);
				expect(result).toEqual({ waitingForWebhook: true, formTestUrls: [formTestUrl] });
				expect(workflowRunner.run).not.toHaveBeenCalled();
			});

			test('starts the run when no test webhook was registered', async () => {
				const workflowData = toWorkflowData([formTriggerNode]);
				const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
					destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
				};
				defaultTestWebhooks.registerWebhooks.mockResolvedValue({ nodeNames: [], formTestUrls: [] });
				workflowRunner.run.mockResolvedValue('fake-execution-id');

				const result = await workflowExecutionService.executeManually({
					workflowData,
					payload: runPayload,
					user,
				});

				expect(defaultTestWebhooks.registerWebhooks).toHaveBeenCalledTimes(1);
				expect(result).toEqual({ executionId: 'fake-execution-id' });
			});

			test('starts the run from a pinned trigger without registering the unpinned form trigger', async () => {
				const workflowData = toWorkflowData([webhookNode, formTriggerNode], {
					pinData: {
						[webhookNode.name]: [{ json: {} }],
					},
				});
				const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
					destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
				};
				workflowRunner.run.mockResolvedValue('fake-execution-id');

				const result = await workflowExecutionService.executeManually({
					workflowData,
					payload: runPayload,
					user,
				});

				expect(defaultTestWebhooks.registerWebhooks).not.toHaveBeenCalled();
				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
				const [runData] = workflowRunner.run.mock.calls[0];
				expect(runData.triggerToStartFrom?.name).toEqual(webhookNode.name);
				expect(result).toEqual({ executionId: 'fake-execution-id' });
			});

			test('starts the run from the pinned trigger without registering it when the destination is that trigger', async () => {
				const workflowData = toWorkflowData([formTriggerNode], {
					pinData: { [formTriggerNode.name]: [{ json: {} }] },
				});
				const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
					destinationNode: { nodeName: formTriggerNode.name, mode: 'inclusive' },
				};
				workflowRunner.run.mockResolvedValue('fake-execution-id');

				const result = await workflowExecutionService.executeManually({
					workflowData,
					payload: runPayload,
					user,
				});

				expect(defaultTestWebhooks.registerWebhooks).not.toHaveBeenCalled();
				expect(workflowRunner.run).toHaveBeenCalledWith(
					expect.objectContaining({
						triggerToStartFrom: { name: formTriggerNode.name },
						destinationNode: runPayload.destinationNode,
					}),
				);
				expect(result).toEqual({ executionId: 'fake-execution-id' });
			});

			describe('when waitForWebhook is false', () => {
				test('throws a 409 conflict and registers no webhook when the run needs a trigger event', async () => {
					const workflowData = toWorkflowData([formTriggerNode]);
					const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
						destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
					};
					defaultTestWebhooks.needsTriggerEvent.mockResolvedValue(true);

					await expect(
						workflowExecutionService.executeManually({
							workflowData,
							payload: runPayload,
							user,
							waitForWebhook: false,
						}),
					).rejects.toMatchObject({
						httpStatusCode: 409,
						message: TRIGGER_EVENT_REQUIRED_MESSAGE,
					});

					expect(defaultTestWebhooks.needsTriggerEvent).toHaveBeenCalledWith(
						expect.objectContaining({ destinationNode: runPayload.destinationNode }),
					);
					expect(defaultTestWebhooks.registerWebhooks).not.toHaveBeenCalled();
					expect(workflowRunner.run).not.toHaveBeenCalled();
				});

				test('starts the run without registering a webhook when no trigger event is needed', async () => {
					const workflowData = toWorkflowData([formTriggerNode]);
					const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
						destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
					};
					defaultTestWebhooks.needsTriggerEvent.mockResolvedValue(false);
					workflowRunner.run.mockResolvedValue('fake-execution-id');

					const result = await workflowExecutionService.executeManually({
						workflowData,
						payload: runPayload,
						user,
						waitForWebhook: false,
					});

					expect(defaultTestWebhooks.registerWebhooks).not.toHaveBeenCalled();
					expect(workflowRunner.run).toHaveBeenCalledTimes(1);
					expect(result).toEqual({ executionId: 'fake-execution-id' });
				});

				test('passes the telemetry metadata to the run', async () => {
					const workflowData = toWorkflowData([formTriggerNode]);
					const runPayload: WorkflowRequest.FullManualExecutionFromUnknownTriggerPayload = {
						destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
					};
					defaultTestWebhooks.needsTriggerEvent.mockResolvedValue(false);
					workflowRunner.run.mockResolvedValue('fake-execution-id');

					await workflowExecutionService.executeManually({
						workflowData,
						payload: runPayload,
						user,
						waitForWebhook: false,
						telemetryMetadata: { origin: { caller: 'public_api' } },
					});

					expect(workflowRunner.run).toHaveBeenCalledWith(
						expect.objectContaining({ telemetryMetadata: { origin: { caller: 'public_api' } } }),
					);
				});

				test('throws a 409 conflict for a run from a known trigger and registers no webhook', async () => {
					const workflowData = toWorkflowData([formTriggerNode]);
					const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
						triggerToStartFrom: { name: formTriggerNode.name },
					};
					defaultTestWebhooks.needsTriggerEvent.mockResolvedValue(true);

					await expect(
						workflowExecutionService.executeManually({
							workflowData,
							payload: runPayload,
							user,
							waitForWebhook: false,
						}),
					).rejects.toMatchObject({
						httpStatusCode: 409,
						message: TRIGGER_EVENT_REQUIRED_MESSAGE,
					});

					expect(defaultTestWebhooks.registerWebhooks).not.toHaveBeenCalled();
					expect(workflowRunner.run).not.toHaveBeenCalled();
				});
			});
		});

		test('should pass workflowIsActive to testWebhooks.registerWebhooks', async () => {
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const testWebhooks = mock<TestWebhooks>();
			const workflowRepositoryMock = mock<WorkflowRepository>();
			const telegramTrigger: INode = {
				id: '1',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'Telegram Trigger',
				type: 'n8n-nodes-base.telegramTrigger',
			};
			const activeWorkflowData = {
				id: 'workflow-id',
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'version-123',
				isArchived: false,
				nodes: [telegramTrigger],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			workflowRepositoryMock.isActive.mockResolvedValue(true);
			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				workflowRepositoryMock,
				nodeTypes,
				testWebhooks,
				workflowRunner,
				mock(),
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
				triggerToStartFrom: { name: telegramTrigger.name },
			};

			testWebhooks.registerWebhooks.mockRejectedValue(
				new Error(
					'Cannot test webhook for node "Telegram Trigger" while workflow is active. Please deactivate the workflow first.',
				),
			);

			await expect(
				service.executeManually({ workflowData: activeWorkflowData, payload: runPayload, user }),
			).rejects.toThrow(
				'Cannot test webhook for node "Telegram Trigger" while workflow is active. Please deactivate the workflow first.',
			);

			expect(testWebhooks.registerWebhooks).toHaveBeenCalledWith(
				expect.objectContaining({
					workflowIsActive: true,
				}),
			);
		});
	});

	describe('chat trigger with pinned data', () => {
		test('should register webhook when chatSessionId is present even if trigger has pinned data', async () => {
			const userId = 'user-id';
			const user = mock<User>({ id: userId });
			const testWebhooks = mock<TestWebhooks>();
			const chatTrigger: INode = {
				id: 'chat-trigger-id',
				typeVersion: 1,
				position: [1, 2],
				parameters: {},
				name: 'Chat Trigger',
				type: '@n8n/n8n-nodes-langchain.chatTrigger',
			};
			const workflowData: IWorkflowBase = {
				id: 'workflow-id',
				name: 'Test Workflow',
				active: false,
				activeVersionId: null,
				isArchived: false,
				pinData: { [chatTrigger.name]: [{ json: { chatInput: 'old pinned message' } }] },
				nodes: [chatTrigger],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			const runPayload: WorkflowRequest.FullManualExecutionFromKnownTriggerPayload = {
				triggerToStartFrom: { name: chatTrigger.name },
				chatSessionId: 'test-session-123',
			};

			testWebhooks.registerWebhooks.mockResolvedValue({
				nodeNames: [chatTrigger.name],
				formTestUrls: [],
			});

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				mock(),
				nodeTypes,
				testWebhooks,
				workflowRunner,
				mock(),
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			const result = await service.executeManually({ workflowData, payload: runPayload, user });

			expect(testWebhooks.registerWebhooks).toHaveBeenCalledWith(
				expect.objectContaining({ chatSessionId: 'test-session-123' }),
			);
			expect(result).toEqual({ waitingForWebhook: true, formTestUrls: [] });
		});
	});

	describe('selectPinnedTrigger()', () => {
		const workflow = mock<IWorkflowBase>({
			nodes: [],
		});

		const pinData = {
			[webhookNode.name]: [{ json: { key: 'value' } }],
			[executeWorkflowTriggerNode.name]: [{ json: { key: 'value' } }],
		};

		afterEach(() => {
			workflow.nodes = [];
		});

		it('should return `undefined` if no pindata', () => {
			workflow.nodes.push(webhookNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(workflow, hackerNewsNode.name, {});

			expect(node).toBeUndefined();
		});

		it('should select webhook node if only choice', () => {
			workflow.nodes.push(webhookNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toEqual(webhookNode);
		});

		it('should select the destination node when it is a pinned trigger', () => {
			workflow.nodes.push(webhookNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				webhookNode.name,
				pinData,
			);

			expect(node).toEqual(webhookNode);
		});

		it('should return `undefined` if no choice', () => {
			workflow.nodes.push(hackerNewsNode);

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toBeUndefined();
		});

		it('should ignore Respond to Webhook', () => {
			workflow.nodes.push(respondToWebhookNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, respondToWebhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toBeUndefined();
		});

		it('should select execute workflow trigger if only choice', () => {
			workflow.nodes.push(executeWorkflowTriggerNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, executeWorkflowTriggerNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toEqual(executeWorkflowTriggerNode);
		});

		it('should favor webhook node over execute workflow trigger', () => {
			workflow.nodes.push(webhookNode, executeWorkflowTriggerNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
				...createMainConnection(hackerNewsNode.name, executeWorkflowTriggerNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toEqual(webhookNode);
		});

		it('should favor first webhook node over second webhook node', () => {
			workflow.nodes.push(webhookNode, secondWebhookNode, hackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
				...createMainConnection(hackerNewsNode.name, secondWebhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				hackerNewsNode.name,
				pinData,
			);

			expect(node).toEqual(webhookNode);
		});

		it('should favor webhook node connected to the destination node', () => {
			workflow.nodes.push(webhookNode, secondWebhookNode, hackerNewsNode, secondHackerNewsNode);
			workflow.connections = {
				...createMainConnection(hackerNewsNode.name, webhookNode.name),
				...createMainConnection(secondHackerNewsNode.name, secondWebhookNode.name),
			};

			const node = workflowExecutionService.selectPinnedTrigger(
				workflow,
				secondHackerNewsNode.name,
				{ ...pinData, [secondWebhookNode.name]: [{ json: { key: 'value' } }] },
			);

			expect(node).toEqual(secondWebhookNode);
		});
	});

	describe('manual executions in queue mode', () => {
		let globalConfigMock: GlobalConfig;
		let workflowRunnerMock: MockProxy<WorkflowRunner>;
		let service: WorkflowExecutionService;

		beforeEach(() => {
			globalConfigMock = mock<GlobalConfig>({ executions: { mode: 'queue' } });
			workflowRunnerMock = mock<WorkflowRunner>();
			workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

			service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				mock(),
				nodeTypes,
				defaultTestWebhooks,
				workflowRunnerMock,
				globalConfigMock,
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		test('when receiving no `runData`, should set `runData` to undefined in `executionData`', async () => {
			// ACT
			const workflowData = mock<IWorkflowBase>({ nodes: [] });
			await service.executeManually({
				workflowData,
				payload: {
					triggerToStartFrom: executeWorkflowTriggerNode,
				},
				user: mock<User>({ id: 'user-id' }),
			});

			// ASSERT
			const callArgs = workflowRunnerMock.run.mock.calls[0][0];
			expect(callArgs.executionData?.resultData?.runData).toBeUndefined();
		});

		test('when receiving `runData`, should preserve it in `executionData` for partial execution', async () => {
			// ARRANGE
			const runData = {
				[webhookNode.name]: [
					{
						startTime: 123,
						executionTime: 456,
						source: [],
						executionIndex: 0,
					},
				],
			};
			const connections = { ...createMainConnection(hackerNewsNode.name, webhookNode.name) };

			vi.mocked(nodeTypes.getByNameAndVersion).mockReturnValueOnce(
				mock<INodeType>({ description: { group: [] } }),
			);

			// ACT
			const workflowData = mock<IWorkflowBase>({
				nodes: [hackerNewsNode, webhookNode],
				connections,
			});
			await service.executeManually({
				workflowData,
				payload: {
					runData,
					destinationNode: { nodeName: hackerNewsNode.name, mode: 'inclusive' },
					dirtyNodeNames: [],
				},
				user: mock<User>({ id: 'user-id' }),
			});

			// ASSERT
			const callArgs = workflowRunnerMock.run.mock.calls[0][0];
			expect(callArgs.executionData?.resultData?.runData).toEqual(runData);
		});

		test('should not initialize nested `executionData.executionData` to avoid treating it as resumed execution', async () => {
			// ACT
			const workflowData = mock<IWorkflowBase>({ nodes: [] });
			await service.executeManually({
				workflowData,
				payload: {
					triggerToStartFrom: executeWorkflowTriggerNode,
				},
				user: mock<User>({ id: 'user-id' }),
			});

			// ASSERT
			const callArgs = workflowRunnerMock.run.mock.calls[0][0];
			// Should have executionData at top level with startData and manualData
			expect(callArgs.executionData).toBeDefined();
			expect(callArgs.executionData?.startData).toBeDefined();
			expect(callArgs.executionData?.manualData).toBeDefined();
			// But nested executionData.executionData should be undefined
			expect(callArgs.executionData?.executionData).toBeUndefined();
		});
	});

	describe('executeErrorWorkflow()', () => {
		test('should call `WorkflowRunner.run()` with correct parameters', async () => {
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'manual',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};

			const workflowRunnerMock = mock<WorkflowRunner>();
			workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

			const errorTriggerType = 'n8n-nodes-base.errorTrigger';
			const globalConfig = mock<GlobalConfig>({
				nodes: {
					errorTriggerType,
				},
			});

			const errorTriggerNode: INode = {
				id: 'error-trigger-node-id',
				name: 'Error Trigger',
				type: errorTriggerType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const errorWorkflow = mock<WorkflowEntity>({
				id: 'error-workflow-id',
				name: 'Error Workflow',
				active: false,
				activeVersionId: 'active-version-id',
				isArchived: false,
				pinData: {},
				staticData: {},
				nodes: [errorTriggerNode],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
				activeVersion: {
					nodes: [errorTriggerNode],
					connections: {},
				},
			});

			const workflowRepositoryMock = mock<WorkflowRepository>();
			workflowRepositoryMock.get.mockResolvedValue(errorWorkflow);

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				workflowRepositoryMock,
				nodeTypes,
				mock(),
				workflowRunnerMock,
				globalConfig,
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			await service.executeErrorWorkflow(
				'error-workflow-id',
				workflowErrorData,
				mock<Project>({ id: 'project-id', name: 'Error Project' }),
			);

			expect(workflowRunnerMock.run).toHaveBeenCalledTimes(1);
			expect(workflowRunnerMock.run).toHaveBeenCalledWith({
				executionMode: 'error',
				executionData: {
					...createRunExecutionData({
						executionData: {
							contextData: {},
							metadata: {},
							nodeExecutionStack: [
								{
									node: errorTriggerNode,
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
									metadata: {
										parentExecution: {
											executionId: 'execution-id',
											workflowId: 'workflow-id',
											shouldResume: false,
										},
									},
								},
							],
							waitingExecution: {},
							waitingExecutionSource: {},
						},
						resultData: {
							runData: {},
						},
						startData: {},
						parentExecution: {
							executionId: 'execution-id',
							workflowId: 'workflow-id',
							shouldResume: false,
						},
					}),
					resumeToken: expect.any(String),
				},
				workflowData: errorWorkflow,
				projectId: 'project-id',
				projectName: 'Error Project',
			});
		});

		test('should use published (activeVersion) nodes, not draft nodes', async () => {
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'manual',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};

			const workflowRunnerMock = mock<WorkflowRunner>();
			workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

			const errorTriggerType = 'n8n-nodes-base.errorTrigger';
			const globalConfig = mock<GlobalConfig>({
				nodes: { errorTriggerType },
			});

			const errorTriggerNode: INode = {
				id: 'error-trigger-node-id',
				name: 'Error Trigger',
				type: errorTriggerType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const unpublishedNode: INode = {
				id: 'unpublished-node-id',
				name: 'Unpublished Node',
				type: 'n8n-nodes-base.set',
				typeVersion: 3,
				position: [200, 0],
				parameters: {},
			};

			const publishedNodes = [errorTriggerNode];
			const publishedConnections: IConnections = {};

			const draftNodes = [errorTriggerNode, unpublishedNode];
			const draftConnections: IConnections = {
				'Error Trigger': {
					[NodeConnectionTypes.Main]: [[{ node: 'Unpublished Node', type: 'main', index: 0 }]],
				},
			};

			const errorWorkflow = mock<WorkflowEntity>({
				id: 'error-workflow-id',
				name: 'Error Workflow',
				active: false,
				activeVersionId: 'active-version-id',
				isArchived: false,
				pinData: {},
				staticData: {},
				nodes: draftNodes,
				connections: draftConnections,
				createdAt: new Date(),
				updatedAt: new Date(),
				activeVersion: {
					nodes: publishedNodes,
					connections: publishedConnections,
				},
			});

			const workflowRepositoryMock = mock<WorkflowRepository>();
			workflowRepositoryMock.get.mockResolvedValue(errorWorkflow);

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				workflowRepositoryMock,
				nodeTypes,
				mock(),
				workflowRunnerMock,
				globalConfig,
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			await service.executeErrorWorkflow(
				'error-workflow-id',
				workflowErrorData,
				mock<Project>({ id: 'project-id' }),
			);

			expect(workflowRunnerMock.run).toHaveBeenCalledTimes(1);
			const runCall = workflowRunnerMock.run.mock.calls[0][0];

			// The workflowData passed to the runner should use published nodes,
			// not the draft nodes that include the unpublished node
			expect(runCall.workflowData.nodes).toEqual(publishedNodes);
			expect(runCall.workflowData.connections).toEqual(publishedConnections);
			expect(runCall.workflowData.nodes).not.toContainEqual(
				expect.objectContaining({ name: 'Unpublished Node' }),
			);
		});

		test('should use published_version mapping nodes when the publication service flag is on', async () => {
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'manual',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};

			const workflowRunnerMock = mock<WorkflowRunner>();
			workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

			const errorTriggerType = 'n8n-nodes-base.errorTrigger';
			const globalConfig = mock<GlobalConfig>({ nodes: { errorTriggerType } });

			const errorTriggerNode: INode = {
				id: 'error-trigger-node-id',
				name: 'Error Trigger',
				type: errorTriggerType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			// The activeVersion relation carries a different node than the
			// published_version mapping, so a match on the mapping's nodes proves
			// the mapping (not the relation) is the source under the flag.
			const activeRelationNode: INode = {
				id: 'active-relation-node-id',
				name: 'Active Relation Node',
				type: 'n8n-nodes-base.set',
				typeVersion: 1,
				position: [200, 0],
				parameters: {},
			};
			const mappingNodes = [errorTriggerNode];
			const mappingConnections: IConnections = {};

			const errorWorkflow = mock<WorkflowEntity>({
				id: 'error-workflow-id',
				name: 'Error Workflow',
				active: false,
				activeVersionId: 'active-version-id',
				isArchived: false,
				pinData: {},
				staticData: {},
				nodes: [activeRelationNode],
				connections: {},
				createdAt: new Date(),
				updatedAt: new Date(),
				activeVersion: { nodes: [activeRelationNode], connections: {} },
			});

			const workflowRepositoryMock = mock<WorkflowRepository>();
			workflowRepositoryMock.get.mockResolvedValue(errorWorkflow);

			const workflowsConfig = mock<WorkflowsConfig>({ useWorkflowPublicationService: true });
			const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
				workflow: errorWorkflow,
				publishedVersion: mock<WorkflowHistory>({
					nodes: mappingNodes,
					connections: mappingConnections,
				}),
			});

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				workflowRepositoryMock,
				nodeTypes,
				mock(),
				workflowRunnerMock,
				globalConfig,
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				workflowsConfig,
				workflowPublishedDataService,
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			await service.executeErrorWorkflow(
				'error-workflow-id',
				workflowErrorData,
				mock<Project>({ id: 'project-id' }),
			);

			expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledWith(
				'error-workflow-id',
			);
			expect(workflowRunnerMock.run).toHaveBeenCalledTimes(1);
			expect(workflowRunnerMock.run.mock.calls[0][0].workflowData.nodes).toEqual(mappingNodes);
		});

		test('marks the stored refusal as blocked by policy when the error workflow refuses its caller', async () => {
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'manual',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};
			const errorTriggerType = 'n8n-nodes-base.errorTrigger';
			const errorTriggerNode: INode = {
				id: 'error-trigger-node-id',
				name: 'Error Trigger',
				type: errorTriggerType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const errorWorkflow = mock<WorkflowEntity>({
				id: 'error-workflow-id',
				name: 'Error Workflow',
				pinData: {},
				staticData: {},
				nodes: [errorTriggerNode],
				connections: {},
				activeVersion: { nodes: [errorTriggerNode], connections: {} },
			});
			const workflowRepositoryMock = mock<WorkflowRepository>();
			workflowRepositoryMock.get.mockResolvedValue(errorWorkflow);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({ description: { properties: [] } }),
			);
			const policyChecker = mock<SubworkflowPolicyChecker>();
			policyChecker.check.mockRejectedValue(new Error('refused'));
			const failedRunFactory = mock<FailedRunFactory>();
			failedRunFactory.generateFailedExecutionFromError.mockReturnValue({
				mode: 'error',
				status: 'error',
				data: createRunExecutionData({}),
			} as IRun);
			const executionPersistence = mock<ExecutionPersistence>();
			const workflowRunnerMock = mock<WorkflowRunner>();

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				executionPersistence,
				workflowRepositoryMock,
				nodeTypes,
				mock(),
				workflowRunnerMock,
				mock<GlobalConfig>({ nodes: { errorTriggerType } }),
				policyChecker,
				failedRunFactory,
				mock(),
				mockOwnershipService(),
				mock(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			await service.executeErrorWorkflow(
				'error-workflow-id',
				workflowErrorData,
				mock<Project>({ id: 'project-id' }),
			);

			expect(workflowRunnerMock.run).not.toHaveBeenCalled();
			const [payload] = executionPersistence.createRecordWithoutRun.mock.calls[0];
			expect(payload.data.resultData.failedBeforeStart).toBe('policy');
		});

		test('should not run the error workflow when it has no published version (flag on)', async () => {
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'manual',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};

			const workflowRunnerMock = mock<WorkflowRunner>();
			const globalConfig = mock<GlobalConfig>({
				nodes: { errorTriggerType: 'n8n-nodes-base.errorTrigger' },
			});

			const workflowRepositoryMock = mock<WorkflowRepository>();

			const workflowsConfig = mock<WorkflowsConfig>({ useWorkflowPublicationService: true });
			const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue(null);

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				workflowRepositoryMock,
				nodeTypes,
				mock(),
				workflowRunnerMock,
				globalConfig,
				mock(),
				mock(),
				mock(),
				mockOwnershipService(),
				mock(),
				workflowsConfig,
				workflowPublishedDataService,
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);

			await service.executeErrorWorkflow(
				'error-workflow-id',
				workflowErrorData,
				mock<Project>({ id: 'project-id' }),
			);

			// No published version: nothing should run, and we did not load the
			// workflow separately (single query via the publication service).
			expect(workflowRunnerMock.run).not.toHaveBeenCalled();
			expect(workflowRepositoryMock.get).not.toHaveBeenCalled();
		});

		describe('with the engine-v2 module', () => {
			const errorTriggerType = 'n8n-nodes-base.errorTrigger';
			const errorTriggerNode: INode = {
				id: 'error-trigger-node-id',
				name: 'Error Trigger',
				type: errorTriggerType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const workflowErrorData: IWorkflowErrorData = {
				workflow: { id: 'workflow-id', name: 'Test Workflow' },
				execution: {
					id: 'execution-id',
					mode: 'trigger',
					error: new Error('Test error') as ExecutionError,
					lastNodeExecuted: 'Node with error',
				},
			};
			const publishedVersion = {
				nodes: [errorTriggerNode],
				connections: {},
				settings: { engineType: 'v1' as const },
			};

			const runErrorWorkflow = async (useWorkflowPublicationService: boolean) => {
				const errorWorkflow = mock<WorkflowEntity>({
					id: 'error-workflow-id',
					name: 'Error Workflow',
					activeVersionId: 'active-version-id',
					isArchived: false,
					pinData: {},
					staticData: {},
					nodes: [errorTriggerNode],
					connections: {},
					// The draft runs on engine v2; the published version runs on v1.
					settings: { engineType: 'v2', timezone: 'Europe/Berlin' },
					activeVersion: publishedVersion,
				});

				const workflowRunnerMock = mock<WorkflowRunner>();
				workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

				const workflowRepositoryMock = mock<WorkflowRepository>();
				workflowRepositoryMock.get.mockResolvedValue(errorWorkflow);

				const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
				workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
					workflow: errorWorkflow,
					publishedVersion: mock<WorkflowHistory>(publishedVersion),
				});

				const service = new WorkflowExecutionService(
					mock(),
					mock(),
					mock(),
					workflowRepositoryMock,
					nodeTypes,
					mock(),
					workflowRunnerMock,
					mock<GlobalConfig>({ nodes: { errorTriggerType } }),
					mock(),
					mock(),
					mock(),
					mockOwnershipService(),
					mock(),
					mock<WorkflowsConfig>({ useWorkflowPublicationService }),
					workflowPublishedDataService,
					pollCursorService,
					mock(),
					mock(),
					versionedSettings(['engine-v2']),
					mock(),
					mock(),
				);

				await service.executeErrorWorkflow(
					'error-workflow-id',
					workflowErrorData,
					mock<Project>({ id: 'project-id' }),
				);

				expect(workflowRunnerMock.run).toHaveBeenCalledTimes(1);
				return workflowRunnerMock.run.mock.calls[0][0].workflowData.settings;
			};

			test.each([true, false])(
				'runs on the engine of the published version, not the draft (publication service: %s)',
				async (useWorkflowPublicationService) => {
					const settings = await runErrorWorkflow(useWorkflowPublicationService);

					expect(settings).toEqual({ engineType: 'v1', timezone: 'Europe/Berlin' });
				},
			);
		});
	});

	describe('executeChatWorkflow()', () => {
		const setup = () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getWorkflowProjectCached.mockRejectedValue(new Error('no project'));
			const eventService = mock<EventService>();
			const workflowRunnerMock = mock<WorkflowRunner>();
			workflowRunnerMock.run.mockResolvedValue('fake-execution-id');

			const service = new WorkflowExecutionService(
				mock(),
				mock(),
				mock(),
				mock(),
				nodeTypes,
				mock(),
				workflowRunnerMock,
				mock(),
				mock(),
				mock(),
				eventService,
				ownershipService,
				mock(),
				mock(),
				mock(),
				pollCursorService,
				mock(),
				mock(),
				versionedSettings(),
				mock(),
				mock(),
			);
			const user = mock<User>({ id: 'user-id' });
			const workflowData = mock<IWorkflowBase>({ id: 'workflow-id', name: 'Test Workflow' });
			return { service, eventService, workflowRunnerMock, user, workflowData };
		};

		test('should emit empty project fields when the project lookup fails', async () => {
			const { service, eventService, workflowRunnerMock, user, workflowData } = setup();

			await service.executeChatWorkflow(user, workflowData, createRunExecutionData({}));

			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-executed',
				expect.objectContaining({ projectId: '', projectName: '' }),
			);
			expect(workflowRunnerMock.run).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: '', projectName: '' }),
				undefined,
				true,
			);
		});

		test('records the chat user as the starter, also for a workflow agent that runs in webhook mode', async () => {
			const { service, workflowRunnerMock, user, workflowData } = setup();

			await service.executeChatWorkflow(
				user,
				workflowData,
				createRunExecutionData({}),
				undefined,
				false,
				'webhook',
			);

			expect(workflowRunnerMock.run).toHaveBeenCalledWith(
				expect.objectContaining({ executionMode: 'webhook', triggerUserId: 'user-id' }),
				undefined,
				true,
			);
		});
	});
});

function createMainConnection(targetNode: string, sourceNode: string): IConnections {
	return {
		[sourceNode]: {
			[NodeConnectionTypes.Main]: [
				[
					{
						node: targetNode,
						type: 'main',
						index: 0,
					},
				],
			],
		},
	};
}
