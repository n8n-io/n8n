import type { Logger } from '@n8n/backend-common';
import { testDb } from '@n8n/backend-test-utils';
import { DbConnectionOptions, LeaseKind, LeaseKindRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

describe('LeaseKindRepository', () => {
	let repository: LeaseKindRepository;
	let secondaryDataSource: DataSource | undefined;
	let secondaryRunner: TransactionRunner;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(LeaseKindRepository);
		if (Container.get(DataSource).options.type === 'postgres') {
			secondaryDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await secondaryDataSource.initialize();
			secondaryRunner = new TypeOrmTransactionRunner(secondaryDataSource, mock<Logger>());
		} else {
			secondaryRunner = Container.get(TransactionRunner);
		}
	});

	beforeEach(async () => {
		await testDb.truncate(['LeaseSession', 'LeaseKind']);
	});

	afterAll(async () => {
		if (secondaryDataSource?.isInitialized) await secondaryDataSource.destroy();
		await testDb.terminate();
	});

	it('keeps one row and its counter when the same kind is inserted twice', async () => {
		await repository.insertIfMissing('test-kind', {});
		await Container.get(DataSource)
			.getRepository(LeaseKind)
			.update({ kind: 'test-kind' }, { fencingTokenCounter: 7 });

		await repository.insertIfMissing('test-kind', {});

		const rows = await Container.get(DataSource).getRepository(LeaseKind).find();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: 'test-kind',
			fencingTokenCounter: 7,
			syncLockRoundId: null,
			syncLockExpiresAt: null,
			lastFullSyncAt: null,
		});
	});

	const setCounter = async (fencingTokenCounter: number) => {
		await Container.get(DataSource)
			.getRepository(LeaseKind)
			.update({ kind: 'test-kind' }, { fencingTokenCounter });
	};

	const readCounter = async () => {
		const row = await Container.get(DataSource)
			.getRepository(LeaseKind)
			.findOneByOrFail({ kind: 'test-kind' });
		return row.fencingTokenCounter;
	};

	describe('lockAndFetchTokenCounter', () => {
		it('returns the fencing token counter of the kind', async () => {
			await repository.insertIfMissing('test-kind', {});
			await setCounter(7);

			const counter = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.lockAndFetchTokenCounter('test-kind', ctx),
			);

			expect(counter).toBe(7);
		});

		it('returns undefined when the kind row is missing', async () => {
			const counter = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.lockAndFetchTokenCounter('missing-kind', ctx),
			);

			expect(counter).toBeUndefined();
		});
	});

	describe('advanceTokenCounter', () => {
		it('moves the counter up by the count from the value read under the lock', async () => {
			await repository.insertIfMissing('test-kind', {});
			await setCounter(7);

			const locked = await Container.get(TransactionRunner).run({}, async (ctx) => {
				const counter = await repository.lockAndFetchTokenCounter('test-kind', ctx);
				await repository.advanceTokenCounter('test-kind', 3, ctx);
				return counter;
			});

			expect(locked).toBe(7);
			expect(await readCounter()).toBe(10);
		});

		it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
			'rejects a count of %s and leaves the counter unchanged',
			async (count) => {
				await repository.insertIfMissing('test-kind', {});
				await setCounter(7);

				await expect(
					Container.get(TransactionRunner).run(
						{},
						async (ctx) => await repository.advanceTokenCounter('test-kind', count, ctx),
					),
				).rejects.toThrow(UnexpectedError);
				expect(await readCounter()).toBe(7);
			},
		);

		it('gives two concurrent transactions disjoint token ranges', async () => {
			await repository.insertIfMissing('test-kind', {});

			const reserve = async (runner: TransactionRunner) =>
				await runner.run({}, async (ctx) => {
					const counter = await repository.lockAndFetchTokenCounter('test-kind', ctx);
					await new Promise((resolve) => setTimeout(resolve, 100));
					await repository.advanceTokenCounter('test-kind', 3, ctx);
					return counter;
				});

			const counters = await Promise.all([
				reserve(Container.get(TransactionRunner)),
				reserve(secondaryRunner),
			]);

			expect(counters.sort()).toEqual([0, 3]);
			expect(await readCounter()).toBe(6);
		});
	});
});
