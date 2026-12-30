import { testDb } from '@n8n/backend-test-utils';
import type { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import type {
	ClaimableFilter,
	DesiredLease,
	LeaseAssignment,
	LeaseHoldEnding,
	LeaseHolderFence,
	StoredLeaseKey,
} from '@n8n/db';
import {
	DbConnectionOptions,
	dbTxNowLiteral,
	dbTxNowPlusMsLiteral,
	Lease,
	LeaseKind,
	LeaseRepository,
	LeaseSession,
	LeaseSessionRepository,
	parseDbTime,
	TransactionRunner,
} from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { sleep } from '@n8n/utils/sleep';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

const { TypeOrmTransactionRunner, entityManagerOf } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

describe('LeaseRepository', () => {
	const kind = 'test-kind';
	const HANDOVER_SECONDS = 30;
	const RELEASE_TIMEOUT_MS = 5000;
	const READY_TIMEOUT_MS = 5000;
	let repository: LeaseRepository;
	let isPostgres: boolean;
	let ownSessionId: string;
	let secondaryDataSource: DataSource | undefined;
	let secondaryRunner: TransactionRunner;

	let ids: Map<string, number>;

	const leases = () => Container.get(DataSource).getRepository(Lease);
	const findRow = async (key: string) =>
		await leases().findOneByOrFail({ leaseKind: kind, workflowId: key });
	const idOf = (key: string) => ids.get(key) ?? 0;
	const k = (...keys: string[]) => keys.map((key) => ({ workflowId: key }));
	const nameOf = (key: StoredLeaseKey) => key.workflowId ?? '';
	const namesOf = (keys: readonly StoredLeaseKey[]) => keys.map(nameOf);
	const rowNames = (rows: ReadonlyArray<{ key: StoredLeaseKey }>) =>
		rows.map((row) => nameOf(row.key));
	const byName = (x: { key: StoredLeaseKey }, y: { key: StoredLeaseKey }) =>
		nameOf(x.key).localeCompare(nameOf(y.key));

	const readDbNow = async () => {
		const [row]: { dbNow: Date | string }[] = await Container.get(DataSource).query(
			`SELECT ${dbTxNowLiteral(isPostgres)} AS "dbNow"`,
		);
		return parseDbTime(row.dbNow).getTime();
	};

	const insertSession = async (expiresInMs = 60_000) => {
		const id = randomUUID();
		await Container.get(LeaseSessionRepository).insertSession(
			{ id, leaseKind: kind, hostId: 'host-1', bootId: randomUUID(), leaseDurationSeconds: 20 },
			{},
		);
		await Container.get(DataSource)
			.getRepository(LeaseSession)
			.update({ id }, { expiresAt: new Date(Date.now() + expiresInMs) });
		return id;
	};

	const expireSession = async (id: string) => {
		await Container.get(DataSource)
			.getRepository(LeaseSession)
			.update({ id }, { expiresAt: new Date(Date.now() - 60_000) });
	};

	const insertLease = async (key: string, overrides: QueryDeepPartialEntity<Lease> = {}) => {
		const result = await leases().insert({
			leaseKind: kind,
			workflowId: key,
			data: { name: key },
			dataHash: `hash-${key}`,
			...overrides,
		});
		ids.set(key, result.identifiers[0].id as number);
	};

	const insertWorkflowAndNodeLeases = async () => {
		await insertLease('w');
		await insertLease('w-and-n', { workflowId: 'w', nodeId: 'n' });
	};

	const insertOtherKindLease = async () => {
		await Container.get(DataSource).getRepository(LeaseKind).insert({ kind: 'other-kind' });
		await leases().insert({
			leaseKind: 'other-kind',
			workflowId: 'a',
			data: {},
			dataHash: 'other',
		});
	};

	const filter = (overrides: Partial<ClaimableFilter> = {}): ClaimableFilter => ({
		leaseKind: kind,
		claimingSessionId: ownSessionId,
		maxFailedStartAttempts: null,
		excludedKeys: [],
		handoverSeconds: HANDOVER_SECONDS,
		...overrides,
	});

	const claimableKeys = async (overrides: Partial<ClaimableFilter> = {}, limit = 100) =>
		await Container.get(TransactionRunner).run({}, async (ctx) =>
			rowNames(await repository.lockAndFetchClaimable(filter(overrides), limit, ctx)),
		);

	const fence = (key: string, leaseSessionId: string, fencingToken: number): LeaseHolderFence => ({
		leaseKind: kind,
		id: idOf(key),
		leaseSessionId,
		fencingToken,
	});

	const assignment = (key: string, overrides: Partial<LeaseAssignment> = {}): LeaseAssignment => ({
		id: idOf(key),
		fencingToken: 1,
		failedStartAttempts: 1,
		backoffSeconds: 0,
		...overrides,
	});

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(LeaseRepository);
		isPostgres = Container.get(GlobalConfig).database.type === 'postgresdb';
		if (isPostgres) {
			secondaryDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await secondaryDataSource.initialize();
			secondaryRunner = new TypeOrmTransactionRunner(secondaryDataSource, mock<Logger>());
		} else {
			secondaryRunner = Container.get(TransactionRunner);
		}
	});

	beforeEach(async () => {
		ids = new Map();
		await testDb.truncate(['Lease', 'LeaseSession', 'LeaseKind']);
		await Container.get(DataSource).getRepository(LeaseKind).insert({ kind });
		ownSessionId = await insertSession();
	});

	afterAll(async () => {
		if (secondaryDataSource?.isInitialized) await secondaryDataSource.destroy();
		await testDb.terminate();
	});

	describe('hasClaimableWithoutLocking', () => {
		it('reports false when the kind has no rows', async () => {
			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(false);
		});

		it.each([
			['an unheld row', async () => null],
			['a row held by a session that expired', async () => await insertSession(-60_000)],
		])('reports true for %s', async (_name, holder) => {
			await insertLease('a', { leaseSessionId: await holder() });

			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(true);
		});

		it('ignores rows of another kind', async () => {
			await insertOtherKindLease();

			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(false);
		});

		it('applies the same predicate as lockAndFetchClaimable', async () => {
			await insertLease('held', { leaseSessionId: ownSessionId });
			await insertLease('backoff', { nextStartAttemptAt: new Date(Date.now() + 60_000) });
			await insertLease('exhausted', { failedStartAttempts: 5 });
			await insertLease('unfinished');

			await expect(
				repository.hasClaimableWithoutLocking(
					filter({ maxFailedStartAttempts: 5, excludedKeys: k('unfinished') }),
					{},
				),
			).resolves.toBe(false);
		});

		it('reports false when the only row is removed', async () => {
			await insertLease('a', { removedAt: new Date(Date.now() - 1000) });

			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(false);
		});
	});

	describe('session row deletion', () => {
		it('deleting a session row changes no lease row', async () => {
			const sessionId = await insertSession(-60_000);
			await insertLease('a', { leaseSessionId: sessionId, fencingToken: 4 });
			const before = await findRow('a');

			await Container.get(LeaseSessionRepository).deleteSession(sessionId, {});

			expect(await findRow('a')).toEqual(before);
		});
	});

	describe('lockAndFetchClaimable', () => {
		it.each([
			['a session that expired', async () => await insertSession(-60_000)],
			['a session whose row is missing', async () => randomUUID()],
		])('takes rows held by %s', async (_name, holder) => {
			await insertLease('a', { leaseSessionId: await holder() });

			expect(await claimableKeys()).toEqual(['a']);
		});

		it('skips removed rows', async () => {
			await insertLease('removed', { removedAt: new Date(Date.now() - 1000) });
			await insertLease('kept');

			expect(await claimableKeys()).toEqual(['kept']);
		});

		it.each([
			['the own session', async () => ({ holder: ownSessionId, own: ownSessionId })],
			['another live session', async () => ({ holder: await insertSession(), own: ownSessionId })],
			[
				'the own session even when it has expired',
				async () => {
					const expiredOwn = await insertSession(-60_000);
					return { holder: expiredOwn, own: expiredOwn };
				},
			],
		])('skips rows held by %s', async (_name, sessions) => {
			const { holder, own } = await sessions();
			await insertLease('a', { leaseSessionId: holder });

			expect(await claimableKeys({ claimingSessionId: own })).toEqual([]);
		});

		it('takes rows whose next start attempt has passed and skips the ones in the future', async () => {
			await insertLease('passed', { nextStartAttemptAt: new Date(Date.now() - 60_000) });
			await insertLease('future', { nextStartAttemptAt: new Date(Date.now() + 60_000) });

			expect(await claimableKeys()).toEqual(['passed']);
		});

		it('treats a null maxFailedStartAttempts as no limit', async () => {
			await insertLease('a', { failedStartAttempts: 1000 });

			expect(await claimableKeys({ maxFailedStartAttempts: null })).toEqual(['a']);
		});

		it('takes rows below maxFailedStartAttempts and skips rows at it', async () => {
			await insertLease('below', { failedStartAttempts: 4 });
			await insertLease('at', { failedStartAttempts: 5 });
			await insertLease('above', { failedStartAttempts: 6 });

			expect(await claimableKeys({ maxFailedStartAttempts: 5 })).toEqual(['below']);
		});

		it('skips keys with unfinished holders', async () => {
			await insertLease('a');
			await insertLease('b');
			await insertLease('c');

			expect(await claimableKeys({ excludedKeys: k('a', 'c') })).toEqual(['b']);
		});

		it('skips only the row of an unfinished key whose unused fields are null', async () => {
			await insertWorkflowAndNodeLeases();

			const claimed = await Container.get(TransactionRunner).run({}, async (ctx) =>
				(await repository.lockAndFetchClaimable(filter({ excludedKeys: k('w') }), 10, ctx)).map(
					(row) => row.key,
				),
			);

			expect(claimed).toEqual([{ workflowId: 'w', nodeId: 'n' }]);
		});

		it('skips keys with unfinished holders beyond the bind parameter limit of the driver', async () => {
			const excludedKeys = Array.from({ length: 70_000 }, (_, i) => `held-${i}`);
			await insertLease('free');
			await insertLease(excludedKeys[excludedKeys.length - 1]);

			expect(await claimableKeys({ excludedKeys: k(...excludedKeys) })).toEqual(['free']);
		});

		it('orders by next start attempt with nulls first, then by ID', async () => {
			const past = (ms: number) => new Date(Date.now() - ms);
			await insertLease('c', { nextStartAttemptAt: past(60_000) });
			await insertLease('d', { nextStartAttemptAt: past(120_000) });
			await insertLease('b');
			await insertLease('a');

			expect(await claimableKeys()).toEqual(['b', 'a', 'd', 'c']);
		});

		it('returns at most the limit', async () => {
			await insertLease('a');
			await insertLease('b');
			await insertLease('c');

			expect(await claimableKeys({}, 2)).toEqual(['a', 'b']);
		});

		it('returns ID, key, data, failed start attempts, revoke time and the database time of the claim', async () => {
			await insertLease('a', { data: { name: 'x', n: 1 }, failedStartAttempts: 3 });
			const before = await readDbNow();

			const rows = await Container.get(TransactionRunner).run({}, async (ctx) => {
				return await repository.lockAndFetchClaimable(filter(), 10, ctx);
			});

			const after = await readDbNow();
			expect(rows).toEqual([
				{
					id: idOf('a'),
					key: { workflowId: 'a' },
					data: { name: 'x', n: 1 },
					failedStartAttempts: 3,
					revokedAt: null,
					lockedAt: expect.any(Date),
				},
			]);
			expect(rows[0].lockedAt.getTime()).toBeGreaterThanOrEqual(before);
			expect(rows[0].lockedAt.getTime()).toBeLessThanOrEqual(after);
		});
	});

	describe('hand-over', () => {
		const pastDeadline = () => new Date(Date.now() - (HANDOVER_SECONDS + 30) * 1000);

		it('takes a revoked row of another live session once the revoke is older than the hand-over deadline', async () => {
			const other = await insertSession();
			await insertLease('a', { leaseSessionId: other, revokedAt: pastDeadline() });

			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(true);
			expect(await claimableKeys()).toEqual(['a']);
		});

		it('returns the revoke time of a revoked row', async () => {
			const revokedAt = new Date(
				Math.floor(Date.now() / 1000) * 1000 - (HANDOVER_SECONDS + 30) * 1000,
			);
			await insertLease('a', { leaseSessionId: await insertSession(), revokedAt });

			const rows = await Container.get(TransactionRunner).run({}, async (ctx) => {
				return await repository.lockAndFetchClaimable(filter(), 10, ctx);
			});

			expect(rows.map((row) => row.revokedAt?.getTime())).toEqual([revokedAt.getTime()]);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'measures the hand-over deadline from the statement time, not the transaction start',
			async () => {
				const other = await insertSession();
				await insertLease('a', {
					leaseSessionId: other,
					revokedAt: new Date((await readDbNow()) - HANDOVER_SECONDS * 1000 + 300),
				});

				const keys = await Container.get(TransactionRunner).run({}, async (ctx) => {
					await sleep(600);
					return rowNames(await repository.lockAndFetchClaimable(filter(), 100, ctx));
				});

				expect(keys).toEqual(['a']);
			},
		);

		it.each([
			[
				'a revoke younger than the hand-over deadline',
				async () => ({
					leaseSessionId: await insertSession(),
					revokedAt: new Date(Date.now() - 1000),
				}),
			],
			[
				'a removed row',
				async () => ({
					leaseSessionId: await insertSession(),
					revokedAt: pastDeadline(),
					removedAt: pastDeadline(),
				}),
			],
			[
				'a row held by the own session',
				async () => ({ leaseSessionId: ownSessionId, revokedAt: pastDeadline() }),
			],
			[
				'an unrevoked row of another live session',
				async () => ({ leaseSessionId: await insertSession(), revokedAt: null }),
			],
		])('skips %s', async (_name, overrides) => {
			await insertLease('a', await overrides());

			await expect(repository.hasClaimableWithoutLocking(filter(), {})).resolves.toBe(false);
			expect(await claimableKeys()).toEqual([]);
		});
	});

	describe('concurrent claims', () => {
		it('never gives the same row to two parallel claims', async () => {
			const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
			for (const key of keys) await insertLease(key);
			const sessionA = await insertSession();
			const sessionB = await insertSession();

			const claim = async (runner: TransactionRunner, sessionId: string) =>
				await runner.run({}, async (ctx) => {
					const rows = await repository.lockAndFetchClaimable(
						filter({ claimingSessionId: sessionId }),
						3,
						ctx,
					);
					await sleep(100);
					await repository.assignToSession(
						kind,
						sessionId,
						rows.map((row, index) => assignment(nameOf(row.key), { fencingToken: index + 1 })),
						ctx,
					);
					return rowNames(rows);
				});

			const [first, second] = await Promise.all([
				claim(Container.get(TransactionRunner), sessionA),
				claim(secondaryRunner, sessionB),
			]);

			expect(first).toHaveLength(3);
			expect(second).toHaveLength(3);
			expect([...first, ...second].sort()).toEqual(keys);
			const rows = await leases().find({ where: { leaseKind: kind } });
			expect(
				rows.filter((row) => row.leaseSessionId === sessionA).map((row) => row.workflowId),
			).toEqual(expect.arrayContaining(first));
			expect(
				rows.filter((row) => row.leaseSessionId === sessionB).map((row) => row.workflowId),
			).toEqual(expect.arrayContaining(second));
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'skips rows another open transaction has locked',
			async () => {
				for (const key of ['a', 'b', 'c', 'd']) await insertLease(key);
				let releaseA!: () => void;
				const aMayFinish = new Promise<void>((resolve) => (releaseA = resolve));
				let aLocked!: (keys: string[]) => void;
				const aHasLocked = new Promise<string[]>((resolve) => (aLocked = resolve));

				const transactionA = secondaryRunner.run({}, async (ctx) => {
					const rows = await repository.lockAndFetchClaimable(filter(), 2, ctx);
					aLocked(rowNames(rows));
					await aMayFinish;
				});
				let lockedByA: string[];
				let takenByB: string[];
				try {
					lockedByA = await aHasLocked;
					takenByB = await Container.get(TransactionRunner).run({}, async (ctx) => {
						const rows = await repository.lockAndFetchClaimable(filter(), 4, ctx);
						return rowNames(rows);
					});
				} finally {
					releaseA();
					await transactionA;
				}

				expect(lockedByA).toEqual(['a', 'b']);
				expect(takenByB).toEqual(['c', 'd']);
			},
		);
	});

	describe('assignToSession', () => {
		it('sets session, token, claim time, attempts and backoff, and clears readiness', async () => {
			await insertLease('a', {
				failedStartAttempts: 2,
				readyAt: new Date(Date.now() - 1000),
			});
			const session = await insertSession();

			const dbBefore = await readDbNow();
			await repository.assignToSession(
				kind,
				session,
				[assignment('a', { fencingToken: 42, failedStartAttempts: 3, backoffSeconds: 30 })],
				{},
			);
			const dbAfter = await readDbNow();

			const row = await findRow('a');
			expect(row.leaseSessionId).toBe(session);
			expect(row.fencingToken).toBe(42);
			expect(row.failedStartAttempts).toBe(3);
			expect(row.readyAt).toBeNull();
			expect(row.claimedAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(row.claimedAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
			expect(row.nextStartAttemptAt!.getTime()).toBeGreaterThanOrEqual(dbBefore + 30_000 - 1000);
			expect(row.nextStartAttemptAt!.getTime()).toBeLessThanOrEqual(dbAfter + 30_000 + 1000);
		});

		it('assigns each row its own token and attempts and leaves other rows alone', async () => {
			await insertLease('a');
			await insertLease('b');
			await insertLease('c');
			const session = await insertSession();

			await repository.assignToSession(
				kind,
				session,
				[
					assignment('a', { fencingToken: 10, failedStartAttempts: 1 }),
					assignment('b', { fencingToken: 11, failedStartAttempts: 4 }),
				],
				{},
			);

			expect(await findRow('a')).toMatchObject({ fencingToken: 10, failedStartAttempts: 1 });
			expect(await findRow('b')).toMatchObject({ fencingToken: 11, failedStartAttempts: 4 });
			expect(await findRow('c')).toMatchObject({ leaseSessionId: null, failedStartAttempts: 0 });
		});

		it('clears the revocation of the row', async () => {
			await insertLease('a', { revokedAt: new Date(Date.now() - 1000) });
			const session = await insertSession();

			await repository.assignToSession(kind, session, [assignment('a')], {});

			expect((await findRow('a')).revokedAt).toBeNull();
		});

		it('writes inside the transaction of the context it is given', async () => {
			await insertLease('a');
			const session = await insertSession();

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.assignToSession(
						kind,
						session,
						[assignment('a', { fencingToken: 9 })],
						ctx,
					);
					throw new Error('roll back');
				}),
			).rejects.toThrow('roll back');

			expect(await findRow('a')).toMatchObject({ leaseSessionId: null, fencingToken: 0 });
		});

		it('throws when a lease row does not exist', async () => {
			const session = await insertSession();

			await expect(
				async () => await repository.assignToSession(kind, session, [assignment('missing')], {}),
			).rejects.toThrow(UnexpectedError);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'sets claim time and backoff from the statement start, not the transaction start',
			async () => {
				await insertLease('a');
				const session = await insertSession();

				const dbBefore = await readDbNow();
				await Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.lockAndFetchClaimable(filter(), 1, ctx);
					await sleep(1500);
					await repository.assignToSession(
						kind,
						session,
						[assignment('a', { backoffSeconds: 30 })],
						ctx,
					);
				});

				const row = await findRow('a');
				expect(row.claimedAt!.getTime()).toBeGreaterThanOrEqual(dbBefore + 1000);
				expect(row.nextStartAttemptAt!.getTime()).toBeGreaterThanOrEqual(dbBefore + 1000 + 30_000);
			},
		);
	});

	describe('markReadyIfStillHeld', () => {
		const heldRow = async (overrides: QueryDeepPartialEntity<Lease> = {}) => {
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				failedStartAttempts: 3,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
				lastError: 'boom',
				lastErrorAt: new Date(Date.now() - 1000),
				...overrides,
			});
		};

		it('sets readiness and clears attempts, backoff and error for the current holder', async () => {
			await heldRow();

			const dbBefore = await readDbNow();
			const result = await repository.markReadyIfStillHeld(
				fence('a', ownSessionId, 7),
				READY_TIMEOUT_MS,
				{},
			);
			const dbAfter = await readDbNow();

			const row = await findRow('a');
			expect(result).toBe(true);
			expect(row.readyAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(row.readyAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
			expect(row).toMatchObject({
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
		});

		it.each([
			[
				'a fence with another session',
				async () => {
					await heldRow();
					return fence('a', randomUUID(), 7);
				},
			],
			[
				'a fence with another token',
				async () => {
					await heldRow();
					return fence('a', ownSessionId, 8);
				},
			],
			[
				'a revoked row',
				async () => {
					await heldRow({ revokedAt: new Date(Date.now() - 1000) });
					return fence('a', ownSessionId, 7);
				},
			],
			[
				'a session that expired',
				async () => {
					const expired = await insertSession(-60_000);
					await heldRow({ leaseSessionId: expired });
					return fence('a', expired, 7);
				},
			],
		])('returns false and leaves the row unchanged for %s', async (_name, setup) => {
			const staleFence = await setup();
			const before = await findRow('a');

			const result = await repository.markReadyIfStillHeld(staleFence, READY_TIMEOUT_MS, {});

			expect(result).toBe(false);
			expect(await findRow('a')).toEqual(before);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'checks the session against the time of evaluation, not the transaction start',
			async () => {
				const shortLived = await insertSession(1000);
				await heldRow({ leaseSessionId: shortLived });
				const before = await findRow('a');

				const result = await Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.fetchHeldIdsAndTokens(kind, shortLived, 5000, ctx);
					await sleep(1500);
					return await repository.markReadyIfStillHeld(
						fence('a', shortLived, 7),
						READY_TIMEOUT_MS,
						ctx,
					);
				});

				expect(result).toBe(false);
				expect(await findRow('a')).toEqual(before);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'gives up a ready mark that waits for a lock longer than the timeout',
			async () => {
				await heldRow();
				const before = await findRow('a');
				let unlock!: () => void;
				const unlocked = new Promise<void>((resolve) => (unlock = resolve));
				let markLocked!: () => void;
				const locked = new Promise<void>((resolve) => (markLocked = resolve));
				const blocker = secondaryDataSource!.transaction(async (manager) => {
					await manager
						.createQueryBuilder(Lease, 'lease')
						.where('lease.leaseKind = :kind AND lease.workflowId = :key', { kind, key: 'a' })
						.setLock('pessimistic_write')
						.getOne();
					markLocked();
					await unlocked;
				});
				await locked;
				const unlockLater = setTimeout(unlock, 2000);

				try {
					await expect(
						repository.markReadyIfStillHeld(fence('a', ownSessionId, 7), 100, {}),
					).rejects.toThrow('statement timeout');
				} finally {
					clearTimeout(unlockLater);
					unlock();
					await blocker;
				}

				expect(await findRow('a')).toEqual(before);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb').each([
			{ inForce: '500', expected: '500ms' },
			{ inForce: '0', expected: '1234ms' },
		])(
			'limits its statement to $expected for a timeout of 1234 and a limit in force of $inForce',
			async ({ inForce, expected }) => {
				await heldRow();

				const timeout = await Container.get(TransactionRunner).run({}, async (ctx) => {
					const manager = entityManagerOf(ctx.trx!);
					await manager.query(`SET LOCAL statement_timeout = ${inForce}`);
					await repository.markReadyIfStillHeld(fence('a', ownSessionId, 7), 1234, ctx);
					const [row]: Array<{ statement_timeout: string }> =
						await manager.query('SHOW statement_timeout');
					return row.statement_timeout;
				});

				expect(timeout).toBe(expected);
			},
		);
	});

	describe('releaseIfStillHeld', () => {
		const released: LeaseHoldEnding = { type: 'released' };

		const endings: LeaseHoldEnding[] = [
			released,
			{ type: 'start-failed', error: 'boom' },
			{ type: 'start-given-back' },
			{ type: 'run-failed', error: 'boom', backoffSeconds: 5 },
		];

		it('clears holder and readiness and keeps attempts, backoff, token and error when released', async () => {
			const backoff = new Date(Date.now() + 60_000);
			const errorAt = new Date(Date.now() - 5000);
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				failedStartAttempts: 3,
				nextStartAttemptAt: backoff,
				readyAt: new Date(Date.now() - 1000),
				lastError: 'earlier failure',
				lastErrorAt: errorAt,
			});

			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				released,
				RELEASE_TIMEOUT_MS,
				{},
			);

			const row = await findRow('a');
			expect(result).toBe(true);
			expect(row).toMatchObject({
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 3,
				fencingToken: 7,
				lastError: 'earlier failure',
			});
			expect(row.nextStartAttemptAt!.getTime()).toBe(backoff.getTime());
			expect(row.lastErrorAt!.getTime()).toBe(errorAt.getTime());
		});

		it('records a failed start: keeps attempts and backoff and writes the error and its time', async () => {
			const backoff = new Date(Date.now() + 60_000);
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				failedStartAttempts: 2,
				nextStartAttemptAt: backoff,
			});

			const dbBefore = await readDbNow();
			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				{ type: 'start-failed', error: 'arming failed' },
				RELEASE_TIMEOUT_MS,
				{},
			);
			const dbAfter = await readDbNow();

			const row = await findRow('a');
			expect(result).toBe(true);
			expect(row).toMatchObject({
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 2,
				fencingToken: 7,
				lastError: 'arming failed',
			});
			expect(row.nextStartAttemptAt!.getTime()).toBe(backoff.getTime());
			expect(row.lastErrorAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(row.lastErrorAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
		});

		it.each<LeaseHoldEnding>([
			{ type: 'start-failed', error: 'bad\u0000text' },
			{ type: 'run-failed', error: 'bad\u0000text', backoffSeconds: 5 },
		])(
			'releases the lease and drops NUL characters from the error of a $type ending',
			async (ending) => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

				const result = await repository.releaseIfStillHeld(
					fence('a', ownSessionId, 7),
					ending,
					RELEASE_TIMEOUT_MS,
					{},
				);

				const row = await findRow('a');
				expect(result).toBe(true);
				expect(row.leaseSessionId).toBeNull();
				expect(row.lastError).toBe('badtext');
			},
		);

		it.each<LeaseHoldEnding>([
			{ type: 'start-failed', error: 'x'.repeat(3000) },
			{ type: 'run-failed', error: 'x'.repeat(3000), backoffSeconds: 5 },
		])('cuts the error of a $type ending longer than 2048 characters to 2048', async (ending) => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				ending,
				RELEASE_TIMEOUT_MS,
				{},
			);

			expect(result).toBe(true);
			expect((await findRow('a')).lastError).toBe('x'.repeat(2048));
		});

		it('gives a start attempt back: lowers attempts by one and clears the backoff', async () => {
			const errorAt = new Date(Date.now() - 5000);
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				failedStartAttempts: 3,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
				lastError: 'earlier failure',
				lastErrorAt: errorAt,
			});

			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				{ type: 'start-given-back' },
				RELEASE_TIMEOUT_MS,
				{},
			);

			const row = await findRow('a');
			expect(result).toBe(true);
			expect(row).toMatchObject({
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 2,
				nextStartAttemptAt: null,
				fencingToken: 7,
				lastError: 'earlier failure',
			});
			expect(row.lastErrorAt!.getTime()).toBe(errorAt.getTime());
		});

		it('keeps attempts at 0 when giving a start attempt back from 0', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

			await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				{ type: 'start-given-back' },
				RELEASE_TIMEOUT_MS,
				{},
			);

			expect(await findRow('a')).toMatchObject({
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
			});
		});

		it('records a runtime failure: sets the next attempt to statement start plus the backoff and writes the error', async () => {
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				failedStartAttempts: 0,
				readyAt: new Date(Date.now() - 1000),
			});

			const dbBefore = await readDbNow();
			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				{ type: 'run-failed', error: 'crashed', backoffSeconds: 30 },
				RELEASE_TIMEOUT_MS,
				{},
			);
			const dbAfter = await readDbNow();

			const row = await findRow('a');
			expect(result).toBe(true);
			expect(row).toMatchObject({
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 0,
				fencingToken: 7,
				lastError: 'crashed',
			});
			expect(row.nextStartAttemptAt!.getTime()).toBeGreaterThanOrEqual(dbBefore + 30_000 - 1000);
			expect(row.nextStartAttemptAt!.getTime()).toBeLessThanOrEqual(dbAfter + 30_000 + 1000);
			expect(row.lastErrorAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(row.lastErrorAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
		});

		it.each(endings)(
			'ignores a stale holder for the $type ending and keeps the row',
			async (ending) => {
				await insertLease('a', {
					leaseSessionId: ownSessionId,
					fencingToken: 7,
					failedStartAttempts: 3,
				});
				const before = await findRow('a');

				const otherSession = await repository.releaseIfStillHeld(
					fence('a', randomUUID(), 7),
					ending,
					RELEASE_TIMEOUT_MS,
					{},
				);
				const otherToken = await repository.releaseIfStillHeld(
					fence('a', ownSessionId, 8),
					ending,
					RELEASE_TIMEOUT_MS,
					{},
				);

				expect(otherSession).toBe(false);
				expect(otherToken).toBe(false);
				expect(await findRow('a')).toEqual(before);
			},
		);

		it.each(endings)(
			'deletes a removed row for its current holder for the $type ending',
			async (ending) => {
				await insertLease('a', {
					leaseSessionId: ownSessionId,
					fencingToken: 7,
					removedAt: new Date(Date.now() - 1000),
					revokedAt: new Date(Date.now() - 1000),
				});

				const result = await repository.releaseIfStillHeld(
					fence('a', ownSessionId, 7),
					ending,
					RELEASE_TIMEOUT_MS,
					{},
				);

				expect(result).toBe(true);
				expect(await leases().findOneBy({ leaseKind: kind, workflowId: 'a' })).toBeNull();
			},
		);

		it.each<LeaseHoldEnding>([
			{ type: 'start-failed', error: 'old holder failure' },
			{ type: 'run-failed', error: 'old holder failure', backoffSeconds: 30 },
			{ type: 'start-given-back' },
		])('releases a revoked row without writing the $type ending', async (ending) => {
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				revokedAt: new Date(Date.now() - 1000),
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});

			const result = await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				ending,
				RELEASE_TIMEOUT_MS,
				{},
			);

			expect(result).toBe(true);
			expect(await findRow('a')).toMatchObject({
				leaseSessionId: null,
				readyAt: null,
				fencingToken: 7,
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
		});

		it('writes no start failure on a row that is marked ready', async () => {
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				fencingToken: 7,
				readyAt: new Date(Date.now() - 1000),
				failedStartAttempts: 0,
				lastError: null,
			});

			await repository.releaseIfStillHeld(
				fence('a', ownSessionId, 7),
				{ type: 'start-failed', error: 'boom' },
				RELEASE_TIMEOUT_MS,
				{},
			);

			expect(await findRow('a')).toMatchObject({ leaseSessionId: null, lastError: null });
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'gives up a release that waits for a lock longer than the timeout',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				let unlock!: () => void;
				const unlocked = new Promise<void>((resolve) => (unlock = resolve));
				let markLocked!: () => void;
				const locked = new Promise<void>((resolve) => (markLocked = resolve));
				const blocker = secondaryDataSource!.transaction(async (manager) => {
					await manager
						.createQueryBuilder(Lease, 'lease')
						.where('lease.leaseKind = :kind AND lease.workflowId = :key', { kind, key: 'a' })
						.setLock('pessimistic_write')
						.getOne();
					markLocked();
					await unlocked;
				});
				await locked;
				const unlockLater = setTimeout(unlock, 2000);

				try {
					await expect(
						repository.releaseIfStillHeld(fence('a', ownSessionId, 7), released, 100, {}),
					).rejects.toThrow('statement timeout');
				} finally {
					clearTimeout(unlockLater);
					unlock();
					await blocker;
				}
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'limits how long its transaction may stay idle',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

				const timeout = await Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.releaseIfStillHeld(fence('a', ownSessionId, 7), released, 1234, ctx);
					const [row]: { idle_in_transaction_session_timeout: string }[] = await entityManagerOf(
						ctx.trx!,
					).query('SHOW idle_in_transaction_session_timeout');
					return row.idle_in_transaction_session_timeout;
				});

				expect(timeout).toBe('1234ms');
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'completes while another transaction holds the row for key share',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				const queryRunner = secondaryDataSource!.createQueryRunner();
				await queryRunner.connect();
				await queryRunner.startTransaction();
				try {
					await queryRunner.manager
						.createQueryBuilder(Lease, 'lease')
						.where('lease.leaseKind = :kind AND lease.workflowId = :key', { kind, key: 'a' })
						.setLock('for_key_share')
						.getOne();

					const timeout = new Promise<'timed out'>((resolve) =>
						setTimeout(() => resolve('timed out'), 2000),
					);
					const result = await Promise.race([
						repository.releaseIfStillHeld(
							fence('a', ownSessionId, 7),
							released,
							RELEASE_TIMEOUT_MS,
							{},
						),
						timeout,
					]);

					expect(result).toBe(true);
				} finally {
					await queryRunner.rollbackTransaction();
					await queryRunner.release();
				}
				expect((await findRow('a')).leaseSessionId).toBeNull();
			},
		);
	});

	describe('releaseAllOfSession', () => {
		const holdFor = (leaseSessionId: string, fencingToken: number) => ({
			leaseSessionId,
			fencingToken,
		});

		it('releases every row of the session and gives back the attempt of a row whose start never finished', async () => {
			const NOT_READY_ROW_AFTER = {
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 1,
				nextStartAttemptAt: null,
				lastError: 'earlier failure',
			};
			const READY_ROW_AFTER = {
				leaseSessionId: null,
				readyAt: null,
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
			};
			await insertLease('not-ready', {
				...holdFor(ownSessionId, 7),
				failedStartAttempts: 2,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
				lastError: 'earlier failure',
				lastErrorAt: new Date(Date.now() - 1000),
			});
			await insertLease('ready', { ...holdFor(ownSessionId, 8), failedStartAttempts: 3 });
			await repository.markReadyIfStillHeld(fence('ready', ownSessionId, 8), READY_TIMEOUT_MS, {});

			await repository.releaseAllOfSession(kind, ownSessionId, null, {});

			expect(await findRow('not-ready')).toMatchObject(NOT_READY_ROW_AFTER);
			expect(await findRow('ready')).toMatchObject(READY_ROW_AFTER);
		});

		it('keeps the attempt and the backoff of a row whose start timed out', async () => {
			const STARTED_ROW = {
				failedStartAttempts: 3,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
			};
			await insertLease('timed-out', { ...holdFor(ownSessionId, 7), ...STARTED_ROW });
			await insertLease('shut-down', { ...holdFor(ownSessionId, 8), ...STARTED_ROW });

			await repository.releaseAllOfSession(
				kind,
				ownSessionId,
				{
					fencingTokens: [7],
					error: 'Holder did not become ready',
				},
				{},
			);

			const timedOutRow = await findRow('timed-out');
			expect(timedOutRow.leaseSessionId).toBeNull();
			expect(timedOutRow.failedStartAttempts).toBe(3);
			expect(timedOutRow.nextStartAttemptAt).not.toBeNull();
			expect(timedOutRow.lastError).toBe('Holder did not become ready');
			expect(timedOutRow.lastErrorAt).not.toBeNull();
			expect(await findRow('shut-down')).toMatchObject({
				leaseSessionId: null,
				failedStartAttempts: 2,
				nextStartAttemptAt: null,
			});
		});

		it('gives back the attempt of a row whose fencing token differs from the kept entry', async () => {
			await insertLease('reused-id', {
				...holdFor(ownSessionId, 9),
				failedStartAttempts: 3,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
			});

			await repository.releaseAllOfSession(
				kind,
				ownSessionId,
				{
					fencingTokens: [7],
					error: 'Holder did not become ready',
				},
				{},
			);

			expect(await findRow('reused-id')).toMatchObject({
				leaseSessionId: null,
				failedStartAttempts: 2,
				nextStartAttemptAt: null,
			});
		});

		it('writes no start error to a row that sync revoked for new data', async () => {
			const RESET_ROW_AFTER = {
				leaseSessionId: null,
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			};
			await insertLease('reset', {
				...holdFor(ownSessionId, 7),
				revokedAt: new Date(Date.now() - 1000),
			});

			await repository.releaseAllOfSession(
				kind,
				ownSessionId,
				{ fencingTokens: [7], error: 'Holder did not become ready' },
				{},
			);

			expect(await findRow('reset')).toMatchObject(RESET_ROW_AFTER);
		});

		it('writes no start error to a row that is marked ready', async () => {
			await insertLease('ready', {
				...holdFor(ownSessionId, 7),
				readyAt: new Date(Date.now() - 1000),
				lastError: null,
			});

			await repository.releaseAllOfSession(
				kind,
				ownSessionId,
				{ fencingTokens: [7], error: 'Holder did not become ready' },
				{},
			);

			expect(await findRow('ready')).toMatchObject({ leaseSessionId: null, lastError: null });
		});

		it('deletes a row of the session marked removed', async () => {
			await insertLease('removed', {
				...holdFor(ownSessionId, 7),
				removedAt: new Date(Date.now() - 1000),
				revokedAt: new Date(Date.now() - 1000),
			});

			await repository.releaseAllOfSession(kind, ownSessionId, null, {});

			expect(await leases().findOneBy({ leaseKind: kind, workflowId: 'removed' })).toBeNull();
		});

		it('leaves rows of other sessions and released rows unchanged', async () => {
			const otherSessionId = await insertSession();
			await insertLease('other-session', {
				...holdFor(otherSessionId, 7),
				failedStartAttempts: 2,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
			});
			await insertLease('released', {
				failedStartAttempts: 2,
				nextStartAttemptAt: new Date(Date.now() + 60_000),
			});
			const otherSessionRowBefore = await findRow('other-session');
			const releasedRowBefore = await findRow('released');

			await repository.releaseAllOfSession(kind, ownSessionId, null, {});

			expect(await findRow('other-session')).toEqual(otherSessionRowBefore);
			expect(await findRow('released')).toEqual(releasedRowBefore);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'releases the session while a holder fence lock stays open on a row marked removed',
			async () => {
				await insertLease('locked-removed', holdFor(ownSessionId, 7));
				await insertLease('other', holdFor(ownSessionId, 8));
				let finishFenced!: () => void;
				const fencedMayFinish = new Promise<void>((resolve) => (finishFenced = resolve));
				let fenceChecked!: (held: boolean) => void;
				const fenceHasChecked = new Promise<boolean>((resolve) => (fenceChecked = resolve));
				const fenced = secondaryRunner.run({}, async (ctx) => {
					fenceChecked(
						await repository.lockAndCheckStillHeld(fence('locked-removed', ownSessionId, 7), ctx),
					);
					await fencedMayFinish;
				});
				await fenceHasChecked;
				await leases().update(
					{ leaseKind: kind, workflowId: 'locked-removed' },
					{ removedAt: new Date(Date.now() - 1000), revokedAt: new Date(Date.now() - 1000) },
				);

				const BOUND_MS = 1500;
				const release = repository.releaseAllOfSession(kind, ownSessionId, null, {});
				const outcome = await Promise.race([
					release.then(() => 'released'),
					sleep(BOUND_MS).then(() => 'still waiting'),
				]);
				const lockedRemovedRow = await leases().findOneBy({
					leaseKind: kind,
					workflowId: 'locked-removed',
				});
				const otherRow = await findRow('other');
				finishFenced();
				await fenced;
				await release;

				expect(outcome).toBe('released');
				expect(otherRow.leaseSessionId).toBeNull();
				expect(lockedRemovedRow?.leaseSessionId).toBeNull();
				expect(lockedRemovedRow?.removedAt).not.toBeNull();
			},
		);
	});

	describe('lockAndCheckStillHeld', () => {
		const heldRow = async (overrides: QueryDeepPartialEntity<Lease> = {}) => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7, ...overrides });
		};

		const checkInTransaction = async (holderFence: LeaseHolderFence) =>
			await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.lockAndCheckStillHeld(holderFence, ctx),
			);

		it('reports true for the holder at its token while its session is live', async () => {
			await heldRow();

			await expect(checkInTransaction(fence('a', ownSessionId, 7))).resolves.toBe(true);
		});

		it('reports false for another fencing token', async () => {
			await heldRow();

			await expect(checkInTransaction(fence('a', ownSessionId, 8))).resolves.toBe(false);
		});

		it('reports false for a revoked row', async () => {
			await heldRow({ revokedAt: new Date(Date.now() - 1000) });

			await expect(checkInTransaction(fence('a', ownSessionId, 7))).resolves.toBe(false);
		});

		it('reports false when the session has expired', async () => {
			const expired = await insertSession(-1000);
			await heldRow({ leaseSessionId: expired });

			await expect(checkInTransaction(fence('a', expired, 7))).resolves.toBe(false);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'keeps a claim from taking the row until the fenced transaction ends',
			async () => {
				const holder = await insertSession();
				await heldRow({ leaseSessionId: holder });
				let finishFenced!: () => void;
				const fencedMayFinish = new Promise<void>((resolve) => (finishFenced = resolve));
				let fenceChecked!: (held: boolean) => void;
				const fenceHasChecked = new Promise<boolean>((resolve) => (fenceChecked = resolve));

				const fenced = secondaryRunner.run({}, async (ctx) => {
					fenceChecked(await repository.lockAndCheckStillHeld(fence('a', holder, 7), ctx));
					await fencedMayFinish;
				});
				const held = await fenceHasChecked;
				await expireSession(holder);

				const takenDuringFence = await claimableKeys();
				finishFenced();
				await fenced;
				const takenAfterFence = await claimableKeys();

				expect(held).toBe(true);
				expect(takenDuringFence).toEqual([]);
				expect(takenAfterFence).toEqual(['a']);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'leaves the row claimable while the transaction stays open after a failed check',
			async () => {
				const expired = await insertSession(-1000);
				await heldRow({ leaseSessionId: expired });
				let finishFenced!: () => void;
				const fencedMayFinish = new Promise<void>((resolve) => (finishFenced = resolve));
				let fenceChecked!: (held: boolean) => void;
				const fenceHasChecked = new Promise<boolean>((resolve) => (fenceChecked = resolve));

				const fenced = secondaryRunner.run({}, async (ctx) => {
					fenceChecked(await repository.lockAndCheckStillHeld(fence('a', expired, 7), ctx));
					await fencedMayFinish;
				});
				const held = await fenceHasChecked;
				const takenDuringFence = await claimableKeys();
				finishFenced();
				await fenced;

				expect(held).toBe(false);
				expect(takenDuringFence).toEqual(['a']);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'reads the session expiry after waiting for a conflicting lock',
			async () => {
				const holder = await insertSession();
				await heldRow({ leaseSessionId: holder });
				const blocker = secondaryDataSource!.createQueryRunner();
				await blocker.connect();
				await blocker.startTransaction();
				await blocker.manager
					.getRepository(Lease)
					.createQueryBuilder('l')
					.select('1')
					.where('l.leaseKind = :kind AND l.workflowId = :key', { kind, key: 'a' })
					.setLock('pessimistic_write')
					.getRawOne();
				await Container.get(DataSource)
					.getRepository(LeaseSession)
					.createQueryBuilder()
					.update()
					.set({ expiresAt: () => dbTxNowPlusMsLiteral(true, 300) })
					.where('id = :id', { id: holder })
					.execute();

				const startedAt = Date.now();
				const fenced = Container.get(TransactionRunner).run(
					{},
					async (ctx) => await repository.lockAndCheckStillHeld(fence('a', holder, 7), ctx),
				);
				await sleep(800);
				await blocker.commitTransaction();
				await blocker.release();

				await expect(fenced).resolves.toBe(false);
				expect(Date.now() - startedAt).toBeGreaterThanOrEqual(800);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'locks the row without a subtransaction',
			async () => {
				await heldRow();

				const subtransactions = await Container.get(TransactionRunner).run({}, async (ctx) => {
					await expect(
						repository.lockAndCheckStillHeld(fence('a', ownSessionId, 7), ctx),
					).resolves.toBe(true);
					const rows: Array<{ count: number }> = await entityManagerOf(ctx.trx!).query(
						`SELECT s.subxact_count AS count
						FROM pg_stat_get_backend_idset() AS b(id), pg_stat_get_backend_subxact(b.id) AS s
						WHERE pg_stat_get_backend_pid(b.id) = pg_backend_pid()`,
					);
					return rows[0].count;
				});

				expect(subtransactions).toBe(0);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'ends a fenced transaction that outlives its limit and frees the row',
			async () => {
				const holder = await insertSession();
				await heldRow({ leaseSessionId: holder });

				let limitSet!: () => void;
				const limitHasBeenSet = new Promise<void>((resolve) => (limitSet = resolve));

				const fenced = secondaryRunner.run({}, async (ctx) => {
					await repository.lockAndCheckStillHeld(fence('a', holder, 7), ctx);
					const version = await repository.readPostgresServerVersion(ctx);
					await repository.limitFencedTransaction(
						version !== undefined && version >= 170000
							? { transactionTimeoutMs: 1000 }
							: { statementTimeoutMs: 1000, idleInTransactionTimeoutMs: 1000 },
						ctx,
					);
					limitSet();
					await sleep(4000);
				});
				const outcome = fenced.then(
					() => 'committed',
					() => 'ended',
				);
				await limitHasBeenSet;
				await expireSession(holder);

				const takenBeforeLimit = await claimableKeys();
				await sleep(2000);
				const takenWhileHolderSleeps = await claimableKeys();

				expect(takenBeforeLimit).toEqual([]);
				expect(takenWhileHolderSleeps).toEqual(['a']);
				expect(await outcome).toBe('ended');
			},
			10_000,
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'keeps a claim off the row when a revoke and a release commit during the fence',
			async () => {
				const holder = await insertSession();
				await heldRow({ leaseSessionId: holder });
				let finishFenced!: () => void;
				const fencedMayFinish = new Promise<void>((resolve) => (finishFenced = resolve));
				let fenceChecked!: (held: boolean) => void;
				const fenceHasChecked = new Promise<boolean>((resolve) => (fenceChecked = resolve));

				const fenced = secondaryRunner.run({}, async (ctx) => {
					fenceChecked(await repository.lockAndCheckStillHeld(fence('a', holder, 7), ctx));
					await fencedMayFinish;
				});
				const held = await fenceHasChecked;
				await repository.replaceDataAndRevokeHeld(
					kind,
					[{ key: { workflowId: 'a' }, data: { name: 'changed-a' }, dataHash: 'changed-hash-a' }],
					{},
				);
				const released = await repository.releaseIfStillHeld(
					fence('a', holder, 7),
					{ type: 'released' },
					RELEASE_TIMEOUT_MS,
					{},
				);
				await expireSession(holder);

				const takenDuringFence = await claimableKeys();
				finishFenced();
				await fenced;
				const takenAfterFence = await claimableKeys();

				expect(held).toBe(true);
				expect(released).toBe(true);
				expect(takenDuringFence).toEqual([]);
				expect(takenAfterFence).toEqual(['a']);
			},
		);
	});

	describe('limitFencedTransaction', () => {
		it.each([0, -1, 1.5, Number.NaN])('rejects a timeout of %s', async (timeoutMs) => {
			await expect(
				repository.limitFencedTransaction({ transactionTimeoutMs: timeoutMs }, {}),
			).rejects.toThrow('transactionTimeoutMs must be a positive safe integer');
		});
	});

	describe('readPostgresServerVersion', () => {
		it('returns the server version number on Postgres and undefined on SQLite', async () => {
			const version = await repository.readPostgresServerVersion({});

			if (isPostgres) {
				expect(version).toBeGreaterThanOrEqual(100000);
			} else {
				expect(version).toBeUndefined();
			}
		});
	});

	describe('fetchHeldIdsAndTokens', () => {
		it('returns the ID and token of the rows the session holds', async () => {
			const other = await insertSession();
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 3 });
			await insertLease('b', { leaseSessionId: ownSessionId, fencingToken: 4 });
			await insertLease('c', { leaseSessionId: other, fencingToken: 5 });
			await insertLease('d');

			const rows = await repository.fetchHeldIdsAndTokens(kind, ownSessionId, 5000, {});

			expect([...rows].sort((x, y) => x.id - y.id)).toEqual([
				{ id: idOf('a'), fencingToken: 3, revoked: false },
				{ id: idOf('b'), fencingToken: 4, revoked: false },
			]);
		});

		it('reports which held rows are revoked', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 3 });
			await insertLease('b', {
				leaseSessionId: ownSessionId,
				fencingToken: 4,
				revokedAt: new Date(Date.now() - 1000),
			});

			const rows = await repository.fetchHeldIdsAndTokens(kind, ownSessionId, 5000, {});

			expect([...rows].sort((x, y) => x.id - y.id)).toEqual([
				{ id: idOf('a'), fencingToken: 3, revoked: false },
				{ id: idOf('b'), fencingToken: 4, revoked: true },
			]);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'gives up a read that waits longer than the timeout',
			async () => {
				let unlock!: () => void;
				const unlocked = new Promise<void>((resolve) => (unlock = resolve));
				let markLocked!: () => void;
				const locked = new Promise<void>((resolve) => (markLocked = resolve));
				const blocker = secondaryDataSource!.transaction(async (manager) => {
					await manager.query(`LOCK TABLE ${leases().metadata.tablePath} IN ACCESS EXCLUSIVE MODE`);
					markLocked();
					await unlocked;
				});
				await locked;

				try {
					await expect(
						repository.fetchHeldIdsAndTokens(kind, ownSessionId, 100, {}),
					).rejects.toThrow('statement timeout');
				} finally {
					unlock();
					await blocker;
				}
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			"restores the statement timeout of the caller's transaction",
			async () => {
				const timeout = await Container.get(TransactionRunner).run({}, async (ctx) => {
					const manager = entityManagerOf(ctx.trx!);
					await manager.query("SET LOCAL statement_timeout = '7s'");
					await repository.fetchHeldIdsAndTokens(kind, ownSessionId, 100, ctx);
					const [row]: Array<{ statement_timeout: string }> =
						await manager.query('SHOW statement_timeout');
					return row.statement_timeout;
				});

				expect(timeout).toBe('7s');
			},
		);
	});

	describe('insertMissing', () => {
		const desired = (key: string, overrides: Partial<DesiredLease> = {}): DesiredLease => ({
			key: { workflowId: key },
			data: { name: `new-${key}` },
			dataHash: `new-hash-${key}`,
			...overrides,
		});

		it('inserts rows with their data, no holder and fencing token 0', async () => {
			await repository.insertMissing(kind, [desired('a'), desired('b', { data: { n: 2 } })], {});

			expect(await findRow('a')).toMatchObject({
				data: { name: 'new-a' },
				dataHash: 'new-hash-a',
				leaseSessionId: null,
				fencingToken: 0,
				revokedAt: null,
			});
			expect(await findRow('b')).toMatchObject({
				data: { n: 2 },
				dataHash: 'new-hash-b',
				leaseSessionId: null,
				fencingToken: 0,
			});
		});

		it('leaves an existing key untouched', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
			const before = await findRow('a');

			await repository.insertMissing(kind, [desired('a'), desired('b')], {});

			expect(await findRow('a')).toEqual(before);
			expect(await findRow('b')).toMatchObject({ dataHash: 'new-hash-b', fencingToken: 0 });
		});

		it('inserts all of 250 rows', async () => {
			const keys = Array.from({ length: 250 }, (_, index) => `key-${index}`);

			await repository.insertMissing(
				kind,
				keys.map((key) => desired(key)),
				{},
			);

			const rows = await leases().findBy({ leaseKind: kind });
			expect(rows.map((row) => row.workflowId).sort()).toEqual([...keys].sort());
		});

		it('inserts a key with an unused field once and keeps keys that hold the value in other fields', async () => {
			await repository.insertMissing(kind, [desired('w')], {});

			await repository.insertMissing(
				kind,
				[
					desired('w'),
					{ key: { nodeId: 'w' }, data: {}, dataHash: 'node-only' },
					{ key: { workflowId: 'w', nodeId: 'n' }, data: {}, dataHash: 'both' },
				],
				{},
			);

			const rows = await leases().find({ where: { leaseKind: kind }, order: { dataHash: 'ASC' } });
			expect(rows).toMatchObject([
				{ workflowId: 'w', nodeId: 'n', dataHash: 'both' },
				{ workflowId: 'w', nodeId: null, dataHash: 'new-hash-w' },
				{ workflowId: null, nodeId: 'w', dataHash: 'node-only' },
			]);
		});
	});

	describe('replaceDataAndRevokeHeld', () => {
		const changed = (key: string): DesiredLease => ({
			key: { workflowId: key },
			data: { name: `changed-${key}` },
			dataHash: `changed-hash-${key}`,
		});

		const failedRow = (
			overrides: QueryDeepPartialEntity<Lease> = {},
		): QueryDeepPartialEntity<Lease> => ({
			failedStartAttempts: 3,
			nextStartAttemptAt: new Date(Date.now() + 60_000),
			lastError: 'boom',
			lastErrorAt: new Date(Date.now() - 1000),
			...overrides,
		});

		it('replaces the data of a held row, revokes it and clears attempts and error', async () => {
			await insertLease('a', failedRow({ leaseSessionId: ownSessionId, fencingToken: 7 }));

			const dbBefore = await readDbNow();
			await repository.replaceDataAndRevokeHeld(kind, [changed('a')], {});
			const dbAfter = await readDbNow();

			const row = await findRow('a');
			expect(row).toMatchObject({
				data: { name: 'changed-a' },
				dataHash: 'changed-hash-a',
				leaseSessionId: ownSessionId,
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
			expect(row.revokedAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
			expect(row.revokedAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
		});

		it('keeps the first revocation time when a held row is replaced again', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
			await repository.replaceDataAndRevokeHeld(kind, [changed('a')], {});
			const firstRevokedAt = (await findRow('a')).revokedAt!.getTime();
			await sleep(1100);

			await repository.replaceDataAndRevokeHeld(
				kind,
				[{ key: { workflowId: 'a' }, data: { name: 'again' }, dataHash: 'again-hash' }],
				{},
			);

			const row = await findRow('a');
			expect(row.dataHash).toBe('again-hash');
			expect(row.revokedAt!.getTime()).toBe(firstRevokedAt);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'stamps the revocation with the statement time, not the transaction start',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

				const transactionStart = await Container.get(TransactionRunner).run({}, async (ctx) => {
					const manager = (
						ctx.trx as unknown as {
							getEntityManager(): { query(sql: string): Promise<Array<{ start: Date | string }>> };
						}
					).getEntityManager();
					const [{ start }] = await manager.query('SELECT CURRENT_TIMESTAMP AS "start"');
					await sleep(200);
					await repository.replaceDataAndRevokeHeld(kind, [changed('a')], ctx);
					return parseDbTime(start).getTime();
				});

				expect((await findRow('a')).revokedAt!.getTime()).toBeGreaterThanOrEqual(
					transactionStart + 190,
				);
			},
		);

		it('replaces the data of an unheld row without revoking it and clears attempts and error', async () => {
			await insertLease('a', failedRow());

			await repository.replaceDataAndRevokeHeld(kind, [changed('a')], {});

			expect(await findRow('a')).toMatchObject({
				data: { name: 'changed-a' },
				dataHash: 'changed-hash-a',
				leaseSessionId: null,
				revokedAt: null,
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
		});

		it('leaves rows it is not given alone', async () => {
			await insertLease('a');
			await insertLease('b', { leaseSessionId: ownSessionId });
			const before = await findRow('b');

			await repository.replaceDataAndRevokeHeld(kind, [changed('a')], {});

			expect(await findRow('b')).toEqual(before);
		});

		it('replaces 150 rows of held and unheld leases in one call', async () => {
			const keys = Array.from({ length: 150 }, (_, index) => `key-${index}`);
			const isHeld = (index: number) => index % 2 === 0;
			for (const [index, key] of keys.entries()) {
				await insertLease(key, isHeld(index) ? { leaseSessionId: ownSessionId } : {});
			}

			await repository.replaceDataAndRevokeHeld(kind, keys.map(changed), {});

			const rows = await leases().findBy({ leaseKind: kind });
			expect(rows).toHaveLength(150);
			for (const [index, key] of keys.entries()) {
				const row = rows.find((candidate) => candidate.workflowId === key)!;
				expect(row.data).toEqual({ name: `changed-${key}` });
				expect(row.dataHash).toBe(`changed-hash-${key}`);
				if (isHeld(index)) {
					expect(row.revokedAt).toBeInstanceOf(Date);
				} else {
					expect(row.revokedAt).toBeNull();
				}
			}
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'completes while another transaction holds the row for key share',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				const queryRunner = secondaryDataSource!.createQueryRunner();
				await queryRunner.connect();
				await queryRunner.startTransaction();
				try {
					await queryRunner.manager
						.createQueryBuilder(Lease, 'lease')
						.where('lease.leaseKind = :kind AND lease.workflowId = :key', { kind, key: 'a' })
						.setLock('for_key_share')
						.getOne();

					const timeout = new Promise<'timed out'>((resolve) =>
						setTimeout(() => resolve('timed out'), 2000),
					);
					const result = await Promise.race([
						repository
							.replaceDataAndRevokeHeld(kind, [changed('a')], {})
							.then(() => 'done' as const),
						timeout,
					]);

					expect(result).toBe('done');
				} finally {
					await queryRunner.rollbackTransaction();
					await queryRunner.release();
				}
				expect((await findRow('a')).dataHash).toBe('changed-hash-a');
			},
		);

		it('returns only the keys that have a row', async () => {
			await insertLease('a');
			await insertLease('b');

			const updated = await repository.replaceDataAndRevokeHeld(
				kind,
				[changed('a'), changed('missing'), changed('b')],
				{},
			);

			expect(namesOf(updated).sort()).toEqual(['a', 'b']);
			expect(await leases().findOneBy({ leaseKind: kind, workflowId: 'missing' })).toBeNull();
		});

		it('changes only the row whose unused fields are null', async () => {
			await insertWorkflowAndNodeLeases();

			const updated = await repository.replaceDataAndRevokeHeld(kind, [changed('w')], {});

			expect(updated).toEqual([{ workflowId: 'w' }]);
			const rows = await leases().findBy({ leaseKind: kind });
			expect(rows.map((row) => row.dataHash).sort()).toEqual(['changed-hash-w', 'hash-w-and-n']);
		});

		it('clears the removal of a row', async () => {
			await insertLease('a', {
				leaseSessionId: ownSessionId,
				removedAt: new Date(Date.now() - 1000),
				revokedAt: new Date(Date.now() - 1000),
			});
			await insertLease('b', { removedAt: new Date(Date.now() - 1000) });

			await repository.replaceDataAndRevokeHeld(kind, [changed('a'), changed('b')], {});

			expect((await findRow('a')).removedAt).toBeNull();
			expect((await findRow('b')).removedAt).toBeNull();
		});
	});

	describe('removeOrMarkRemoved', () => {
		type RemoveResult = {
			deleted: StoredLeaseKey[];
			marked: StoredLeaseKey[];
			skipped: StoredLeaseKey[];
		};

		const removalNames = (result: RemoveResult) => ({
			deleted: namesOf(result.deleted).sort(),
			marked: namesOf(result.marked).sort(),
			skipped: namesOf(result.skipped).sort(),
		});

		const lockInOtherTransaction = async <T>(
			keys: string[],
			lock: 'for_key_share' | 'for_no_key_update',
			work: () => Promise<T>,
		): Promise<T> => {
			const queryRunner = secondaryDataSource!.createQueryRunner();
			await queryRunner.connect();
			await queryRunner.startTransaction();
			try {
				await queryRunner.manager
					.createQueryBuilder(Lease, 'lease')
					.where('lease.leaseKind = :kind AND lease.workflowId IN (:...keys)', { kind, keys })
					.setLock(lock)
					.getMany();
				return await work();
			} finally {
				await queryRunner.rollbackTransaction();
				await queryRunner.release();
			}
		};

		const removeWithin2s = async (keys: string[]): Promise<RemoveResult | 'timed out'> => {
			const timeout = new Promise<'timed out'>((resolve) =>
				setTimeout(() => resolve('timed out'), 2000),
			);
			return await Promise.race([repository.removeOrMarkRemoved(kind, k(...keys), {}), timeout]);
		};

		it('deletes unlocked rows, ignores keys without a row and reports the deleted keys', async () => {
			await insertLease('a');
			await insertLease('b', { leaseSessionId: ownSessionId, fencingToken: 7 });
			await insertLease('c');

			const result = await repository.removeOrMarkRemoved(kind, k('a', 'b', 'missing'), {});

			expect(removalNames(result)).toEqual({
				deleted: ['a', 'b'],
				marked: [],
				skipped: [],
			});
			const rows = await leases().findBy({ leaseKind: kind });
			expect(rows.map((row) => row.workflowId)).toEqual(['c']);
		});

		it('deletes only the row whose unused fields are null', async () => {
			await insertWorkflowAndNodeLeases();

			const result = await repository.removeOrMarkRemoved(kind, k('w'), {});

			expect(result).toEqual({ deleted: [{ workflowId: 'w' }], marked: [], skipped: [] });
			const rows = await leases().findBy({ leaseKind: kind });
			expect(rows.map((row) => row.id)).toEqual([idOf('w-and-n')]);
		});

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'marks rows under a key share lock removed and revoked and deletes the others',
			async () => {
				const earlierRevoke = new Date(Date.now() - 60_000);
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				await insertLease('b', {
					leaseSessionId: ownSessionId,
					fencingToken: 8,
					revokedAt: earlierRevoke,
				});
				await insertLease('c');

				const dbBefore = await readDbNow();
				const result = await lockInOtherTransaction(
					['a', 'b'],
					'for_key_share',
					async () => await removeWithin2s(['a', 'b', 'c']),
				);
				const dbAfter = await readDbNow();

				expect(result).not.toBe('timed out');
				expect(removalNames(result as RemoveResult)).toEqual({
					deleted: ['c'],
					marked: ['a', 'b'],
					skipped: [],
				});
				expect(await leases().findOneBy({ leaseKind: kind, workflowId: 'c' })).toBeNull();
				const a = await findRow('a');
				expect(a.leaseSessionId).toBe(ownSessionId);
				expect(a.removedAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
				expect(a.removedAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
				expect(a.revokedAt!.getTime()).toBeGreaterThanOrEqual(dbBefore - 1000);
				expect(a.revokedAt!.getTime()).toBeLessThanOrEqual(dbAfter + 1000);
				const b = await findRow('b');
				expect(b.removedAt).toBeInstanceOf(Date);
				expect(b.revokedAt!.getTime()).toBe(earlierRevoke.getTime());
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'waits for a no key update lock and marks the row that the other transaction freed',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				const queryRunner = secondaryDataSource!.createQueryRunner();
				await queryRunner.connect();
				await queryRunner.startTransaction();
				try {
					await queryRunner.manager
						.createQueryBuilder(Lease, 'lease')
						.where('lease.leaseKind = :kind AND lease.workflowId = :key', { kind, key: 'a' })
						.setLock('for_no_key_update')
						.getMany();

					const removal = repository.removeOrMarkRemoved(kind, k('a'), {});
					const pause = new Promise<'pending'>((resolve) =>
						setTimeout(() => resolve('pending'), 500),
					);
					expect(await Promise.race([removal.then(() => 'done' as const), pause])).toBe('pending');

					await queryRunner.manager.update(
						Lease,
						{ leaseKind: kind, workflowId: 'a' },
						{ leaseSessionId: null },
					);
					await queryRunner.commitTransaction();

					expect(removalNames(await removal)).toEqual({ deleted: [], marked: ['a'], skipped: [] });
				} finally {
					if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
					await queryRunner.release();
				}
				const a = await findRow('a');
				expect(a.leaseSessionId).toBeNull();
				expect(a.removedAt).toBeInstanceOf(Date);
			},
		);

		it.runIf(process.env.DB_TYPE === 'postgresdb')(
			'reports a row still under a no key update lock after the lock timeout as skipped and keeps the other removals',
			async () => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });
				await insertLease('b');
				const before = await findRow('a');

				const result = await lockInOtherTransaction(
					['a'],
					'for_no_key_update',
					async () => await repository.removeOrMarkRemoved(kind, k('a', 'b'), {}),
				);

				expect(removalNames(result)).toEqual({ deleted: ['b'], marked: [], skipped: ['a'] });
				expect(await findRow('a')).toEqual(before);
				expect(await leases().findOneBy({ leaseKind: kind, workflowId: 'b' })).toBeNull();
			},
		);
	});

	describe('fetchStoredDigests', () => {
		const digest = (key: string, removed = false) => ({
			key: { workflowId: key },
			dataHash: `hash-${key}`,
			removed,
			held: false,
			revoked: false,
		});

		it('returns the key and hash of the stored rows among the requested keys', async () => {
			await insertLease('a');
			await insertLease('b');
			await insertLease('c');

			const digests = await repository.fetchStoredDigests(kind, k('a', 'c', 'missing'), {});

			expect([...digests].sort(byName)).toEqual([digest('a'), digest('c')]);
		});

		it('reports which rows are removed', async () => {
			await insertLease('a', { removedAt: new Date(Date.now() - 1000) });
			await insertLease('b');

			const digests = await repository.fetchStoredDigests(kind, k('a', 'b'), {});

			expect([...digests].sort(byName)).toEqual([digest('a', true), digest('b')]);
		});

		it('reports which rows are held and which are revoked', async () => {
			await insertLease('held', { leaseSessionId: ownSessionId });
			await insertLease('revoked', {
				leaseSessionId: ownSessionId,
				revokedAt: new Date(Date.now() - 1000),
			});
			await insertLease('free');

			const digests = await repository.fetchStoredDigests(kind, k('held', 'revoked', 'free'), {});

			expect(
				Object.fromEntries(
					digests.map(({ key, held, revoked }) => [key.workflowId, { held, revoked }]),
				),
			).toEqual({
				held: { held: true, revoked: false },
				revoked: { held: true, revoked: true },
				free: { held: false, revoked: false },
			});
		});

		it('ignores rows of another kind', async () => {
			await insertOtherKindLease();

			await expect(repository.fetchStoredDigests(kind, k('a'), {})).resolves.toEqual([]);
		});

		it('returns the stored rows among 600 requested keys', async () => {
			const keys = Array.from({ length: 600 }, (_, index) => `key-${index}`);
			for (let start = 0; start < keys.length; start += 100) {
				await leases().insert(
					keys.slice(start, start + 100).map((key) => ({
						leaseKind: kind,
						workflowId: key,
						data: {},
						dataHash: `hash-${key}`,
					})),
				);
			}

			const digests = await repository.fetchStoredDigests(kind, k(...keys, 'missing'), {});

			expect(digests).toHaveLength(600);
			expect(new Set(rowNames(digests))).toEqual(new Set(keys));
			expect(digests.every(({ key, dataHash }) => dataHash === `hash-${nameOf(key)}`)).toBe(true);
		});

		it('matches a field that the key does not use only to a null column', async () => {
			await insertWorkflowAndNodeLeases();
			await insertLease('n-only', { workflowId: null, nodeId: 'w' });

			const digests = await repository.fetchStoredDigests(kind, k('w'), {});

			expect(digests).toEqual([digest('w')]);
		});
	});

	describe('fetchStatusRows', () => {
		const DB_PAST = () => new Date(Date.now() - 1000);
		const SESSION_HOST = 'host-1';
		const statusRow = (key: string, overrides: Record<string, unknown> = {}) => ({
			key: { workflowId: key },
			fencingToken: 0,
			failedStartAttempts: 0,
			lastError: null,
			ready: false,
			revoked: false,
			holderHostId: null,
			holderLive: false,
			...overrides,
		});

		it('returns the session host and a live holder for a row whose session is live', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId });

			const rows = await repository.fetchStatusRows(kind, k('a'), {});

			expect(rows).toEqual([statusRow('a', { holderHostId: SESSION_HOST, holderLive: true })]);
		});

		it('returns the session host and no live holder for a row whose session expired', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId });
			await expireSession(ownSessionId);

			const rows = await repository.fetchStatusRows(kind, k('a'), {});

			expect(rows).toEqual([statusRow('a', { holderHostId: SESSION_HOST, holderLive: false })]);
		});

		it('returns no host and no live holder for a row without a session', async () => {
			await insertLease('a');

			const rows = await repository.fetchStatusRows(kind, k('a'), {});

			expect(rows).toEqual([statusRow('a', { holderHostId: null, holderLive: false })]);
		});

		it('reports ready and revoked rows', async () => {
			await insertLease('ready', { leaseSessionId: ownSessionId, readyAt: DB_PAST() });
			await insertLease('revoked', {
				leaseSessionId: ownSessionId,
				readyAt: DB_PAST(),
				revokedAt: DB_PAST(),
			});
			await insertLease('neither', { leaseSessionId: ownSessionId });

			const rows = await repository.fetchStatusRows(kind, k('ready', 'revoked', 'neither'), {});

			expect(
				Object.fromEntries(
					rows.map(({ key, ready, revoked }) => [nameOf(key), { ready, revoked }]),
				),
			).toEqual({
				ready: { ready: true, revoked: false },
				revoked: { ready: true, revoked: true },
				neither: { ready: false, revoked: false },
			});
		});

		it('returns the attempts, the last error and the fencing token', async () => {
			await insertLease('a', { failedStartAttempts: 3, lastError: 'boom', fencingToken: 7 });

			const rows = await repository.fetchStatusRows(kind, k('a'), {});

			expect(rows).toEqual([
				statusRow('a', { failedStartAttempts: 3, lastError: 'boom', fencingToken: 7 }),
			]);
		});

		it('leaves out removed rows, missing keys and rows of another kind', async () => {
			await insertLease('a');
			await insertLease('removed', { removedAt: DB_PAST() });
			await insertOtherKindLease();

			const rows = await repository.fetchStatusRows(kind, k('a', 'removed', 'missing'), {});

			expect(rowNames(rows)).toEqual(['a']);
		});

		it('returns the rows among 600 requested keys', async () => {
			const keys = Array.from({ length: 600 }, (_, index) => `key-${index}`);
			for (let start = 0; start < keys.length; start += 100) {
				await leases().insert(
					keys.slice(start, start + 100).map((key) => ({
						leaseKind: kind,
						workflowId: key,
						data: {},
						dataHash: `hash-${key}`,
					})),
				);
			}

			const rows = await repository.fetchStatusRows(kind, k(...keys, 'missing'), {});

			expect(rows).toHaveLength(600);
			expect(new Set(rowNames(rows))).toEqual(new Set(keys));
		});

		it('matches a field that the key does not use only to a null column', async () => {
			await insertWorkflowAndNodeLeases();
			await insertLease('n-only', { workflowId: null, nodeId: 'w' });

			const rows = await repository.fetchStatusRows(kind, k('w'), {});

			expect(rows).toEqual([statusRow('w')]);
		});

		it('writes no lease or session row', async () => {
			await insertLease('a', { leaseSessionId: ownSessionId });
			const snapshot = async () => ({
				lease: await leases().find(),
				sessions: await Container.get(DataSource).getRepository(LeaseSession).find(),
			});
			const before = await snapshot();

			await repository.fetchStatusRows(kind, k('a'), {});
			const after = await snapshot();

			expect(after).toEqual(before);
		});
	});

	describe('fetchRefsAfterId', () => {
		it('returns the ID and key of every stored lease of the kind in ID order when no ID is given', async () => {
			for (const key of ['c', 'a']) await insertLease(key);
			await insertLease('d-and-n', { workflowId: 'd', nodeId: 'n' });

			await expect(repository.fetchRefsAfterId(kind, undefined, 10, {})).resolves.toEqual([
				{ id: idOf('c'), key: { workflowId: 'c' } },
				{ id: idOf('a'), key: { workflowId: 'a' } },
				{ id: idOf('d-and-n'), key: { workflowId: 'd', nodeId: 'n' } },
			]);
		});

		it('returns only the leases with a greater ID than the given one', async () => {
			for (const key of ['a', 'b', 'c', 'd', 'e']) await insertLease(key);
			const page = async (afterKey: string) =>
				rowNames(await repository.fetchRefsAfterId(kind, idOf(afterKey), 2, {}));

			await expect(page('b')).resolves.toEqual(['c', 'd']);
			await expect(page('d')).resolves.toEqual(['e']);
			await expect(page('e')).resolves.toEqual([]);
		});

		it('ignores rows of another kind', async () => {
			await insertOtherKindLease();
			await insertLease('b');

			await expect(repository.fetchRefsAfterId(kind, undefined, 10, {})).resolves.toEqual([
				{ id: idOf('b'), key: { workflowId: 'b' } },
			]);
		});
	});

	describe('boundary checks', () => {
		it.each([0, 1.5, Number.NaN, -1, Number.POSITIVE_INFINITY])(
			'rejects limit %s',
			async (limit) => {
				await expect(
					async () => await repository.lockAndFetchClaimable(filter(), limit, {}),
				).rejects.toThrow(UnexpectedError);
			},
		);

		it.each<Partial<LeaseAssignment>>([
			{ backoffSeconds: -1 },
			{ backoffSeconds: Number.NaN },
			{ backoffSeconds: Number.POSITIVE_INFINITY },
			{ fencingToken: -1 },
			{ fencingToken: 1.5 },
			{ fencingToken: Number.NaN },
			{ failedStartAttempts: -1 },
			{ failedStartAttempts: 1.5 },
			{ failedStartAttempts: Number.NaN },
		])('rejects an assignment with %o', async (overrides) => {
			await expect(
				async () =>
					await repository.assignToSession(kind, ownSessionId, [assignment('a', overrides)], {}),
			).rejects.toThrow(UnexpectedError);
		});

		it.each([-1, 1.5, Number.NaN])(
			'rejects maxFailedStartAttempts %s',
			async (maxFailedStartAttempts) => {
				await expect(
					async () =>
						await repository.hasClaimableWithoutLocking(filter({ maxFailedStartAttempts }), {}),
				).rejects.toThrow(UnexpectedError);
			},
		);

		it.each([-1, 1.5, Number.NaN])('rejects handoverSeconds %s', async (handoverSeconds) => {
			await expect(
				async () => await repository.hasClaimableWithoutLocking(filter({ handoverSeconds }), {}),
			).rejects.toThrow(UnexpectedError);
			await expect(
				async () => await repository.lockAndFetchClaimable(filter({ handoverSeconds }), 1, {}),
			).rejects.toThrow(UnexpectedError);
		});

		it('rejects a fencing token in a fence', async () => {
			await expect(
				async () =>
					await repository.releaseIfStillHeld(
						fence('a', ownSessionId, -1),
						{ type: 'released' },
						RELEASE_TIMEOUT_MS,
						{},
					),
			).rejects.toThrow(UnexpectedError);
		});

		it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
			'rejects a runtime failure with backoff %s',
			async (backoffSeconds) => {
				await insertLease('a', { leaseSessionId: ownSessionId, fencingToken: 7 });

				await expect(
					async () =>
						await repository.releaseIfStillHeld(
							fence('a', ownSessionId, 7),
							{ type: 'run-failed', error: 'crashed', backoffSeconds },
							RELEASE_TIMEOUT_MS,
							{},
						),
				).rejects.toThrow(UnexpectedError);
				expect((await findRow('a')).leaseSessionId).toBe(ownSessionId);
			},
		);
	});
});
