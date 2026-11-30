import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { ExecutionsConfig } from '@n8n/config';
import {
	ExecutionData,
	ExecutionEntity,
	ExecutionRepository,
	TriggerEventKey,
	TriggerEventKeyRepository,
	type KeyedCreateExecutionPayload,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { createEmptyRunExecutionData, type ExecutionStatus } from 'n8n-workflow';

import { ExecutionPersistence } from '@/executions/execution-persistence';

describe('trigger event key write path', () => {
	let executionPersistence: ExecutionPersistence;
	let workflow: Awaited<ReturnType<typeof createWorkflow>>;

	const dataSource = () => Container.get(DataSource);

	const keyRow = async (key: string) =>
		await dataSource().getRepository(TriggerEventKey).findOneBy({ key });

	const executionRow = async (id: string) =>
		await dataSource().getRepository(ExecutionEntity).findOneBy({ id });

	const executionCount = async () =>
		await dataSource().getRepository(ExecutionEntity).count({ withDeleted: true });

	const dataCount = async () => await dataSource().getRepository(ExecutionData).count();

	const keyedPayload = (
		key: string,
		claim: Partial<KeyedCreateExecutionPayload['triggerEventKey']> = {},
	): KeyedCreateExecutionPayload => ({
		data: createEmptyRunExecutionData(),
		workflowData: workflow,
		mode: 'trigger',
		finished: false,
		status: 'new',
		workflowId: workflow.id,
		triggerEventKey: { key, workflowId: workflow.id, windowSeconds: 600, ...claim },
	});

	const claimOwner = async (
		key: string,
		claim: Partial<KeyedCreateExecutionPayload['triggerEventKey']> = {},
	) => {
		const result = await executionPersistence.create(keyedPayload(key, claim));
		if (result.kind !== 'created') throw new Error('expected the key to be claimed');
		return result.executionId;
	};

	const finish = async (executionId: string, status: ExecutionStatus) =>
		await executionPersistence.saveExecutionOutcome(executionId, {
			status,
			finished: status === 'success',
			stoppedAt: new Date(),
		});

	const expireSoon = async (key: string) =>
		await dataSource()
			.getRepository(TriggerEventKey)
			.update({ key }, { expiresAt: new Date(Date.now() + 1000) });

	beforeAll(async () => {
		await testDb.init();
		executionPersistence = Container.get(ExecutionPersistence);
	});

	beforeEach(async () => {
		await testDb.truncate(['TriggerEventKey', 'ExecutionEntity', 'WorkflowEntity']);
		workflow = await createWorkflow();
	});

	afterEach(() => {
		Container.get(ExecutionsConfig).pruneData = true;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('claim and create', () => {
		it('creates one execution for two creates with the same key', async () => {
			const first = await executionPersistence.create(keyedPayload('key-1'));
			const second = await executionPersistence.create(keyedPayload('key-1'));

			expect(first).toEqual({ kind: 'created', executionId: expect.any(String) });
			expect(second).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
			expect(await executionCount()).toBe(1);
			expect((await keyRow('key-1'))?.executionId).toBe(
				first.kind === 'created' ? first.executionId : undefined,
			);
		});

		it('writes no execution and no payload for a duplicate', async () => {
			await claimOwner('key-1');
			const executionsBefore = await executionCount();
			const dataBefore = await dataCount();

			await executionPersistence.create(keyedPayload('key-1'));

			expect(await executionCount()).toBe(executionsBefore);
			expect(await dataCount()).toBe(dataBefore);
		});

		it('does not store the key on the execution row', async () => {
			const executionId = await claimOwner('key-1');

			const row = await dataSource().getRepository(ExecutionEntity).findOneBy({ id: executionId });

			expect(row).not.toBeNull();
			expect(row?.deduplicationKey ?? null).toBeNull();
		});

		it('leaves no key row when the execution insert fails after the claim', async () => {
			const failing = { ...keyedPayload('key-1'), workflowId: 'missing-workflow' };

			await expect(executionPersistence.create(failing)).rejects.toThrow();

			expect(await keyRow('key-1')).toBeNull();
			expect(await executionCount()).toBe(0);
			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'created',
				executionId: expect.any(String),
			});
		});
	});

	describe('tombstone reclaim', () => {
		it('keeps the unfinished owner row when its expired key is taken over', async () => {
			const ownerId = await claimOwner('key-1');
			await dataSource()
				.getRepository(TriggerEventKey)
				.update({ key: 'key-1' }, { expiresAt: new Date(Date.now() - 60_000) });

			const retry = await executionPersistence.create(keyedPayload('key-1'));

			expect(retry).toEqual({ kind: 'created', executionId: expect.any(String) });
			expect((await executionRow(ownerId))?.status).toBe('new');
			expect(await executionCount()).toBe(2);
		});
	});

	describe('duplicate outcomes', () => {
		it('reports in-progress while the owner is unfinished', async () => {
			await claimOwner('key-1');

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'duplicate',
				outcome: 'in-progress',
			});
		});

		it('reports succeeded once the owner succeeded', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'success');

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'duplicate',
				outcome: 'succeeded',
			});
		});

		it('runs the retry of a failed owner and hands the key to the new execution', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'error');

			const retry = await executionPersistence.create(keyedPayload('key-1'));

			expect(retry).toEqual({ kind: 'created', executionId: expect.any(String) });
			const row = await keyRow('key-1');
			expect(row?.executionId).toBe(retry.kind === 'created' ? retry.executionId : undefined);
			expect(row?.executionId).not.toBe(ownerId);
			expect(row?.status ?? null).toBeNull();
			expect(await executionRow(ownerId)).not.toBeNull();
			expect(await executionCount()).toBe(2);
		});

		it('takes over from a crashed owner', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'crashed');

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'created',
				executionId: expect.any(String),
			});
			expect(await executionRow(ownerId)).not.toBeNull();
			expect(await executionCount()).toBe(2);
		});

		it('takes over from an owner marked crashed by the crash sweep', async () => {
			const ownerId = await claimOwner('key-1');
			await Container.get(ExecutionRepository).markAsCrashed(ownerId);

			expect((await keyRow('key-1'))?.status ?? null).toBeNull();
			const retry = await executionPersistence.create(keyedPayload('key-1'));

			expect(retry).toEqual({ kind: 'created', executionId: expect.any(String) });
			expect((await keyRow('key-1'))?.executionId).toBe(
				retry.kind === 'created' ? retry.executionId : undefined,
			);
			expect(await executionRow(ownerId)).not.toBeNull();
			expect(await executionCount()).toBe(2);
		});

		it('reports succeeded when the owner row was hard-deleted after it succeeded', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'success');
			await executionPersistence.hardDelete({
				workflowId: workflow.id,
				executionId: ownerId,
				storedAt: 'db',
			});

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'duplicate',
				outcome: 'succeeded',
			});
		});

		it('takes over from an expired row', async () => {
			const ownerId = await claimOwner('key-1');
			await dataSource()
				.getRepository(TriggerEventKey)
				.update({ key: 'key-1' }, { expiresAt: new Date(Date.now() - 60_000) });

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'created',
				executionId: expect.any(String),
			});
			expect(await executionRow(ownerId)).not.toBeNull();
			expect(await executionCount()).toBe(2);
		});

		it('treats a canceled owner as succeeded when canceled is accepted', async () => {
			const claim = { acceptedStatuses: ['success', 'canceled'] as ExecutionStatus[] };
			const ownerId = await claimOwner('key-1', claim);
			await finish(ownerId, 'canceled');

			expect(await executionPersistence.create(keyedPayload('key-1', claim))).toEqual({
				kind: 'duplicate',
				outcome: 'succeeded',
			});
		});

		it('runs again after a canceled owner when canceled is not accepted', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'canceled');

			expect(await executionPersistence.create(keyedPayload('key-1'))).toEqual({
				kind: 'created',
				executionId: expect.any(String),
			});
		});
	});

	describe('outcome on the key row', () => {
		const outcome = () => ({ status: 'success' as const, finished: true, stoppedAt: new Date() });
		const target = (executionId: string) => ({
			workflowId: workflow.id,
			executionId,
			storedAt: 'db' as const,
		});

		const callers: Array<[string, (executionId: string) => Promise<unknown>, boolean?]> = [
			[
				'a saved run with data',
				async (executionId) =>
					await executionPersistence.saveExecutionOutcome(executionId, {
						...outcome(),
						data: createEmptyRunExecutionData(),
						workflowData: workflow,
					}),
			],
			[
				'a saved run without data',
				async (executionId) =>
					await executionPersistence.saveExecutionOutcome(executionId, outcome()),
			],
			[
				'an unsaved run kept for pruning',
				async (executionId) =>
					await executionPersistence.deleteInFlightExecution(target(executionId), outcome()),
			],
			[
				'an unsaved run deleted at once',
				async (executionId) =>
					await executionPersistence.deleteInFlightExecution(target(executionId), outcome()),
				false,
			],
			[
				'a soft-deleted run',
				async (executionId) =>
					await executionPersistence.softDeleteWithOutcome(executionId, outcome()),
			],
		];

		it.each(callers)(
			'records the final status and renews the window for %s',
			async (_name, end, pruneData = true) => {
				Container.get(ExecutionsConfig).pruneData = pruneData;
				const ownerId = await claimOwner('key-1', { windowSeconds: 600 });
				await expireSoon('key-1');

				await end(ownerId);

				const row = await keyRow('key-1');
				expect(row?.status).toBe('success');
				expect(row?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 300_000);
			},
		);

		it('leaves the key row untouched when the write did not end the run', async () => {
			const ownerId = await claimOwner('key-1');
			await Container.get(ExecutionRepository).markAsCrashed(ownerId);

			const result = await finish(ownerId, 'success');

			expect(result.ended).toBe(false);
			expect((await keyRow('key-1'))?.status ?? null).toBeNull();
		});

		it('rolls back the final status when recording the outcome fails', async () => {
			const ownerId = await claimOwner('key-1');
			const setOutcome = vi
				.spyOn(Container.get(TriggerEventKeyRepository), 'setOutcome')
				.mockRejectedValueOnce(new Error('outcome write failed'));

			await expect(finish(ownerId, 'success')).rejects.toThrow('outcome write failed');
			setOutcome.mockRestore();

			expect((await executionRow(ownerId))?.status).toBe('new');
			expect((await keyRow('key-1'))?.status ?? null).toBeNull();
		});

		it('leaves an unkeyed run unaffected', async () => {
			const created = await executionPersistence.create({
				data: createEmptyRunExecutionData(),
				workflowData: workflow,
				mode: 'trigger',
				finished: false,
				status: 'new',
				workflowId: workflow.id,
			});

			const result = await executionPersistence.saveExecutionOutcome(created, outcome());

			expect(result).toEqual({ updated: true, ended: true });
			expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(0);
		});
	});
});
