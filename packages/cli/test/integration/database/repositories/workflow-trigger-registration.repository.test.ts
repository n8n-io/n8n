import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import {
	TransactionRunner,
	WorkflowRepository,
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

		it('returns an empty list for no registrations', async () => {
			expect(await upsert(workflowId, 'v1', [])).toEqual([]);
		});

		it('inserts new nodes and replaces existing ones in one call', async () => {
			const existing = entry('node-a');
			await upsert(workflowId, 'v1', [existing]);
			await dataSource
				.getRepository(WorkflowTriggerRegistration)
				.update({ workflowId, nodeId: 'node-a' }, { replicaCount: 4 });
			const replacement = entry('node-a');
			const added = entry('node-b');

			const rows = await upsert(workflowId, 'v2', [replacement, added]);

			expect(rows).toHaveLength(2);
			expect(rows).toEqual(
				expect.arrayContaining([
					{
						workflowId,
						nodeId: 'node-a',
						registrationId: replacement.registrationId,
						versionId: 'v2',
						replicaCount: 4,
					},
					{
						workflowId,
						nodeId: 'node-b',
						registrationId: added.registrationId,
						versionId: 'v2',
						replicaCount: 1,
					},
				]),
			);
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

		it('stores and returns every row when the batch is larger than one chunk', async () => {
			const entries = Array.from({ length: 250 }, (_, i) => entry(`node-${i}`));

			const rows = await upsert(workflowId, 'v1', entries);

			expect(rows).toHaveLength(250);
			expect(new Set(rows.map((row) => row.nodeId)).size).toBe(250);
			expect(await repository.findNodeIds(workflowId)).toHaveLength(250);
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

		it('removes and returns every row when the ids span more than one chunk', async () => {
			const ids = Array.from({ length: 600 }, (_, i) => `node-${i}`);
			await upsert(
				workflowId,
				'v1',
				ids.map((nodeId) => entry(nodeId)),
			);

			const removed = await remove(workflowId, ids);

			expect(removed).toHaveLength(600);
			expect(await repository.findNodeIds(workflowId)).toEqual([]);
		});

		it('returns an empty list for no node ids', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);

			expect(await remove(workflowId, [])).toEqual([]);
			expect(await repository.findNodeIds(workflowId)).toEqual(['node-a']);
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

		it('returns an empty list for no workflow ids', async () => {
			expect(await repository.findByWorkflowIds([])).toEqual([]);
		});

		it('finds rows of workflows on either side of a chunk boundary', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-b')]);
			const filler = Array.from({ length: 600 }, (_, i) => `missing-${i}`);
			const ids = [workflowId, ...filler, otherWorkflowId];

			const rows = await repository.findByWorkflowIds(ids);

			expect(rows.map((row) => row.nodeId).sort()).toEqual(['node-a', 'node-b']);
		});
	});

	describe('pageAfter', () => {
		it('returns an empty list for an empty table', async () => {
			expect(await repository.pageAfter(undefined, 10)).toEqual([]);
		});

		it('returns an empty list after the last row', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);

			expect(await repository.pageAfter({ workflowId, nodeId: 'node-a' }, 10)).toEqual([]);
		});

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

	describe('workflow deletion', () => {
		it('deletes the registrations with the workflow', async () => {
			const { id } = await createWorkflow();
			await upsert(id, 'v1', [entry('node-a')]);

			await Container.get(WorkflowRepository).delete({ id });

			expect(await repository.findNodeIds(id)).toEqual([]);
		});
	});
});
