import type { TransactionRunner } from '@n8n/db';
import type { InsertQueryBuilder } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { InstanceAiThreadGrant } from '../../entities/instance-ai-thread-grant.entity';
import { InstanceAiThreadGrantRepository } from '../instance-ai-thread-grant.repository';

describe('InstanceAiThreadGrantRepository', () => {
	const entityManager = mockEntityManager(InstanceAiThreadGrant);
	let repo: InstanceAiThreadGrantRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repo = new InstanceAiThreadGrantRepository(entityManager.connection, mock<TransactionRunner>());
	});

	describe('grant', () => {
		it('inserts the grant and ignores duplicates', async () => {
			const qb = mock<InsertQueryBuilder<InstanceAiThreadGrant>>();
			qb.insert.mockReturnThis();
			qb.into.mockReturnThis();
			qb.values.mockReturnThis();
			qb.orIgnore.mockReturnThis();
			entityManager.createQueryBuilder.mockReturnValue(qb as never);

			await repo.grant('thread-1', 'user-1', 'executions:run', {});

			expect(qb.into).toHaveBeenCalledWith(InstanceAiThreadGrant);
			expect(qb.values).toHaveBeenCalledWith({
				threadId: 'thread-1',
				userId: 'user-1',
				grantKey: 'executions:run',
			});
			expect(qb.orIgnore).toHaveBeenCalled();
			expect(qb.execute).toHaveBeenCalled();
		});
	});

	describe('revoke', () => {
		it('deletes the exact grant row', async () => {
			entityManager.delete.mockResolvedValue({ affected: 1, raw: [] });

			await repo.revoke('thread-1', 'user-1', 'workflows:setup-skip:slackApi', {});

			expect(entityManager.delete).toHaveBeenCalledWith(InstanceAiThreadGrant, {
				threadId: 'thread-1',
				userId: 'user-1',
				grantKey: 'workflows:setup-skip:slackApi',
			});
		});
	});

	describe('findKeys', () => {
		it('returns the grant keys for the thread/user as a set', async () => {
			entityManager.find.mockResolvedValue([
				{ grantKey: 'executions:run' },
				{ grantKey: 'domain:example.com' },
			] as InstanceAiThreadGrant[]);

			const keys = await repo.findKeys('thread-1', 'user-1', {});

			expect(entityManager.find).toHaveBeenCalledWith(InstanceAiThreadGrant, {
				where: { threadId: 'thread-1', userId: 'user-1' },
				select: ['grantKey'],
			});
			expect(keys).toEqual(new Set(['executions:run', 'domain:example.com']));
		});
	});
});
