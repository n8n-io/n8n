import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { DataSource, QueryFailedError } from '@n8n/typeorm';
import type { EntityManager } from '@n8n/typeorm';
import { OperationalError, UnexpectedError } from '@n8n/errors';

import { DbLockUnavailableError } from './db-lock-unavailable.error';
import type { OperationContext } from './transaction';
import { TypeOrmTransaction, entityManagerOf } from './typeorm-transaction';

/**
 * Centrally managed advisory lock IDs. Every Postgres advisory lock
 * used in the application MUST be registered here to prevent collisions.
 * IDs 2000–2999 are reserved for `@n8n/engine`, which defines its locks in its own package.
 */
export const enum DbLock {
	AUTH_ROLES_SYNC = 1001,
	TRUSTED_KEY_REFRESH = 1002,
	WORKFLOW_STATISTICS_ROLLUP = 1003,
	WORKFLOW_REVIEW_MUTATION = 1004,
	MIGRATIONS = 1005,
	EVAL_COLLECTION_RERUN = 1006,
	INSTANCE_AI_SETTINGS = 1007,
	DATA_ENCRYPTION_KEY_SEED = 1008,
	INSIGHTS_COMPACTION = 1009,
	/** Unscoped for quota reservations; scoped by app for storage mutations. */
	APPS_STORAGE = 1010,
	EXECUTION_LEDGER_FOLD = 1011,
	SKILL_NAMES = 1012,
	EXECUTION_LIMITS = 1013,
	TRUSTED_SOURCE_WRITE = 1014,
	/** Serialize event log inserts per custom MCP server. */
	MCP_SERVER_EVENT = 1015,
	/** Reserved for integration tests — never use in production code */
	TEST = 9999,
}

type ReleaseFn = () => void;

/**
 * `timeoutMs` and `waitIndefinitely` are mutually exclusive — passing both is
 * a compile-time error.
 */
type WithLockOptions = { subKey?: number } & (
	| { timeoutMs?: number; waitIndefinitely?: never }
	| { timeoutMs?: never; waitIndefinitely?: boolean }
);

/**
 * Opaque ownership token created on lock acquisition. The release function
 * captures this token and only releases if it still matches `held`, which
 * prevents a stale release (from acquisition A) from corrupting a later
 * acquisition B's lock state.
 */
type OwnerToken = Record<string, never>;

interface LockState {
	held: OwnerToken | null;
	queue: Array<(token: OwnerToken) => void>;
}

/** Shared key derivation so SQLite mutexes scope by subKey like Postgres locks do */
const lockKey = (lockId: number, subKey?: number) =>
	subKey === undefined ? `${lockId}` : `${lockId}:${subKey}`;

/**
 * Provides serialized execution of critical sections across concurrent
 * callers using database-level advisory locks (Postgres) or an in-process
 * async mutex (SQLite).
 *
 * ## Postgres: transaction-scoped advisory locks
 *
 * This service uses `pg_advisory_xact_lock` / `pg_try_advisory_xact_lock`,
 * which are **transaction-scoped**. These locks are automatically released
 * when the transaction ends (COMMIT or ROLLBACK) and cannot be released
 * manually. This is in contrast to session-scoped advisory locks
 * (`pg_advisory_lock`) which are bound to the database connection and
 * persist across transaction boundaries until explicitly unlocked.
 *
 * Transaction-scoped locks are the safer choice in connection-pooled
 * environments (like TypeORM): a session-scoped lock that is not
 * explicitly released before the connection returns to the pool would
 * remain held when the pool hands that connection to the next caller,
 * causing unexpected blocking or deadlocks.
 *
 * ## SQLite: in-process async mutex
 *
 * SQLite has no advisory lock mechanism. A database transaction alone is
 * not sufficient because the protected function may be triggered
 * concurrently within the same process by independent sources (API
 * requests, timers, webhooks, etc.). Without an application-level lock,
 * two async calls can interleave inside the critical section even though
 * each runs in its own transaction.
 *
 * The in-process mutex serializes callers the same way
 * `pg_advisory_xact_lock` does in Postgres: only one caller at a time
 * may execute the protected function for a given lock ID.
 *
 * ## Ownership model
 *
 * Each acquisition creates an opaque ownership token. The returned release
 * function captures that token and will only release the lock if the token
 * still matches the current holder. This makes double-release a safe no-op
 * and prevents a stale release from corrupting a subsequent acquisition.
 *
 * On release, if a waiter is queued, ownership transfers atomically: the
 * new token is created and assigned to `held` before the waiter's promise
 * resolves. This ensures `held` is never `null` while the lock is logically
 * owned, eliminating a microtask-width window where a concurrent
 * `tryAcquireLock` could bypass the queue.
 */
