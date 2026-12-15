import type { Logger } from '@n8n/backend-common';
import type { TransactionRunner } from '@n8n/db';
import type {
	DataSource,
	EntityManager,
	InsertQueryBuilder,
	InsertResult,
	SelectQueryBuilder,
	UpdateQueryBuilder,
} from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { AgentTaskRunLock } from '../entities/agent-task-run-lock.entity';
import { AgentTaskRunLockRepository } from '../repositories/agent-task-run-lock.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const entityManager = mockEntityManager(AgentTaskRunLock);
const mockDataSource = entityManager.connection;

function makeUpdateQueryBuilder(affected = 0) {
	const selectQb = mock<SelectQueryBuilder<AgentTaskRunLock>>();
	const updateQb = mock<UpdateQueryBuilder<AgentTaskRunLock>>();
	selectQb.update.mockReturnValue(updateQb);
	updateQb.set.mockReturnThis();
	updateQb.where.mockReturnThis();
	updateQb.andWhere.mockReturnThis();
	updateQb.setParameters.mockReturnThis();
	updateQb.execute.mockResolvedValue({ generatedMaps: [], raw: [], affected });
	return { selectQb, updateQb };
}

function makeInsertQueryBuilder() {
	const selectQb = mock<SelectQueryBuilder<AgentTaskRunLock>>();
	const insertQb = mock<InsertQueryBuilder<AgentTaskRunLock>>();
	selectQb.insert.mockReturnValue(insertQb);
	insertQb.into.mockReturnThis();
	insertQb.values.mockReturnThis();
	insertQb.orIgnore.mockReturnThis();
	insertQb.execute.mockResolvedValue(mock<InsertResult>());
	return { selectQb, insertQb };
}

