import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { InvalidAuthToken } from '../../entities';
import type { TransactionRunner } from '../../services/transaction';
import { TypeOrmTransaction } from '../../services/typeorm-transaction';
import { InvalidAuthTokenRepository } from '../invalid-auth-token.repository';

function createFixture() {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new InvalidAuthTokenRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
}

describe('InvalidAuthTokenRepository', () => {
	describe('existsByToken', () => {
		it('checks whether the given token is revoked', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.existsBy.mockResolvedValueOnce(true);

			await expect(repository.existsByToken('revoked-jwt', {})).resolves.toBe(true);
			expect(entityManager.existsBy).toHaveBeenCalledWith(InvalidAuthToken, {
				token: 'revoked-jwt',
			});
		});

		it('routes lookups through the active transaction manager', async () => {
			const { repository, entityManager } = createFixture();
			const txManager = mock<EntityManager>();
			txManager.existsBy.mockResolvedValueOnce(false);
			const ctx = { trx: new TypeOrmTransaction(txManager) };

			await expect(repository.existsByToken('active-jwt', ctx)).resolves.toBe(false);
			expect(txManager.existsBy).toHaveBeenCalledWith(InvalidAuthToken, { token: 'active-jwt' });
			expect(entityManager.existsBy).not.toHaveBeenCalled();
		});
	});

	describe('insertToken', () => {
		it('inserts the revoked token and its expiration timestamp', async () => {
			const { repository, entityManager } = createFixture();
			const expiresAt = new Date('2026-12-15T12:00:00.000Z');

			await repository.insertToken('revoked-jwt', expiresAt, {});

			expect(entityManager.insert).toHaveBeenCalledWith(InvalidAuthToken, {
				token: 'revoked-jwt',
				expiresAt,
			});
		});

		it('routes inserts through the active transaction manager', async () => {
			const { repository, entityManager } = createFixture();
			const txManager = mock<EntityManager>();
			const expiresAt = new Date('2026-12-15T12:00:00.000Z');
			const ctx = { trx: new TypeOrmTransaction(txManager) };

			await repository.insertToken('revoked-jwt', expiresAt, ctx);

			expect(txManager.insert).toHaveBeenCalledWith(InvalidAuthToken, {
				token: 'revoked-jwt',
				expiresAt,
			});
			expect(entityManager.insert).not.toHaveBeenCalled();
		});
	});
});