@Service()
export class DbLockService {
	private readonly locks = new Map<string, LockState>();

	constructor(
		private readonly dataSource: DataSource,
		private readonly databaseConfig: DatabaseConfig,
	) {}

	/**
	 * Execute `fn` inside a database transaction, serialized by a
	 * Postgres advisory lock or an in-process mutex (SQLite).
	 *
	 * The lock is automatically released when the transaction commits
	 * or rolls back. Concurrent callers block until the lock is available.
	 *
	 * @param options.timeoutMs - Maximum time in milliseconds to wait for the lock.
	 *   If not provided, the wait is implicitly capped by the connection's
	 *   `statement_timeout` on Postgres.
	 * @param options.waitIndefinitely - Wait for the lock with no upper bound and
	 *   keep the lock transaction alive however long `fn` takes. Mutually
	 *   exclusive with `timeoutMs`. On SQLite the in-process mutex already waits
	 *   indefinitely without `timeoutMs`.
	 * @param options.subKey - Optional int32 second lock key (Postgres two-int
	 *   advisory lock form), e.g. to scope a lock ID per tenant schema. Scopes
	 *   the SQLite in-process mutex the same way.
	 */
	async withLock<T>(
		lockId: DbLock,
		fn: (tx: EntityManager, ctx: OperationContext) => Promise<T>,
		options?: WithLockOptions,
	): Promise<T> {
		if (this.databaseConfig.type !== 'postgresdb') {
			const release = await this.acquireLock(lockId, options?.timeoutMs, options?.subKey);
			try {
				return await this.dataSource.manager.transaction(
					async (tx) => await fn(tx, { trx: new TypeOrmTransaction(tx) }),
				);
			} finally {
				release();
			}
		}

		return await this.dataSource.manager.transaction(async (tx) => {
			if (options?.timeoutMs !== undefined) {
				// SET doesn't support parameterized queries ($1) in Postgres.
				// Number() coercion is safe here since timeoutMs is typed as number.
				await tx.query(`SET LOCAL lock_timeout = '${Number(options.timeoutMs)}'`);
			} else if (options?.waitIndefinitely) {
				// A blocked lock acquisition is a single statement, so no statement or
				// lock timeout may kill the wait, and no idle timeout may reap this
				// transaction while it idles holding the lock.
				await tx.query('SET LOCAL statement_timeout = 0');
				await tx.query('SET LOCAL lock_timeout = 0');
				await tx.query('SET LOCAL idle_in_transaction_session_timeout = 0');
			}
			await this.acquirePostgresLock(tx, lockId, options);
			return await fn(tx, { trx: new TypeOrmTransaction(tx) });
		});
	}

