import {
	mockLogger,
	createTeamProject,
	createWorkflow,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, WorkflowEntity, IWorkflowDb, SharedWorkflowRepository } from '@n8n/db';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { DateTime } from 'luxon';
import {
	createEmptyRunExecutionData,
	type ExecutionStatus,
	type IRun,
	type WorkflowExecuteMode,
} from 'n8n-workflow';
import assert from 'node:assert';
import { mock } from 'vitest-mock-extended';

import type { TypeUnit } from '../insights-shared';
import { InsightsMetadata } from '../insights-metadata.entity';
import type { InsightsMetadataRepository } from '../insights-metadata.repository';
import { InsightsRaw } from '../insights-raw.entity';
import type { InsightsRawRepository } from '../insights-raw.repository';
import { InsightsCollectionService } from '../insights-collection.service';
import { InsightsConfig } from '../insights.config';

beforeAll(async () => {
	await testModules.loadModules(['insights'], {
		insights: async () => await import('../insights.module.js'),
	});
	await testDb.init();
});

beforeEach(async () => {
	await testDb.truncate([
		'InsightsRaw',
		'InsightsByPeriod',
		'InsightsMetadata',
		'WorkflowEntity',
		'Project',
	]);
});

// Terminate DB once after all tests complete
afterAll(async () => {
	await testDb.terminate();
});

// A deep mock answers `source` with a function, which the counting rules treat as unknown.
const createCtx = (overrides: Partial<WorkflowExecuteAfterContext>) =>
	mock<WorkflowExecuteAfterContext>({ source: undefined, ...overrides });

