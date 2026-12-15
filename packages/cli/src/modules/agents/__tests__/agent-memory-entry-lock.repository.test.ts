import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { AgentMemoryEntryLockEntity } from '../entities/agent-memory-entry-lock.entity';
import { AgentMemoryEntryLockRepository } from '../repositories/agent-memory-entry-lock.repository';

describe('AgentMemoryEntryLockRepository', () => {
	const ROOT: OperationContext = {};
	const entityManager = mockEntityManager(AgentMemoryEntryLockEntity);
	let repository: AgentMemoryEntryLockRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repository = new AgentMemoryEntryLockRepository(
			entityManager.connection,
			mock<TransactionRunner>(),
		);
	});

	describe('updateIfAvailable', () => {
		const mockUpdateQueryBuilder = (affected: number | undefined) => {
			const updateQb = mock<UpdateQueryBuilder<AgentMemoryEntryLockEntity>>();
			updateQb.set.mockReturnValue(updateQb);
			updateQb.where.mockReturnValue(updateQb);
			updateQb.andWhere.mockReturnValue(updateQb);
			updateQb.setParameters.mockReturnValue(updateQb);
			updateQb.execute.mockResolvedValue({ affected, generatedMaps: [], raw: [] });

			const qb = mock<SelectQueryBuilder<AgentMemoryEntryLockEntity>>();
			qb.update.mockReturnValue(updateQb);
			entityManager.createQueryBuilder.mockReturnValueOnce(qb);
			return { qb, updateQb };
		};

		it('claims an existing lock for the same holder or an expired lease and returns true', async () => {
			const heldUntil = new Date('2026-01-01T00:05:00.000Z');
			const now = new Date('2026-01-01T00:00:00.000Z');
			const { qb, updateQb } = mockUpdateQueryBuilder(1);

			await expect(
				repository.updateIfAvailable('agent-1', 'resource-1', 'holder-1', heldUntil, now, ROOT),
			).resolves.toBe(true);

			expect(qb.update).toHaveBeenCalledWith(AgentMemoryEntryLockEntity);
			expect(updateQb.set).toHaveBeenCalledWith({ holderId: 'holder-1', heldUntil });
			expect(updateQb.where).toHaveBeenCalledWith('"agentId" = :agentId');
			expect(updateQb.andWhere).toHaveBeenNthCalledWith(1, '"resourceId" = :resourceId');
			expect(updateQb.andWhere).toHaveBeenNthCalledWith(
				2,
				'("holderId" = :holderId OR "heldUntil" <= :now)',
			);
			expect(updateQb.setParameters).toHaveBeenCalledWith({
				agentId: 'agent-1',
				resourceId: 'resource-1',
				holderId: 'holder-1',
				now,
			});
			expect(updateQb.execute).toHaveBeenCalledOnce();
		});

		it.each([0, undefined])(
			'returns false when the conditional lock update affects %s rows',
			async (affected) => {
				mockUpdateQueryBuilder(affected);

				await expect(
					repository.updateIfAvailable(
						'agent-1',
						'resource-1',
						'holder-1',
						new Date('2026-01-01T00:05:00.000Z'),
						new Date('2026-01-01T00:00:00.000Z'),
						ROOT,
					),
				).resolves.toBe(false);
			},
		);
	});

	describe('findByAgentResourceAndHolder', () => {
		it('returns the lock matching agent, resource, and holder', async () => {
			const stored = Object.assign(new AgentMemoryEntryLockEntity(), {
				agentId: 'agent-1',
				resourceId: 'resource-1',
				holderId: 'holder-1',
				heldUntil: new Date('2026-01-01T00:05:00.000Z'),
			});
			entityManager.findOneBy.mockResolvedValueOnce(stored);

			await expect(
				repository.findByAgentResourceAndHolder('agent-1', 'resource-1', 'holder-1', ROOT),
			).resolves.toBe(stored);
			expect(entityManager.findOneBy).toHaveBeenCalledWith(AgentMemoryEntryLockEntity, {
				agentId: 'agent-1',
				resourceId: 'resource-1',
				holderId: 'holder-1',
			});
		});

		it('returns null when the holder does not own the lock', async () => {
			entityManager.findOneBy.mockResolvedValueOnce(null);

			await expect(
				repository.findByAgentResourceAndHolder('agent-1', 'resource-1', 'holder-1', ROOT),
			).resolves.toBeNull();
		});
	});

	describe('deleteByAgentResourceAndHolder', () => {
		it('deletes only the lock matching agent, resource, and holder', async () => {
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await expect(
				repository.deleteByAgentResourceAndHolder('agent-1', 'resource-1', 'holder-1', ROOT),
			).resolves.toBeUndefined();
			expect(entityManager.delete).toHaveBeenCalledWith(AgentMemoryEntryLockEntity, {
				agentId: 'agent-1',
				resourceId: 'resource-1',
				holderId: 'holder-1',
			});
		});
	});
});