describe('AgentTaskRunLockRepository', () => {
	let repository: AgentTaskRunLockRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repository = new AgentTaskRunLockRepository(mockDataSource, mock<TransactionRunner>());
	});

	describe('acquire', () => {
		it('claims a new lock via insert and verifies ownership for the exact agent, task, and holder', async () => {
			vi.useFakeTimers();
			try {
				const now = new Date('2026-06-01T10:00:00.000Z');
				vi.setSystemTime(now);

				const { selectQb: updateSelectQb } = makeUpdateQueryBuilder(0);
				const { selectQb: insertSelectQb, insertQb } = makeInsertQueryBuilder();
				entityManager.createQueryBuilder
					.mockReturnValueOnce(updateSelectQb)
					.mockReturnValueOnce(insertSelectQb);
				entityManager.findOneBy.mockResolvedValue({
					agentId: 'agent-1',
					taskId: 'task-1',
					holderId: 'holder-1',
					heldUntil: new Date('2026-06-01T10:05:00.000Z'),
				} as AgentTaskRunLock);

				const handle = await repository.acquire(
					'agent-1',
					'task-1',
					{ holderId: 'holder-1', ttlMs: 300_000 },
					{},
				);

				expect(handle).toEqual({
					agentId: 'agent-1',
					taskId: 'task-1',
					holderId: 'holder-1',
					heldUntil: new Date('2026-06-01T10:05:00.000Z'),
				});
				expect(insertQb.into).toHaveBeenCalledWith(AgentTaskRunLock);
				expect(insertQb.values).toHaveBeenCalledWith({
					agentId: 'agent-1',
					taskId: 'task-1',
					holderId: 'holder-1',
					heldUntil: new Date('2026-06-01T10:05:00.000Z'),
				});
				expect(insertQb.orIgnore).toHaveBeenCalled();
				expect(entityManager.findOneBy).toHaveBeenCalledWith(AgentTaskRunLock, {
					agentId: 'agent-1',
					taskId: 'task-1',
					holderId: 'holder-1',
				});
			} finally {
				vi.useRealTimers();
			}
		});

		it('returns null when another holder won the lock', async () => {
			const { selectQb: updateSelectQb } = makeUpdateQueryBuilder(0);
			const { selectQb: insertSelectQb } = makeInsertQueryBuilder();
			entityManager.createQueryBuilder
				.mockReturnValueOnce(updateSelectQb)
				.mockReturnValueOnce(insertSelectQb);
			entityManager.findOneBy.mockResolvedValue(null);

			const handle = await repository.acquire(
				'agent-1',
				'task-1',
				{ holderId: 'holder-2', ttlMs: 300_000 },
				{},
			);

			expect(handle).toBeNull();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(AgentTaskRunLock, {
				agentId: 'agent-1',
				taskId: 'task-1',
				holderId: 'holder-2',
			});
		});

		it('reclaims an expired or already-owned lock without inserting', async () => {
			const { selectQb: updateSelectQb } = makeUpdateQueryBuilder(1);
			entityManager.createQueryBuilder.mockReturnValueOnce(updateSelectQb);

			const handle = await repository.acquire(
				'agent-1',
				'task-1',
				{ holderId: 'holder-1', ttlMs: 300_000 },
				{},
			);

			expect(handle).toEqual({
				agentId: 'agent-1',
				taskId: 'task-1',
				holderId: 'holder-1',
				heldUntil: expect.any(Date),
			});
			expect(entityManager.createQueryBuilder).toHaveBeenCalledTimes(1);
			expect(entityManager.findOneBy).not.toHaveBeenCalled();
		});
	});

	describe('renew', () => {
		it('extends heldUntil only for the matching holder and reports whether the row was updated', async () => {
			entityManager.update
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 1 })
				.mockResolvedValueOnce({ generatedMaps: [], raw: [], affected: 0 });
			const handle = {
				agentId: 'agent-1',
				taskId: 'task-1',
				holderId: 'holder-1',
				heldUntil: new Date('2026-06-01T10:05:00.000Z'),
			};

			await expect(repository.renew(handle, 300_000, {})).resolves.toBe(true);
			await expect(repository.renew(handle, 300_000, {})).resolves.toBe(false);

			expect(entityManager.update).toHaveBeenCalledWith(
				AgentTaskRunLock,
				{
					agentId: 'agent-1',
					taskId: 'task-1',
					holderId: 'holder-1',
				},
				{ heldUntil: expect.any(Date) },
			);
		});
	});

	describe('release', () => {
		it('deletes only the lock owned by the matching holder', async () => {
			entityManager.delete.mockResolvedValue({ raw: [], affected: 1 });
			const handle = {
				agentId: 'agent-1',
				taskId: 'task-1',
				holderId: 'holder-1',
				heldUntil: new Date('2026-06-01T10:05:00.000Z'),
			};

			await repository.release(handle, {});

			expect(entityManager.delete).toHaveBeenCalledWith(AgentTaskRunLock, {
				agentId: 'agent-1',
				taskId: 'task-1',
				holderId: 'holder-1',
			});
		});
	});

	it('uses the active transaction manager from OperationContext', async () => {
		const transactionManager = mock<EntityManager>();
		transactionManager.update.mockResolvedValue({ generatedMaps: [], raw: [], affected: 1 });
		transactionManager.delete.mockResolvedValue({ raw: [], affected: 1 });
		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(transactionManager),
		);
		const dataSource = mock<DataSource>();
		Object.assign(dataSource, { manager: entityManager, transaction });
		const runner = new TypeOrmTransactionRunner(dataSource, mock<Logger>());
		repository = new AgentTaskRunLockRepository(dataSource, runner);
		const handle = {
			agentId: 'agent-1',
			taskId: 'task-1',
			holderId: 'holder-1',
			heldUntil: new Date('2026-06-01T10:05:00.000Z'),
		};

		await runner.run({}, async (ctx) => {
			await expect(repository.renew(handle, 300_000, ctx)).resolves.toBe(true);
			await repository.release(handle, ctx);
		});

		expect(transactionManager.update).toHaveBeenCalledTimes(1);
		expect(transactionManager.delete).toHaveBeenCalledTimes(1);
		expect(entityManager.update).not.toHaveBeenCalled();
		expect(entityManager.delete).not.toHaveBeenCalled();
	});
});