describe('workflowExecuteAfterHandler', () => {
	let insightsCollectionService: InsightsCollectionService;
	let insightsRawTable: Repository<InsightsRaw>;
	let insightsMetadataTable: Repository<InsightsMetadata>;
	beforeAll(async () => {
		insightsCollectionService = Container.get(InsightsCollectionService);
		insightsRawTable = Container.get(DataSource).getRepository(InsightsRaw);
		insightsMetadataTable = Container.get(DataSource).getRepository(InsightsMetadata);
		insightsCollectionService.init();
	});

	let project: Project;
	let workflow: IWorkflowDb & WorkflowEntity;

	beforeEach(async () => {
		project = await createTeamProject();
		workflow = await createWorkflow(
			{
				settings: {
					timeSavedPerExecution: 3,
				},
			},
			project,
		);
	});

	test.each<{ status: ExecutionStatus; type: TypeUnit }>([
		{ status: 'success', type: 'success' },
		{ status: 'error', type: 'failure' },
		{ status: 'crashed', type: 'failure' },
	])('stores events for executions with the status `$status`', async ({ status, type }) => {
		// ARRANGE
		const ctx = createCtx({ workflow });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status,
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		// ACT
		const now = DateTime.utc().toJSDate();
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT
		const metadata = await insightsMetadataTable.findOneBy({ workflowId: workflow.id });

		assert(metadata, 'Expected metadata to exist');

		expect(metadata).toMatchObject({
			workflowId: workflow.id,
			workflowName: workflow.name,
			projectId: project.id,
			projectName: project.name,
		});

		const allInsights = await insightsRawTable.find();
		expect(allInsights).toHaveLength(status === 'success' ? 4 : 3);
		expect(allInsights).toContainEqual(
			expect.objectContaining({ metaId: metadata.metaId, type, value: 1 }),
		);
		expect(allInsights).toContainEqual(
			expect.objectContaining({ metaId: metadata.metaId, type: 'billable', value: 1 }),
		);
		expect(allInsights).toContainEqual(
			expect.objectContaining({
				metaId: metadata.metaId,
				type: 'runtime_ms',
				value: stoppedAt.diff(startedAt).toMillis(),
			}),
		);
		// expect timestamp to be close to workflow execution start
		for (const insight of allInsights) {
			const timeDiffInSeconds = Math.abs(
				Math.round(insight.timestamp.getTime() / 1000) - Math.round(now.getTime() / 1000),
			);
			expect(timeDiffInSeconds).toBeLessThanOrEqual(1);
		}
		if (status === 'success') {
			expect(allInsights).toContainEqual(
				expect.objectContaining({
					metaId: metadata.metaId,
					type: 'time_saved_min',
					value: 3,
				}),
			);
		}
	});

	test.each<{ status: ExecutionStatus }>([
		{ status: 'waiting' },
		{ status: 'canceled' },
		{ status: 'unknown' },
		{ status: 'new' },
		{ status: 'running' },
	])('does not store events for executions with the status `$status`', async ({ status }) => {
		// ARRANGE
		const ctx = createCtx({ workflow });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status,
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		// ACT
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT
		const metadata = await insightsMetadataTable.findOneBy({ workflowId: workflow.id });
		const allInsights = await insightsRawTable.find();
		expect(metadata).toBeNull();
		expect(allInsights).toHaveLength(0);
	});

	test.each<{ mode: WorkflowExecuteMode }>([
		{ mode: 'internal' },
		{ mode: 'manual' },
		{ mode: 'integrated' },
		{ mode: 'chat' },
	])('does not store events for executions with the mode `$mode`', async ({ mode }) => {
		// ARRANGE
		const ctx = createCtx({ workflow });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode,
			status: 'success',
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		// ACT
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT
		const metadata = await insightsMetadataTable.findOneBy({ workflowId: workflow.id });
		const allInsights = await insightsRawTable.find();
		expect(metadata).toBeNull();
		expect(allInsights).toHaveLength(0);
	});

	test.each<{ mode: WorkflowExecuteMode; expectedInsightCount: number; billable: boolean }>([
		{ mode: 'evaluation', expectedInsightCount: 4, billable: true },
		{ mode: 'error', expectedInsightCount: 2, billable: false },
		{ mode: 'cli', expectedInsightCount: 4, billable: true },
		{ mode: 'retry', expectedInsightCount: 4, billable: true },
		{ mode: 'trigger', expectedInsightCount: 4, billable: true },
		{ mode: 'webhook', expectedInsightCount: 4, billable: true },
	])(
		'stores events for executions with the mode `$mode`',
		async ({ mode, expectedInsightCount, billable }) => {
			// ARRANGE
			const ctx = createCtx({ workflow });
			const startedAt = DateTime.utc();
			const stoppedAt = startedAt.plus({ seconds: 5 });
			ctx.runData = mock<IRun>({
				mode,
				status: 'success',
				startedAt: startedAt.toJSDate(),
				stoppedAt: stoppedAt.toJSDate(),
			});

			// ACT
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			await insightsCollectionService.flushEvents();

			// ASSERT
			const metadata = await insightsMetadataTable.findOneBy({ workflowId: workflow.id });

			assert(metadata, 'Expected metadata to exist');

			expect(metadata).toMatchObject({
				workflowId: workflow.id,
				workflowName: workflow.name,
				projectId: project.id,
				projectName: project.name,
			});

			const allInsights = await insightsRawTable.find();
			expect(allInsights).toHaveLength(expectedInsightCount);
			expect(allInsights).toContainEqual(
				expect.objectContaining({ metaId: metadata.metaId, type: 'success', value: 1 }),
			);
			if (billable) {
				expect(allInsights).toContainEqual(
					expect.objectContaining({ metaId: metadata.metaId, type: 'billable', value: 1 }),
				);
			} else {
				expect(allInsights).not.toContainEqual(expect.objectContaining({ type: 'billable' }));
			}
			expect(allInsights).toContainEqual(
				expect.objectContaining({
					metaId: metadata.metaId,
					type: 'runtime_ms',
					value: stoppedAt.diff(startedAt).toMillis(),
				}),
			);
			if (mode !== 'error') {
				expect(allInsights).toContainEqual(
					expect.objectContaining({
						metaId: metadata.metaId,
						type: 'time_saved_min',
						value: 3,
					}),
				);
			}
		},
	);

	test.each([
		{ elapsed: -1, expected: 0 },
		{ elapsed: 2_147_483_648, expected: 2_147_483_647 },
	])('clamps a runtime of $elapsed ms before writing it', async ({ elapsed, expected }) => {
		const runData = mock<IRun>({
			mode: 'trigger',
			status: 'success',
			startedAt: new Date(0),
			stoppedAt: new Date(elapsed),
		});

		await insightsCollectionService.handleWorkflowExecuteAfter(createCtx({ workflow, runData }));
		await insightsCollectionService.flushEvents();

		const rows = await insightsRawTable.find();
		expect(rows.find((row) => row.type === 'runtime_ms')?.value).toBe(expected);
	});

	test('does not store events for instance_ai verification runs', async () => {
		const ctx = createCtx({ workflow, source: 'instance_ai' });
		const startedAt = DateTime.utc();
		const stoppedAt = startedAt.plus({ seconds: 5 });
		ctx.runData = mock<IRun>({
			mode: 'webhook',
			status: 'success',
			startedAt: startedAt.toJSDate(),
			stoppedAt: stoppedAt.toJSDate(),
		});

		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		expect(await insightsMetadataTable.findOneBy({ workflowId: workflow.id })).toBeNull();
		expect(await insightsRawTable.find()).toHaveLength(0);
	});

	test('stores a failure but no billable event for a run that failed before start', async () => {
		const ctx = createCtx({ workflow });
		const data = createEmptyRunExecutionData();
		data.resultData.failedBeforeStart = 'startFailed';
		ctx.runData = {
			mode: 'webhook',
			status: 'error',
			startedAt: new Date(),
			stoppedAt: new Date(),
			storedAt: 'db',
			data,
		};

		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		const allInsights = await insightsRawTable.find();
		expect(allInsights).toContainEqual(expect.objectContaining({ type: 'failure', value: 1 }));
		expect(allInsights).not.toContainEqual(expect.objectContaining({ type: 'billable' }));
	});
});

