import type { Logger } from '@n8n/backend-common';
import type { TransactionRunner } from '@n8n/db';
import type {
	DataSource,
	EntityManager,
	InsertQueryBuilder,
	InsertResult,
	SelectQueryBuilder,
} from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { AgentThreadGrant } from '../entities/agent-thread-grant.entity';
import { AgentThreadGrantRepository } from '../repositories/agent-thread-grant.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const entityManager = mockEntityManager(AgentThreadGrant);
const mockDataSource = entityManager.connection;

function makeInsertQueryBuilder() {
	const selectQb = mock<SelectQueryBuilder<AgentThreadGrant>>();
	const insertQb = mock<InsertQueryBuilder<AgentThreadGrant>>();
	selectQb.insert.mockReturnValue(insertQb);
	insertQb.into.mockReturnThis();
	insertQb.values.mockReturnThis();
	insertQb.orIgnore.mockReturnThis();
	insertQb.execute.mockResolvedValue(mock<InsertResult>());
	return { selectQb, insertQb };
}

describe('AgentThreadGrantRepository', () => {
	let repository: AgentThreadGrantRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repository = new AgentThreadGrantRepository(mockDataSource, mock<TransactionRunner>());
	});

	describe('grant', () => {
		it('inserts the thread grant and ignores duplicate entries', async () => {
			const { selectQb, insertQb } = makeInsertQueryBuilder();
			entityManager.createQueryBuilder.mockReturnValue(selectQb);

			await repository.grant('thread-1', 'tool:write', {});

			expect(insertQb.into).toHaveBeenCalledWith(AgentThreadGrant);
			expect(insertQb.values).toHaveBeenCalledWith({
				threadId: 'thread-1',
				grantKey: 'tool:write',
			});
			expect(insertQb.orIgnore).toHaveBeenCalled();
			expect(insertQb.execute).toHaveBeenCalled();
		});
	});

	describe('revoke', () => {
		it('deletes only the matching thread and grant key', async () => {
			entityManager.delete.mockResolvedValue({ raw: [], affected: 1 });

			await repository.revoke('thread-1', 'tool:write', {});

			expect(entityManager.delete).toHaveBeenCalledWith(AgentThreadGrant, {
				threadId: 'thread-1',
				grantKey: 'tool:write',
			});
		});
	});

	describe('findKeys', () => {
		it('reads only grantKey values for the requested thread and returns them as a set', async () => {
			entityManager.find.mockResolvedValue([
				{ grantKey: 'tool:read' },
				{ grantKey: 'tool:write' },
			] as AgentThreadGrant[]);

			const keys = await repository.findKeys('thread-1', {});

			expect(entityManager.find).toHaveBeenCalledWith(AgentThreadGrant, {
				where: { threadId: 'thread-1' },
				select: ['grantKey'],
			});
			expect(keys).toEqual(new Set(['tool:read', 'tool:write']));
		});
	});

	it('uses the active transaction manager from OperationContext', async () => {
		const transactionManager = mock<EntityManager>();
		const { selectQb } = makeInsertQueryBuilder();
		transactionManager.createQueryBuilder.mockReturnValue(selectQb);
		transactionManager.delete.mockResolvedValue({ raw: [], affected: 1 });
		transactionManager.find.mockResolvedValue([{ grantKey: 'tool:read' }] as AgentThreadGrant[]);
		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(transactionManager),
		);
		const dataSource = mock<DataSource>();
		Object.assign(dataSource, { manager: entityManager, transaction });
		const runner = new TypeOrmTransactionRunner(dataSource, mock<Logger>());
		repository = new AgentThreadGrantRepository(dataSource, runner);

		await runner.run({}, async (ctx) => {
			await repository.grant('thread-1', 'tool:read', ctx);
			await expect(repository.findKeys('thread-1', ctx)).resolves.toEqual(new Set(['tool:read']));
			await repository.revoke('thread-1', 'tool:read', ctx);
		});

		expect(transactionManager.createQueryBuilder).toHaveBeenCalledTimes(1);
		expect(transactionManager.find).toHaveBeenCalledTimes(1);
		expect(transactionManager.delete).toHaveBeenCalledTimes(1);
		expect(entityManager.createQueryBuilder).not.toHaveBeenCalled();
		expect(entityManager.find).not.toHaveBeenCalled();
		expect(entityManager.delete).not.toHaveBeenCalled();
	});
});
