import {
	mockLogger,
	createTeamProject,
	createWorkflow,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { DateTime } from 'luxon';
import { mock } from 'vitest-mock-extended';

import { createCompactedInsightsEvent, createMetadata } from '../testing/db-utils';
import { InsightsByPeriod } from '../insights-by-period.entity';
import { InsightsByPeriodRepository } from '../insights-by-period.repository';
import { InsightsPruningService } from '../insights-pruning.service';
import { InsightsPruningTask } from '../insights-pruning.task';
import { InsightsConfig } from '../insights.config';
import { InsightsFoldStep } from '../insights.fold-step';
import { ledgerRow } from './ledger-rows';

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

afterAll(async () => {
	await testDb.terminate();
});

describe('InsightsPruningService', () => {
	let insightsConfig: InsightsConfig;
	let insightsByPeriodRepository: InsightsByPeriodRepository;
	let insightsByPeriodTable: Repository<InsightsByPeriod>;
	let insightsPruningService: InsightsPruningService;

	beforeAll(async () => {
		insightsConfig = Container.get(InsightsConfig);
		insightsConfig.maxAgeDays = 10;
		insightsConfig.pruneCheckIntervalHours = 1;
		insightsByPeriodRepository = Container.get(InsightsByPeriodRepository);
		insightsByPeriodTable = Container.get(DataSource).getRepository(InsightsByPeriod);
		insightsPruningService = new InsightsPruningService(
			insightsByPeriodRepository,
			insightsConfig,
			mockLogger(),
		);
	});

	test('the pruning task removes expired hours even after a late fold restores them', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const task = Container.get(InsightsPruningTask);
		const step = Container.get(InsightsFoldStep);
		const fold = async (...dates: Date[]) => {
			const runs = dates.map((occurredAt) =>
				ledgerRow({ entityId: workflow.id, projectId: project.id, occurredAt }),
			);
			await Container.get(TransactionRunner).run({}, async (ctx) => await step.fold(runs, ctx));
		};
		const expired = new Date('2026-01-01T12:00:00Z');
		const recent = new Date('2026-02-01T12:00:00Z');
		const counts = async () => [
			await insightsByPeriodTable.countBy({ periodStart: expired }),
			await insightsByPeriodTable.countBy({ periodStart: recent }),
		];

		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-02-02T12:00:00Z'));
		try {
			await fold(expired, recent);
			expect(await counts()).toEqual([4, 4]);
			await task.run();
			expect(await counts()).toEqual([0, 4]);

			await fold(expired);
			expect(await counts()).toEqual([4, 4]);
			await task.run();
			expect(await counts()).toEqual([0, 4]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('old insights get pruned successfully', async () => {
		// ARRANGE
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createMetadata(workflow);

		const timestamp = DateTime.utc().minus({ days: insightsConfig.maxAgeDays + 1 });
		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: 1,
			periodUnit: 'day',
			periodStart: timestamp,
		});

		// ACT
		await insightsPruningService.pruneInsights();

		// ASSERT
		await expect(insightsByPeriodTable.count()).resolves.toBe(0);
	});

	test('insights newer than maxAgeDays do not get pruned', async () => {
		// ARRANGE
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createMetadata(workflow);

		const timestamp = DateTime.utc().minus({ days: insightsConfig.maxAgeDays - 1 });
		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: 1,
			periodUnit: 'day',
			periodStart: timestamp,
		});

		// ACT
		await insightsPruningService.pruneInsights();

		// ASSERT
		expect(await insightsByPeriodTable.count()).toBe(1);
	});

	test.each<{ config: number; result: number }>([
		{ config: -1, result: 730 },
		{ config: 0, result: 365 },
		{ config: 5, result: 5 },
		{ config: 365, result: 365 },
		{ config: 730, result: 730 },
		{ config: 2000, result: 730 },
	])(
		'pruningMaxAgeInDays uses N8N_INSIGHTS_MAX_AGE_DAYS: -1 maps to cap, other values below 1 use default, finite values capped at 730',
		async ({ config, result }) => {
			const insightsPruningService = new InsightsPruningService(
				insightsByPeriodRepository,
				mock<InsightsConfig>({
					maxAgeDays: config,
				}),
				mockLogger(),
			);

			expect(insightsPruningService.pruningMaxAgeInDays).toBe(result);
		},
	);
});