describe('workflowExecuteAfterHandler - cacheMetadata', () => {
	let insightsCollectionService: InsightsCollectionService;

	// Mock the repositories functions
	const repositoryMocks = {
		findOwnerProjectsByWorkflowIds: vi.fn(),
		findByWorkflowIds: vi.fn(),
		upsertWorkflowMetadata: vi.fn(),
		insertEvents: vi.fn(),
	};
	const sharedWorkflowRepositoryMock = mock<SharedWorkflowRepository>(repositoryMocks);
	const metadataRepositoryMock = mock<InsightsMetadataRepository>(repositoryMocks);
	const insightsRawRepositoryMock = mock<InsightsRawRepository>(repositoryMocks);

	const startedAt = DateTime.utc();
	const stoppedAt = startedAt.plus({ seconds: 5 });
	const runData = mock<IRun>({
		mode: 'webhook',
		status: 'success',
		startedAt: startedAt.toJSDate(),
		stoppedAt: stoppedAt.toJSDate(),
	});

	beforeAll(async () => {
		insightsCollectionService = new InsightsCollectionService(
			sharedWorkflowRepositoryMock,
			insightsRawRepositoryMock,
			metadataRepositoryMock,
			Container.get(InsightsConfig),
			mockLogger(),
		);
		insightsCollectionService.init();
	});

	let project: Project;
	let workflow: IWorkflowDb & WorkflowEntity;

	beforeEach(async () => {
		project = await createTeamProject();
		workflow = await createWorkflow({}, project);

		repositoryMocks.findOwnerProjectsByWorkflowIds.mockReset();
		repositoryMocks.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([[workflow.id, mock<Project>({ id: 'project-id', name: 'project-name' })]]),
		);
		repositoryMocks.findByWorkflowIds.mockReset();
		repositoryMocks.findByWorkflowIds.mockResolvedValue([
			{
				metaId: 'meta-id',
				workflowId: workflow.id,
				workflowName: workflow.name,
				projectId: 'project-id',
				projectName: 'project-name',
			},
		]);
		repositoryMocks.upsertWorkflowMetadata.mockClear();
		repositoryMocks.insertEvents.mockClear();
	});

	test('reuses cached metadata for subsequent executions of the same workflow', async () => {
		// ARRANGE
		const ctx = createCtx({
			workflow: { ...workflow, settings: undefined },
			runData,
		});

		// ACT
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT
		expect(repositoryMocks.findOwnerProjectsByWorkflowIds).toHaveBeenCalledWith([workflow.id]);
		expect(repositoryMocks.upsertWorkflowMetadata).toHaveBeenCalledWith(
			expect.arrayContaining([
				{
					workflowId: workflow.id,
					workflowName: workflow.name,
					projectId: 'project-id',
					projectName: 'project-name',
				},
			]),
			{},
		);

		repositoryMocks.findOwnerProjectsByWorkflowIds.mockClear();
		repositoryMocks.findByWorkflowIds.mockClear();
		repositoryMocks.upsertWorkflowMetadata.mockClear();

		// ACT AGAIN with the same workflow
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT AGAIN
		expect(repositoryMocks.findOwnerProjectsByWorkflowIds).toHaveBeenCalledOnce();
		expect(repositoryMocks.findOwnerProjectsByWorkflowIds).toHaveBeenCalledWith([workflow.id]);
		expect(repositoryMocks.findByWorkflowIds).not.toHaveBeenCalled();
		expect(repositoryMocks.upsertWorkflowMetadata).not.toHaveBeenCalled();
	});

	test('updates cached metadata if workflow details change', async () => {
		// ARRANGE
		const ctx = createCtx({ workflow, runData });

		// ACT
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT
		expect(repositoryMocks.findOwnerProjectsByWorkflowIds).toHaveBeenCalled();
		expect(repositoryMocks.upsertWorkflowMetadata).toHaveBeenCalled();

		// Change the workflow name
		workflow.name = 'new-workflow-name';

		// ACT AGAIN with the same workflow
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		// ASSERT AGAIN
		expect(repositoryMocks.findOwnerProjectsByWorkflowIds).toHaveBeenCalledWith([workflow.id]);
		expect(repositoryMocks.upsertWorkflowMetadata).toHaveBeenCalledWith(
			expect.arrayContaining([
				{
					workflowId: workflow.id,
					workflowName: workflow.name,
					projectId: 'project-id',
					projectName: 'project-name',
				},
			]),
			{},
		);
	});
});

