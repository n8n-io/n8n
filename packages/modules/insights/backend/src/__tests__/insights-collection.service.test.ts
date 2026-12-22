import { mockLogger } from '@n8n/backend-test-utils';
import type { Project, SharedWorkflowRepository, IWorkflowDb, WorkflowEntity } from '@n8n/db';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { DateTime } from 'luxon';
import type { IRun } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { InsightsMetadata } from '../insights-metadata.entity';
import type { InsightsMetadataRepository } from '../insights-metadata.repository';
import type { InsightsRawRepository } from '../insights-raw.repository';
import { InsightsCollectionService } from '../insights-collection.service';
import type { InsightsConfig } from '../insights.config';

// A deep mock answers `source` with a function, which the counting rules treat as unknown.
const createCtx = (overrides: Partial<WorkflowExecuteAfterContext>) =>
	mock<WorkflowExecuteAfterContext>({ source: undefined, ...overrides });

describe('initialization safeguards', () => {
	let insightsCollectionService: InsightsCollectionService;
	let insightsRawRepository: InsightsRawRepository;
	let insightsMetadataRepository: ReturnType<typeof mock<InsightsMetadataRepository>>;
	let sharedWorkflowRepository: ReturnType<typeof mock<SharedWorkflowRepository>>;

	const workflow = mock<WorkflowEntity & IWorkflowDb>({
		id: 'workflow-id',
		name: 'Test Workflow',
	});

	beforeAll(async () => {
		insightsRawRepository = mock<InsightsRawRepository>();
		insightsMetadataRepository = mock<InsightsMetadataRepository>();
		sharedWorkflowRepository = mock<SharedWorkflowRepository>();
		insightsCollectionService = new InsightsCollectionService(
			sharedWorkflowRepository,
			insightsRawRepository,
			insightsMetadataRepository,
			mock<InsightsConfig>(),
			mockLogger(),
		);
	});

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('does not collect events when not initialized', async () => {
		// ARRANGE
		const ctx = createCtx({ workflow });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		// ACT - Call handler without init()
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);

		// expect private buffer to be empty
		expect(insightsCollectionService['bufferedInsights'].size).toBe(0);
	});

	test('does not flush events when not initialized', async () => {
		// ARRANGE - manually create some test context
		const ctx = createCtx({ workflow });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		// simulate events in the buffer
		insightsCollectionService['bufferedInsights'].add({
			workflowId: ctx.workflow.id,
			workflowName: ctx.workflow.name,
			timestamp: DateTime.utc().toJSDate(),
			type: 'success',
			value: 1,
		});

		// mock shared workflow repository for the flushing process
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValueOnce(
			new Map([[workflow.id, mock<Project>()]]),
		);
		// mock insights metadata repository for the flushing process
		insightsMetadataRepository.findByWorkflowIds.mockResolvedValueOnce([
			mock<InsightsMetadata>({ workflowId: ctx.workflow.id, metaId: 1 }),
		]);

		// ACT - Try to flush without initialization
		await insightsCollectionService.flushEvents();

		// ASSERT - no insights raw and metadata in the buffer should have been saved
		expect(insightsMetadataRepository.upsertWorkflowMetadata).not.toHaveBeenCalled();
		expect(insightsRawRepository.insertEvents).not.toHaveBeenCalled();
	});

	test('does not schedule flushing when not initialized', async () => {
		// ACT - Try to schedule flushing without initialization
		insightsCollectionService.scheduleFlushing();

		// ASSERT - setTimeout should not have been called
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('execution source', () => {
	const workflow = mock<WorkflowEntity & IWorkflowDb>({
		id: 'workflow-id',
		name: 'Test Workflow',
	});

	const createInitializedService = () => {
		const service = new InsightsCollectionService(
			mock<SharedWorkflowRepository>(),
			mock<InsightsRawRepository>(),
			mock<InsightsMetadataRepository>(),
			mock<InsightsConfig>(),
			mockLogger(),
		);
		service.init();
		return service;
	};

	// Instance AI verification runs mimic the trigger's mode, so `mode` alone
	// would report them as production runs on schedule/form/webhook workflows.
	test('does not collect events for instance AI runs that mimic a trigger mode', async () => {
		const service = createInitializedService();
		const ctx = createCtx({ workflow, source: 'instance_ai' });
		ctx.runData = mock<IRun>({
			mode: 'trigger',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ seconds: 5 }).toJSDate(),
		});

		await service.handleWorkflowExecuteAfter(ctx);

		expect(service['bufferedInsights'].size).toBe(0);
	});

	test('collects events for user-initiated runs in the same mode', async () => {
		const service = createInitializedService();
		const ctx = createCtx({ workflow, source: undefined });
		ctx.runData = mock<IRun>({
			mode: 'trigger',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ seconds: 5 }).toJSDate(),
		});

		await service.handleWorkflowExecuteAfter(ctx);

		const buffered = [...service['bufferedInsights']];
		expect(buffered.some((insight) => insight.type === 'success')).toBe(true);
	});
});