	/**
	 * Takes the lock inside the transaction of `ctx`. The lock stays until that transaction
	 * commits or rolls back, also after this method returns.
	 *
	 * On SQLite this takes no in-process mutex: `sqlite-pooled` already runs write
	 * transactions one at a time on its single write connection. A mutex taken inside the
	 * transaction could deadlock with `withLock`, which takes the mutex before it opens a
	 * transaction. As a result, on SQLite `tryWithLock` does not see a lock taken here and
	 * does not fail fast: do not use it with a lock ID that this method takes.
	 *
	 * @param options.timeoutMs - Maximum time in milliseconds to wait for the lock on Postgres.
	 *   The limit applies only to this wait: the later statements of the transaction keep the
	 *   `lock_timeout` they had before. If the wait times out, Postgres aborts the transaction.
	 * @throws {UnexpectedError} if `ctx` has no transaction, or a read-only one
	 * @throws {OperationalError} if the wait for the lock times out
	 */
	async lockInTransaction(
		lockId: DbLock,
		ctx: OperationContext,
		options?: { timeoutMs?: number },
	): Promise<void> {
		if (!ctx.trx) {
			throw new UnexpectedError('DbLockService.lockInTransaction requires an active transaction');
		}
		if (ctx.trx.isReadOnly()) {
			throw new UnexpectedError('Cannot acquire a lock inside a read-only transaction');
		}
		const tx = entityManagerOf(ctx.trx);
		if (this.databaseConfig.type !== 'postgresdb') return;

		if (options?.timeoutMs === undefined) {
			await this.acquirePostgresLock(tx, lockId);
			return;
		}

		const [{ lock_timeout: previous }]: Array<{ lock_timeout: string }> =
			await tx.query('SHOW lock_timeout');
		// SET doesn't support parameterized queries ($1) in Postgres.
		// Number() coercion is safe here since timeoutMs is typed as number.
		await tx.query(`SET LOCAL lock_timeout = '${Number(options.timeoutMs)}'`);
		await this.acquirePostgresLock(tx, lockId, { timeoutMs: options.timeoutMs });
		// The caller owns the transaction, so its later statements keep their own limit.
		await tx.query("SELECT set_config('lock_timeout', $1, true)", [previous]);
	}

	async withLockContext<T>(
		lockId: DbLock,
		fn: (ctx: OperationContext) => Promise<T>,
		options?: { timeoutMs?: number; subKey?: number },
	): Promise<T> {
		return await this.withLock(lockId, async (_manager, ctx) => await fn(ctx), options);
	}

	/**
	 * Execute `fn` inside a database transaction, but only if the advisory
	 * lock (Postgres) or in-process mutex (SQLite) can be acquired immediately.
	 * A blocked caller returns at once instead of camping on a pool connection.
	 *
	 * @param options.subKey - Optional int32 second lock key (Postgres two-int
	 *   advisory lock form) to scope the lock, e.g. per entity. Scopes the SQLite
	 *   in-process mutex the same way.
	 * @throws {DbLockUnavailableError} if the lock is already held by another process
	 */
	async tryWithLock<T>(
		lockId: DbLock,
		fn: (tx: EntityManager) => Promise<T>,
		options?: { subKey?: number },
	): Promise<T> {
		if (this.databaseConfig.type !== 'postgresdb') {
			const release = this.tryAcquireLock(lockId, options?.subKey);
			try {
				return await this.dataSource.manager.transaction(async (tx) => await fn(tx));
			} finally {
				release();
			}
		}

		return await this.dataSource.manager.transaction(async (tx) => {
			const lockKeys = options?.subKey === undefined ? [lockId] : [lockId, options.subKey];
			const result: Array<{ pg_try_advisory_xact_lock: boolean }> = await tx.query(
				lockKeys.length === 1
					? 'SELECT pg_try_advisory_xact_lock($1)'
					: 'SELECT pg_try_advisory_xact_lock($1, $2)',
				lockKeys,
			);
			if (!result[0].pg_try_advisory_xact_lock) {
				throw new DbLockUnavailableError(lockKey(lockId, options?.subKey));
			}
			return await fn(tx);
		});
	}

	/**
	 * `tryWithLock`, but `fn` gets an `OperationContext` for repositories and `withSavepoint`.
	 * @throws {DbLockUnavailableError} if the lock is already held by another process
	 */
	async tryWithLockContext<T>(
		lockId: DbLock,
		fn: (ctx: OperationContext) => Promise<T>,
		options?: { subKey?: number },
	): Promise<T> {
		return await this.tryWithLock(
			lockId,
			async (tx) => await fn({ trx: new TypeOrmTransaction(tx) }),
			options,
		);
	}