describe('workflowExecuteAfterHandler - flushEvents', () => {
	let project: Project;
	let workflow: IWorkflowDb & WorkflowEntity;
	let insightsCollectionService: InsightsCollectionService;

	const repoMocks = {
		findSharedWorkflowRepositoryMock: vi.fn(),
		findByMetadata: vi.fn(),
		upsertMetadata: vi.fn(),
		insertInsightsRaw: vi.fn(),
	};
	const sharedWorkflowRepositoryMock = mock<SharedWorkflowRepository>({
		findOwnerProjectsByWorkflowIds: repoMocks.findSharedWorkflowRepositoryMock,
	});
	const metadataRepositoryMock = mock<InsightsMetadataRepository>({
		findByWorkflowIds: repoMocks.findByMetadata,
		upsertWorkflowMetadata: repoMocks.upsertMetadata,
	});
	const insightsRawRepositoryMock = mock<InsightsRawRepository>({
		insertEvents: repoMocks.insertInsightsRaw,
	});
	const startedAt = DateTime.utc();
	const stoppedAt = startedAt.plus({ seconds: 5 });
	const runData = mock<IRun>({
		mode: 'trigger',
		status: 'success',
		startedAt: startedAt.toJSDate(),
		stoppedAt: stoppedAt.toJSDate(),
	});

	beforeAll(async () => {
		insightsCollectionService = new InsightsCollectionService(
			sharedWorkflowRepositoryMock,
			insightsRawRepositoryMock,
			metadataRepositoryMock,
			Container.get(InsightsConfig),
			mockLogger(),
		);
		insightsCollectionService.init();
	});

	beforeEach(async () => {
		project = await createTeamProject();
		workflow = await createWorkflow({ settings: { timeSavedPerExecution: 1 } }, project);
		repoMocks.findSharedWorkflowRepositoryMock.mockResolvedValue(
			new Map([[workflow.id, mock<Project>({ id: 'project-id', name: 'project-name' })]]),
		);
		repoMocks.findByMetadata.mockResolvedValue([
			{
				metaId: 'meta-id',
				workflowId: workflow.id,
				workflowName: workflow.name,
				projectId: 'project-id',
				projectName: 'project-name',
			},
		]);
	});

	test('flushes events to the database once buffer is full', async () => {
		// ARRANGE
		const ctx = createCtx({ workflow, runData });

		// ACT
		// each `workflowExecuteAfterHandler` adds 4 insights (status, billable, runtime, time saved);
		// we call it 249 times to be 4 away from the flushBatchSize (1000)
		for (let i = 0; i < 249; i++) {
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		}
		// await for the next tick to ensure the flush is called
		await new Promise(process.nextTick);

		// ASSERT
		expect(repoMocks.insertInsightsRaw).not.toHaveBeenCalled();

		// ACT
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);

		// ASSERT
		// await for the next tick to ensure the flush is called
		await new Promise(process.nextTick);
		expect(repoMocks.insertInsightsRaw).toHaveBeenCalled();
	});

	test('flushes events to the database after a timeout', async () => {
		// ARRANGE
		vi.useFakeTimers();
		repoMocks.insertInsightsRaw.mockClear();
		insightsCollectionService.init();
		const ctx = createCtx({ workflow, runData });

		try {
			// ACT
			for (let i = 0; i < 33; i++) {
				await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			}
			// ASSERT
			expect(repoMocks.insertInsightsRaw).not.toHaveBeenCalled();

			// ACT
			await vi.advanceTimersByTimeAsync(31 * 1000);

			// ASSERT
			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	test('reschedule flush on flushing end', async () => {
		// ARRANGE
		vi.useFakeTimers();
		repoMocks.insertInsightsRaw.mockClear();
		insightsCollectionService.init();
		const ctx = createCtx({ workflow, runData });

		try {
			// ACT
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			await vi.advanceTimersByTimeAsync(31 * 1000);

			// ASSERT
			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(1);

			// // ACT
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			await vi.advanceTimersByTimeAsync(31 * 1000);

			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	test('reschedule flush on no buffered insights', async () => {
		// ARRANGE
		vi.useFakeTimers();
		repoMocks.insertInsightsRaw.mockClear();
		insightsCollectionService.init();
		const flushEventsSpy = vi.spyOn(insightsCollectionService, 'flushEvents');

		try {
			// ACT
			await vi.advanceTimersByTimeAsync(31 * 1000);

			// ASSERT
			expect(flushEventsSpy).toHaveBeenCalledTimes(1);
			expect(repoMocks.insertInsightsRaw).not.toHaveBeenCalled();

			// ACT
			await vi.advanceTimersByTimeAsync(31 * 1000);
			expect(flushEventsSpy).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	test('flushes events to the database on shutdown', async () => {
		// ARRANGE
		repoMocks.insertInsightsRaw.mockClear();
		const ctx = createCtx({ workflow, runData });

		// ACT
		for (let i = 0; i < 10; i++) {
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		}

		await insightsCollectionService.shutdown();

		// ASSERT
		expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(1);
		// Check that last insert call contains 40 events (10 * 4 insights)
		const lastCallArgs = repoMocks.insertInsightsRaw.mock.calls.at(-1);
		expect(lastCallArgs?.[0]).toHaveLength(40);
	});

	test('flushes events synchronously while shutting down', async () => {
		// ARRANGE
		// reset insights async flushing
		insightsCollectionService.init();
		repoMocks.insertInsightsRaw.mockClear();
		const ctx = createCtx({ workflow, runData });

		// ACT
		for (let i = 0; i < 10; i++) {
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		}

		void insightsCollectionService.shutdown();
		// trigger a workflow after shutdown
		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);

		// ASSERT
		expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(2);
		// Check that last insert call contains 4 events (the synchronous flush after shutdown)
		let callArgs = repoMocks.insertInsightsRaw.mock.calls.at(-1);
		expect(callArgs?.[0]).toHaveLength(4);

		// ACT
		// await for the next tick to ensure the flush is called
		await new Promise(process.nextTick);

		// Check that the one before that contains 40 events (the shutdown flush)
		callArgs = repoMocks.insertInsightsRaw.mock.calls.at(-2);
		expect(callArgs?.[0]).toHaveLength(40);
	});

	test('restore buffer events on flushing error', async () => {
		// ARRANGE
		vi.useFakeTimers();
		repoMocks.insertInsightsRaw.mockClear();
		repoMocks.insertInsightsRaw.mockRejectedValueOnce(new Error('Test error'));
		insightsCollectionService.init();
		const ctx = createCtx({ workflow, runData });

		try {
			// ACT
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			await vi.advanceTimersByTimeAsync(31 * 1000);

			// ASSERT
			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(1);
			const insertArgs = repoMocks.insertInsightsRaw.mock.calls.at(-1);

			// ACT
			await insightsCollectionService.flushEvents();

			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(2);
			const newInsertArgs = repoMocks.insertInsightsRaw.mock.calls.at(-1);
			// Check that last insert call contains the same 4 insights as previous failed flush
			expect(newInsertArgs?.[0]).toHaveLength(4);
			expect(newInsertArgs?.[0]).toEqual(insertArgs?.[0]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('flushEvents rounds fractional time_saved_min for PostgreSQL BIGINT on insights_raw.value', async () => {
		repoMocks.insertInsightsRaw.mockClear();
		workflow.settings = {
			timeSavedMode: 'dynamic',
		};
		const ctx = createCtx({
			workflow,
			runData: mock<IRun>({
				mode: 'webhook',
				status: 'success',
				startedAt: startedAt.toJSDate(),
				stoppedAt: stoppedAt.toJSDate(),
				data: {
					resultData: {
						runData: {
							timeSavedNode: [{ metadata: { timeSaved: { minutes: 5.4 } } }],
						},
					},
				},
				nodeTimeSavedMinutes: undefined,
			}),
		});

		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		expect(repoMocks.insertInsightsRaw).toHaveBeenCalledWith(
			expect.arrayContaining([expect.objectContaining({ type: 'time_saved_min', value: 5 })]),
			{},
		);
	});

	test.each<{ label: string; timeSavedPerExecution: number }>([
		{ label: 'NaN', timeSavedPerExecution: Number.NaN },
		{ label: 'Infinity', timeSavedPerExecution: Number.POSITIVE_INFINITY },
	])(
		'flushEvents normalizes time_saved_min to 0 when timeSavedPerExecution is $label (PostgreSQL BIGINT)',
		async ({ timeSavedPerExecution }) => {
			repoMocks.insertInsightsRaw.mockClear();
			workflow.settings = {
				timeSavedMode: 'fixed',
				timeSavedPerExecution,
			};
			const ctx = createCtx({ workflow, runData });

			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
			await insightsCollectionService.flushEvents();

			expect(repoMocks.insertInsightsRaw).toHaveBeenCalledWith(
				expect.arrayContaining([expect.objectContaining({ type: 'time_saved_min', value: 0 })]),
				{},
			);
		},
	);

	test('flushEvents normalizes runtime_ms to 0 when runtime is NaN (PostgreSQL BIGINT)', async () => {
		repoMocks.insertInsightsRaw.mockClear();
		const badRuntimeRunData = mock<IRun>({
			mode: 'trigger',
			status: 'success',
			startedAt: new Date(Number.NaN),
			stoppedAt: stoppedAt.toJSDate(),
		});
		const ctx = createCtx({ workflow, runData: badRuntimeRunData });

		await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		await insightsCollectionService.flushEvents();

		expect(repoMocks.insertInsightsRaw).toHaveBeenCalledWith(
			expect.arrayContaining([expect.objectContaining({ type: 'runtime_ms', value: 0 })]),
			{},
		);
	});

	test('waits for ongoing flush during shutdown', async () => {
		// ARRANGE
		const config = Container.get(InsightsConfig);
		config.flushBatchSize = 10;
		insightsCollectionService.init();
		repoMocks.insertInsightsRaw.mockClear();

		const ctx = createCtx({ workflow, runData });

		// Flush will hang until we manually resolve it
		const { resolve: flushResolve, promise: flushPromise } = createDeferredPromise();

		// First flush will "hang" (simulate long save)
		repoMocks.insertInsightsRaw.mockImplementationOnce(async () => {
			await flushPromise;
		});

		// Each `workflowExecuteAfterHandler` adds 4 insights;
		// 2 calls leave the buffer under flushBatchSize (10)
		for (let i = 0; i < 2; i++) {
			await insightsCollectionService.handleWorkflowExecuteAfter(ctx);
		}

		// ACT
		const shutdownPromise = insightsCollectionService.shutdown();

		// At this point, shutdown should be waiting for ongoing flushes
		let shutdownResolved = false;
		void shutdownPromise.then(() => (shutdownResolved = true));

		// Give shutdown a tick to reach the `await Promise.all(...)`
		await new Promise(setImmediate);

		// ASSERT

		// shutdown should still be waiting for remaining flushes
		expect(shutdownResolved).toBe(false);

		// ACT
		// Now resolve the hanging flush and await shutdown
		flushResolve();
		await shutdownPromise;

		// ASSERT
		expect(shutdownResolved).toBe(true);
		expect(repoMocks.insertInsightsRaw).toHaveBeenCalledTimes(1);
	});
});
