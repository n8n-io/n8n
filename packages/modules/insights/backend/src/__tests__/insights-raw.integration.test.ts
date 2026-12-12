import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { DateTime } from 'luxon';

import { createMetadata, createRawInsightsEvent } from '../testing/db-utils';
import { InsightsRawRepository } from '../insights-raw.repository';
import { InsightsRaw } from '../insights-raw.entity';
import type { TypeUnit } from '../insights-shared';

let insightsRawTable: Repository<InsightsRaw>;
let insightsRawRepository: InsightsRawRepository;

beforeAll(async () => {
	await testModules.loadModules(['insights'], {
		insights: async () => await import('../insights.module.js'),
	});
	await testDb.init();
	insightsRawTable = Container.get(DataSource).getRepository(InsightsRaw);
	insightsRawRepository = Container.get(InsightsRawRepository);
});

beforeEach(async () => {
	await insightsRawTable.delete({});
});

afterAll(async () => {
	await testDb.terminate();
});

describe('Insights Raw Entity', () => {
	test.each(['success', 'failure', 'runtime_ms', 'time_saved_min'] satisfies TypeUnit[])(
		'`%s` can be serialized and deserialized correctly',
		(typeUnit) => {
			// ARRANGE
			const rawInsight = new InsightsRaw();

			// ACT
			rawInsight.type = typeUnit;

			// ASSERT
			expect(rawInsight.type).toBe(typeUnit);
		},
	);

	test('`timestamp` can be serialized and deserialized correctly', () => {
		// ARRANGE
		const rawInsight = new InsightsRaw();
		const now = new Date();

		// ACT

		rawInsight.timestamp = now;

		// ASSERT
		now.setMilliseconds(0);
		expect(rawInsight.timestamp).toEqual(now);
	});

	test('timestamp uses the correct default value', async () => {
		// ARRANGE
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		await createMetadata(workflow);
		const rawInsight = await createRawInsightsEvent(workflow, {
			type: 'success',
			value: 1,
		});

		// ACT
		const now = DateTime.utc().startOf('second');
		await insightsRawTable.save(rawInsight);

		// ASSERT
		const timestampValue = await insightsRawTable.find();
		expect(timestampValue).toHaveLength(1);
		const timestamp = timestampValue[0].timestamp;

		expect(
			Math.abs(now.toSeconds() - DateTime.fromJSDate(timestamp).toUTC().toSeconds()),
		).toBeLessThan(2);
	});
});

describe('InsightsRawRepository', () => {
	const createEvent = (metaId: number, value: number) => {
		const event = new InsightsRaw();
		event.metaId = metaId;
		event.type = 'success';
		event.value = value;
		return event;
	};

	test('reads writes and table metadata inside an active transaction', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const metadata = await createMetadata(workflow);
		const transactionRunner = Container.get(TransactionRunner);

		await transactionRunner.run({}, async (ctx) => {
			await insightsRawRepository.insertEvents([createEvent(metadata.metaId, 1)], ctx);
			const saved = await insightsRawRepository.saveFixtureEvents(
				[createEvent(metadata.metaId, 2)],
				ctx,
			);
			expect(saved).toHaveLength(1);
			expect(saved[0].id).toBeGreaterThan(0);

			const rows = await insightsRawRepository.getRawInsightsBatchQuery(10, ctx).getRawMany();
			expect(rows).toHaveLength(2);
			expect(rows.map((row) => Number(row.value))).toEqual([1, 2]);
			expect(insightsRawRepository.getTableName(ctx)).toBe(
				Container.get(DataSource).getMetadata(InsightsRaw).tableName,
			);
		});
	});

	test('rolls back writes when the transaction throws', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const metadata = await createMetadata(workflow);
		const transactionRunner = Container.get(TransactionRunner);

		await expect(
			transactionRunner.run({}, async (ctx) => {
				await insightsRawRepository.insertEvents([createEvent(metadata.metaId, 1)], ctx);
				await insightsRawRepository.saveFixtureEvents([createEvent(metadata.metaId, 2)], ctx);
				throw new Error('rollback');
			}),
		).rejects.toThrow('rollback');

		await expect(insightsRawTable.count()).resolves.toBe(0);
	});
});
