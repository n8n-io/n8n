import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { InsightsMetadata } from '../insights-metadata.entity';
import { InsightsMetadataRepository } from '../insights-metadata.repository';

let insightsMetadataTable: Repository<InsightsMetadata>;
let insightsMetadataRepository: InsightsMetadataRepository;

beforeAll(async () => {
	await testModules.loadModules(['insights'], {
		insights: async () => await import('../insights.module.js'),
	});
	await testDb.init();
	insightsMetadataTable = Container.get(DataSource).getRepository(InsightsMetadata);
	insightsMetadataRepository = Container.get(InsightsMetadataRepository);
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

const createMetadataRow = (
	workflowId: string,
	workflowName: string,
	projectId: string,
	projectName: string,
) => {
	const row = new InsightsMetadata();
	row.workflowId = workflowId;
	row.workflowName = workflowName;
	row.projectId = projectId;
	row.projectName = projectName;
	return row;
};

describe('InsightsMetadataRepository', () => {
	test('upserts workflow metadata, updates existing rows on conflict, and skips empty input', async () => {
		const project = await createTeamProject('Initial Project');
		const workflow = await createWorkflow({ name: 'Initial Workflow' }, project);

		await insightsMetadataRepository.upsertWorkflowMetadata([], {});
		await expect(insightsMetadataTable.count()).resolves.toBe(0);

		await insightsMetadataRepository.upsertWorkflowMetadata(
			[createMetadataRow(workflow.id, 'Initial Workflow', project.id, 'Initial Project')],
			{},
		);

		const created = await insightsMetadataRepository.findByWorkflowId(workflow.id, {});
		expect(created).toMatchObject({
			workflowId: workflow.id,
			workflowName: 'Initial Workflow',
			projectId: project.id,
			projectName: 'Initial Project',
		});

		await insightsMetadataRepository.upsertWorkflowMetadata(
			[createMetadataRow(workflow.id, 'Renamed Workflow', project.id, 'Renamed Project')],
			{},
		);

		const updated = await insightsMetadataRepository.findByWorkflowId(workflow.id, {});
		expect(updated).toMatchObject({
			metaId: created?.metaId,
			workflowId: workflow.id,
			workflowName: 'Renamed Workflow',
			projectId: project.id,
			projectName: 'Renamed Project',
		});
		await expect(insightsMetadataTable.count()).resolves.toBe(1);
	});

	test('finds metadata by workflow id list and returns empty array for empty input', async () => {
		const project = await createTeamProject('Project');
		const workflowA = await createWorkflow({ name: 'Workflow A' }, project);
		const workflowB = await createWorkflow({ name: 'Workflow B' }, project);

		await insightsMetadataRepository.upsertWorkflowMetadata(
			[
				createMetadataRow(workflowA.id, workflowA.name, project.id, project.name),
				createMetadataRow(workflowB.id, workflowB.name, project.id, project.name),
			],
			{},
		);

		await expect(insightsMetadataRepository.findByWorkflowIds([], {})).resolves.toEqual([]);
		await expect(
			insightsMetadataRepository.findByWorkflowId('missing-workflow-id', {}),
		).resolves.toBeNull();

		const found = await insightsMetadataRepository.findByWorkflowIds([workflowA.id], {});
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			workflowId: workflowA.id,
			workflowName: workflowA.name,
			projectId: project.id,
			projectName: project.name,
		});
	});

	test('reads and writes inside an active transaction', async () => {
		const project = await createTeamProject('Tx Project');
		const workflowA = await createWorkflow({ name: 'Tx Workflow A' }, project);
		const workflowB = await createWorkflow({ name: 'Tx Workflow B' }, project);
		const transactionRunner = Container.get(TransactionRunner);

		await transactionRunner.run({}, async (ctx) => {
			await insightsMetadataRepository.upsertWorkflowMetadata(
				[createMetadataRow(workflowA.id, workflowA.name, project.id, project.name)],
				ctx,
			);
			const saved = await insightsMetadataRepository.saveFixtureMetadata(
				createMetadataRow(workflowB.id, workflowB.name, project.id, project.name),
				ctx,
			);
			expect(saved.metaId).toBeGreaterThan(0);

			const single = await insightsMetadataRepository.findByWorkflowId(workflowA.id, ctx);
			expect(single?.workflowName).toBe('Tx Workflow A');

			const rows = await insightsMetadataRepository.findByWorkflowIds(
				[workflowA.id, workflowB.id],
				ctx,
			);
			expect(rows).toHaveLength(2);
			expect(rows.map((row) => row.workflowId).sort()).toEqual([workflowA.id, workflowB.id].sort());
		});
	});

	test('rolls back writes when the transaction throws', async () => {
		const project = await createTeamProject('Rollback Project');
		const workflowA = await createWorkflow({ name: 'Rollback A' }, project);
		const workflowB = await createWorkflow({ name: 'Rollback B' }, project);
		const transactionRunner = Container.get(TransactionRunner);

		await expect(
			transactionRunner.run({}, async (ctx) => {
				await insightsMetadataRepository.upsertWorkflowMetadata(
					[createMetadataRow(workflowA.id, workflowA.name, project.id, project.name)],
					ctx,
				);
				await insightsMetadataRepository.saveFixtureMetadata(
					createMetadataRow(workflowB.id, workflowB.name, project.id, project.name),
					ctx,
				);
				throw new Error('rollback');
			}),
		).rejects.toThrow('rollback');

		await expect(insightsMetadataTable.count()).resolves.toBe(0);
	});
});
