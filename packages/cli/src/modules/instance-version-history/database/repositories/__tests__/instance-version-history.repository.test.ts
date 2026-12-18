import type { Logger } from '@n8n/backend-common';
import { BaseRepository, type OperationContext, type TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { InstanceVersionHistory } from '../../entities/instance-version-history.entity';
import { InstanceVersionHistoryRepository } from '../instance-version-history.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const ROOT: OperationContext = {};

const makeEntry = (overrides: Partial<InstanceVersionHistory> = {}): InstanceVersionHistory =>
	Object.assign(new InstanceVersionHistory(), {
		id: 1,
		major: 2,
		minor: 5,
		patch: 0,
		createdAt: new Date('2025-01-01T00:00:00.000Z'),
		...overrides,
	});

describe('InstanceVersionHistoryRepository', () => {
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let dataSource: ReturnType<typeof mock<DataSource>>;
	let repository: InstanceVersionHistoryRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		entityManager = mock<EntityManager>();
		dataSource = mock<DataSource>({ manager: entityManager });
		repository = new InstanceVersionHistoryRepository(dataSource, mock<TransactionRunner>());
	});

	it('composes BaseRepository instead of extending it', () => {
		expect(repository).not.toBeInstanceOf(BaseRepository);
	});

	describe('listOldestFirst', () => {
		it('queries InstanceVersionHistory ordered by createdAt ascending', async () => {
			const entries = [
				makeEntry({ id: 1, major: 2, minor: 3, patch: 4, createdAt: new Date('2025-01-01') }),
				makeEntry({ id: 2, major: 2, minor: 5, patch: 0, createdAt: new Date('2025-01-02') }),
			];
			entityManager.find.mockResolvedValueOnce(entries);

			const result = await repository.listOldestFirst(ROOT);

			expect(result).toBe(entries);
			expect(entityManager.find).toHaveBeenCalledWith(InstanceVersionHistory, {
				order: { createdAt: 'ASC' },
			});
		});
	});

	describe('recordVersion', () => {
		it('creates and saves an InstanceVersionHistory entry', async () => {
			const version = { major: 2, minor: 5, patch: 1 };
			const created = makeEntry({ major: 2, minor: 5, patch: 1 });
			const saved = makeEntry({ id: 42, major: 2, minor: 5, patch: 1 });
			entityManager.create.mockReturnValueOnce(created as never);
			entityManager.save.mockResolvedValueOnce(saved);

			const result = await repository.recordVersion(version, ROOT);

			expect(result).toBe(saved);
			expect(entityManager.create).toHaveBeenCalledWith(InstanceVersionHistory, version);
			expect(entityManager.save).toHaveBeenCalledWith(InstanceVersionHistory, created);
		});
	});

	it('routes listOldestFirst and recordVersion through the active transaction manager', async () => {
		const txManager = mock<EntityManager>();
		const version = { major: 2, minor: 6, patch: 0 };
		const created = makeEntry({ major: 2, minor: 6, patch: 0 });
		const saved = makeEntry({ id: 2, major: 2, minor: 6, patch: 0 });
		txManager.create.mockReturnValueOnce(created as never);
		txManager.save.mockResolvedValueOnce(saved);
		txManager.find.mockResolvedValueOnce([saved]);

		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(txManager),
		);
		const txDataSource = mock<DataSource>();
		Object.assign(txDataSource, { manager: entityManager, transaction });

		const runner = new TypeOrmTransactionRunner(txDataSource, mock<Logger>());
		repository = new InstanceVersionHistoryRepository(txDataSource, runner);

		await runner.run(ROOT, async (ctx) => {
			expect(await repository.recordVersion(version, ctx)).toBe(saved);
			expect(await repository.listOldestFirst(ctx)).toEqual([saved]);
		});

		expect(txManager.create).toHaveBeenCalledWith(InstanceVersionHistory, version);
		expect(txManager.save).toHaveBeenCalledWith(InstanceVersionHistory, created);
		expect(txManager.find).toHaveBeenCalledWith(InstanceVersionHistory, {
			order: { createdAt: 'ASC' },
		});
		expect(entityManager.create).not.toHaveBeenCalled();
		expect(entityManager.save).not.toHaveBeenCalled();
		expect(entityManager.find).not.toHaveBeenCalled();
	});
});
