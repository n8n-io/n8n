import type { Logger } from '@n8n/backend-common';
import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	DbConnectionOptions,
	dbTxNowLiteral,
	LeaseKind,
	LeaseKindRepository,
	parseDbTime,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';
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

	it('fetchKinds returns every kind row', async () => {
		await repository.insertIfMissing('kind-a', {});
		await repository.insertIfMissing('kind-b', {});

		const kinds = await repository.fetchKinds({});

		expect([...kinds].sort()).toEqual(['kind-a', 'kind-b']);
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

	describe('sync lock', () => {
		const LOCK_SECONDS = 30;
		let roundA: string;
		let roundB: string;

		const readDbNow = async () => {
			const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
			const [row]: { dbNow: Date | string }[] = await Container.get(DataSource).query(
				`SELECT ${dbTxNowLiteral(isPostgres)} AS "dbNow"`,
			);
			return parseDbTime(row.dbNow).getTime();
		};

		const readLock = async () => {
			const row = await Container.get(DataSource)
				.getRepository(LeaseKind)
				.findOneByOrFail({ kind: 'test-kind' });
			return { roundId: row.syncLockRoundId, expiresAt: row.syncLockExpiresAt };
		};

		const expireLock = async () => {
			await Container.get(DataSource)
				.getRepository(LeaseKind)
				.update({ kind: 'test-kind' }, { syncLockExpiresAt: new Date(Date.now() - 60_000) });
		};

		beforeEach(async () => {
			await repository.insertIfMissing('test-kind', {});
			roundA = randomUUID();
			roundB = randomUUID();
		});

		describe('takeSyncLock', () => {
			it('takes a free lock and sets the round id and the expiry from the database time', async () => {
				const dbBefore = await readDbNow();

				const taken = await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});

				const dbAfter = await readDbNow();
				const lock = await readLock();
				expect(taken).toBe(true);
				expect(lock.roundId).toBe(roundA);
				expect(lock.expiresAt!.getTime()).toBeGreaterThanOrEqual(
					dbBefore + LOCK_SECONDS * 1000 - 1000,
				);
				expect(lock.expiresAt!.getTime()).toBeLessThanOrEqual(dbAfter + LOCK_SECONDS * 1000 + 1000);
			});

			it('refuses the lock while another round holds it', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});

				const taken = await repository.takeSyncLock('test-kind', roundB, LOCK_SECONDS, {});

				expect(taken).toBe(false);
				expect((await readLock()).roundId).toBe(roundA);
			});

			it('takes the lock once the holding round has expired', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});
				await expireLock();

				const taken = await repository.takeSyncLock('test-kind', roundB, LOCK_SECONDS, {});

				expect(taken).toBe(true);
				expect((await readLock()).roundId).toBe(roundB);
			});

			it('gives the lock to exactly one of two concurrent rounds', async () => {
				const results = await Promise.all([
					repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {}),
					repository.takeSyncLock('test-kind', roundB, LOCK_SECONDS, {}),
				]);

				expect(results.filter(Boolean)).toHaveLength(1);
				const winner = results[0] ? roundA : roundB;
				expect((await readLock()).roundId).toBe(winner);
			});

			it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
				'throws for lock seconds %s',
				async (lockSeconds) => {
					await expect(
						repository.takeSyncLock('test-kind', roundA, lockSeconds, {}),
					).rejects.toThrow(UnexpectedError);
				},
			);

			it.runIf(process.env.DB_TYPE === 'postgresdb')(
				'returns false without waiting while another transaction holds the kind row',
				async () => {
					const queryRunner = secondaryDataSource!.createQueryRunner();
					await queryRunner.connect();
					await queryRunner.startTransaction();
					try {
						await queryRunner.manager
							.createQueryBuilder(LeaseKind, 'leaseKind')
							.where('leaseKind.kind = :kind', { kind: 'test-kind' })
							.setLock('for_no_key_update')
							.getOne();

						const timeout = new Promise<'timed out'>((resolve) =>
							setTimeout(() => resolve('timed out'), 2000),
						);
						const result = await Promise.race([
							repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {}),
							timeout,
						]);

						expect(result).toBe(false);
					} finally {
						await queryRunner.rollbackTransaction();
						await queryRunner.release();
					}
					expect((await readLock()).roundId).toBeNull();
				},
			);

			it.runIf(process.env.DB_TYPE === 'postgresdb')(
				'takes the lock without waiting while another transaction holds the kind row for key share',
				async () => {
					const queryRunner = secondaryDataSource!.createQueryRunner();
					await queryRunner.connect();
					await queryRunner.startTransaction();
					try {
						await queryRunner.manager
							.createQueryBuilder(LeaseKind, 'leaseKind')
							.where('leaseKind.kind = :kind', { kind: 'test-kind' })
							.setLock('for_key_share')
							.getOne();

						const timeout = new Promise<'timed out'>((resolve) =>
							setTimeout(() => resolve('timed out'), 2000),
						);
						const result = await Promise.race([
							repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {}),
							timeout,
						]);

						expect(result).toBe(true);
					} finally {
						await queryRunner.rollbackTransaction();
						await queryRunner.release();
					}
					expect((await readLock()).roundId).toBe(roundA);
				},
			);
		});

		describe('confirmAndExtendSyncLock', () => {
			it('confirms the owning round and extends the expiry', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});
				const before = await readLock();

				const confirmed = await repository.confirmAndExtendSyncLock(
					'test-kind',
					roundA,
					LOCK_SECONDS * 2,
					{},
				);

				const after = await readLock();
				expect(confirmed).toBe(true);
				expect(after.roundId).toBe(roundA);
				expect(after.expiresAt!.getTime()).toBeGreaterThan(before.expiresAt!.getTime());
			});

			it('refuses another round', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});
				const before = await readLock();

				const confirmed = await repository.confirmAndExtendSyncLock(
					'test-kind',
					roundB,
					LOCK_SECONDS,
					{},
				);

				expect(confirmed).toBe(false);
				expect(await readLock()).toEqual(before);
			});

			it('refuses the owning round once the lock has expired', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});
				await expireLock();
				const before = await readLock();

				const confirmed = await repository.confirmAndExtendSyncLock(
					'test-kind',
					roundA,
					LOCK_SECONDS,
					{},
				);

				expect(confirmed).toBe(false);
				expect(await readLock()).toEqual(before);
			});

			it.each([0, -1, 1.5])('throws for lock seconds %s', async (lockSeconds) => {
				await expect(
					repository.confirmAndExtendSyncLock('test-kind', roundA, lockSeconds, {}),
				).rejects.toThrow(UnexpectedError);
			});
		});

		describe('releaseSyncLock', () => {
			it('keeps the lock when another round releases it', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});
				const before = await readLock();

				await repository.releaseSyncLock('test-kind', roundB, {});

				expect(await readLock()).toEqual(before);
				expect(await repository.takeSyncLock('test-kind', roundB, LOCK_SECONDS, {})).toBe(false);
			});

			it('frees the lock when the owning round releases it', async () => {
				await repository.takeSyncLock('test-kind', roundA, LOCK_SECONDS, {});

				await repository.releaseSyncLock('test-kind', roundA, {});

				expect(await repository.takeSyncLock('test-kind', roundB, LOCK_SECONDS, {})).toBe(true);
				expect((await readLock()).roundId).toBe(roundB);
			});
		});
	});

	describe('setAndFetchLastFullSyncAtIfDue', () => {
		const INTERVAL_SECONDS = 300;

		const readLastFullSyncAt = async () => {
			const row = await Container.get(DataSource)
				.getRepository(LeaseKind)
				.findOneByOrFail({ kind: 'test-kind' });
			return row.lastFullSyncAt;
		};

		const readDbNow = async () => {
			const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
			const [row]: { dbNow: Date | string }[] = await Container.get(DataSource).query(
				`SELECT ${dbTxNowLiteral(isPostgres)} AS "dbNow"`,
			);
			return parseDbTime(row.dbNow).getTime();
		};

		beforeEach(async () => {
			await repository.insertIfMissing('test-kind', {});
		});

		it('sets the first last full sync time from the database time', async () => {
			const dbBefore = await readDbNow();

			const writtenAt = await repository.setAndFetchLastFullSyncAtIfDue(
				'test-kind',
				INTERVAL_SECONDS,
				{},
			);

			const dbAfter = await readDbNow();
			const lastFullSyncAt = await readLastFullSyncAt();
			expect(writtenAt).toEqual(lastFullSyncAt);
			expect(lastFullSyncAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(lastFullSyncAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
		});

		it.each([
			{ ageSeconds: 0, expected: false },
			{ ageSeconds: INTERVAL_SECONDS - 10, expected: false },
			{ ageSeconds: INTERVAL_SECONDS, expected: true },
		])(
			'sets the last full sync time: $expected, when it is $ageSeconds seconds old',
			async ({ ageSeconds, expected }) => {
				await repository.setAndFetchLastFullSyncAtIfDue('test-kind', INTERVAL_SECONDS, {});
				const first = await readLastFullSyncAt();
				const movedBack = new Date(first!.getTime() - ageSeconds * 1000);
				await Container.get(DataSource)
					.getRepository(LeaseKind)
					.update({ kind: 'test-kind' }, { lastFullSyncAt: movedBack });

				const writtenAt = await repository.setAndFetchLastFullSyncAtIfDue(
					'test-kind',
					INTERVAL_SECONDS,
					{},
				);

				expect(writtenAt !== undefined).toBe(expected);
				const after = (await readLastFullSyncAt())!.getTime();
				if (expected) expect(after).toBeGreaterThan(movedBack.getTime());
				else expect(after).toBe(movedBack.getTime());
			},
		);

		it('sets nothing for a kind without a row', async () => {
			const writtenAt = await repository.setAndFetchLastFullSyncAtIfDue(
				'missing-kind',
				INTERVAL_SECONDS,
				{},
			);

			expect(writtenAt).toBeUndefined();
		});

		it('returns a time to exactly one of two concurrent calls', async () => {
			const results = await Promise.all([
				repository.setAndFetchLastFullSyncAtIfDue('test-kind', INTERVAL_SECONDS, {}),
				repository.setAndFetchLastFullSyncAtIfDue('test-kind', INTERVAL_SECONDS, {}),
			]);

			expect(results.filter(Boolean)).toHaveLength(1);
		});

		it.each([0, -1, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
			'throws for interval seconds %s',
			async (intervalSeconds) => {
				await expect(
					repository.setAndFetchLastFullSyncAtIfDue('test-kind', intervalSeconds, {}),
				).rejects.toThrow('Full sync interval seconds must be a positive safe integer');
			},
		);
	});

	describe('clearLastFullSyncAtIfUnchanged', () => {
		const INTERVAL_SECONDS = 300;

		const readLastFullSyncAt = async () => {
			const row = await Container.get(DataSource)
				.getRepository(LeaseKind)
				.findOneByOrFail({ kind: 'test-kind' });
			return row.lastFullSyncAt;
		};

		beforeEach(async () => {
			await repository.insertIfMissing('test-kind', {});
		});

		it('clears the last full sync time so the next call sets it', async () => {
			const writtenAt = await repository.setAndFetchLastFullSyncAtIfDue(
				'test-kind',
				INTERVAL_SECONDS,
				{},
			);

			await repository.clearLastFullSyncAtIfUnchanged('test-kind', writtenAt!, {});

			expect(await readLastFullSyncAt()).toBeNull();
			expect(
				await repository.setAndFetchLastFullSyncAtIfDue('test-kind', INTERVAL_SECONDS, {}),
			).toBeDefined();
		});

		it('keeps a last full sync time that another instance wrote since', async () => {
			const writtenAt = await repository.setAndFetchLastFullSyncAtIfDue(
				'test-kind',
				INTERVAL_SECONDS,
				{},
			);
			const rewrittenAt = new Date(writtenAt!.getTime() + 1000);
			await Container.get(DataSource)
				.getRepository(LeaseKind)
				.update({ kind: 'test-kind' }, { lastFullSyncAt: rewrittenAt });

			await repository.clearLastFullSyncAtIfUnchanged('test-kind', writtenAt!, {});

			expect(await readLastFullSyncAt()).toEqual(rewrittenAt);
		});
	});
});
