/* eslint-disable @typescript-eslint/unbound-method */
/* eslint-disable @typescript-eslint/naming-convention -- item keys are pinned to the legacy ScheduleTrigger emit shape */
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { ExecutionEntity, ExecutionRepository, Project, WorkflowRepository } from '@n8n/db';
import { createDispatchReporter, type ClaimedTask } from '@n8n/scheduler';
import type { ErrorReporter } from 'n8n-core';
import type { INode, IWorkflowBase, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { CRON_NODE_TYPE, SCHEDULE_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { DuplicateExecutionError } from '@/errors/duplicate-execution.error';
import { ExecutionLimitRefusalLogger } from '@/policy/execution-limit-refusal-logger';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { OwnershipService } from '@/services/ownership.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';

import { SCHEDULE_TRIGGER_TASK_TYPE } from '../schedule-trigger-task';
import { ScheduleTriggerTaskHandler } from '../schedule-trigger-task-handler';

describe('ScheduleTriggerTaskHandler', () => {
	const errorReporter = mock<ErrorReporter>();
	const executionRepository = mock<ExecutionRepository>();
	const eventService = mock<EventService>();
	const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
	const workflowExecutionService = mock<WorkflowExecutionService>();
	const ownershipService = mock<OwnershipService>();
	const workflowPublisherService = mock<WorkflowPublisherService>();
	const workflowRepository = mock<WorkflowRepository>();
	const globalConfig = mock<GlobalConfig>({ generic: { timezone: 'America/New_York' } });
	const additionalData = mock<IWorkflowExecuteAdditionalData>();

	const scopedLogger = mock<Logger>();
	const rootLogger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });

	let executionLimitRefusalLogger: ExecutionLimitRefusalLogger;
	let handler: ScheduleTriggerTaskHandler;

	// The executor's dispatch-marker callback; cleared each test by vi.clearAllMocks().
	const onDispatch = vi.fn();
	// The reporter the executor hands to `execute`; `dispatched()` fires the spy above.
	const report = createDispatchReporter(onDispatch);

	const triggerNode = mock<INode>({
		id: 'node-1',
		name: 'Schedule Trigger',
		type: SCHEDULE_TRIGGER_NODE_TYPE,
		disabled: false,
	});

	// Plain data objects, not mock proxies: the handler reads them as values.
	const buildWorkflowData = (overrides: Partial<IWorkflowBase> = {}): IWorkflowBase =>
		({
			id: 'wf-1',
			name: 'My Scheduled Workflow',
			active: true,
			isArchived: false,
			createdAt: new Date('2026-07-01T00:00:00.000Z'),
			updatedAt: new Date('2026-07-01T00:00:00.000Z'),
			nodes: [triggerNode],
			connections: {},
			settings: { timezone: 'Europe/Berlin' },
			...overrides,
		}) as IWorkflowBase;

	const scheduledFor = new Date('2026-07-06T07:30:00.000Z');

	const buildTask = (overrides: Partial<ClaimedTask> = {}): ClaimedTask => ({
		id: 'task-1',
		jobId: 7,
		taskType: 'workflow:schedule-trigger',
		payload: { workflowId: 'wf-1', nodeId: 'node-1' },
		scheduledFor,
		runAt: scheduledFor,
		status: 'running',
		attempts: 0,
		maxAttempts: 1,
		timeoutSeconds: 300,
		leaseEpoch: 1,
		...overrides,
	});

	beforeEach(() => {
		vi.clearAllMocks();
		rootLogger.scoped.mockReturnValue(scopedLogger);
		executionLimitRefusalLogger = new ExecutionLimitRefusalLogger(rootLogger);
		handler = new ScheduleTriggerTaskHandler(
			rootLogger,
			errorReporter,
			globalConfig,
			executionRepository,
			eventService,
			triggerExecutionContextFactory,
			workflowExecutionService,
			ownershipService,
			workflowPublisherService,
			workflowRepository,
			executionLimitRefusalLogger,
		);
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
		workflowRepository.isActive.mockResolvedValue(true);
		triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(buildWorkflowData());
		workflowExecutionService.runWorkflow.mockResolvedValue('exec-1');
		workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'My Project' }),
		);
	});

	afterEach(() => {
		executionLimitRefusalLogger.flush();
	});

	describe('run attribution', () => {
		// Publication writes `workflow.activeVersionId` first and swaps the
		// published-version mapping after, so mid-publication the row already names
		// a version whose nodes are not the ones this occurrence runs.
		test('attributes the run to the publisher of the version it runs, not the row pointer', async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ versionId: 'version-running', activeVersionId: 'version-publishing' }),
			);
			workflowPublisherService.findPublisherUserId.mockResolvedValue('publisher-of-running');

			await handler.execute(buildTask(), report);

			expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(
				'wf-1',
				'version-running',
			);
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'publisher-of-running' }),
			);
		});
	});

	describe('task type', () => {
		test('declares the schedule-trigger task type it is bound under at composition', () => {
			expect(handler.taskType).toBe(SCHEDULE_TRIGGER_TASK_TYPE);
		});
	});

	describe('handoff', () => {
		test('dispatches a Cron occurrence with an empty item and the existing dedup key', async () => {
			const cronNode = mock<INode>({
				id: 'node-1',
				name: 'Cron',
				type: CRON_NODE_TYPE,
				disabled: false,
			});
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ nodes: [cronNode] }),
			);

			const decision = await handler.execute(buildTask(), report);

			expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				cronNode,
				[[{ json: {} }]],
				additionalData,
				'trigger',
				undefined,
				'7:2026-07-06T07:30:00.000Z',
			);
			expect(decision).toBe(createDispatchReporter(vi.fn()).dispatched());
			expect(onDispatch).toHaveBeenCalledTimes(1);
		});

		test('creates a trigger execution with the occurrence-derived dedup key', async () => {
			await handler.execute(buildTask(), report);

			expect(triggerExecutionContextFactory.findPublishedWorkflowData).toHaveBeenCalledWith('wf-1');
			expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				triggerNode,
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
				[[expect.objectContaining({ json: expect.any(Object) })]],
				additionalData,
				'trigger',
				undefined,
				'7:2026-07-06T07:30:00.000Z',
			);
		});

		test('stamps the trigger item from the occurrence instant in the workflow timezone', async () => {
			await handler.execute(buildTask(), report);

			const [, , data] = workflowExecutionService.runWorkflow.mock.calls[0];
			expect(data[0][0].json).toMatchObject({
				timestamp: '2026-07-06T09:30:00.000+02:00',
				Timezone: 'Europe/Berlin (UTC+02:00)',
			});
		});

		test('falls back to the instance timezone when the workflow sets none', async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ settings: {} }),
			);

			await handler.execute(buildTask(), report);

			const [, , data] = workflowExecutionService.runWorkflow.mock.calls[0];
			expect(data[0][0].json).toMatchObject({
				timestamp: '2026-07-06T03:30:00.000-04:00',
				Timezone: 'America/New_York (UTC-04:00)',
			});
		});

		test("resolves the 'DEFAULT' timezone sentinel to the instance timezone", async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ settings: { timezone: 'DEFAULT' } }),
			);

			await handler.execute(buildTask(), report);

			const [, , data] = workflowExecutionService.runWorkflow.mock.calls[0];
			// 'DEFAULT' is a sentinel, not a Moment zone: it must not leak into the
			// item as a literal zone (which Moment resolves to UTC).
			expect(data[0][0].json).toMatchObject({
				timestamp: '2026-07-06T03:30:00.000-04:00',
				Timezone: 'America/New_York (UTC-04:00)',
			});
		});

		test('builds additional data for the published workflow like the activation path', async () => {
			await handler.execute(buildTask(), report);

			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({
				workflowId: 'wf-1',
				workflowSettings: { timezone: 'Europe/Berlin' },
			});
		});

		test('emits workflow-executed for the new execution', async () => {
			await handler.execute(buildTask(), report);

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('wf-1');
			expect(eventService.emit).toHaveBeenCalledWith('workflow-executed', {
				workflowId: 'wf-1',
				workflowName: 'My Scheduled Workflow',
				executionId: 'exec-1',
				projectId: 'project-1',
				projectName: 'My Project',
				source: 'trigger',
			});
		});

		test('reports the dispatch once the run is initiated, not before', async () => {
			// Report only after runWorkflow resolves: no dispatch is claimed if the
			// handoff throws first.
			let reportedAt: 'before' | 'after' | undefined;
			workflowExecutionService.runWorkflow.mockImplementation(async () => {
				reportedAt = onDispatch.mock.calls.length === 0 ? 'before' : 'after';
				return await Promise.resolve('exec-1');
			});

			await handler.execute(buildTask(), report);

			expect(onDispatch).toHaveBeenCalledTimes(1);
			expect(reportedAt).toBe('before'); // not yet called while runWorkflow is in flight
		});
	});

	describe('redelivery', () => {
		test('completes quietly when the execution already exists for the key', async () => {
			const duplicateError = new DuplicateExecutionError('7:2026-07-06T07:30:00.000Z');
			workflowExecutionService.runWorkflow.mockRejectedValue(duplicateError);
			executionRepository.findOne.mockResolvedValue(
				mock<ExecutionEntity>({ id: 'exec-0', status: 'running' }),
			);

			// The handler resolves with a dispatch decision (here: notDispatched) rather
			// than throwing, so the executor completes the occurrence.
			await expect(handler.execute(buildTask({ attempts: 1 }), report)).resolves.toBeDefined();

			expect(executionRepository.findOne).toHaveBeenCalledWith({
				where: { deduplicationKey: '7:2026-07-06T07:30:00.000Z' },
				select: ['id', 'status'],
			});
			expect(scopedLogger.warn).toHaveBeenCalledWith(
				expect.stringContaining('redelivered'),
				expect.objectContaining({ executionId: 'exec-0', executionStatus: 'running' }),
			);
			expect(errorReporter.warn).toHaveBeenCalledWith(duplicateError, {
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
				extra: expect.objectContaining({ executionId: 'exec-0', executionStatus: 'running' }),
				shouldBeLogged: false,
			});
			expect(eventService.emit).not.toHaveBeenCalled();
			// A redelivery that finds the effect already exists must not report a dispatch.
			expect(onDispatch).not.toHaveBeenCalled();
		});
	});

	describe('policy refusal', () => {
		test('skips the occurrence without a retry and logs a warning when the execution limit refuses the run', async () => {
			workflowExecutionService.runWorkflow.mockRejectedValue(
				new PolicyViolationError([
					{
						kind: 'execution-limit',
						checkId: 'execution-limit',
						message: 'Blocked by policy',
						projectId: 'project-1',
						scope: 'project',
						resetsAt: '2026-12-01T00:00:00.000Z',
					},
				]),
			);

			const decision = await handler.execute(buildTask(), report);

			expect(decision).toEqual(report.notDispatched());
			expect(onDispatch).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(errorReporter.warn).not.toHaveBeenCalled();
			expect(scopedLogger.warn).toHaveBeenCalledTimes(1);
			expect(scopedLogger.warn).toHaveBeenCalledWith(
				'Execution limit skipped a schedule run (workflowId=wf-1, projectId=project-1, scope=project, resetsAt=2026-12-01T00:00:00.000Z)',
				expect.objectContaining({
					triggerKind: 'schedule',
					workflowId: 'wf-1',
					projectId: 'project-1',
					scope: 'project',
					resetsAt: '2026-12-01T00:00:00.000Z',
					skippedCount: 1,
					nodeId: 'node-1',
					nodeName: 'Schedule Trigger',
				}),
			);
		});

		test('throttles repeated execution-limit warnings for the same workflow', async () => {
			workflowExecutionService.runWorkflow.mockRejectedValue(
				new PolicyViolationError([
					{
						kind: 'execution-limit',
						checkId: 'execution-limit',
						message: 'Blocked by policy',
						projectId: 'project-1',
						scope: 'project',
						resetsAt: '2026-12-01T00:00:00.000Z',
					},
				]),
			);

			await handler.execute(buildTask({ id: 'task-1' }), report);
			await handler.execute(buildTask({ id: 'task-2' }), report);
			await handler.execute(buildTask({ id: 'task-3' }), report);

			expect(scopedLogger.warn).toHaveBeenCalledTimes(1);
		});

		test('logs at debug level for a non-execution-limit policy refusal', async () => {
			workflowExecutionService.runWorkflow.mockRejectedValue(
				new PolicyViolationError([
					{
						kind: 'node-type-unavailable',
						checkId: 'node-type-availability',
						message: 'Node blocked',
					},
				]),
			);

			const decision = await handler.execute(buildTask(), report);

			expect(decision).toEqual(report.notDispatched());
			expect(scopedLogger.warn).not.toHaveBeenCalled();
			expect(scopedLogger.debug).toHaveBeenCalledWith(
				'A policy refused the scheduled occurrence. Skipping the occurrence',
				{ taskId: 'task-1', jobId: 7, workflowId: 'wf-1', nodeId: 'node-1' },
			);
		});
	});

	describe('failures', () => {
		test('rejects a task whose payload is missing workflowId or nodeId', async () => {
			const task = buildTask({ payload: { nodeId: 'node-1' } });

			await expect(handler.execute(task, report)).rejects.toThrow(UnexpectedError);
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
		});

		test('reports no dispatch when the published workflow is gone', async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(null);

			const decision = await handler.execute(buildTask(), report);

			// The workflow was unpublished after the claim: the occurrence completes as a
			// no-op instead of retrying to dead-letter while the owner retires the job.
			expect(decision).toBe(report.notDispatched());
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
			expect(onDispatch).not.toHaveBeenCalled();
			expect(scopedLogger.debug).toHaveBeenCalledWith(
				expect.stringContaining('no published version'),
				expect.objectContaining({ taskId: 'task-1', jobId: 7, workflowId: 'wf-1' }),
			);
		});

		test('rejects a task whose trigger node is gone from the published workflow', async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ nodes: [] }),
			);

			await expect(handler.execute(buildTask(), report)).rejects.toThrow(
				'missing or disabled in the published workflow',
			);
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
		});

		test('rejects a task whose trigger node is disabled', async () => {
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(
				buildWorkflowData({ nodes: [mock<INode>({ id: 'node-1', disabled: true })] }),
			);

			await expect(handler.execute(buildTask(), report)).rejects.toThrow(
				'missing or disabled in the published workflow',
			);
			expect(workflowExecutionService.runWorkflow).not.toHaveBeenCalled();
		});

		test('propagates handoff failures so the executor retries with backoff', async () => {
			const error = new Error('db unavailable');
			workflowExecutionService.runWorkflow.mockRejectedValue(error);

			await expect(handler.execute(buildTask(), report)).rejects.toThrow(error);
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});
});