describe('time saved', () => {
	let insightsCollectionService: InsightsCollectionService;

	const workflow = mock<WorkflowEntity & IWorkflowDb>({
		id: 'workflow-id',
		name: 'Test Workflow',
	});

	const bufferedTimeSaved = async (ctx: WorkflowExecuteAfterContext) => {
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		return [...insightsCollectionService['bufferedInsights']].find(
			(insight) => insight.type === 'time_saved_min',
		)?.value;
	};

	beforeEach(() => {
		insightsCollectionService = new InsightsCollectionService(
			mock<SharedWorkflowRepository>(),
			mock<InsightsRawRepository>(),
			mock<InsightsMetadataRepository>(),
			mock<InsightsConfig>(),
			mockLogger(),
		);
		insightsCollectionService.init();
	});

	afterEach(() => {
		insightsCollectionService.stopFlushingTimer();
	});

	test('records the workflow time saved when the time saved mode is fixed', async () => {
		const ctx = createCtx({ workflow });
		ctx.workflow.settings = {
			timeSavedMode: 'fixed',
			timeSavedPerExecution: 10,
		};
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ minutes: 10 }).toJSDate(),
		});

		expect(await bufferedTimeSaved(ctx)).toBe(10);
	});

	test('does not record time saved for error mode executions', async () => {
		const ctx = createCtx({ workflow });
		ctx.workflow.settings = {
			timeSavedMode: 'fixed',
			timeSavedPerExecution: 10,
		};
		ctx.runData = mock<IRun>({
			mode: 'error',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ minutes: 10 }).toJSDate(),
		});

		expect(await bufferedTimeSaved(ctx)).toBeUndefined();

		const buffered = [...insightsCollectionService['bufferedInsights']];
		expect(buffered.some((insight) => insight.type === 'success')).toBe(true);
		expect(buffered.some((insight) => insight.type === 'runtime_ms')).toBe(true);
	});

	test('records the node time saved when the time saved mode is dynamic', async () => {
		const ctx = createCtx({ workflow });
		ctx.workflow.settings = {
			timeSavedMode: 'dynamic',
		};
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ minutes: 10 }).toJSDate(),
			data: {
				resultData: {
					runData: {
						'node-1': [{ metadata: { timeSaved: { minutes: 5 } } }],
						'node-2': [{ metadata: { timeSaved: { minutes: 15 } } }],
					},
				},
			},
			nodeTimeSavedMinutes: undefined,
		});

		expect(await bufferedTimeSaved(ctx)).toBe(20);
	});

	test('records the node time saved minutes of the run when the time saved mode is dynamic', async () => {
		const ctx = createCtx({ workflow });
		ctx.workflow.settings = {
			timeSavedMode: 'dynamic',
		};
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: DateTime.utc().toJSDate(),
			stoppedAt: DateTime.utc().plus({ minutes: 10 }).toJSDate(),
			data: { resultData: { runData: {} } },
			nodeTimeSavedMinutes: 60,
		});

		expect(await bufferedTimeSaved(ctx)).toBe(60);
	});
});

describe('flushEvents with an insight that has no shared workflow', () => {
	let insightsRawRepository: ReturnType<typeof mock<InsightsRawRepository>>;
	let insightsMetadataRepository: ReturnType<typeof mock<InsightsMetadataRepository>>;
	let sharedWorkflowRepository: ReturnType<typeof mock<SharedWorkflowRepository>>;
	let service: InsightsCollectionService;

	beforeEach(() => {
		vi.useFakeTimers();
		insightsRawRepository = mock<InsightsRawRepository>();
		insightsMetadataRepository = mock<InsightsMetadataRepository>();
		sharedWorkflowRepository = mock<SharedWorkflowRepository>();
		service = new InsightsCollectionService(
			sharedWorkflowRepository,
			insightsRawRepository,
			insightsMetadataRepository,
			mock<InsightsConfig>(),
			mockLogger(),
		);
		service.init();

		// Only "known-workflow" has an owner row, so "gone-workflow" gets no metadata.
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['known-workflow', mock<Project>({ id: 'project-id', name: 'Project' })]]),
		);
		insightsMetadataRepository.findByWorkflowIds.mockResolvedValue([
			mock<InsightsMetadata>({ workflowId: 'known-workflow', metaId: 1 }),
		]);
	});

	afterEach(async () => {
		await service.shutdown();
		vi.useRealTimers();
	});

	const bufferEvent = (workflowId: string) =>
		service['bufferedInsights'].add({
			workflowId,
			workflowName: workflowId,
			timestamp: DateTime.utc().toJSDate(),
			type: 'success',
			value: 1,
		});

	test('shutdown gives up on a flush the database never answers', async () => {
		vi.useFakeTimers();
		let answer!: (projects: Map<string, Project>) => void;
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockReturnValue(
			new Promise((resolve) => (answer = resolve)),
		);
		bufferEvent('known-workflow');
		const settled = vi.fn();

		void service.shutdown().then(settled);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(settled).toHaveBeenCalled();
		answer(new Map());
	});

	test('saves the rest of the batch and empties the buffer', async () => {
		bufferEvent('known-workflow');
		bufferEvent('gone-workflow');

		await service.flushEvents();

		expect(insightsRawRepository.insertEvents).toHaveBeenCalledTimes(1);
		expect(insightsRawRepository.insertEvents).toHaveBeenCalledWith(
			[expect.objectContaining({ metaId: 1 })],
			{},
		);
		expect(service['bufferedInsights'].size).toBe(0);
	});

	test('does not re-buffer the event on the next flush', async () => {
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
		insightsMetadataRepository.findByWorkflowIds.mockResolvedValue([]);
		bufferEvent('gone-workflow');

		await service.flushEvents();
		await service.flushEvents();

		expect(service['bufferedInsights'].size).toBe(0);
		expect(insightsRawRepository.insertEvents).not.toHaveBeenCalled();
	});
});
