import type { Logger } from '@n8n/backend-common';
import type { TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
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
const mockDataSource = { manager: entityManager };

function makeQueryBuilder(executeResult: unknown = { affected: 0 }) {
	const qb = {
		update: vi.fn().mockReturnThis(),
		set: vi.fn().mockReturnThis(),
		where: vi.fn().mockReturnThis(),
		andWhere: vi.fn().mockReturnThis(),
		setParameters: vi.fn().mockReturnThis(),
		insert: vi.fn().mockReturnThis(),
		into: vi.fn().mockReturnThis(),
		values: vi.fn().mockReturnThis(),
		orIgnore: vi.fn().mockReturnThis(),
		execute: vi.fn().mockResolvedValue(executeResult),
	};
	return qb;
}

describe('AgentTaskRunLockRepository', () => {
	let repository: AgentTaskRunLockRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repository = new AgentTaskRunLockRepository(
			mockDataSource as unknown as DataSource,
			mock<TransactionRunner>(),
		);
	});

	describe('acquire', () => {
		it('claims a new lock via insert and verifies ownership for the exact agent, task, and holder', async () => {
			vi.useFakeTimers();
			try {
				const now = new Date('2026-06-01T10:00:00.000Z');
				vi.setSystemTime(now);

				const updateQb = makeQueryBuilder({ affected: 0 });
				const insertQb = makeQueryBuilder();
				entityManager.createQueryBuilder
					.mockReturnValueOnce(updateQb as never)
					.mockReturnValueOnce(insertQb as never);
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
			const updateQb = makeQueryBuilder({ affected: 0 });
			const insertQb = makeQueryBuilder();
			entityManager.createQueryBuilder
				.mockReturnValueOnce(updateQb as never)
				.mockReturnValueOnce(insertQb as never);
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
			const updateQb = makeQueryBuilder({ affected: 1 });
			entityManager.createQueryBuilder.mockReturnValueOnce(updateQb as never);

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
				.mockResolvedValueOnce({ affected: 1 } as never)
				.mockResolvedValueOnce({ affected: 0 } as never);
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
			entityManager.delete.mockResolvedValue({ affected: 1 } as never);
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
		transactionManager.update.mockResolvedValue({ affected: 1 } as never);
		transactionManager.delete.mockResolvedValue({ affected: 1 } as never);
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
