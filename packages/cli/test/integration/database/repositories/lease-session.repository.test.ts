import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { NewLeaseSession } from '@n8n/db';
import {
	DbConnectionOptions,
	dbTxNowLiteral,
	dbTxNowPlusMsLiteral,
	LeaseKind,
	LeaseSession,
	LeaseSessionRepository,
	parseDbTime,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

describe('LeaseSessionRepository', () => {
	let repository: LeaseSessionRepository;

	const findRow = async (id: string) =>
		await Container.get(DataSource).getRepository(LeaseSession).findOneBy({ id });

	const readDbNow = async () => {
		const isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
		const [row]: { dbNow: Date | string }[] = await Container.get(DataSource).query(
			`SELECT ${dbTxNowLiteral(isPostgres)} AS "dbNow"`,
		);
		return parseDbTime(row.dbNow).getTime();
	};

	const newSession = (leaseDurationSeconds: number): NewLeaseSession => ({
		id: randomUUID(),
		leaseKind: 'test-kind',
		hostId: 'host-1',
		bootId: randomUUID(),
		leaseDurationSeconds,
	});

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(LeaseSessionRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['LeaseSession', 'LeaseKind']);
		await Container.get(DataSource).getRepository(LeaseKind).insert({ kind: 'test-kind' });
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2000-01-01T00:00:00Z') });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('inserts a session that expires one lease length after the database time of the insert', async () => {
		const session = newSession(20);

		const dbBefore = await readDbNow();
		await repository.insertSession(session, {});
		const dbAfter = await readDbNow();

		const row = await findRow(session.id);
		expect(row).toMatchObject(session);
		expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(dbBefore + 20_000);
		expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(dbAfter + 20_000);
	});

	it('extends a live session to one lease length after the database time of the renewal', async () => {
		const session = newSession(20);
		await repository.insertSession(session, {});

		const dbBefore = await readDbNow();
		const renewed = await repository.renewLive(session.id, 20, {});
		const dbAfter = await readDbNow();

		const row = await findRow(session.id);
		expect(renewed).toBe(true);
		expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(dbBefore + 20_000);
		expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(dbAfter + 20_000);
	});

	it('renews a live session for the lease length it is given', async () => {
		const session = newSession(20);
		await repository.insertSession(session, {});

		const dbBefore = await readDbNow();
		await repository.renewLive(session.id, 45, {});
		const dbAfter = await readDbNow();

		const row = await findRow(session.id);
		expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(dbBefore + 45_000);
		expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(dbAfter + 45_000);
	});

	it('reports failure when the session does not exist', async () => {
		await expect(repository.renewLive(randomUUID(), 20, {})).resolves.toBe(false);
	});

	it('leaves an expired session unchanged and reports failure', async () => {
		const session = newSession(20);
		await repository.insertSession(session, {});
		await Container.get(DataSource)
			.getRepository(LeaseSession)
			.update({ id: session.id }, { expiresAt: new Date(Date.now() + 60_000) });
		const before = await findRow(session.id);

		const renewed = await repository.renewLive(session.id, 20, {});

		const after = await findRow(session.id);
		expect(renewed).toBe(false);
		expect(after!.expiresAt).toEqual(before!.expiresAt);
	});

	it('deletes only the given session', async () => {
		const session = newSession(20);
		const other = newSession(20);
		await repository.insertSession(session, {});
		await repository.insertSession(other, {});

		await repository.deleteSession(session.id, {});

		expect(await findRow(session.id)).toBeNull();
		expect(await findRow(other.id)).not.toBeNull();
	});

	it('writes inside the transaction of the context it is given', async () => {
		const session = newSession(20);

		await expect(
			Container.get(TransactionRunner).run({}, async (ctx) => {
				await repository.insertSession(session, ctx);
				throw new Error('roll back');
			}),
		).rejects.toThrow('roll back');

		expect(await findRow(session.id)).toBeNull();
	});

	describe('existsUnexpired', () => {
		it('is true for an unexpired session', async () => {
			const session = newSession(20);
			await repository.insertSession(session, {});

			await expect(repository.existsUnexpired(session.id, {})).resolves.toBe(true);
		});

		it('is false for an expired session', async () => {
			const session = newSession(20);
			await repository.insertSession(session, {});
			await Container.get(DataSource)
				.getRepository(LeaseSession)
				.update({ id: session.id }, { expiresAt: new Date(Date.now() - 60_000) });

			await expect(repository.existsUnexpired(session.id, {})).resolves.toBe(false);
		});

		it('is false for a missing session', async () => {
			await expect(repository.existsUnexpired(randomUUID(), {})).resolves.toBe(false);
		});
	});

	describe('countUnexpired', () => {
		const expire = async (id: string) =>
			await Container.get(DataSource)
				.getRepository(LeaseSession)
				.update({ id }, { expiresAt: new Date(Date.now() - 60_000) });

		beforeEach(async () => {
			await Container.get(DataSource).getRepository(LeaseKind).insert({ kind: 'other-kind' });
		});

		it('counts only the unexpired sessions of the kind', async () => {
			const expired = newSession(20);
			await repository.insertSession(newSession(20), {});
			await repository.insertSession(newSession(20), {});
			await repository.insertSession(expired, {});
			await repository.insertSession({ ...newSession(20), leaseKind: 'other-kind' }, {});
			await expire(expired.id);

			await expect(repository.countUnexpired('test-kind', {})).resolves.toBe(2);
		});
	});

	describe('deleteLongExpired', () => {
		const MINUTE_MS = 60_000;
		const BATCH_SIZE = 1000;

		const isPostgres = () => Container.get(GlobalConfig).database.type === 'postgresdb';

		const insertSessionExpiringIn = async (expiresInMs: number) => {
			const session = newSession(20);
			await repository.insertSession(session, {});
			await Container.get(DataSource)
				.createQueryBuilder()
				.update(LeaseSession)
				.set({ expiresAt: () => dbTxNowPlusMsLiteral(isPostgres(), expiresInMs) })
				.where('id = :id', { id: session.id })
				.execute();
			return session.id;
		};

		const insertLongExpired = async (count: number, leaseKind = 'test-kind') => {
			const sessions = Array.from({ length: count }, () => ({ ...newSession(20), leaseKind }));
			for (let i = 0; i < sessions.length; i += 100) {
				await Container.get(DataSource)
					.createQueryBuilder()
					.insert()
					.into(LeaseSession)
					.values(
						sessions.slice(i, i + 100).map((session) => ({
							...session,
							expiresAt: () => dbTxNowPlusMsLiteral(isPostgres(), -11 * MINUTE_MS),
						})),
					)
					.execute();
			}
			return sessions.map(({ id }) => id);
		};

		const countRows = async () =>
			await Container.get(DataSource).getRepository(LeaseSession).count();

		const signalAbortedAfterChecks = (checksBeforeAbort: number): AbortSignal => {
			let checks = 0;
			return {
				get aborted() {
					checks += 1;
					return checks > checksBeforeAbort;
				},
			} as AbortSignal;
		};

		it('deletes rows of every kind that expired more than 10 minutes ago', async () => {
			await Container.get(DataSource).getRepository(LeaseKind).insert({ kind: 'other-kind' });
			const ids = [...(await insertLongExpired(2)), ...(await insertLongExpired(1, 'other-kind'))];

			const deleted = await repository.deleteLongExpired(new AbortController().signal);

			expect(deleted).toBe(3);
			for (const id of ids) expect(await findRow(id)).toBeNull();
		});

		it('keeps live rows and rows that expired less than 10 minutes ago, and renewLive still extends the live row', async () => {
			const live = await insertSessionExpiringIn(20_000);
			const recentlyExpired = await insertSessionExpiringIn(-9 * MINUTE_MS);

			const deleted = await repository.deleteLongExpired(new AbortController().signal);

			expect(deleted).toBe(0);
			expect(await findRow(live)).not.toBeNull();
			expect(await findRow(recentlyExpired)).not.toBeNull();
			await expect(repository.renewLive(live, 20, {})).resolves.toBe(true);
		});

		it('deletes batch after batch until no batch is full', async () => {
			await insertLongExpired(BATCH_SIZE + 500);

			const deleted = await repository.deleteLongExpired(new AbortController().signal);

			expect(deleted).toBe(BATCH_SIZE + 500);
			expect(await countRows()).toBe(0);
		});

		it('deletes at most one batch per statement and stops between batches when aborted', async () => {
			await insertLongExpired(BATCH_SIZE + 500);

			const deleted = await repository.deleteLongExpired(signalAbortedAfterChecks(1));

			expect(deleted).toBe(BATCH_SIZE);
			expect(await countRows()).toBe(500);
		});

		it('resolves both of two overlapping calls, deletes each row once, and keeps the live row', async () => {
			const longExpiredCount = 50;
			await insertLongExpired(longExpiredCount);
			const live = await insertSessionExpiringIn(20_000);

			const deleted = await Promise.all([
				repository.deleteLongExpired(new AbortController().signal),
				repository.deleteLongExpired(new AbortController().signal),
			]);

			expect(deleted[0] + deleted[1]).toBe(longExpiredCount);
			expect(await findRow(live)).not.toBeNull();
			expect(await countRows()).toBe(1);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'skips a row that another transaction holds locked, without waiting',
			async () => {
				const [lockedId] = await insertLongExpired(2);
				const lockHolder = new DataSource(Container.get(DbConnectionOptions).getOptions());
				await lockHolder.initialize();
				const queryRunner = lockHolder.createQueryRunner();
				try {
					await queryRunner.connect();
					await queryRunner.startTransaction();
					await queryRunner.manager
						.createQueryBuilder(LeaseSession, 's')
						.where('s.id = :id', { id: lockedId })
						.setLock('pessimistic_write')
						.getOne();

					const timeout = new Promise<'timed out'>((resolve) =>
						setTimeout(() => resolve('timed out'), 2000),
					);
					const result = await Promise.race([
						repository.deleteLongExpired(new AbortController().signal),
						timeout,
					]);

					expect(result).toBe(1);
					await queryRunner.rollbackTransaction();
					expect(await findRow(lockedId)).not.toBeNull();
				} finally {
					if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
					await queryRunner.release();
					await lockHolder.destroy();
				}
			},
		);
	});
});
