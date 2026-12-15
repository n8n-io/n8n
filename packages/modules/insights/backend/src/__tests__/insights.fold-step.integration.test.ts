import {
	createTeamProject,
	createWorkflow,
	shareWorkflowWithProjects,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	DataSource,
	DbConnectionOptions,
	type ExecutionLedgerRow,
	Project,
	SharedWorkflow,
	TransactionRunner,
	WorkflowEntity,
} from '@n8n/db';
import { DatabaseConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { DateTime } from 'luxon';

import { InsightsByPeriod } from '../insights-by-period.entity';
import { InsightsByPeriodRepository } from '../insights-by-period.repository';
import { createRawInsightsEvent } from '../testing/db-utils';
import { InsightsMetadata } from '../insights-metadata.entity';
import { InsightsFoldStep } from '../insights.fold-step';
import { ledgerRow } from './ledger-rows';

describe('InsightsFoldStep', () => {
	let db: DataSource;
	let step: InsightsFoldStep;
	const fold = async (...rows: ExecutionLedgerRow[]) =>
		await Container.get(TransactionRunner).run({}, async (ctx) => await step.fold(rows, ctx));

	beforeAll(async () => {
		await testModules.loadModules(['insights'], {
			insights: async () => await import('../insights.module.js'),
		});
		await testDb.init();
		db = Container.get(DataSource);
		step = Container.get(InsightsFoldStep);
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

	it('writes a full claim of distinct hours without exceeding database parameter limits', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const rows = Array.from({ length: 5000 }, (_, hour) =>
			ledgerRow({
				entityId: workflow.id,
				projectId: project.id,
				occurredAt: new Date(Date.UTC(2026, 0, 1, hour)),
			}),
		);

		await fold(...rows);

		expect(await db.manager.count(InsightsMetadata)).toBe(1);
		expect(await db.manager.count(InsightsByPeriod)).toBe(20_000);
	});

	it('adds residual raw data and separate folds to the same UTC hour', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const run = ledgerRow({ entityId: workflow.id, projectId: project.id });
		await createRawInsightsEvent(workflow, {
			type: 'success',
			value: 5,
			timestamp: DateTime.fromISO('2026-01-02T03:15:30.123Z'),
		});

		await fold(run);
		await Container.get(InsightsByPeriodRepository).compactRawDataIntoHour(500, {});
		await fold(run);

		const buckets = await db.getRepository(InsightsByPeriod).find();
		expect(buckets).toHaveLength(4);
		expect(buckets.find((bucket) => bucket.type === 'success')).toMatchObject({
			periodStart: new Date('2026-01-02T03:00:00Z'),
			value: 7,
		});
	});

	it('keeps historical counts but does not count replays for deleted workflows', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const run = ledgerRow({ entityId: workflow.id, projectId: project.id });
		await fold(run);

		await db.manager.delete(WorkflowEntity, workflow.id);
		await fold(run);

		expect(await db.manager.find(InsightsMetadata)).toMatchObject([{ workflowId: null }]);
		const buckets = await db.manager.find(InsightsByPeriod);
		expect(buckets.find((bucket) => bucket.type === 'success')?.value).toBe(1);
	});

	it.runIf(Container.get(DatabaseConfig).type === 'postgresdb')(
		'keeps the owner role and names stable until the fold commits',
		async () => {
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);
			const run = ledgerRow({ entityId: workflow.id, projectId: project.id });
			// The second fold reuses metadata. A new foreign key would lock the parents by itself.
			await fold(run);
			const other = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await other.initialize();
			try {
				await Container.get(TransactionRunner).run({}, async (ctx) => {
					await step.fold([run], ctx);
					// A rename or role update takes a weaker lock than a delete. Other readers must still pass.
					for (const [entity, where] of [
						[WorkflowEntity, { id: workflow.id }],
						[Project, { id: project.id }],
						[SharedWorkflow, { workflowId: workflow.id, projectId: project.id }],
					] as const) {
						const lock = async (mode: 'pessimistic_read' | 'for_no_key_update') =>
							await other.transaction(
								async (manager) =>
									await manager
										.createQueryBuilder(entity, 'row')
										.where(where)
										.setLock(mode)
										.setOnLocked('nowait')
										.getOneOrFail(),
							);
						await expect(lock('pessimistic_read')).resolves.toMatchObject(where);
						await expect(lock('for_no_key_update')).rejects.toMatchObject({ code: '55P03' });
					}
				});
			} finally {
				await other.destroy();
			}
		},
	);

	it('keeps one history under the current owner when a replay follows a move and rename', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);
		const unowned = await createWorkflow();
		await shareWorkflowWithProjects(unowned, [{ project }]);
		const ambiguous = await createWorkflow({}, project);
		await shareWorkflowWithProjects(ambiguous, [
			{ project: await createTeamProject(), role: 'workflow:owner' },
		]);
		const run = ledgerRow({ entityId: workflow.id, projectId: project.id });

		await fold(
			run,
			{ ...run, projectId: null },
			{ ...run, entityId: unowned.id },
			{ ...run, entityId: ambiguous.id },
		);
		const metadata = db.getRepository(InsightsMetadata);
		const original = await metadata.findOneByOrFail({ workflowId: workflow.id });
		const current = await createTeamProject('Current owner');
		await db.manager.update(SharedWorkflow, { workflowId: workflow.id }, { projectId: current.id });
		await db.manager.update(WorkflowEntity, workflow.id, { name: 'Current workflow' });
		await fold({ ...run, occurredAt: new Date('2026-01-02T03:00:01Z') });

		expect(await metadata.find()).toMatchObject([
			{
				metaId: original.metaId,
				workflowId: workflow.id,
				workflowName: 'Current workflow',
				projectId: current.id,
				projectName: 'Current owner',
			},
		]);
		const buckets = await db.getRepository(InsightsByPeriod).find();
		expect(buckets).toHaveLength(4);
		expect(buckets).toContainEqual(
			expect.objectContaining({
				metaId: original.metaId,
				type: 'success',
				value: 2,
				periodUnit: 'hour',
				periodStart: new Date('2026-01-02T03:00:00Z'),
			}),
		);
	});
});
