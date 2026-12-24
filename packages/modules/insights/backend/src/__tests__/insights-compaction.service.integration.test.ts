import type { Logger } from '@n8n/backend-common';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { DateTime } from 'luxon';
import { mock } from 'vitest-mock-extended';

import { InsightsRaw } from '../insights-raw.entity';

import {
	createMetadata,
	createRawInsightsEvent,
	createCompactedInsightsEvent,
	createRawInsightsEvents,
} from '../testing/db-utils';
import type { PeriodUnit } from '../insights-shared';
import { InsightsByPeriod } from '../insights-by-period.entity';
import type { InsightsByPeriodRepository } from '../insights-by-period.repository';
import { InsightsCompactionService } from '../insights-compaction.service';
import { InsightsConfig } from '../insights.config';

type CompactionConfig = Pick<
	InsightsConfig,
	| 'compactionBatchSize'
	| 'compactionMaxBatchesPerRun'
	| 'compactionMaxRuntimeSeconds'
	| 'compactionBatchDelayMilliseconds'
>;

let defaultCompactionConfig: CompactionConfig;

const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';

beforeAll(async () => {
	await testModules.loadModules(['insights'], {
		insights: async () => await import('../insights.module.js'),
	});
	await testDb.init();

	const config = Container.get(InsightsConfig);
	defaultCompactionConfig = {
		compactionBatchSize: config.compactionBatchSize,
		compactionMaxBatchesPerRun: config.compactionMaxBatchesPerRun,
		compactionMaxRuntimeSeconds: config.compactionMaxRuntimeSeconds,
		compactionBatchDelayMilliseconds: config.compactionBatchDelayMilliseconds,
	};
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

afterEach(() => {
	Object.assign(Container.get(InsightsConfig), defaultCompactionConfig);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// Terminate DB once after all tests complete
afterAll(async () => {
	await testDb.terminate();
});

function overrideCompactionConfig(overrides: Partial<CompactionConfig>) {
	Object.assign(Container.get(InsightsConfig), overrides);
}

async function createRawSuccessEvents(
	workflow: WorkflowEntity,
	count: number,
	{
		start = DateTime.utc().startOf('hour'),
		minutesBetweenEvents = 1,
		value = 1,
	}: { start?: DateTime; minutesBetweenEvents?: number; value?: number } = {},
) {
	const events = Array<{ type: 'success'; value: number; timestamp: DateTime }>();
	let timestamp = start;

	for (let i = 0; i < count; i++) {
		events.push({ type: 'success', value, timestamp });
		timestamp = timestamp.plus({ minute: minutesBetweenEvents });
	}

	await createRawInsightsEvents(workflow, events);
}

async function getCompactedTotal(periodUnit: PeriodUnit) {
	const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);
	const insights = await insightsByPeriodRepository.find();

	return insights
		.filter((insight) => insight.periodUnit === periodUnit)
		.reduce((total, insight) => total + insight.value, 0);
}

async function expectRawCount(expected: number) {
	await expect(Container.get(DataSource).getRepository(InsightsRaw).count()).resolves.toBe(
		expected,
	);
}

describe('compaction', () => {
	describe('compactRawToHour', () => {
		type TestData = {
			name: string;
			timestamps: DateTime[];
			batches: number[];
		};

		test.each<TestData>([
			{
				name: 'compact into 2 rows',
				timestamps: [
					DateTime.utc(2000, 1, 1, 0, 0),
					DateTime.utc(2000, 1, 1, 0, 59),
					DateTime.utc(2000, 1, 1, 1, 0),
				],
				batches: [2, 1],
			},
			{
				name: 'compact into 3 rows',
				timestamps: [
					DateTime.utc(2000, 1, 1, 0, 0),
					DateTime.utc(2000, 1, 1, 1, 0),
					DateTime.utc(2000, 1, 1, 2, 0),
				],
				batches: [1, 1, 1],
			},
		])('$name', async ({ timestamps, batches }) => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			// create before so we can create the raw events in parallel
			await createMetadata(workflow);
			for (const timestamp of timestamps) {
				await createRawInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					timestamp,
				});
			}

			// ACT
			const compactedRows = await insightsCompactionService.compactRawToHour();

			// ASSERT
			expect(compactedRows).toBe(timestamps.length);
			await expect(insightsRawRepository.count()).resolves.toBe(0);
			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			expect(allCompacted).toHaveLength(batches.length);
			for (const [index, compacted] of allCompacted.entries()) {
				expect(compacted.value).toBe(batches[index]);
			}
		});

		test('batch compaction split events in hourly insight periods', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const batchSize = 100;

			let timestamp = DateTime.utc().startOf('hour');
			for (let i = 0; i < batchSize; i++) {
				await createRawInsightsEvent(workflow, { type: 'success', value: 1, timestamp });
				// create 60 events per hour
				timestamp = timestamp.plus({ minute: 1 });
			}

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expect(insightsRawRepository.count()).resolves.toBe(0);

			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			const accumulatedValues = allCompacted.reduce((acc, event) => acc + event.value, 0);
			expect(accumulatedValues).toBe(batchSize);
			expect(allCompacted[0].value).toBe(60);
			expect(allCompacted[1].value).toBe(40);
		});

		test('batch compaction split events in hourly insight periods by type and workflow', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow1 = await createWorkflow({}, project);
			const workflow2 = await createWorkflow({}, project);

			const batchSize = 100;

			const startOfHour = DateTime.utc().startOf('hour');
			let timestamp = startOfHour;
			for (let i = 0; i < batchSize / 4; i++) {
				await createRawInsightsEvent(workflow1, { type: 'success', value: 1, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}

			// Same type and hour as workflow1 to verify compaction groups by workflow (metaId)
			await createRawInsightsEvent(workflow2, {
				type: 'success',
				value: 7,
				timestamp: startOfHour,
			});

			for (let i = 0; i < batchSize / 4; i++) {
				await createRawInsightsEvent(workflow1, { type: 'failure', value: 1, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}

			for (let i = 0; i < batchSize / 4; i++) {
				await createRawInsightsEvent(workflow2, { type: 'runtime_ms', value: 1200, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}

			for (let i = 0; i < batchSize / 4; i++) {
				await createRawInsightsEvent(workflow2, { type: 'time_saved_min', value: 3, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expect(insightsRawRepository.count()).resolves.toBe(0);

			const allCompacted = await insightsByPeriodRepository.find({
				order: { metaId: 'ASC', periodStart: 'ASC' },
			});

			// Expect 2 insights for workflow 1 (for success and failure)
			// and 4 for workflow 2 (1 for success, 2 period starts for runtime_ms, and 1 for time_saved_min)
			expect(allCompacted).toHaveLength(6);
			const metaIds = allCompacted.map((event) => event.metaId);

			// meta id are ordered. first 2 are for workflow 1, last 4 are for workflow 2
			const uniqueMetaIds = [metaIds[0], metaIds[2]];
			const workflow1Insights = allCompacted.filter((event) => event.metaId === uniqueMetaIds[0]);
			const workflow2Insights = allCompacted.filter((event) => event.metaId === uniqueMetaIds[1]);

			expect(workflow1Insights).toHaveLength(2);
			expect(workflow2Insights).toHaveLength(4);

			const successInsights = workflow1Insights.find((event) => event.type === 'success');
			const failureInsights = workflow1Insights.find((event) => event.type === 'failure');

			expect(successInsights).toBeTruthy();
			expect(failureInsights).toBeTruthy();
			// success and failure insights should have the value matching the number or raw events (because value = 1)
			expect(successInsights!.value).toBe(25);
			expect(failureInsights!.value).toBe(25);

			const workflow2SuccessInsights = workflow2Insights.find((event) => event.type === 'success');
			const runtimeMsEvents = workflow2Insights.filter((event) => event.type === 'runtime_ms');
			const timeSavedMinEvents = workflow2Insights.find((event) => event.type === 'time_saved_min');
			expect(workflow2SuccessInsights).toBeTruthy();
			expect(workflow2SuccessInsights!.value).toBe(7);
			expect(runtimeMsEvents).toHaveLength(2);

			// The last 10 minutes of the first hour
			expect(runtimeMsEvents[0].value).toBe(1200 * 10);

			// The first 15 minutes of the second hour
			expect(runtimeMsEvents[1].value).toBe(1200 * 15);
			expect(timeSavedMinEvents).toBeTruthy();
			expect(timeSavedMinEvents!.value).toBe(3 * 25);
		});

		test('should return the number of compacted events', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const batchSize = 100;

			let timestamp = DateTime.utc(2000, 1, 1, 0, 0);
			for (let i = 0; i < batchSize; i++) {
				await createRawInsightsEvent(workflow, { type: 'success', value: 1, timestamp });
				// create 60 events per hour
				timestamp = timestamp.plus({ minute: 1 });
			}

			// ACT
			const numberOfCompactedData = await insightsCompactionService.compactRawToHour();

			// ASSERT
			expect(numberOfCompactedData).toBe(100);
		});

		test('works with data in the compacted table', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const batchSize = 100;

			let timestamp = DateTime.utc().startOf('hour');

			// Create an existing compacted event for the first hour
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 10,
				periodUnit: 'hour',
				periodStart: timestamp,
			});

			const events = Array<{ type: 'success'; value: number; timestamp: DateTime }>();
			for (let i = 0; i < batchSize; i++) {
				events.push({ type: 'success', value: 1, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}
			await createRawInsightsEvents(workflow, events);

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expect(insightsRawRepository.count()).resolves.toBe(0);

			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			const accumulatedValues = allCompacted.reduce((acc, event) => acc + event.value, 0);
			expect(accumulatedValues).toBe(batchSize + 10);
			expect(allCompacted[0].value).toBe(70);
			expect(allCompacted[1].value).toBe(40);
		});

		test('works with data bigger than the batch size', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			// create 100 more events than the batch size (500)
			const numberOfEvents = 600;

			let timestamp = DateTime.utc().startOf('hour');
			const events = Array<{ type: 'success'; value: number; timestamp: DateTime }>();
			for (let i = 0; i < numberOfEvents; i++) {
				events.push({ type: 'success', value: 1, timestamp });
				timestamp = timestamp.plus({ minute: 1 });
			}
			await createRawInsightsEvents(workflow, events);

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expect(insightsRawRepository.count()).resolves.toBe(0);
			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			const accumulatedValues = allCompacted.reduce((acc, event) => acc + event.value, 0);
			expect(accumulatedValues).toBe(numberOfEvents);
		});
	});

	describe('compactInsights failure recovery', () => {
		test('accepts another run after the active run fails', async () => {
			// ARRANGE
			const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
			const insightsCompactionService = new InsightsCompactionService(
				mock<InsightsByPeriodRepository>(),
				mock<InsightsConfig>({
					compactionBatchSize: 2,
					compactionBatchDelayMilliseconds: 0,
					compactionMaxBatchesPerRun: 0,
					compactionMaxRuntimeSeconds: 0,
				}),
				logger,
			);
			const rawToHourSpy = vi
				.spyOn(insightsCompactionService, 'compactRawToHour')
				.mockRejectedValueOnce(new Error('compaction failed'))
				.mockResolvedValue(0);
			const hourToDaySpy = vi
				.spyOn(insightsCompactionService, 'compactHourToDay')
				.mockResolvedValue(0);
			const dayToWeekSpy = vi
				.spyOn(insightsCompactionService, 'compactDayToWeek')
				.mockResolvedValue(0);

			const controller = new AbortController();

			// ACT + ASSERT
			await expect(insightsCompactionService.compactInsights(controller.signal)).rejects.toThrow(
				'compaction failed',
			);

			await insightsCompactionService.compactInsights(controller.signal);
			expect(rawToHourSpy).toHaveBeenCalledTimes(2);
			expect(hourToDaySpy).toHaveBeenCalledTimes(1);
			expect(dayToWeekSpy).toHaveBeenCalledTimes(1);
		});
	});

	describe('compactInsights run limits', () => {
		test('stops raw compaction after compactionMaxBatchesPerRun and resumes later', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 2,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createRawSuccessEvents(workflow, 5);

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(1);
			await expect(getCompactedTotal('hour')).resolves.toBe(4);

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(0);
			await expect(getCompactedTotal('hour')).resolves.toBe(5);
		});

		test('applies compactionMaxBatchesPerRun across compaction stages', async () => {
			// ARRANGE
			const config = Container.get(InsightsConfig);
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 2,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			await createRawSuccessEvents(workflow, 1);
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: DateTime.utc()
					.minus({ days: config.compactionHourlyToDailyThresholdDays + 1 })
					.startOf('hour'),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: DateTime.utc()
					.minus({ days: config.compactionHourlyToDailyThresholdDays + 1, hours: 1 })
					.startOf('hour'),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: DateTime.utc()
					.minus({ days: config.compactionDailyToWeeklyThresholdDays + 1 })
					.startOf('day'),
			});

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(0);
			await expect(getCompactedTotal('hour')).resolves.toBe(1);
			await expect(getCompactedTotal('day')).resolves.toBe(3);
			await expect(getCompactedTotal('week')).resolves.toBe(0);
		});

		test('stops after compactionMaxRuntimeSeconds and resumes later', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 0,
				compactionMaxRuntimeSeconds: 1,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createRawSuccessEvents(workflow, 5);
			const dateNowSpy = vi
				.spyOn(Date, 'now')
				.mockReturnValueOnce(0)
				.mockReturnValueOnce(0)
				.mockReturnValue(1000);

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(3);
			await expect(getCompactedTotal('hour')).resolves.toBe(2);

			dateNowSpy.mockRestore();
			overrideCompactionConfig({ compactionMaxRuntimeSeconds: 0 });

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(0);
			await expect(getCompactedTotal('hour')).resolves.toBe(5);
		});
	});

	describe('compactInsights abort', () => {
		test('compacts nothing when the signal is already aborted', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 0,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createRawSuccessEvents(workflow, 5);
			const controller = new AbortController();
			controller.abort();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(5);
			await expect(getCompactedTotal('hour')).resolves.toBe(0);
		});

		test('stops before the next batch once aborted and resumes on a later run', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 0,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createRawSuccessEvents(workflow, 5);
			const controller = new AbortController();
			const compactRawToHour =
				insightsCompactionService.compactRawToHour.bind(insightsCompactionService);
			vi.spyOn(insightsCompactionService, 'compactRawToHour').mockImplementationOnce(async () => {
				const compacted = await compactRawToHour();
				controller.abort();
				return compacted;
			});

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(3);
			await expect(getCompactedTotal('hour')).resolves.toBe(2);

			// ACT
			const laterRunController = new AbortController();
			await insightsCompactionService.compactInsights(laterRunController.signal);

			// ASSERT
			await expectRawCount(0);
			await expect(getCompactedTotal('hour')).resolves.toBe(5);
		});

		test('ends the inter-batch delay early when aborted during it', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 0,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 10_000,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createRawSuccessEvents(workflow, 5);
			const controller = new AbortController();
			setTimeout(() => controller.abort(), 50);
			const startedAt = Date.now();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			expect(Date.now() - startedAt).toBeLessThan(5_000);
			await expectRawCount(3);
			await expect(getCompactedTotal('hour')).resolves.toBe(2);
		});
	});

	describe('raw compaction batch ordering', () => {
		test('processes rows with identical timestamps in id order across limited runs', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 2,
				compactionMaxBatchesPerRun: 1,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			const timestamp = DateTime.utc(2000, 1, 1, 0, 0);

			const createdEvents: Array<Awaited<ReturnType<typeof createRawInsightsEvent>>> = [];
			for (let i = 0; i < 4; i++) {
				createdEvents.push(
					await createRawInsightsEvent(workflow, { type: 'success', value: 1, timestamp }),
				);
			}

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			const remainingAfterFirstRun = await insightsRawRepository.find({ order: { id: 'ASC' } });
			expect(remainingAfterFirstRun.map((event) => event.id)).toEqual(
				createdEvents.slice(2).map((event) => event.id),
			);
			await expect(getCompactedTotal('hour')).resolves.toBe(2);

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			await expectRawCount(0);
			await expect(getCompactedTotal('hour')).resolves.toBe(4);
		});

		test('processes earlier timestamps before later timestamps regardless of id order across limited runs', async () => {
			// ARRANGE
			overrideCompactionConfig({
				compactionBatchSize: 1,
				compactionMaxBatchesPerRun: 1,
				compactionMaxRuntimeSeconds: 0,
				compactionBatchDelayMilliseconds: 0,
			});
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsRawRepository = Container.get(DataSource).getRepository(InsightsRaw);
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const laterEvent = await createRawInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				timestamp: DateTime.utc(2000, 1, 1, 2, 0),
			});
			const earlierEvent = await createRawInsightsEvent(workflow, {
				type: 'success',
				value: 2,
				timestamp: DateTime.utc(2000, 1, 1, 1, 0),
			});

			const controller = new AbortController();

			// ACT
			await insightsCompactionService.compactInsights(controller.signal);

			// ASSERT
			const remainingAfterFirstRun = await insightsRawRepository.find({ order: { id: 'ASC' } });
			expect(remainingAfterFirstRun.map((event) => event.id)).toEqual([laterEvent.id]);
			expect(earlierEvent.id).toBeGreaterThan(laterEvent.id);
			await expect(getCompactedTotal('hour')).resolves.toBe(2);
		});
	});

	describe('compactHourToDay', () => {
		type TestData = {
			name: string;
			periodStarts: DateTime[];
			batches: number[];
		};

		test.each<TestData>([
			{
				name: 'compact into 2 rows',
				periodStarts: [
					DateTime.utc(2000, 1, 1, 0, 0),
					DateTime.utc(2000, 1, 1, 23, 59),
					DateTime.utc(2000, 1, 2, 1, 0),
				],
				batches: [2, 1],
			},
			{
				name: 'compact into 3 rows',
				periodStarts: [
					DateTime.utc(2000, 1, 1, 0, 0),
					DateTime.utc(2000, 1, 1, 23, 59),
					DateTime.utc(2000, 1, 2, 0, 0),
					DateTime.utc(2000, 1, 2, 23, 59),
					DateTime.utc(2000, 1, 3, 23, 59),
				],
				batches: [2, 2, 1],
			},
		])('$name', async ({ periodStarts, batches }) => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			// create before so we can create the raw events in parallel
			await createMetadata(workflow);
			for (const periodStart of periodStarts) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart,
				});
			}

			// ACT
			const compactedRows = await insightsCompactionService.compactHourToDay();

			// ASSERT
			expect(compactedRows).toBe(periodStarts.length);
			const hourInsights = (await insightsByPeriodRepository.find()).filter(
				(insight) => insight.periodUnit !== 'day',
			);
			expect(hourInsights).toEqual([]);
			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			expect(allCompacted).toHaveLength(batches.length);
			for (const [index, compacted] of allCompacted.entries()) {
				expect(compacted.value).toBe(batches[index]);
			}
		});

		test('recent insight periods should not be compacted', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			// create before so we can create the raw events in parallel
			await createMetadata(workflow);
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: DateTime.utc().minus({ day: 79 }).startOf('hour'),
			});

			// ACT
			const compactedRows = await insightsCompactionService.compactHourToDay();

			// ASSERT
			expect(compactedRows).toBe(0);
		});
	});

	describe('compactDayToWeek', () => {
		type TestData = {
			name: string;
			periodStarts: DateTime[];
			batches: number[];
		};

		test.each<TestData>([
			{
				name: 'compact into 2 rows',
				periodStarts: [
					// 2000-01-03 is a Monday
					DateTime.utc(2000, 1, 3, 0, 0),
					DateTime.utc(2000, 1, 5, 23, 59),
					DateTime.utc(2000, 1, 10, 1, 0),
				],
				batches: [2, 1],
			},
			{
				name: 'compact into 3 rows',
				periodStarts: [
					// 2000-01-03 is a Monday
					DateTime.utc(2000, 1, 3, 0, 0),
					DateTime.utc(2000, 1, 4, 23, 59),
					DateTime.utc(2000, 1, 10, 0, 0),
					DateTime.utc(2000, 1, 11, 23, 59),
					DateTime.utc(2000, 1, 17, 23, 59),
				],
				batches: [2, 2, 1],
			},
		])('$name', async ({ periodStarts, batches }) => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			await createMetadata(workflow);
			for (const periodStart of periodStarts) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart,
				});
			}

			// ACT
			const compactedRows = await insightsCompactionService.compactDayToWeek();

			// ASSERT
			expect(compactedRows).toBe(periodStarts.length);
			const hourAndDayInsights = (await insightsByPeriodRepository.find()).filter(
				(insight) => insight.periodUnit !== 'week',
			);
			expect(hourAndDayInsights).toEqual([]);
			const allCompacted = await insightsByPeriodRepository.find({ order: { periodStart: 1 } });
			expect(allCompacted).toHaveLength(batches.length);
			for (const [index, compacted] of allCompacted.entries()) {
				expect(compacted.periodStart.getUTCDay()).toBe(1);
				expect(compacted.value).toBe(batches[index]);
			}
		});

		test('recent insight periods should not be compacted', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			await createMetadata(workflow);
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: DateTime.utc().minus({ day: 179 }).startOf('day'),
			});

			// ACT
			const compactedRows = await insightsCompactionService.compactDayToWeek();

			// ASSERT
			expect(compactedRows).toBe(0);
		});
	});

	describe('compaction threshold configuration', () => {
		test('insights by period older than the hourly to daily threshold are not compacted', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);
			const config = Container.get(InsightsConfig);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const thresholdDays = config.compactionHourlyToDailyThresholdDays;

			// Create insights by period within and beyond the threshold
			const withinThresholdTimestamp = DateTime.utc().minus({ days: thresholdDays - 1 });
			const beyondThresholdTimestamp = DateTime.utc().minus({ days: thresholdDays + 1 });

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: withinThresholdTimestamp,
			});

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: beyondThresholdTimestamp,
			});

			// ACT
			const compactedRows = await insightsCompactionService.compactHourToDay();

			// ASSERT
			expect(compactedRows).toBe(1); // Only the event within the threshold should be compacted
			const insightsByPeriods = await insightsByPeriodRepository.find();
			const dailyInsights = insightsByPeriods.filter((insight) => insight.periodUnit === 'day');
			expect(dailyInsights).toHaveLength(1); // The event beyond the threshold should remain
			expect(dailyInsights[0].periodStart.toISOString()).toEqual(
				beyondThresholdTimestamp.startOf('day').toISO(),
			);
		});

		test('insights by period older than the daily to weekly threshold are not compacted', async () => {
			// ARRANGE
			const insightsCompactionService = Container.get(InsightsCompactionService);
			const insightsByPeriodRepository = Container.get(DataSource).getRepository(InsightsByPeriod);
			const config = Container.get(InsightsConfig);

			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			const thresholdDays = config.compactionDailyToWeeklyThresholdDays;

			// Create insights by period within and beyond the threshold
			const withinThresholdTimestamp = DateTime.utc().minus({ days: thresholdDays - 1 });
			const beyondThresholdTimestamp = DateTime.utc().minus({ days: thresholdDays + 1 });

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: withinThresholdTimestamp,
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: beyondThresholdTimestamp,
			});

			// ACT
			const compactedRows = await insightsCompactionService.compactDayToWeek();

			// ASSERT
			expect(compactedRows).toBe(1); // Only the event within the threshold should be compacted
			const insightsByPeriods = await insightsByPeriodRepository.find();
			const weeklyInsights = insightsByPeriods.filter((insight) => insight.periodUnit === 'week');
			expect(weeklyInsights).toHaveLength(1); // The event beyond the threshold should remain
			expect(weeklyInsights[0].periodStart.toISOString()).toEqual(
				beyondThresholdTimestamp.startOf('week').toISO(),
			);
		});
	});

	describe.runIf(isPostgres)('Postgres session time zone other than UTC', () => {
		async function setSessionTimeZone(timeZone: string) {
			expect(Container.get(GlobalConfig).database.postgresdb.poolSize).toBe(1);
			const repository = Container.get(DataSource).getRepository(InsightsByPeriod);
			await repository.query(`SET TIME ZONE '${timeZone}'`);
			onTestFinished(async () => {
				await repository.query('RESET TIME ZONE');
			});
		}

		async function seedPeriods(periodUnit: PeriodUnit, periodStarts: string[]) {
			const workflow = await createWorkflow({}, await createTeamProject());
			for (const periodStart of periodStarts) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit,
					periodStart: DateTime.fromISO(periodStart, { zone: 'utc' }),
				});
			}
		}

		async function getPeriods(periodUnit: PeriodUnit) {
			const insights = await Container.get(DataSource)
				.getRepository(InsightsByPeriod)
				.find({
					order: { periodStart: 1 },
				});
			return insights
				.filter((insight) => insight.periodUnit === periodUnit)
				.map(({ periodStart, value }) => ({ periodStart: periodStart.toISOString(), value }));
		}

		test('compactRawToHour buckets by UTC hour on a half-hour offset', async () => {
			const workflow = await createWorkflow({}, await createTeamProject());
			await createRawInsightsEvents(workflow, [
				{ type: 'success', value: 1, timestamp: DateTime.utc(2000, 1, 1, 10, 15) },
				{ type: 'success', value: 1, timestamp: DateTime.utc(2000, 1, 1, 10, 45) },
			]);
			await setSessionTimeZone('Asia/Kolkata');

			await Container.get(InsightsCompactionService).compactRawToHour();

			await expect(getPeriods('hour')).resolves.toEqual([
				{ periodStart: '2000-01-01T10:00:00.000Z', value: 2 },
			]);
		});

		test.each(['Asia/Tokyo', 'America/New_York'])(
			'compactHourToDay buckets by UTC day on %s',
			async (timeZone) => {
				await seedPeriods('hour', [
					'2000-01-01T23:00:00',
					'2000-01-02T01:00:00',
					'2000-01-02T23:00:00',
					'2000-01-03T00:00:00',
				]);
				await setSessionTimeZone(timeZone);

				await Container.get(InsightsCompactionService).compactHourToDay();

				await expect(getPeriods('day')).resolves.toEqual([
					{ periodStart: '2000-01-01T00:00:00.000Z', value: 1 },
					{ periodStart: '2000-01-02T00:00:00.000Z', value: 2 },
					{ periodStart: '2000-01-03T00:00:00.000Z', value: 1 },
				]);
			},
		);

		test.each(['Asia/Tokyo', 'America/New_York'])(
			'compactDayToWeek buckets by UTC week on %s',
			async (timeZone) => {
				// 2000-01-02 is a Sunday, 2000-01-03 a Monday
				await seedPeriods('day', ['2000-01-02T00:00:00', '2000-01-03T00:00:00']);
				await setSessionTimeZone(timeZone);

				await Container.get(InsightsCompactionService).compactDayToWeek();

				await expect(getPeriods('week')).resolves.toEqual([
					{ periodStart: '1999-12-27T00:00:00.000Z', value: 1 },
					{ periodStart: '2000-01-03T00:00:00.000Z', value: 1 },
				]);
			},
		);

		test('compactHourToDay applies the age threshold at UTC midnight', async () => {
			const thresholdDays = Container.get(InsightsConfig).compactionHourlyToDailyThresholdDays;
			const threshold = DateTime.utc().startOf('day').minus({ days: thresholdDays });
			const beforeThreshold = threshold.minus({ hours: 1 });
			await seedPeriods('hour', [beforeThreshold.toISO(), threshold.toISO()]);
			// UTC-12, so the session day never starts at UTC midnight
			await setSessionTimeZone('Etc/GMT+12');

			await Container.get(InsightsCompactionService).compactHourToDay();

			await expect(getPeriods('hour')).resolves.toEqual([
				{ periodStart: threshold.toISO(), value: 1 },
			]);
		});
	});
});
