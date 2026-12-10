import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import {
	TransactionRunner,
	WorkflowTriggerRegistration,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

describe('WorkflowTriggerRegistrationRepository', () => {
	let repository: WorkflowTriggerRegistrationRepository;
	let txRunner: TransactionRunner;
	let dataSource: DataSource;
	let workflowId: string;
	let otherWorkflowId: string;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(WorkflowTriggerRegistrationRepository);
		txRunner = Container.get(TransactionRunner);
		dataSource = Container.get(DataSource);
		({ id: workflowId } = await createWorkflow());
		({ id: otherWorkflowId } = await createWorkflow());
	});

	beforeEach(async () => {
		await testDb.truncate(['WorkflowTriggerRegistration']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const upsert = async (
		id: string,
		versionId: string,
		registrations: Array<{ nodeId: string; registrationId: string }>,
	) =>
		await txRunner.run(
			{},
			async (ctx) => await repository.upsertRegistrations(id, versionId, registrations, ctx),
		);

	const remove = async (id: string, nodeIds: string[]) =>
		await txRunner.run({}, async (ctx) => await repository.deleteRegistrations(id, nodeIds, ctx));

	const entry = (nodeId: string) => ({ nodeId, registrationId: randomUUID() });

	describe('upsertRegistrations', () => {
		it('inserts the registrations and returns them', async () => {
			const a = entry('node-a');
			const b = entry('node-b');

			const rows = await upsert(workflowId, 'v1', [a, b]);

			expect(rows).toHaveLength(2);
			expect(rows).toEqual(
				expect.arrayContaining([
					{
						workflowId,
						nodeId: 'node-a',
						registrationId: a.registrationId,
						versionId: 'v1',
						replicaCount: 1,
					},
					{
						workflowId,
						nodeId: 'node-b',
						registrationId: b.registrationId,
						versionId: 'v1',
						replicaCount: 1,
					},
				]),
			);
		});

		it('replaces registrationId and versionId but keeps replicaCount and createdAt', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			await dataSource
				.getRepository(WorkflowTriggerRegistration)
				.update({ workflowId, nodeId: 'node-a' }, { replicaCount: 3 });
			const before = await dataSource
				.getRepository(WorkflowTriggerRegistration)
				.findOneByOrFail({ workflowId, nodeId: 'node-a' });
			const next = entry('node-a');

			const rows = await upsert(workflowId, 'v2', [next]);

			expect(rows).toEqual([
				{
					workflowId,
					nodeId: 'node-a',
					registrationId: next.registrationId,
					versionId: 'v2',
					replicaCount: 3,
				},
			]);
			const after = await dataSource
				.getRepository(WorkflowTriggerRegistration)
				.findOneByOrFail({ workflowId, nodeId: 'node-a' });
			expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
		});

		it('does not touch the same node id in another workflow', async () => {
			const other = entry('node-a');
			await upsert(otherWorkflowId, 'v1', [other]);

			await upsert(workflowId, 'v2', [entry('node-a')]);

			expect(await repository.findByWorkflowIds([otherWorkflowId])).toEqual([
				{
					workflowId: otherWorkflowId,
					nodeId: 'node-a',
					registrationId: other.registrationId,
					versionId: 'v1',
					replicaCount: 1,
				},
			]);
		});

		it('moves updatedAt forward when it replaces a row', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			const table = dataSource.getRepository(WorkflowTriggerRegistration);
			const past = new Date(Date.now() - 60_000);
			await table.update({ workflowId, nodeId: 'node-a' }, { updatedAt: past });

			await upsert(workflowId, 'v2', [entry('node-a')]);

			const after = await table.findOneByOrFail({ workflowId, nodeId: 'node-a' });
			expect(after.updatedAt.getTime()).toBeGreaterThan(past.getTime());
		});
	});

	describe('deleteRegistrations', () => {
		it('returns only the rows it removed and ignores unknown ids', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b')]);

			const removed = await remove(workflowId, ['node-a', 'unknown']);

			expect(removed.map((row) => row.nodeId)).toEqual(['node-a']);
			expect(await repository.findNodeIds(workflowId)).toEqual(['node-b']);
		});

		it('keeps the other nodes and the same node ids of other workflows', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b'), entry('node-c')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-a')]);

			const removed = await remove(workflowId, ['node-a', 'node-b']);

			expect(removed.map((row) => row.nodeId).sort()).toEqual(['node-a', 'node-b']);
			expect(await repository.findNodeIds(workflowId)).toEqual(['node-c']);
			expect(await repository.findNodeIds(otherWorkflowId)).toEqual(['node-a']);
		});
	});

	describe('findNodeIds', () => {
		it('returns the node ids of its own workflow only', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-c')]);

			expect((await repository.findNodeIds(workflowId)).sort()).toEqual(['node-a', 'node-b']);
			expect(await repository.findNodeIds(otherWorkflowId)).toEqual(['node-c']);
		});
	});

	describe('findByWorkflowIds', () => {
		it('returns the rows of the given workflows', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-b')]);

			const rows = await repository.findByWorkflowIds([workflowId]);

			expect(rows.map((row) => row.nodeId)).toEqual(['node-a']);
			expect(await repository.findByWorkflowIds([workflowId, otherWorkflowId])).toHaveLength(2);
		});
	});

	describe('pageAfter', () => {
		it('returns every row once, in order, across pages and workflows', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b'), entry('node-c')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-a'), entry('node-b')]);

			const seen: Array<{ workflowId: string; nodeId: string }> = [];
			let after: { workflowId: string; nodeId: string } | undefined;
			for (;;) {
				const page = await repository.pageAfter(after, 2);
				if (page.length === 0) break;
				seen.push(...page.map(({ workflowId: w, nodeId }) => ({ workflowId: w, nodeId })));
				after = seen[seen.length - 1];
			}

			const expected = [
				{ workflowId, nodeId: 'node-a' },
				{ workflowId, nodeId: 'node-b' },
				{ workflowId, nodeId: 'node-c' },
				{ workflowId: otherWorkflowId, nodeId: 'node-a' },
				{ workflowId: otherWorkflowId, nodeId: 'node-b' },
			].sort((x, y) =>
				x.workflowId === y.workflowId
					? x.nodeId.localeCompare(y.nodeId)
					: x.workflowId < y.workflowId
						? -1
						: 1,
			);
			expect(seen).toEqual(expected);
		});
	});
});
