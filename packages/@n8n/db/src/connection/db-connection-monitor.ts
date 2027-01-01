import { inTest, type Logger } from '@n8n/backend-common';
import type { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { DataSource } from '@n8n/typeorm';
import type { PostgresDriver } from '@n8n/typeorm/driver/postgres/PostgresDriver';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { ErrorReporter } from 'n8n-core';
import { OperationalError } from '@n8n/errors';
import { EventEmitter } from 'node:events';
import { setImmediate as setImmediateP, setTimeout as setTimeoutP } from 'timers/promises';

import { isDatabaseConnectionError } from '../utils/is-database-connection-error';
import { computeBackoff } from './backoff';
import type { DbConnectionMetrics } from './db-connection-metrics';

/** The chokepoint every TypeORM query funnels through to acquire a master connection. */
type ObtainMasterConnection = PostgresDriver['obtainMasterConnection'];

/**
 * Error messages a connection acquisition throws when it reaches a pool that recovery
 * has already torn down. These are matched by text because neither pg-pool nor TypeORM
 * surfaces a stable error code for them; the strings are pinned by the integration test
 * against a real driver, so a driver upgrade that renamed them would fail loudly there.
 */
const POOL_TORN_DOWN_MESSAGE = 'Cannot use a pool after calling end on the pool';
const DRIVER_NOT_CONNECTED_MESSAGE = 'Driver not Connected';

const POOL_EXHAUSTED_MESSAGE = 'timeout exceeded when trying to connect';

// pg types via TypeORM's `pg` typings, so no direct `pg` dependency. PoolClient is
// taken from connect's callback arg since the overloaded `connect` defeats ReturnType.
type PgPool = NonNullable<PostgresDriver['master']>;
type PgPoolClient = NonNullable<Parameters<NonNullable<Parameters<PgPool['connect']>[0]>>[1]>;

/**
 * Minimal view of the pg-pool internals we force-close on a teardown timeout.
 * `release(error)` discards a checked-out client so a stuck `pool.end()` can
 * resolve; `connection.stream` is the socket, hard-closed as a backstop.
 */
interface PgForceCloseClient {
	release?: (error?: Error) => void;
	connection?: { stream?: { destroy?: () => void } };
}
interface PgPoolInternals {
	_clients?: PgForceCloseClient[];
}

// pg's `PoolClient` type omits `connection`.
function hasProtocolConnection(client: object): client is { connection: EventEmitter } {
	return 'connection' in client && client.connection instanceof EventEmitter;
}

/**
 * Grace period after force-closing the pool, before the teardown is abandoned. Force-close
 * is synchronous and pg-pool's end callback only needs an I/O turn, so this bounds the
 * pathological case without adding latency to a teardown that is going to finish anyway.
 */
export const FORCE_CLOSE_GRACE_MS = 1_000;

/**
 * The ping timed out before it could check a client out of the pool, so it never ran its
 * query on a pooled connection. The pool is busy with other queries or slow to open a new
 * connection. An `OperationalError` so the ping does not report it to Sentry.
 */
class PooledConnectionUnavailableError extends OperationalError {
	constructor(cause: Error) {
		super(`No pooled connection available for the ping: ${cause.message}`);
	}
}

/**
 * Watches a DataSource and recovers it when the connection goes bad.
 * - Pings on `databaseConfig.pingIntervalSeconds`, races against `databaseConfig.pingTimeoutMs`.
 * - After `databaseConfig.pingMaxFailuresBeforeRecovery` consecutive failures, destroys
 *   and reinitializes the DataSource with exponential backoff
 *   (`databaseConfig.minRecoveryBackoffMs` .. `databaseConfig.maxRecoveryBackoffMs`).
 *   A failure only counts when a pooled connection was checked out and did not answer,
 *   while a connection opened outside the pool still does: that proves the pooled
 *   connections are the broken part, so a rebuilt pool helps. A ping that got no pooled
 *   connection (busy pool) or whose probe fails too (unreachable or stalled server) is
 *   not counted: tearing the pool down would only abort every in-flight query for nothing.
 *   The exception is a stuck pool (see `isPoolStuck`), where the ping counts if the probe answers.
 *   Postgres-only: for sqlite the database is a local file, so a failed ping means a
 *   saturated pool rather than a lost connection, and destroying the pool would abort
 *   every pending acquisition (failing in-flight executions) with nothing to re-establish.
 *   Non-Postgres drivers only get ping-based `connected` state tracking.
 * - Listens to the pg pool (Postgres only): errors, so terminated idle clients do not
 *   crash the process, and checkouts and finished queries for `isPoolStuck`.
 * - Suspends connection acquisition during recovery so in-flight queries wait
 *   for the new pool instead of hitting the torn-down one.
 *   Recovery destroys and recreates the shared pool.
 *   Without this, any query acquiring a connection in that window throws
 *   `Cannot use a pool after calling end on the pool` / `Driver not Connected`.
 *   The wait is applied at `driver.obtainMasterConnection`
 *   (the single chokepoint every TypeORM query funnels through).
 *
 * Notifies the owner of connection transitions via `onConnectedChange`.
 * The owner is responsible for supplying the initial state via `initialConnected`,
 * because `onConnectedChange` only fires on state *transitions*.
 */
export class DbConnectionMonitor {
	private pingTimer: NodeJS.Timeout | undefined;
	private consecutiveFailures = 0;
	private recovering = false;
	private connected: boolean;
	private stopped = false; // Latched on stop()
	private stopAbortController = new AbortController();

	// Monotonic, so a wall-clock step does not make the pool look stuck.
	private lastPoolProgressAt = performance.now();
	private stuckPoolDetectionEnabled = false;
	private readonly progressTrackedClients = new WeakSet<object>();

	/**
	 * Pending while a recovery is in progress.
	 * Queued connection acquisitions await it.
	 * `undefined` when no recovery is running, so queries pass straight through with no added latency.
	 */
	private pendingRecovery: Promise<void> | undefined;
	private resolvePendingRecovery: (() => void) | undefined;

	/**
	 * Handle on the in-flight recovery loop launched fire-and-forget from `ping()`.
	 * `stop()` awaits it after aborting so the owner's teardown is ordered
	 * after the loop's `destroy()`/`initialize()` rather than racing it.
	 * recoverDataSource` owns its own try/catch and never rejects.
	 */
	private recoveryPromise: Promise<void> | undefined;

	/**
	 * The current driver's *unwrapped* `obtainMasterConnection`, refreshed on every (re)initialize.
	 * `initialize()` builds a brand-new driver instance,
	 * so a query still holding the previous driver retries against this reference.
	 */
	private liveObtainMasterConnection: ObtainMasterConnection | undefined;

	constructor(
		private readonly dataSource: DataSource,
		private readonly onConnectedChange: (connected: boolean) => void,
		private readonly databaseConfig: DatabaseConfig,
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly dbConnectionMetrics: DbConnectionMetrics,
		initialConnected = true,
	) {
		this.connected = initialConnected;
	}

	start() {
		this.attachPoolListeners();
		this.wrapConnectionAcquisition();
		if (this.databaseConfig.maxRecoveryBackoffMs < this.databaseConfig.minRecoveryBackoffMs) {
			this.logger.warn(
				`DB_RECOVERY_BACKOFF_MAX_MS (${this.databaseConfig.maxRecoveryBackoffMs}) is below DB_RECOVERY_BACKOFF_MIN_MS (${this.databaseConfig.minRecoveryBackoffMs}); recovery will retry at a constant ${this.databaseConfig.minRecoveryBackoffMs}ms instead of backing off. Set max >= min.`,
			);
		}
		this.logger.debug(
			`Database connection monitor started (pingIntervalSeconds=${this.databaseConfig.pingIntervalSeconds}, pingTimeoutMs=${this.databaseConfig.pingTimeoutMs}, recoveryThreshold=${this.databaseConfig.pingMaxFailuresBeforeRecovery})`,
		);
		if (!inTest) {
			this.scheduleNextPing();
		}
	}

	// Called after migrations: a migration lock wait holds a connection with no time limit.
	enableStuckPoolDetection() {
		this.stuckPoolDetectionEnabled = true;
		this.lastPoolProgressAt = performance.now();
	}

	async stop() {
		this.stopped = true;
		this.stopRecovery();
		this.stopAbortController.abort();
		if (this.pingTimer) {
			clearTimeout(this.pingTimer);
			this.pingTimer = undefined;
		}
		// Await any in-flight recovery so it has fully unwound (its `!this.stopped` guard exits the loop) before the caller tears down the DataSource.
		await this.recoveryPromise;
		this.logger.debug('Database connection monitor stopped');
	}

	private scheduleNextPing() {
		if (!this.stopped) {
			this.pingTimer = setTimeout(
				async () => await this.ping(),
				this.databaseConfig.pingIntervalSeconds * Time.seconds.toMilliseconds,
			);
		}
	}

	private async ping() {
		if (this.stopped) {
			return;
		}

		if (!this.dataSource.isInitialized || this.recovering) {
			this.scheduleNextPing();
			return;
		}

		try {
			await this.runPing();

			if (!this.connected) {
				this.logger.info('Database connection recovered');
			}

			this.setConnected(true);
			this.consecutiveFailures = 0;
			return;
		} catch (error) {
			this.setConnected(false);
			const { message } = ensureError(error);
			if (
				!(error instanceof OperationalError) &&
				!this.isRecoverableConnectionError(error) &&
				(!isDatabaseConnectionError(error) || message === POOL_EXHAUSTED_MESSAGE)
			) {
				this.errorReporter.error(error);
			}

			// A rebuild only helps when a pooled connection is the broken part. A ping that never
			// got one says nothing about the pooled connections, unless the pool is stuck.
			// A ping whose pooled connection went unanswered while the database is unreachable
			// says nothing either: no pool would answer.
			const threshold = `${this.consecutiveFailures}/${this.databaseConfig.pingMaxFailuresBeforeRecovery}`;
			if (this.recoveryEnabled && error instanceof PooledConnectionUnavailableError) {
				if (!this.isPoolStuck()) {
					this.logger.warn(
						`Database ping failed (not counted, no pooled connection free, ${threshold}): ${message}`,
					);
					return;
				}
				this.logger.warn(
					`Every pooled connection is in use with no pool activity for ${Math.round(performance.now() - this.lastPoolProgressAt)}ms, so the pool is stuck`,
				);
			}
			if (this.recoveryEnabled && !(await this.probeOutsidePool())) {
				this.logger.warn(
					`Database ping failed (not counted, database unreachable, ${threshold}): ${message}`,
				);
				return;
			}

			this.consecutiveFailures += 1;

			// Only Postgres counts toward a recovery threshold; showing it for sqlite would suggest a teardown that never comes.
			const failureCount = this.recoveryEnabled
				? `${this.consecutiveFailures}/${this.databaseConfig.pingMaxFailuresBeforeRecovery}`
				: `${this.consecutiveFailures}`;

			this.logger.warn(`Database ping failed (${failureCount}): ${message}`);

			if (
				this.recoveryEnabled &&
				this.consecutiveFailures >= this.databaseConfig.pingMaxFailuresBeforeRecovery
			) {
				this.logger.warn(
					`Triggering database connection recovery after ${this.consecutiveFailures} consecutive ping failures`,
				);
				// Fire-and-forget; recoverDataSource owns its own try/catch/finally and never rejects.
				this.recoveryPromise = this.recoverDataSource();
			}
		} finally {
			this.scheduleNextPing();
		}
	}

	/**
	 * Runs the health-check query, bounded by `pingTimeoutMs`.
	 *
	 * For Postgres we go straight to the pg pool (`driver.master`) so that, when the
	 * ping times out, we can DESTROY the specific pool client (`release(err)`) and
	 * reclaim its slot immediately — instead of leaking it until the query settles on
	 * its own (which, on a connection stalled mid-response behind a proxy, may be
	 * effectively forever). `dataSource.query('SELECT 1')` offers no such handle.
	 *
	 * Non-Postgres drivers (sqlite-pooled) have no cross-network stall risk and no
	 * pool with a direct client API, so they keep the original `dataSource.query` path.
	 */
	private async runPing(): Promise<void> {
		if (!this.isPostgres) {
			await this.raceTimeout(this.dataSource.query('SELECT 1'));
			return;
		}

		const pool = this.postgresDriver.master;
		if (!pool || typeof pool.connect !== 'function') {
			this.logger.warn(
				'Falling back to dataSource.query for ping: driver.master.connect is unavailable (TypeORM internals may have changed)',
			);
			await this.raceTimeout(this.dataSource.query('SELECT 1'));
			return;
		}

		const connectPromise = pool.connect();

		let client: PgPoolClient;
		try {
			client = await this.raceTimeout(connectPromise);
		} catch (error) {
			// Timeout (or connect failure) won the race: destroy any late-arriving client
			// and swallow a late rejection so it neither parks a pool slot nor warns as unhandled.
			void connectPromise.then(
				(late) => this.safeDestroyClient(late),
				() => {},
			);
			// Only the ping timeout means "pool busy". A rejection from pg-pool itself (refused
			// connection, failed auth, server at max connections) is a connection error: it is
			// probed like any other, and the probe decides whether it counts.
			if (error instanceof OperationalError) {
				throw new PooledConnectionUnavailableError(error);
			}
			throw error;
		}

		try {
			// The timeout is enforced by raceTimeout (throws OperationalError, not reported to Sentry).
			// We deliberately do NOT set pg's `query_timeout`: it rejects with a generic
			// "Query read timeout" Error that would be Sentry-reported as an unexpected error on every
			// outage. On timeout we abandon this promise and destroy the connection below; attach a
			// no-op catch to suppress its eventual rejection (avoids an unhandled-rejection warning).
			const queryPromise = client.query({ text: 'SELECT 1' });
			void queryPromise.catch(() => {});
			await this.raceTimeout(queryPromise);
			client.release(); // success: return the connection to the pool
		} catch (error) {
			this.safeDestroyClient(client); // timeout or error: destroy the connection to free the slot now
			throw error;
		}
	}

	/**
	 * Opens a connection outside the pool and runs the health-check query on it, bounded by
	 * `pingTimeoutMs`. Resolves `true` when the server answers: the pooled connections are
	 * then the broken part, so a rebuilt pool would work. Resolves `false` when this
	 * connection fails too: the server is unreachable or stalled, and a rebuild would only
	 * abort every in-flight query for nothing.
	 *
	 * The client is built the way pg-pool builds its own, from `pool.options`, so it uses
	 * the same host, credentials, TLS and connect timeout. Resolves `true` (the pre-probe
	 * behaviour) when the driver offers no way to build one.
	 */
	private async probeOutsidePool(): Promise<boolean> {
		const pool = this.postgresDriver.master;
		const { postgres } = this.postgresDriver;
		const Client = typeof postgres === 'object' && postgres !== null ? postgres.Client : undefined;
		if (!pool?.options || typeof Client !== 'function') {
			this.logger.warn(
				'Cannot probe the database outside the pool: driver.master.options or driver.postgres.Client is unavailable (TypeORM internals may have changed); counting the ping failure towards recovery',
			);
			return true;
		}

		const client = new Client(pool.options);
		// A client that errors after connecting emits 'error'; without a listener Node crashes the process.
		client.on('error', () => {});
		try {
			await this.raceTimeout(client.connect().then(async () => await client.query('SELECT 1')));
			return true;
		} catch (error) {
			this.logger.debug(`Database probe outside the pool failed: ${ensureError(error).message}`);
			return false;
		} finally {
			// `end()` is a no-op on a client that never connected and destroys the socket under a hung query.
			void client.end().catch(() => {});
		}
	}

	/**
	 * Races `work` against `timeoutMs`, defaulting to `pingTimeoutMs`. Throws
	 * OperationalError on timeout so the "don't report timeouts to Sentry" rule in
	 * `ping()` applies. The timer is always cancelled in `finally` so it never leaks
	 * when `work` wins.
	 */
	private async raceTimeout<T>(
		work: Promise<T>,
		timeoutMs = this.databaseConfig.pingTimeoutMs,
	): Promise<T> {
		const abortController = new AbortController();
		try {
			return await Promise.race([
				work,
				setTimeoutP(timeoutMs, undefined, {
					signal: abortController.signal,
				}).then(async () => {
					// After a stalled event loop, due timers run before pending I/O is polled.
					// Yield one I/O turn so a reply that already arrived still wins the race.
					await setImmediateP();
					throw new OperationalError('Database connection timed out');
				}),
			]);
		} finally {
			abortController.abort();
		}
	}

	/** Destroys a pg pool client by releasing it with an error, immediately freeing its pool slot. Never throws. */
	private safeDestroyClient(client: PgPoolClient): void {
		try {
			client.release(new Error('n8n ping timed out; destroying connection to free pool slot'));
		} catch (error) {
			this.logger.warn(
				`Failed to destroy timed-out ping connection: ${ensureError(error).message}`,
			);
		}
	}

	private async recoverDataSource() {
		if (this.recovering || this.stopped || !this.recoveryEnabled) {
			return;
		}
		this.startRecovery();

		try {
			const recoveryStart = Date.now();
			let attempt = 0;
			let recovered = false;

			while (!recovered && !this.stopped) {
				attempt += 1;
				this.logger.warn(`Attempting to recover database connection (attempt ${attempt})`);

				try {
					if (this.dataSource.isInitialized) {
						await this.destroyDataSource();
					}

					if (this.stopped) {
						break;
					}
					await this.dataSource.initialize();
					this.attachPoolListeners();
					this.wrapConnectionAcquisition();
					this.setConnected(true);
					this.consecutiveFailures = 0;
					recovered = true;
					this.recordRecoveryAttempt('success');
				} catch (error) {
					this.recordRecoveryAttempt('failure');
					const wrapped = ensureError(error);
					this.errorReporter.error(wrapped);
					const { minRecoveryBackoffMs, maxRecoveryBackoffMs } = this.databaseConfig;
					const backoff = computeBackoff(attempt, minRecoveryBackoffMs, maxRecoveryBackoffMs);
					this.logger.warn(
						`Recovery attempt ${attempt} failed: ${wrapped.message}. Retrying in ${backoff}ms`,
					);
					try {
						await setTimeoutP(backoff, undefined, {
							signal: this.stopAbortController.signal,
						});
					} catch {
						// AbortError from stop() — the while loop's `!this.stopped` guard exits next iteration.
					}
				}
			}

			if (recovered) {
				this.logger.info(
					`Database connection recovered after ${attempt} attempt(s) in ${Date.now() - recoveryStart}ms`,
				);
			} else {
				this.logger.warn(
					`Database connection recovery aborted after ${attempt} attempt(s) (monitor stopped)`,
				);
			}
		} catch (error) {
			this.errorReporter.error(ensureError(error));
		} finally {
			this.stopRecovery();
		}
	}

	/**
	 * Tear down the DataSource, bounding the Postgres drain so recovery can't hang on it.
	 * `pool.end()` only resolves once every pooled connection drains, so one frozen against
	 * an unreachable backend blocks the drain forever, pinning recovery at attempt 1.
	 *
	 * The bound goes on `driver.disconnect()` rather than on `destroy()` itself, because
	 * `destroy()` clears `isInitialized` only after `disconnect()` resolves, and
	 * `initialize()` refuses to run while that flag is set. Returning from the wrapper lets
	 * `destroy()` complete its own bookkeeping, so recovery can always rebuild the pool, and
	 * a drain we walked away from settling later touches only this discarded driver instance
	 * — `initialize()` builds a fresh one.
	 *
	 * SQLite uses its own driver `destroyTimeout`; `destroyTimeoutMs <= 0` disables the bound.
	 */
	private async destroyDataSource() {
		const timeoutMs = Number(this.databaseConfig.postgresdb?.destroyTimeoutMs);
		if (!this.isPostgres || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
			await this.dataSource.destroy();
			return;
		}

		const driver = this.postgresDriver;
		// Capture the pool before `disconnect()` nulls `driver.master`.
		const pool = driver.master;
		const originalDisconnect = driver.disconnect;

		driver.disconnect = async () => {
			const drain = originalDisconnect.call(driver) as Promise<void>;
			if (await this.settlesWithin(drain, timeoutMs)) return;

			this.logger.warn(
				`Database pool teardown exceeded ${timeoutMs}ms; force-closing connection sockets to continue recovery`,
			);
			this.forceClosePostgresPool(pool);
			if (await this.settlesWithin(drain, FORCE_CLOSE_GRACE_MS)) return;

			this.logger.error(
				`Database pool teardown did not complete ${FORCE_CLOSE_GRACE_MS}ms after force-closing sockets; abandoning the pool to continue recovery`,
			);
		};

		try {
			await this.dataSource.destroy();
		} finally {
			// `destroy()` continues past `disconnect()`, so a throw further along leaves this
			// driver installed; without the restore the next attempt would wrap the wrapper
			// and stack another set of bounds on top.
			driver.disconnect = originalDisconnect;
		}
	}

	/**
	 * Resolves `true` if `work` settles within `timeoutMs`, `false` if it is still pending.
	 * A rejection counts as settled: the pool is unusable either way, and propagating it
	 * would leave `isInitialized` set, wedging recovery in a retry loop that re-runs the
	 * same failing teardown forever. Swallowing it up front also leaves the timeout as the
	 * only thing `raceTimeout` can throw, and keeps a drain we walk away from handled.
	 */
	private async settlesWithin(work: Promise<unknown>, timeoutMs: number): Promise<boolean> {
		try {
			await this.raceTimeout(
				work.catch(() => {}),
				timeoutMs,
			);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Force-discard every client so a stuck `pool.end()` can finish. `release(error)`
	 * makes pg-pool drop a checked-out client (destroying its socket alone won't, since
	 * a checked-out client has no pool error listener); `stream.destroy()` is the socket
	 * backstop. `_clients` and `release` are pg-pool internals: if they change, the
	 * recovery integration test stops unblocking and fails, which is the guard.
	 */
	private forceClosePostgresPool(pool: PostgresDriver['master']) {
		if (!pool) {
			// Normal, not evidence that pg-pool internals changed, so this stays below a warning.
			this.logger.debug('Skipping Postgres pool force-close: the pool is already gone');
			return;
		}

		const clients = (pool as unknown as PgPoolInternals)._clients;
		if (!Array.isArray(clients)) {
			this.logger.warn(
				'Cannot force-close Postgres pool: pool._clients is unavailable (pg-pool internals may have changed)',
			);
			return;
		}
		// Snapshot: `release(error)` mutates `_clients` as it discards.
		for (const client of [...clients]) {
			try {
				client?.release?.(new OperationalError('Connection force-closed during database recovery'));
			} catch {
				// Already released; the socket destroy below still applies.
			}
			try {
				client?.connection?.stream?.destroy?.();
			} catch {
				// Best-effort socket teardown.
			}
		}
	}

	private get isPostgres(): boolean {
		return this.dataSource.options.type === 'postgres';
	}

	/**
	 * Teardown/reinit recovery is Postgres-only.
	 * Sqlite is a local file with no connection to re-establish,
	 * and destroying its pool aborts pending acquisitions.
	 */
	private get recoveryEnabled(): boolean {
		return this.isPostgres;
	}

	/**
	 * Single cast site to the Postgres driver. Only called once `isPostgres`
	 * is confirmed. Returns a view of the *current* driver, which
	 * `initialize()` swaps on every recovery.
	 */
	private get postgresDriver(): PostgresDriver {
		return this.dataSource.driver as PostgresDriver;
	}

	private attachPoolListeners() {
		// Postgres-only: the other supported driver (sqlite-pooled) does not expose a pool-level error stream.
		if (!this.isPostgres) {
			return;
		}

		const pool = this.postgresDriver.master;
		if (!pool || typeof pool.on !== 'function') {
			// Defensive: TypeORM may have renamed `driver.master` in a future release.
			this.logger.warn(
				'Skipping Postgres pool listeners: driver.master is unavailable (TypeORM internals may have changed)',
			);
			return;
		}

		const markProgress = () => {
			this.lastPoolProgressAt = performance.now();
		};

		// pg-pool emits 'error' for idle clients that fail (e.g. server-side pg_terminate_backend or RDS failover).
		// Without a listener Node treats these as unhandled and crashes the process.
		pool.on('error', (cause: unknown) => {
			if (!this.isPostgres || this.postgresDriver.master !== pool) {
				this.logger.debug('Ignoring Postgres pool error from a pool replaced by recovery');
				return;
			}
			this.setConnected(false);
			this.logger.warn(`Postgres pool client error: ${ensureError(cause).message}`);
		});
		pool.on('acquire', (client) => {
			markProgress();
			if (this.progressTrackedClients.has(client) || !hasProtocolConnection(client)) return;
			this.progressTrackedClients.add(client);
			client.connection.on('readyForQuery', markProgress);
		});
		this.lastPoolProgressAt = performance.now();
		this.logger.debug('Attached pool listeners to Postgres driver');
	}

	// Stuck: every connection is in use, with no activity for longer than any query may run.
	private isPoolStuck(): boolean {
		const { statementTimeoutMs } = this.databaseConfig.postgresdb;
		if (!this.stuckPoolDetectionEnabled || statementTimeoutMs <= 0) {
			return false;
		}

		const pool = this.postgresDriver.master;
		const max = pool?.options?.max;
		if (!pool || max === undefined || pool.totalCount < max || pool.idleCount > 0) {
			return false;
		}

		const stuckAfterMs = statementTimeoutMs + this.databaseConfig.pingTimeoutMs;
		return performance.now() - this.lastPoolProgressAt >= stuckAfterMs;
	}

	/**
	 * Wraps the driver's `obtainMasterConnection` so connection acquisition waits
	 * out an in-progress recovery instead of racing the torn-down pool.
	 * Re-run on every (re)initialize because `initialize()` swaps in a fresh driver instance.
	 *
	 * Only master connections are guarded. TypeORM read-replica reads go through a
	 * separate `obtainSlaveConnection` chokepoint that we don't wrap, because n8n does
	 * not configure TypeORM replication.
	 * If it ever does, replica reads would need the same treatment.
	 */
	private wrapConnectionAcquisition() {
		if (!this.isPostgres) {
			return;
		}

		const driver = this.postgresDriver;
		// Capture the unwrapped acquisition fn before we replace it below (bind keeps `this`).
		// `bind` widens to `any` here, so we reassert TypeORM's own signature.
		const original = driver.obtainMasterConnection.bind(driver) as ObtainMasterConnection;
		this.liveObtainMasterConnection = original;
		driver.obtainMasterConnection = async () => await this.acquireConnection(original);
	}

	/**
	 * Awaits any in-progress recovery, then acquires a connection.
	 * If acquisition still loses a race with `destroy()` (recovery began just after this call passed it),
	 * retry once against the live driver once recovery completes.
	 */
	private async acquireConnection(original: ObtainMasterConnection) {
		await this.awaitRecovery();

		try {
			return await this.timeAcquisition(original);
		} catch (error) {
			if (!this.isRecoverableConnectionError(error)) {
				throw error;
			}

			const liveObtainMasterConnection = this.liveObtainMasterConnection;
			const isRecoveryRace =
				this.recovering ||
				this.pendingRecovery !== undefined ||
				(liveObtainMasterConnection !== undefined && liveObtainMasterConnection !== original);
			if (!isRecoveryRace) {
				throw error;
			}

			await this.awaitRecovery();
			// `original` may be bound to the previous (destroyed) driver.
			// Prefer the live one refreshed by the latest wrapConnectionAcquisition().
			return await this.timeAcquisition(this.liveObtainMasterConnection ?? original);
		}
	}

	private async timeAcquisition(acquire: ObtainMasterConnection) {
		const observer = this.dbConnectionMetrics.acquireDurationObserver;
		if (!observer) return await acquire();

		const start = process.hrtime.bigint();
		const connection = await acquire();
		const elapsedSeconds = Number(process.hrtime.bigint() - start) * Time.nanoseconds.toSeconds;
		try {
			observer(elapsedSeconds);
		} catch (error) {
			// Metrics must never break or leak a pooled connection, but report so it isn't silent.
			this.errorReporter.error(ensureError(error));
		}
		return connection;
	}

	/**
	 * Waits out an in-progress recovery before a connection is acquired, bounded by `connectionAcquisitionTimeoutMs`.
	 * Resolves immediately when no recovery is pending.
	 *
	 * The bound matters under load: during a long outage every query parks here, so an
	 * unbounded wait would pile up parked acquirers for the whole outage. Once the timeout
	 * elapses the query rejects with an `OperationalError` (fail fast) instead of holding
	 * the request open. `0` disables the timeout (wait indefinitely).
	 *
	 * `stop()` resolves `pendingRecovery`, so a parked acquirer is also released by teardown.
	 */
	private async awaitRecovery() {
		const pending = this.pendingRecovery;
		if (!pending) {
			return;
		}

		const timeoutMs = this.databaseConfig.connectionAcquisitionTimeoutMs;
		if (timeoutMs <= 0) {
			await pending;
			return;
		}

		// AbortController clears the timeout timer once recovery (or stop) wins the race
		const abortController = new AbortController();
		try {
			await Promise.race([
				pending,
				setTimeoutP(timeoutMs, undefined, { signal: abortController.signal }).then(() => {
					throw new OperationalError(
						`Timed out after ${timeoutMs}ms waiting for database connection recovery`,
					);
				}),
			]);
		} finally {
			abortController.abort();
		}
	}

	private startRecovery() {
		this.recovering = true;
		this.markRecoveryPending();
	}

	private markRecoveryPending() {
		this.pendingRecovery ??= new Promise<void>(
			(resolve) => (this.resolvePendingRecovery = resolve),
		);
	}

	private stopRecovery() {
		this.recovering = false;
		this.clearPendingRecovery();
	}

	private clearPendingRecovery() {
		this.resolvePendingRecovery?.();
		this.resolvePendingRecovery = undefined;
		this.pendingRecovery = undefined;
	}

	private isRecoverableConnectionError(error: unknown): boolean {
		const { message } = ensureError(error);
		return (
			message.includes(POOL_TORN_DOWN_MESSAGE) || message.includes(DRIVER_NOT_CONNECTED_MESSAGE)
		);
	}

	private setConnected(connected: boolean) {
		if (this.connected === connected) {
			return;
		}
		this.connected = connected;
		this.onConnectedChange(connected);
		if (!connected) {
			this.recordDisconnection();
		}
	}

	private recordDisconnection() {
		try {
			this.dbConnectionMetrics.disconnectionObserver?.();
		} catch (error) {
			// Metrics must not interrupt connection monitoring.
			this.errorReporter.error(ensureError(error));
		}
	}

	private recordRecoveryAttempt(result: 'success' | 'failure') {
		if (!this.stopped) {
			try {
				this.dbConnectionMetrics.recoveryAttemptObserver?.(result);
			} catch (error) {
				// Metrics must not interrupt recovery or change its outcome.
				this.errorReporter.error(ensureError(error));
			}
		}
	}
}
