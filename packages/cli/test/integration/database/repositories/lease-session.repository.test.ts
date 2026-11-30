import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { NewLeaseSession } from '@n8n/db';
import {
	dbTxNowLiteral,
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

	describe('countLive', () => {
		const expire = async (id: string) =>
			await Container.get(DataSource)
				.getRepository(LeaseSession)
				.update({ id }, { expiresAt: new Date(Date.now() + 60_000) });

		beforeEach(async () => {
			await Container.get(DataSource).getRepository(LeaseKind).insert({ kind: 'other-kind' });
		});

		it('counts the live sessions of the kind', async () => {
			await repository.insertSession(newSession(20), {});
			await repository.insertSession(newSession(20), {});

			await expect(repository.countLive('test-kind', {})).resolves.toBe(2);
		});

		it('does not count expired sessions', async () => {
			const live = newSession(20);
			const expired = newSession(20);
			await repository.insertSession(live, {});
			await repository.insertSession(expired, {});
			await expire(expired.id);

			await expect(repository.countLive('test-kind', {})).resolves.toBe(1);
		});

		it('does not count sessions of other kinds', async () => {
			await repository.insertSession(newSession(20), {});
			await repository.insertSession({ ...newSession(20), leaseKind: 'other-kind' }, {});

			await expect(repository.countLive('test-kind', {})).resolves.toBe(1);
		});

		it('is zero when the kind has no sessions', async () => {
			await expect(repository.countLive('test-kind', {})).resolves.toBe(0);
		});
	});
});