	private async acquirePostgresLock(
		tx: EntityManager,
		lockId: DbLock,
		options?: { subKey?: number; timeoutMs?: number },
	): Promise<void> {
		const lockKeys = options?.subKey === undefined ? [lockId] : [lockId, options.subKey];
		try {
			await tx.query(
				lockKeys.length === 1
					? 'SELECT pg_advisory_xact_lock($1)'
					: 'SELECT pg_advisory_xact_lock($1, $2)',
				lockKeys,
			);
		} catch (error) {
			if (error instanceof QueryFailedError && error.message.includes('lock timeout')) {
				// Without `timeoutMs`, a lock_timeout of the server stopped the wait.
				const after = options?.timeoutMs === undefined ? '' : ` after ${options.timeoutMs}ms`;
				throw new OperationalError(`Timed out waiting for DbLock ${lockKeys.join(':')}${after}`, {
					cause: error,
				});
			}
			throw error;
		}
	}

	/**
	 * Acquire the in-process lock, blocking until available.
	 * Returns a one-shot release function bound to this specific acquisition.
	 */
	private async acquireLock(
		lockId: number,
		timeoutMs?: number,
		subKey?: number,
	): Promise<ReleaseFn> {
		const lockState = this.getOrCreateLockState(lockId, subKey);

		if (!lockState.held) {
			const token: OwnerToken = {};
			lockState.held = token;
			return this.createReleaseFn(lockState, token);
		}

		// Race the lock-release signal against an optional timeout.
		//
		// Node.js is single-threaded: `resolver` (called by releaseLock) and
		// the setTimeout callback each run to completion before the other can
		// start. Only one of them will settle the Promise first; the second
		// call to resolve/reject on an already-settled Promise is a no-op per
		// the Promise spec. clearTimeout on an already-fired timer is likewise
		// a harmless no-op.
		const token = await new Promise<OwnerToken>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout> | undefined;

			const resolver = (ownerToken: OwnerToken) => {
				if (timer !== undefined) clearTimeout(timer);
				resolve(ownerToken);
			};

			lockState.queue.push(resolver);

			if (timeoutMs !== undefined) {
				timer = setTimeout(() => {
					const idx = lockState.queue.indexOf(resolver);
					if (idx !== -1) {
						lockState.queue.splice(idx, 1);
					}
					reject(
						new OperationalError(
							`Timed out waiting for DbLock ${lockKey(lockId, subKey)} after ${timeoutMs}ms`,
						),
					);
				}, timeoutMs);
			}
		});

		return this.createReleaseFn(lockState, token);
	}

	/**
	 * Try to acquire the in-process lock without blocking.
	 * Returns a one-shot release function bound to this specific acquisition.
	 *
	 * @throws {DbLockUnavailableError} if the lock is already held
	 */
	private tryAcquireLock(lockId: number, subKey?: number): ReleaseFn {
		const lockState = this.getOrCreateLockState(lockId, subKey);

		if (!lockState.held) {
			const token: OwnerToken = {};
			lockState.held = token;
			return this.createReleaseFn(lockState, token);
		}

		throw new DbLockUnavailableError(lockKey(lockId, subKey));
	}

	/**
	 * Create a one-shot release function for the given lock state.
	 *
	 * The release function captures the ownership token and only acts if
	 * it still matches the current holder. This ensures that:
	 * - Double-release is a safe no-op (token no longer matches after first release).
	 * - A stale release from a previous acquisition cannot corrupt a later one.
	 */
	private createReleaseFn(lockState: LockState, token: OwnerToken): ReleaseFn {
		return () => {
			if (lockState.held !== token) return;

			const next = lockState.queue.shift();
			if (next) {
				// Transfer ownership atomically: set held to the new token
				// *before* resolving the waiter's promise. This ensures held
				// is never null while the lock is logically owned, preventing
				// a concurrent tryAcquireLock from sneaking in during the
				// microtask gap between resolve and the waiter's continuation.
				const nextToken: OwnerToken = {};
				lockState.held = nextToken;
				next(nextToken);
			} else {
				lockState.held = null;
			}
		};
	}

	private getOrCreateLockState(lockId: number, subKey?: number): LockState {
		const key = lockKey(lockId, subKey);
		let lockState = this.locks.get(key);
		if (!lockState) {
			lockState = { held: null, queue: [] };
			this.locks.set(key, lockState);
		}
		return lockState;
	}
}
