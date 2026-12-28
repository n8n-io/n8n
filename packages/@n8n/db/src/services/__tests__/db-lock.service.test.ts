import type { DatabaseConfig } from '@n8n/config';
import { QueryFailedError } from '@n8n/typeorm';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { DbLockUnavailableError } from '../db-lock-unavailable.error';
import { DbLockService } from '../db-lock.service';
import { Transaction } from '../transaction';
import { TypeOrmTransaction } from '../typeorm-transaction';

describe('DbLockService', () => {
	const mockTx = mock<EntityManager>();
	const dataSource = mock<DataSource>();
	const databaseConfig = mock<DatabaseConfig>();

	const transactionMock =
		vi.fn<(...args: [(tx: EntityManager) => Promise<unknown>]) => Promise<unknown>>();

	let service: DbLockService;

	beforeEach(() => {
		vi.resetAllMocks();
		transactionMock.mockImplementation(async (fn) => await fn(mockTx));
		dataSource.manager.transaction = transactionMock as never;
		mockTx.query.mockResolvedValue([]);
		service = new DbLockService(dataSource, databaseConfig);
	});

	describe('withLock', () => {
		it('should acquire advisory lock and execute fn on Postgres', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			const result = await service.withLock(1001, fn);

			expect(result).toBe('result');
			expect(mockTx.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1)', [1001]);
			expect(fn).toHaveBeenCalledWith(mockTx, {
				trx: expect.any(TypeOrmTransaction) as TypeOrmTransaction,
			});
		});

		it('should skip advisory lock on SQLite and still execute fn', async () => {
			databaseConfig.type = 'sqlite';
			const fn = vi.fn().mockResolvedValue('result');

			const result = await service.withLock(1001, fn);

			expect(result).toBe('result');
			expect(mockTx.query).not.toHaveBeenCalled();
			expect(fn).toHaveBeenCalledWith(mockTx, {
				trx: expect.any(TypeOrmTransaction) as TypeOrmTransaction,
			});
		});

		it('should set lock_timeout when timeoutMs is provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			await service.withLock(1001, fn, { timeoutMs: 5000 });

			expect(mockTx.query).toHaveBeenCalledWith("SET LOCAL lock_timeout = '5000'");
			expect(mockTx.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1)', [1001]);
		});

		it('should not set lock_timeout when timeoutMs is not provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			await service.withLock(1001, fn);

			expect(mockTx.query).not.toHaveBeenCalledWith(expect.stringContaining('lock_timeout'));
			expect(mockTx.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1)', [1001]);
		});

		it('should disable all lock-killing timeouts when waitIndefinitely is set', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			await service.withLock(1001, fn, { waitIndefinitely: true });

			expect(mockTx.query).toHaveBeenCalledWith('SET LOCAL statement_timeout = 0');
			expect(mockTx.query).toHaveBeenCalledWith('SET LOCAL lock_timeout = 0');
			expect(mockTx.query).toHaveBeenCalledWith(
				'SET LOCAL idle_in_transaction_session_timeout = 0',
			);
		});

		it('should not touch statement timeouts without waitIndefinitely', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			await service.withLock(1001, fn);
			await service.withLock(1001, fn, { timeoutMs: 5000 });

			expect(mockTx.query).not.toHaveBeenCalledWith(expect.stringContaining('statement_timeout'));
			expect(mockTx.query).not.toHaveBeenCalledWith(
				expect.stringContaining('idle_in_transaction_session_timeout'),
			);
		});

		it('should reject combining timeoutMs and waitIndefinitely at compile time', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			// @ts-expect-error timeoutMs and waitIndefinitely are mutually exclusive
			await service.withLock(1001, fn, { timeoutMs: 5000, waitIndefinitely: true });
		});

		it('should use the two-key lock form when subKey is provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');

			const result = await service.withLock(1005, fn, { subKey: -12345 });

			expect(result).toBe('result');
			expect(mockTx.query).toHaveBeenCalledWith(
				'SELECT pg_advisory_xact_lock($1, $2)',
				[1005, -12345],
			);
			expect(fn).toHaveBeenCalledWith(mockTx, {
				trx: expect.any(TypeOrmTransaction) as TypeOrmTransaction,
			});
		});

		it('should include both keys in the timeout error message when subKey is provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			const timeoutError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1, $2)',
				[1005, -12345],
				new Error('canceling statement due to lock timeout'),
			);

			mockTx.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(timeoutError);

			await expect(service.withLock(1005, fn, { timeoutMs: 5000, subKey: -12345 })).rejects.toThrow(
				/Timed out waiting for DbLock 1005:-12345 after 5000ms/,
			);
		});

		it('should throw OperationalError when lock timeout is exceeded', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			const timeoutError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1)',
				[1001],
				new Error('canceling statement due to lock timeout'),
			);

			// First call succeeds (SET LOCAL), second call throws (advisory lock)
			mockTx.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(timeoutError);

			await expect(service.withLock(1001, fn, { timeoutMs: 5000 })).rejects.toThrow(
				OperationalError,
			);
			expect(fn).not.toHaveBeenCalled();
		});

		it('should include timeout details in OperationalError message', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			const timeoutError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1)',
				[1001],
				new Error('canceling statement due to lock timeout'),
			);

			mockTx.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(timeoutError);

			await expect(service.withLock(1001, fn, { timeoutMs: 5000 })).rejects.toThrow(
				/Timed out waiting for DbLock 1001 after 5000ms/,
			);
		});

		it('should propagate non-timeout errors unchanged', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			const otherError = new Error('connection lost');

			mockTx.query.mockRejectedValueOnce(otherError);

			await expect(service.withLock(1001, fn)).rejects.toThrow('connection lost');
			expect(fn).not.toHaveBeenCalled();
		});
	});

	describe('withLockContext', () => {
		it('forwards the lock subkey', async () => {
			databaseConfig.type = 'postgresdb';

			await service.withLockContext(1001, async () => undefined, { subKey: -12345 });

			expect(mockTx.query).toHaveBeenCalledWith(
				'SELECT pg_advisory_xact_lock($1, $2)',
				[1001, -12345],
			);
		});

		it('provides an opaque context for the locked transaction', async () => {
			databaseConfig.type = 'sqlite';
			const fn = vi.fn().mockResolvedValue('result');

			await expect(service.withLockContext(1001, fn)).resolves.toBe('result');
			expect(fn).toHaveBeenCalledWith({
				trx: expect.any(TypeOrmTransaction) as TypeOrmTransaction,
			});
		});
	});

	describe('lockInTransaction', () => {
		class OtherTransaction extends Transaction {}

		it('locks on the caller transaction on Postgres and opens no transaction of its own', async () => {
			databaseConfig.type = 'postgresdb';

			await service.lockInTransaction(1001, { trx: new TypeOrmTransaction(mockTx) });

			expect(mockTx.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1)', [1001]);
			expect(transactionMock).not.toHaveBeenCalled();
		});

		it('turns a Postgres lock timeout into an OperationalError with no wait time in the message, and keeps the cause', async () => {
			databaseConfig.type = 'postgresdb';
			const timeoutError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1)',
				[1001],
				new Error('canceling statement due to lock timeout'),
			);
			mockTx.query.mockRejectedValueOnce(timeoutError);

			const locking = service.lockInTransaction(1001, { trx: new TypeOrmTransaction(mockTx) });

			await expect(locking).rejects.toBeInstanceOf(OperationalError);
			await expect(locking).rejects.toThrow(/^Timed out waiting for DbLock 1001$/);
			await expect(locking).rejects.toHaveProperty('cause', timeoutError);
		});

		it('rethrows a Postgres error that is not a lock timeout unchanged', async () => {
			databaseConfig.type = 'postgresdb';
			const otherError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1)',
				[1001],
				new Error('deadlock detected'),
			);
			mockTx.query.mockRejectedValueOnce(otherError);

			await expect(
				service.lockInTransaction(1001, { trx: new TypeOrmTransaction(mockTx) }),
			).rejects.toBe(otherError);
		});

		it('limits only the lock wait to timeoutMs on Postgres, and gives back the previous limit', async () => {
			databaseConfig.type = 'postgresdb';
			mockTx.query.mockImplementation(async (query: string) =>
				query === 'SHOW lock_timeout' ? [{ lock_timeout: '30s' }] : [],
			);

			await service.lockInTransaction(
				1001,
				{ trx: new TypeOrmTransaction(mockTx) },
				{ timeoutMs: 10000 },
			);

			expect(mockTx.query.mock.calls).toEqual([
				['SHOW lock_timeout'],
				["SET LOCAL lock_timeout = '10000'"],
				['SELECT pg_advisory_xact_lock($1)', [1001]],
				["SELECT set_config('lock_timeout', $1, true)", ['30s']],
			]);
			expect(transactionMock).not.toHaveBeenCalled();
		});

		it('names the wait time when the lock wait times out after timeoutMs', async () => {
			databaseConfig.type = 'postgresdb';
			const timeoutError = new QueryFailedError(
				'SELECT pg_advisory_xact_lock($1)',
				[1001],
				new Error('canceling statement due to lock timeout'),
			);
			mockTx.query.mockImplementation(async (query: string) => {
				if (query === 'SHOW lock_timeout') return [{ lock_timeout: '0' }];
				if (query.startsWith('SELECT pg_advisory_xact_lock')) throw timeoutError;
				return [];
			});

			const locking = service.lockInTransaction(
				1001,
				{ trx: new TypeOrmTransaction(mockTx) },
				{ timeoutMs: 10000 },
			);

			await expect(locking).rejects.toBeInstanceOf(OperationalError);
			await expect(locking).rejects.toThrow(/^Timed out waiting for DbLock 1001 after 10000ms$/);
			// The aborted transaction cannot run another statement, so no reset is sent.
			expect(mockTx.query).not.toHaveBeenCalledWith(
				"SELECT set_config('lock_timeout', $1, true)",
				expect.anything(),
			);
		});

		it('runs no query and opens no transaction on SQLite', async () => {
			databaseConfig.type = 'sqlite';

			await service.lockInTransaction(
				1001,
				{ trx: new TypeOrmTransaction(mockTx) },
				{ timeoutMs: 10000 },
			);

			expect(mockTx.query).not.toHaveBeenCalled();
			expect(transactionMock).not.toHaveBeenCalled();
		});

		describe.each(['postgresdb', 'sqlite'] as const)('on %s', (type) => {
			beforeEach(() => {
				databaseConfig.type = type;
			});

			it.each([
				[
					'a context with no transaction',
					{},
					'DbLockService.lockInTransaction requires an active transaction',
				],
				[
					'a read-only transaction',
					{ trx: new TypeOrmTransaction(mockTx, undefined, true) },
					'Cannot acquire a lock inside a read-only transaction',
				],
				[
					'a transaction that the TypeORM runner did not create',
					{ trx: new OtherTransaction() },
					'Transaction was not created by the TypeORM runner',
				],
			])('rejects %s and runs no query', async (_, ctx, message) => {
				const locking = service.lockInTransaction(1001, ctx);

				await expect(locking).rejects.toBeInstanceOf(UnexpectedError);
				await expect(locking).rejects.toThrow(message);
				expect(mockTx.query).not.toHaveBeenCalled();
			});
		});
	});

	describe('tryWithLockContext', () => {
		it('passes the active transaction in an operation context', async () => {
			databaseConfig.type = 'postgresdb';
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: true }]);
			const run = vi.fn(async () => 'result');

			await expect(service.tryWithLockContext(1001, run, { subKey: 7 })).resolves.toBe('result');

			expect(run).toHaveBeenCalledWith({ trx: expect.any(TypeOrmTransaction) });
			expect(mockTx.query).toHaveBeenCalledWith(
				'SELECT pg_try_advisory_xact_lock($1, $2)',
				[1001, 7],
			);
		});
	});

	describe('tryWithLock', () => {
		it('should execute fn when lock is acquired', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: true }]);

			const result = await service.tryWithLock(1001, fn);

			expect(result).toBe('result');
			expect(mockTx.query).toHaveBeenCalledWith('SELECT pg_try_advisory_xact_lock($1)', [1001]);
			expect(fn).toHaveBeenCalledWith(mockTx);
		});

		it('should throw DbLockUnavailableError when lock is already held', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: false }]);

			const error = await service.tryWithLock(1001, fn).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(DbLockUnavailableError);
			expect(error).toBeInstanceOf(OperationalError);
			expect((error as OperationalError).message).toMatch(
				/DbLock 1001 is already held by another process/,
			);
			expect(fn).not.toHaveBeenCalled();
		});

		it('should skip advisory lock on SQLite and execute fn', async () => {
			databaseConfig.type = 'sqlite';
			const fn = vi.fn().mockResolvedValue('result');

			const result = await service.tryWithLock(1001, fn);

			expect(result).toBe('result');
			expect(mockTx.query).not.toHaveBeenCalled();
			expect(fn).toHaveBeenCalledWith(mockTx);
		});

		it('should use the two-key try-lock form when subKey is provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn().mockResolvedValue('result');
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: true }]);

			const result = await service.tryWithLock(1006, fn, { subKey: -999 });

			expect(result).toBe('result');
			expect(mockTx.query).toHaveBeenCalledWith(
				'SELECT pg_try_advisory_xact_lock($1, $2)',
				[1006, -999],
			);
			expect(fn).toHaveBeenCalledWith(mockTx);
		});

		it('should include both keys in the already-held error when subKey is provided', async () => {
			databaseConfig.type = 'postgresdb';
			const fn = vi.fn();
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: false }]);

			await expect(service.tryWithLock(1006, fn, { subKey: -999 })).rejects.toThrow(
				/DbLock 1006:-999 is already held/,
			);
			expect(fn).not.toHaveBeenCalled();
		});
	});

	describe('tryWithLockContext', () => {
		it('provides an opaque context for the locked transaction', async () => {
			databaseConfig.type = 'postgresdb';
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: true }]);
			const fn = vi.fn().mockResolvedValue('result');

			const result = await service.tryWithLockContext(1001, fn, { subKey: 7 });

			expect(result).toBe('result');
			expect(mockTx.query).toHaveBeenCalledWith(
				'SELECT pg_try_advisory_xact_lock($1, $2)',
				[1001, 7],
			);
			expect(fn).toHaveBeenCalledWith({
				trx: expect.any(TypeOrmTransaction) as TypeOrmTransaction,
			});
		});

		it('throws DbLockUnavailableError without running fn when the lock is held', async () => {
			databaseConfig.type = 'postgresdb';
			mockTx.query.mockResolvedValueOnce([{ pg_try_advisory_xact_lock: false }]);
			const fn = vi.fn();

			await expect(service.tryWithLockContext(1001, fn)).rejects.toBeInstanceOf(
				DbLockUnavailableError,
			);
			expect(fn).not.toHaveBeenCalled();
		});
	});

	describe('SQLite in-process mutex', () => {
		beforeEach(() => {
			databaseConfig.type = 'sqlite';
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('should serialize concurrent withLock calls for the same lockId', async () => {
			const executionOrder: string[] = [];
			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				executionOrder.push('fn1-start');
				await firstBlocking;
				executionOrder.push('fn1-end');
				return 'first';
			});
			const fn2 = vi.fn(async () => {
				executionOrder.push('fn2-start');
				return 'second';
			});

			const p1 = service.withLock(1001, fn1);
			const p2 = service.withLock(1001, fn2);

			// fn1 has started but fn2 should not have
			await new Promise((r) => setImmediate(r));
			expect(fn1).toHaveBeenCalled();
			expect(fn2).not.toHaveBeenCalled();

			resolveFirst();
			const [r1, r2] = await Promise.all([p1, p2]);

			expect(r1).toBe('first');
			expect(r2).toBe('second');
			expect(executionOrder).toEqual(['fn1-start', 'fn1-end', 'fn2-start']);
		});

		it('should scope the in-process mutex by subKey', async () => {
			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				await firstBlocking;
				return 'first';
			});
			const fn2 = vi.fn(async () => 'second');
			const fn3 = vi.fn(async () => 'third');

			const p1 = service.withLock(1001, fn1, { subKey: 1 });
			// Different subKey — must not block
			const p2 = service.withLock(1001, fn2, { subKey: 2 });
			// Same subKey — must block until fn1 releases
			const p3 = service.withLock(1001, fn3, { subKey: 1 });

			await new Promise((r) => setImmediate(r));
			expect(fn1).toHaveBeenCalled();
			expect(fn2).toHaveBeenCalled();
			expect(fn3).not.toHaveBeenCalled();

			resolveFirst();
			const results = await Promise.all([p1, p2, p3]);
			expect(results).toEqual(['first', 'second', 'third']);
		});

		it('should scope tryWithLock by subKey (fail-fast per sub-scope)', async () => {
			let resolveHold!: () => void;
			const holding = new Promise<void>((r) => {
				resolveHold = r;
			});
			const holder = vi.fn(async () => {
				await holding;
				return 'held';
			});

			// Hold subKey 1 via a blocking withLock.
			const p1 = service.withLock(1006, holder, { subKey: 1 });
			await new Promise((r) => setImmediate(r));
			expect(holder).toHaveBeenCalled();

			// Same subKey → tryWithLock can't acquire and fails fast.
			await expect(service.tryWithLock(1006, vi.fn(), { subKey: 1 })).rejects.toThrow(
				OperationalError,
			);
			// Different subKey → acquires immediately.
			await expect(service.tryWithLock(1006, async () => 'ok', { subKey: 2 })).resolves.toBe('ok');

			resolveHold();
			await p1;
		});

		it('should not block different lockIds', async () => {
			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				await firstBlocking;
				return 'first';
			});
			const fn2 = vi.fn(async () => 'second');

			const p1 = service.withLock(1001, fn1);
			const p2 = service.withLock(9999, fn2);

			// Both should start since they use different lockIds
			await new Promise((r) => setImmediate(r));
			expect(fn1).toHaveBeenCalled();
			expect(fn2).toHaveBeenCalled();

			resolveFirst();
			const [r1, r2] = await Promise.all([p1, p2]);
			expect(r1).toBe('first');
			expect(r2).toBe('second');
		});

		it('should reject with OperationalError when withLock timeout expires', async () => {
			vi.useFakeTimers();

			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				await firstBlocking;
				return 'first';
			});
			const fn2 = vi.fn().mockResolvedValue('second');

			const p1 = service.withLock(1001, fn1);
			const p2 = service.withLock(1001, fn2, { timeoutMs: 100 });

			vi.advanceTimersByTime(100);

			await expect(p2).rejects.toThrow(OperationalError);
			await expect(p2).rejects.toThrow(/Timed out waiting for DbLock 1001 after 100ms/);
			expect(fn2).not.toHaveBeenCalled();

			resolveFirst();
			await p1;
		});

		it('should fail tryWithLock immediately when lock is held', async () => {
			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				await firstBlocking;
				return 'first';
			});
			const fn2 = vi.fn().mockResolvedValue('second');

			const p1 = service.withLock(1001, fn1);

			// Wait for fn1 to start (lock is held)
			await new Promise((r) => setImmediate(r));

			const error = await service.tryWithLock(1001, fn2).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(DbLockUnavailableError);
			expect((error as Error).message).toMatch(/DbLock 1001 is already held by another process/);
			expect(fn2).not.toHaveBeenCalled();

			resolveFirst();
			await p1;
		});

		it('should release lock when fn throws in withLock', async () => {
			const fn1 = vi.fn().mockRejectedValue(new Error('fn1 failed'));
			const fn2 = vi.fn().mockResolvedValue('second');

			await expect(service.withLock(1001, fn1)).rejects.toThrow('fn1 failed');

			const result = await service.withLock(1001, fn2);
			expect(result).toBe('second');
		});

		it('should release lock when fn throws in tryWithLock', async () => {
			const fn1 = vi.fn().mockRejectedValue(new Error('fn1 failed'));
			const fn2 = vi.fn().mockResolvedValue('second');

			await expect(service.tryWithLock(1001, fn1)).rejects.toThrow('fn1 failed');

			const result = await service.tryWithLock(1001, fn2);
			expect(result).toBe('second');
		});

		it('should treat double-release as a safe no-op', async () => {
			let resolveFirst!: () => void;
			const firstBlocking = new Promise<void>((r) => {
				resolveFirst = r;
			});

			const fn1 = vi.fn(async () => {
				await firstBlocking;
				return 'first';
			});
			const fn2 = vi.fn().mockResolvedValue('second');
			const fn3 = vi.fn().mockResolvedValue('third');

			const p1 = service.withLock(1001, fn1);
			const p2 = service.withLock(1001, fn2);

			await new Promise((r) => setImmediate(r));

			// fn1 holds the lock, fn2 is queued
			resolveFirst();
			await Promise.all([p1, p2]);

			// The internal release for p1 already fired once (via finally).
			// If double-release corrupted state, fn3 would fail or deadlock.
			const result = await service.withLock(1001, fn3);
			expect(result).toBe('third');
		});

		it('should execute 3+ waiters in FIFO order', async () => {
			const executionOrder: string[] = [];
			let resolve1!: () => void;
			let resolve2!: () => void;
			const blocking1 = new Promise<void>((r) => {
				resolve1 = r;
			});
			const blocking2 = new Promise<void>((r) => {
				resolve2 = r;
			});

			const fn1 = vi.fn(async () => {
				executionOrder.push('fn1');
				await blocking1;
				return 'first';
			});
			const fn2 = vi.fn(async () => {
				executionOrder.push('fn2');
				await blocking2;
				return 'second';
			});
			const fn3 = vi.fn(async () => {
				executionOrder.push('fn3');
				return 'third';
			});

			const p1 = service.withLock(1001, fn1);
			const p2 = service.withLock(1001, fn2);
			const p3 = service.withLock(1001, fn3);

			await new Promise((r) => setImmediate(r));
			expect(executionOrder).toEqual(['fn1']);

			resolve1();
			await p1;
			await new Promise((r) => setImmediate(r));
			expect(executionOrder).toEqual(['fn1', 'fn2']);

			resolve2();
			const [r2, r3] = await Promise.all([p2, p3]);

			expect(r2).toBe('second');
			expect(r3).toBe('third');
			expect(executionOrder).toEqual(['fn1', 'fn2', 'fn3']);
		});
	});
});
