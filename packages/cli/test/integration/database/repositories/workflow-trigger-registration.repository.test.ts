import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import {
	TransactionRunner,
	WorkflowTriggerRegistration,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

describe('WorkflowTriggerRegistrationRepository', () => {
	let repository: WorkflowTriggerRegistrationRepository;
	let txRunner: TransactionRunner;
	let table: Repository<WorkflowTriggerRegistration>;
	let workflowId: string;
	let otherWorkflowId: string;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(WorkflowTriggerRegistrationRepository);
		txRunner = Container.get(TransactionRunner);
		table = Container.get(DataSource).getRepository(WorkflowTriggerRegistration);
		({ id: workflowId } = await createWorkflow({ id: 'wf-trigger-reg-a' }));
		({ id: otherWorkflowId } = await createWorkflow({ id: 'wf-trigger-reg-b' }));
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

		it('replaces registrationId and versionId, keeps replicaCount and createdAt, and moves updatedAt forward', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			const past = new Date(Date.now() - 60_000);
			await table.update({ workflowId, nodeId: 'node-a' }, { replicaCount: 3, updatedAt: past });
			const before = await table.findOneByOrFail({ workflowId, nodeId: 'node-a' });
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
			const after = await table.findOneByOrFail({ workflowId, nodeId: 'node-a' });
			expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
			expect(after.updatedAt.getTime()).toBeGreaterThan(past.getTime());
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
	});

	describe('deleteRegistrations', () => {
		it('returns only the rows it removed, ignores unknown ids, and keeps the same node ids of other workflows', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b'), entry('node-c')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-a')]);

			const removed = await remove(workflowId, ['node-a', 'node-b', 'unknown']);

			expect(removed.map((row) => row.nodeId).sort()).toEqual(['node-a', 'node-b']);
			expect(await repository.findNodeIds(workflowId)).toEqual(['node-c']);
			expect(await repository.findNodeIds(otherWorkflowId)).toEqual(['node-a']);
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

	describe('findByPositions', () => {
		it('returns nothing for no positions', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);

			expect(await repository.findByPositions([])).toEqual([]);
		});

		it('returns only the rows at the given positions', async () => {
			await upsert(workflowId, 'v1', [entry('node-a'), entry('node-b')]);
			await upsert(otherWorkflowId, 'v1', [entry('node-a'), entry('node-b')]);

			const rows = await repository.findByPositions([
				{ workflowId, nodeId: 'node-a' },
				{ workflowId: otherWorkflowId, nodeId: 'node-b' },
				{ workflowId, nodeId: 'node-missing' },
			]);

			expect(rows.map(({ workflowId: w, nodeId }) => [w, nodeId]).sort()).toEqual(
				[
					[workflowId, 'node-a'],
					[otherWorkflowId, 'node-b'],
				].sort(),
			);
		});
		it('finds rows among more positions than one query holds', async () => {
			await upsert(workflowId, 'v1', [entry('node-a')]);
			const missing = Array.from({ length: 1500 }, (_, i) => ({ workflowId, nodeId: `node-${i}` }));

			const rows = await repository.findByPositions([...missing, { workflowId, nodeId: 'node-a' }]);

			expect(rows.map((row) => row.nodeId)).toEqual(['node-a']);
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

			expect(seen).toEqual([
				{ workflowId, nodeId: 'node-a' },
				{ workflowId, nodeId: 'node-b' },
				{ workflowId, nodeId: 'node-c' },
				{ workflowId: otherWorkflowId, nodeId: 'node-a' },
				{ workflowId: otherWorkflowId, nodeId: 'node-b' },
			]);
		});
	});

	describe('findByRegistrationId', () => {
		it('returns the row of a registration id and null for an unknown one', async () => {
			const a = entry('node-a');
			await upsert(workflowId, 'v1', [a, entry('node-b')]);

			expect(await repository.findByRegistrationId(a.registrationId)).toEqual({
				workflowId,
				nodeId: 'node-a',
				registrationId: a.registrationId,
				versionId: 'v1',
				replicaCount: 1,
			});
			expect(await repository.findByRegistrationId(randomUUID())).toBeNull();
		});

		it('returns null for the old registration id after the node registers again', async () => {
			const first = entry('node-a');
			const second = entry('node-a');
			await upsert(workflowId, 'v1', [first]);
			await upsert(workflowId, 'v2', [second]);

			expect(await repository.findByRegistrationId(first.registrationId)).toBeNull();
			expect(await repository.findByRegistrationId(second.registrationId)).toEqual(
				expect.objectContaining({ nodeId: 'node-a', versionId: 'v2' }),
			);
		});
	});
});
