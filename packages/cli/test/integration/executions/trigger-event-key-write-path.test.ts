import assert from 'node:assert';

import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { EventService } from '@n8n/backend-services';
import { ExecutionsConfig } from '@n8n/config';
import {
	ExecutionData,
	ExecutionEntity,
	ExecutionRepository,
	TriggerEventKey,
	TriggerEventKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { createEmptyRunExecutionData, type ExecutionStatus } from 'n8n-workflow';

import { type AdmittedRunContext, ExecutionPersistence } from '@/executions/execution-persistence';
import { admissionFor } from '@test/admission';

type TriggerEventKeyClaim = Parameters<TriggerEventKeyRepository['claim']>[0];

describe('trigger event key write path', () => {
	let executionPersistence: ExecutionPersistence;
	let workflow: Awaited<ReturnType<typeof createWorkflow>>;
	let admitted: AdmittedRunContext;

	const dataSource = () => Container.get(DataSource);

	const keyRow = async (key: string) =>
		await dataSource().getRepository(TriggerEventKey).findOneBy({ key });

	const executionRow = async (id: string) =>
		await dataSource().getRepository(ExecutionEntity).findOneBy({ id });

	const executionCount = async () =>
		await dataSource().getRepository(ExecutionEntity).count({ withDeleted: true });

	const dataCount = async () => await dataSource().getRepository(ExecutionData).count();

	const payload = () => ({
		data: createEmptyRunExecutionData(),
		workflowData: workflow,
		mode: 'trigger' as const,
		finished: false,
		status: 'new' as const,
		workflowId: workflow.id,
	});

	const claimKey = async (key: string, claim: Partial<TriggerEventKeyClaim> = {}) =>
		await Container.get(TriggerEventKeyRepository).claim(
			{ key, workflowId: workflow.id, windowSeconds: 600, ...claim },
			{},
		);

	const startRun = async (key: string, claim: Partial<TriggerEventKeyClaim> = {}) => {
		const claimed = await claimKey(key, claim);
		if (claimed.kind === 'duplicate') return claimed;
		const executionId = await executionPersistence.createForAdmittedRun(payload(), admitted, {
			triggerEventClaim: { key, claimId: claimed.claimId },
		});
		return { kind: 'created' as const, executionId };
	};

	const claimOwner = async (key: string, claim: Partial<TriggerEventKeyClaim> = {}) => {
		const result = await startRun(key, claim);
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
		admitted = { policyCleared: await admissionFor(workflow.id) };
	});

	afterEach(() => {
		Container.get(ExecutionsConfig).pruneData = true;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('claim and create', () => {
		it('creates one execution and one payload for two starts with the same key', async () => {
			const first = await startRun('key-1');
			const second = await startRun('key-1');

			expect(first).toEqual({ kind: 'created', executionId: expect.any(String) });
			expect(second).toEqual({ kind: 'duplicate', outcome: 'in-progress' });
			expect(await executionCount()).toBe(1);
			expect(await dataCount()).toBe(1);
			expect((await keyRow('key-1'))?.executionId).toBe(
				first.kind === 'created' ? first.executionId : undefined,
			);
		});

		it('does not store the key on the execution row', async () => {
			const executionId = await claimOwner('key-1');

			const row = await dataSource().getRepository(ExecutionEntity).findOneBy({ id: executionId });

			expect(row).not.toBeNull();
			expect(row?.deduplicationKey ?? null).toBeNull();
		});

		it('keeps the claim pending when the execution insert rolls back', async () => {
			const claimed = await claimKey('key-1');
			assert(claimed.kind === 'claimed');

			await expect(
				executionPersistence.createForAdmittedRun(payload(), admitted, {
					triggerEventClaim: { key: 'key-1', claimId: claimed.claimId },
					onInserted: async () => {
						throw new Error('insert failed');
					},
				}),
			).rejects.toThrow('insert failed');

			const row = await keyRow('key-1');
			expect(row?.claimId).toBe(claimed.claimId);
			expect(row?.executionId).toBeNull();
			expect(await executionCount()).toBe(0);
		});

		it('creates the run without the key when another claim took the key', async () => {
			const emit = vi.spyOn(Container.get(EventService), 'emit');
			const claimed = await claimKey('key-1');
			assert(claimed.kind === 'claimed');
			await dataSource()
				.getRepository(TriggerEventKey)
				.update({ key: 'key-1' }, { claimId: 'theirs' });

			const executionId = await executionPersistence.createForAdmittedRun(payload(), admitted, {
				triggerEventClaim: { key: 'key-1', claimId: claimed.claimId },
			});

			expect(await executionRow(executionId)).not.toBeNull();
			const row = await keyRow('key-1');
			expect(row?.claimId).toBe('theirs');
			expect(row?.executionId).toBeNull();
			expect(emit).toHaveBeenCalledWith('trigger-event-key-claim-expired', {});
			emit.mockRestore();
		});
	});

	describe('duplicate outcomes', () => {
		it('reports succeeded once the owner succeeded', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'success');

			expect(await startRun('key-1')).toEqual({
				kind: 'duplicate',
				outcome: 'succeeded',
			});
		});

		it('runs the retry of a failed owner and hands the key to the new execution', async () => {
			const ownerId = await claimOwner('key-1');
			await finish(ownerId, 'error');

			const retry = await startRun('key-1');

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

			expect(await startRun('key-1')).toEqual({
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
			const retry = await startRun('key-1');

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

			expect(await startRun('key-1')).toEqual({
				kind: 'duplicate',
				outcome: 'succeeded',
			});
		});

		it('takes over an expired row and leaves the unfinished owner row in place', async () => {
			const ownerId = await claimOwner('key-1');
			await dataSource()
				.getRepository(TriggerEventKey)
				.update({ key: 'key-1' }, { expiresAt: new Date(Date.now() - 60_000) });

			expect(await startRun('key-1')).toEqual({
				kind: 'created',
				executionId: expect.any(String),
			});
			expect((await executionRow(ownerId))?.status).toBe('new');
			expect(await executionCount()).toBe(2);
		});

		it.each([
			{
				accepted: ['success', 'canceled'] as ExecutionStatus[],
				expected: { kind: 'duplicate', outcome: 'succeeded' },
			},
			{
				accepted: undefined,
				expected: { kind: 'created', executionId: expect.any(String) },
			},
		])(
			'resolves a canceled owner by acceptedStatuses $accepted',
			async ({ accepted, expected }) => {
				const claim = { acceptedStatuses: accepted };
				const ownerId = await claimOwner('key-1', claim);
				await finish(ownerId, 'canceled');

				expect(await startRun('key-1', claim)).toEqual(expected);
			},
		);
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
			const created = await executionPersistence.createForAdmittedRun(
				{
					data: createEmptyRunExecutionData(),
					workflowData: workflow,
					mode: 'trigger',
					finished: false,
					status: 'new',
					workflowId: workflow.id,
				},
				admitted,
			);

			const result = await executionPersistence.saveExecutionOutcome(created, outcome());

			expect(result).toEqual({ updated: true, ended: true });
			expect(await dataSource().getRepository(TriggerEventKey).count()).toBe(0);
		});
	});
});
