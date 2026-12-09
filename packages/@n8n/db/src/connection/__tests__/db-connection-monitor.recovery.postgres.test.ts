import type { Logger } from '@n8n/backend-common';
import type { DatabaseConfig } from '@n8n/config';
import { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import type { ErrorReporter } from 'n8n-core';
import net from 'node:net';
import { getContainerRuntimeClient } from 'testcontainers';
import { setTimeout as setTimeoutP } from 'timers/promises';
import { mock } from 'vitest-mock-extended';

import type { DbConnectionMetrics } from '../db-connection-metrics';
import { DbConnectionMonitor, FORCE_CLOSE_GRACE_MS } from '../db-connection-monitor';

// Minimal pg pool view: check out a client the pool can never drain on its own.
type PgDriver = { master: PgPool };

/**
 * A pass-through TCP proxy that can "freeze" its open connections: it stops relaying
 * and never answers the peer's FIN, so a graceful close can't complete, reproducing a
 * pooled connection frozen against an unreachable backend. `allowHalfOpen` stops Node
 * auto-answering the FIN (which would mask the hang). `freezeExisting()` only freezes
 * current connections; later ones (the rebuilt pool) relay normally.
 */
class FreezableProxy {
	private server!: net.Server;
	private readonly sockets = new Set<net.Socket>();
	private readonly frozen = new Set<net.Socket>();
	private freezeNew = false;

	constructor(
		private readonly targetHost: string,
		private readonly targetPort: number,
	) {}

	async listen(): Promise<number> {
		this.server = net.createServer({ allowHalfOpen: true }, (client) => {
			const upstream = net.connect({ host: this.targetHost, port: this.targetPort });
			this.sockets.add(client);
			this.sockets.add(upstream);
			if (this.freezeNew) this.frozen.add(client);
			client.on('data', (chunk) => {
				if (!this.frozen.has(client)) upstream.write(chunk);
			});
			upstream.on('data', (chunk) => {
				if (!this.frozen.has(client)) client.write(chunk);
			});
			const cleanup = () => {
				if (this.frozen.has(client)) return; // leave frozen pairs dangling
				client.destroy();
				upstream.destroy();
			};
			for (const socket of [client, upstream]) {
				socket.on('end', cleanup);
				socket.on('close', cleanup);
				socket.on('error', () => {});
			}
		});
		await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
		return (this.server.address() as net.AddressInfo).port;
	}

	freezeExisting() {
		for (const socket of this.sockets) this.frozen.add(socket);
	}

	/** Freeze every connection, current and future, as if the backend were unreachable. */
	freezeAll() {
		this.freezeExisting();
		this.freezeNew = true;
	}

	/** Relay new connections again. Already frozen ones stay frozen. */
	thawNew() {
		this.freezeNew = false;
	}

	async close() {
		for (const socket of this.sockets) socket.destroy();
		await new Promise<void>((resolve) => this.server.close(() => resolve()));
	}
}

/**
 * Integration coverage for Postgres pool behavior in the connection monitor.
 *
 * Unlike the unit suite (which mocks the DataSource), this exercises a REAL
 * Postgres pool through REAL recovery (`destroy()` + `initialize()`) and ping
 * timeout paths. The tests prove a real TypeORM query issued mid-recovery is held
 * and then completes against the rebuilt pool, and that a timed-out ping destroys
 * its pg-pool client so the constrained pool slot is immediately reusable.
 *
 * The acquisition wrapper only exists for Postgres: it hooks `driver.obtainMasterConnection`,
 * which is the genuine connection chokepoint for the Postgres driver.
 * The sqlite driver's `obtainMasterConnection` is a no-op,
 * so there is nothing to suspend there and no in-process substitute for this test.
 *
 * Connection source, in priority order:
 *  1. The standard `DB_POSTGRESDB_*` environment variables, when set — the same
 *     convention the rest of the suite uses (see
 *     packages/cli/test/setup-testcontainers.js). This is how you run the suite
 *     locally: point them at any running Postgres.
 *  2. Otherwise a throwaway Postgres container, when a container runtime is
 *     available. This is what lets the suite run on CI, whose unit lane has no
 *     external database but does have a usable container runtime.
 *
 * When neither is available the suite is skipped, so `pnpm test` still passes on
 * a machine with no Postgres and no usable container runtime.
 *
 * To run it locally, boot a Postgres and export the host, e.g.:
 *   docker run --rm -e POSTGRES_PASSWORD=password -p 5432:5432 <POSTGRES_IMAGE>
 *   DB_POSTGRESDB_HOST=localhost DB_POSTGRESDB_PASSWORD=password \
 *     pnpm test db-connection-monitor.recovery.postgres
 */
const POSTGRES_IMAGE = postgresVersions.primary;
const CONTAINER_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 60_000;

// Prefer an externally-provided Postgres (local dev, cli-style integration lanes).
const externalHost = process.env.DB_POSTGRESDB_HOST ?? '';
const useExternalPostgres = externalHost.length > 0;

// Private monitor methods exposed for integration tests without loosening prod typing.
type MonitorInternals = {
	ping: () => Promise<void>;
	recoverDataSource: () => Promise<void>;
	forceClosePostgresPool: () => void;
	recoveryPromise: Promise<void> | undefined;
};

type PgPoolClient = {
	query: (query: string | { text: string }) => Promise<unknown>;
	release: (error?: Error) => void;
	on: (event: 'error', listener: (error: Error) => void) => void;
};

type PgPool = {
	connect: () => Promise<PgPoolClient>;
};

type PgConnection = {
	host: string;
	port: number;
	username: string;
	password: string;
	database: string;
};

const buildDatabaseConfig = (overrides: Partial<DatabaseConfig> = {}) =>
	mock<DatabaseConfig>({
		pingIntervalSeconds: 60,
		pingTimeoutMs: 5_000,
		pingMaxFailuresBeforeRecovery: 3,
		minRecoveryBackoffMs: 1_000,
		maxRecoveryBackoffMs: 30_000,
		connectionAcquisitionTimeoutMs: 30_000,
		...overrides,
	});

const newDataSource = (
	conn: PgConnection,
	options: { poolSize?: number; connectionTimeoutMillis?: number } = {},
) =>
	new DataSource({
		type: 'postgres',
		host: conn.host,
		port: conn.port,
		username: conn.username,
		password: conn.password,
		database: conn.database,
		// No entities/migrations — the test only runs trivial SELECTs through the driver.
		synchronize: false,
		...(options.poolSize === undefined ? {} : { poolSize: options.poolSize }),
		...(options.connectionTimeoutMillis === undefined
			? {}
			: { extra: { connectionTimeoutMillis: options.connectionTimeoutMillis } }),
	});

describe('DbConnectionMonitor recovery against real Postgres', () => {
	let container: StartedPostgreSqlContainer | undefined;
	// Left undefined when no Postgres is reachable; the tests skip themselves in
	// that case (see the `ctx.skip()` guards below).
	let connection: PgConnection | undefined;

	beforeAll(async () => {
		if (useExternalPostgres) {
			connection = {
				host: externalHost,
				port: Number(process.env.DB_POSTGRESDB_PORT ?? '5432'),
				username: process.env.DB_POSTGRESDB_USER ?? 'postgres',
				password: process.env.DB_POSTGRESDB_PASSWORD ?? 'postgres',
				database: process.env.DB_POSTGRESDB_DATABASE ?? 'postgres',
			};
			return;
		}

		// No external Postgres: fall back to a throwaway container, but only where a
		// runtime is usable. Probe via testcontainers' own detection rather than
		// `docker info` — the CLI can succeed while testcontainers fails to find a
		// working runtime strategy, which would make `start()` throw instead of
		// leaving the tests to skip.
		const runtimeAvailable = await getContainerRuntimeClient().then(
			() => true,
			() => false,
		);
		if (!runtimeAvailable) {
			return;
		}

		container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
		connection = {
			host: container.getHost(),
			port: container.getMappedPort(5432),
			username: container.getUsername(),
			password: container.getPassword(),
			database: container.getDatabase(),
		};
	}, CONTAINER_TIMEOUT_MS);

	afterAll(async () => {
		await container?.stop();
	}, CONTAINER_TIMEOUT_MS);

	it(
		'control: acquiring a connection after the pool is torn down rejects',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}
			// Establishes that this environment reproduces the failure the wrapper guards
			// against: with no monitor/wrapper installed, acquiring a connection after the
			// pool is ended rejects with the exact error seen in production.
			const dataSource = newDataSource(connection);
			await dataSource.initialize();

			const driver = dataSource.driver as unknown as MonitorInternals &
				Record<'obtainMasterConnection', () => Promise<unknown>>;

			await dataSource.destroy();

			await expect(driver.obtainMasterConnection()).rejects.toThrow(
				/Cannot use a pool after calling end on the pool|Driver not Connected/,
			);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'suspends a real query during recovery and runs it on the rebuilt pool',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}
			const dataSource = newDataSource(connection);
			await dataSource.initialize();

			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig(),
				mock<Logger>(),
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			// start() installs the obtainMasterConnection wrapper on the live driver.
			// Under vitest (NODE_ENV=test) it does not schedule background pings, so the
			// only recovery is the one we trigger explicitly below.
			monitor.start();

			try {
				// Sanity: queries work before any recovery.
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);

				// A query runner bound to the *current* (soon-to-be-destroyed) driver.
				const queryRunner = dataSource.createQueryRunner();

				// Kick off a real recovery (destroy + reinitialize the live pool). The
				// pending-recovery promise is set synchronously, before recovery's first
				// await, so the query below is guaranteed to land inside the window.
				let recoveryDone = false;
				const recovery = (monitor as unknown as MonitorInternals).recoverDataSource().then(() => {
					recoveryDone = true;
				});

				// PostgresQueryRunner.query -> connect() -> driver.obtainMasterConnection,
				// i.e. the exact chokepoint. Without suspension this rejects with the
				// pool-after-end error; with it, the call waits out recovery and retries against
				// the rebuilt pool.
				const rows = (
					await Promise.all([queryRunner.query('SELECT 42 AS answer'), recovery])
				)[0] as Array<{ answer: number }>;

				// The real proof of suspension is that the query produced its result at all:
				// without the wrapper it would have rejected with the pool-after-end error
				// ("Cannot use a pool after calling end on the pool") when it
				// hit the torn-down pool, failing the `Promise.all` above before we reached
				// this line. `recoveryDone` is necessarily true here (the `Promise.all` awaits
				// `recovery`); we assert it only to pin that recovery actually ran.
				expect(recoveryDone).toBe(true);
				expect(rows).toEqual([{ answer: 42 }]);

				await queryRunner.release();

				// The pool is healthy afterwards.
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'bounds a hung destroy() when a pooled connection is frozen against the backend',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			// Route the pool through a freezable proxy to reproduce a checked-out connection
			// frozen against an unreachable backend.
			const proxy = new FreezableProxy(connection.host, connection.port);
			const proxyPort = await proxy.listen();
			const dataSource = new DataSource({
				type: 'postgres',
				host: '127.0.0.1',
				port: proxyPort,
				username: connection.username,
				password: connection.password,
				database: connection.database,
				poolSize: 2,
				synchronize: false,
			});
			await dataSource.initialize();

			// The frozen socket never self-drains, so any bound works. The log assertions below
			// prove the path; the value only sets how long the test waits.
			const destroyTimeoutMs = 50;
			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({
					postgresdb: mock<DatabaseConfig['postgresdb']>({ destroyTimeoutMs }),
				}),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();

			// Check out a real pool client with no in-flight query, then freeze it: it stays
			// in the pool and `destroy()`'s `pool.end()` can never drain it (a graceful close
			// waits on a FIN that never comes), pinning recovery at attempt 1.
			const pool = (dataSource.driver as unknown as PgDriver).master;
			const leaked = await pool.connect();
			expect(leaked).toBeDefined();
			proxy.freezeExisting();

			try {
				// Without the destroy timeout this never resolves (`destroy()` hangs at attempt 1).
				await (monitor as unknown as MonitorInternals).recoverDataSource();

				// `destroy()` hit the bound, the frozen client was force-closed, and that was enough:
				// the drain settled inside the grace period, so the pool was not abandoned.
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining(`teardown exceeded ${destroyTimeoutMs}ms`),
				);
				expect(logger.error).not.toHaveBeenCalledWith(
					expect.stringContaining('abandoning the pool'),
				);
				expect(dataSource.isInitialized).toBe(true);
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
				await proxy.close();
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'abandons a teardown that force-closing cannot unblock',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			const proxy = new FreezableProxy(connection.host, connection.port);
			const proxyPort = await proxy.listen();
			const dataSource = newDataSource(
				{ ...connection, host: '127.0.0.1', port: proxyPort },
				{ poolSize: 2 },
			);
			await dataSource.initialize();

			// The frozen socket never self-drains, so any bound works. The log assertions below
			// prove the path; the value only sets how long the test waits.
			const destroyTimeoutMs = 50;
			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({
					postgresdb: mock<DatabaseConfig['postgresdb']>({ destroyTimeoutMs }),
				}),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();

			// Neuter force-close so the drain is genuinely unblockable. `pool.end()` can wedge
			// deeper than the sockets we can reach: after the last `_remove`, pg-pool only
			// re-enters `_pulseQueue` from a `client.end()` callback a frozen socket never fires.
			(monitor as unknown as MonitorInternals).forceClosePostgresPool = () => {};

			const pool = (dataSource.driver as unknown as PgDriver).master;
			const leaked = await pool.connect();
			expect(leaked).toBeDefined();
			// This client is deliberately never released, so nothing else listens for its
			// error when `proxy.close()` kills the socket in the teardown below. In production
			// a checked-out client is held by a query runner, which attaches its own listener.
			leaked.on('error', () => {});
			proxy.freezeExisting();

			try {
				// Before the fix this never resolves: the post-force-close await was unbounded.
				await (monitor as unknown as MonitorInternals).recoverDataSource();

				// Both bounds were traversed, then the teardown was abandoned and the pool rebuilt.
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining(`teardown exceeded ${destroyTimeoutMs}ms`),
				);
				expect(logger.error).toHaveBeenCalledWith(
					expect.stringContaining(`${FORCE_CLOSE_GRACE_MS}ms after force-closing sockets`),
				);
				expect(dataSource.isInitialized).toBe(true);
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
				await proxy.close();
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'destroys a timed-out ping client so the pg pool slot is reusable',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}
			const dataSource = newDataSource(connection, {
				poolSize: 1,
				connectionTimeoutMillis: 2_000,
			});
			await dataSource.initialize();

			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({ pingTimeoutMs: 50 }),
				mock<Logger>(),
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			const pool = (dataSource.driver as unknown as { master: PgPool }).master;
			const originalConnect = pool.connect.bind(pool);
			let injectedSlowPing = false;
			let slowPingStarted = false;

			pool.connect = async () => {
				const client = await originalConnect();
				if (injectedSlowPing) {
					return client;
				}

				injectedSlowPing = true;
				const originalQuery = client.query.bind(client);
				client.query = async (query: string | { text: string }) => {
					const text = typeof query === 'string' ? query : query.text;
					if (text === 'SELECT 1') {
						slowPingStarted = true;
						return await originalQuery('SELECT pg_sleep(5)');
					}

					return await originalQuery(query);
				};

				return client;
			};

			try {
				await (monitor as unknown as MonitorInternals).ping();

				expect(slowPingStarted).toBe(true);
				await expect(
					Promise.race([
						dataSource.query('SELECT 1 AS ok'),
						setTimeoutP(2_000).then(() => {
							throw new Error('Timed out waiting for pg pool slot to be reclaimed');
						}),
					]),
				).resolves.toEqual([{ ok: 1 }]);
			} finally {
				pool.connect = originalConnect;
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'keeps the pool while the backend is unreachable and counts failures only once it answers again',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			// Route the pool and the out-of-pool probe through the same proxy, so freezing it
			// stands in for a backend that stalls or drops off the network.
			const proxy = new FreezableProxy(connection.host, connection.port);
			const proxyPort = await proxy.listen();
			// pg-pool drops a connection it cannot establish within `connectionTimeoutMillis`, so
			// the frozen connects from the outage do not keep the pool full after the thaw.
			const dataSource = newDataSource(
				{ ...connection, host: '127.0.0.1', port: proxyPort },
				{ poolSize: 2, connectionTimeoutMillis: 500 },
			);
			await dataSource.initialize();

			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({ pingTimeoutMs: 200, pingMaxFailuresBeforeRecovery: 1 }),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();
			const internals = monitor as unknown as MonitorInternals;
			const recoverSpy = vi.spyOn(internals, 'recoverDataSource').mockResolvedValue(undefined);

			try {
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);

				proxy.freezeAll();
				for (let i = 0; i < 3; i++) {
					await internals.ping();
				}

				// Three timed-out pings, none counted: the probe could not reach the backend either.
				expect(recoverSpy).not.toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('Database ping failed (not counted, database unreachable, 0/1)'),
				);
				expect(logger.warn).not.toHaveBeenCalledWith(
					expect.stringContaining('Triggering database connection recovery'),
				);

				// The backend is back. Let pg-pool drop the connects it could not establish.
				proxy.thawNew();
				await setTimeoutP(600);
				await internals.ping();

				// The pool rebuilt itself, no recovery was needed.
				expect(recoverSpy).not.toHaveBeenCalled();
				expect(logger.info).toHaveBeenCalledWith('Database connection recovered');
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
				await proxy.close();
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'counts a ping failure when a connection outside the pool answers while the pooled one is frozen',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			const proxy = new FreezableProxy(connection.host, connection.port);
			const proxyPort = await proxy.listen();
			const dataSource = newDataSource(
				{ ...connection, host: '127.0.0.1', port: proxyPort },
				{ poolSize: 2 },
			);
			await dataSource.initialize();

			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({ pingTimeoutMs: 200, pingMaxFailuresBeforeRecovery: 1 }),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();
			const internals = monitor as unknown as MonitorInternals;
			const recoverSpy = vi.spyOn(internals, 'recoverDataSource').mockResolvedValue(undefined);

			try {
				// Leaves one idle pooled connection, which is then frozen: the pooled ping hangs
				// while the probe, a new connection through the proxy, still reaches the backend.
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
				proxy.freezeExisting();

				await internals.ping();

				// The probe proves the backend is fine and the pooled connection is the broken part.
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('Database ping failed (1/1)'),
				);
				expect(recoverSpy).toHaveBeenCalledTimes(1);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
				await proxy.close();
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'does not count a ping that waits for a busy pool on a healthy backend',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			// One pooled connection, held by a slow query for longer than the ping timeout.
			const dataSource = newDataSource(connection, { poolSize: 1 });
			await dataSource.initialize();

			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({ pingTimeoutMs: 200, pingMaxFailuresBeforeRecovery: 1 }),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();
			const internals = monitor as unknown as MonitorInternals;
			const recoverSpy = vi.spyOn(internals, 'recoverDataSource').mockResolvedValue(undefined);

			try {
				const slowQuery = dataSource.query('SELECT pg_sleep(1)');
				await setTimeoutP(100); // let the slow query check the only connection out
				await internals.ping();

				// The ping waited for a free pooled connection and gave up. The backend answered
				// the slow query all along, so no failure counts and no rebuild starts.
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining(
						'Database ping failed (not counted, no pooled connection free, 0/1)',
					),
				);
				expect(recoverSpy).not.toHaveBeenCalled();

				await slowQuery;
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'rebuilds a pool whose every connection stays checked out with no query finishing',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			const proxy = new FreezableProxy(connection.host, connection.port);
			const proxyPort = await proxy.listen();
			const dataSource = newDataSource(
				{ ...connection, host: '127.0.0.1', port: proxyPort },
				{ poolSize: 2 },
			);
			await dataSource.initialize();

			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({
					pingTimeoutMs: 200,
					pingMaxFailuresBeforeRecovery: 1,
					postgresdb: mock<DatabaseConfig['postgresdb']>({
						statementTimeoutMs: 300,
						destroyTimeoutMs: 50,
					}),
				}),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();
			monitor.enableStuckPoolDetection();
			const internals = monitor as unknown as MonitorInternals;
			const leakedClients: PgPoolClient[] = [];

			try {
				const pool = (dataSource.driver as unknown as PgDriver).master;
				leakedClients.push(await pool.connect());
				leakedClients.push(await pool.connect());
				for (const leaked of leakedClients) {
					leaked.on('error', () => {});
					await leaked.query('SELECT 1');
				}
				proxy.freezeExisting();

				await internals.ping();
				expect(logger.warn).toHaveBeenLastCalledWith(
					expect.stringContaining(
						'Database ping failed (not counted, no pooled connection free, 0/1)',
					),
				);
				expect(internals.recoveryPromise).toBeUndefined();

				await setTimeoutP(500);
				await internals.ping();

				expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('so the pool is stuck'));
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('Database ping failed (1/1)'),
				);
				await internals.recoveryPromise;
				expect(await dataSource.query('SELECT 1 AS ok')).toEqual([{ ok: 1 }]);
			} finally {
				await monitor.stop();
				// Recovery discards the leaked clients. Without it, the pool cannot end while they stay checked out.
				if (!internals.recoveryPromise) {
					for (const leaked of leakedClients) leaked.release(new Error('test teardown'));
				}
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
				await proxy.close();
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		'does not rebuild a full pool whose transaction keeps finishing queries',
		async (ctx) => {
			if (!connection) {
				ctx.skip();
				return;
			}

			const dataSource = newDataSource(connection, { poolSize: 1 });
			await dataSource.initialize();

			const logger = mock<Logger>();
			const monitor = new DbConnectionMonitor(
				dataSource,
				() => {},
				buildDatabaseConfig({
					pingTimeoutMs: 200,
					pingMaxFailuresBeforeRecovery: 1,
					postgresdb: mock<DatabaseConfig['postgresdb']>({ statementTimeoutMs: 300 }),
				}),
				logger,
				mock<ErrorReporter>(),
				mock<DbConnectionMetrics>(),
			);
			monitor.start();
			monitor.enableStuckPoolDetection();
			const internals = monitor as unknown as MonitorInternals;
			const recoverSpy = vi.spyOn(internals, 'recoverDataSource').mockResolvedValue(undefined);
			const queryRunner = dataSource.createQueryRunner();

			try {
				await queryRunner.startTransaction();
				const transaction = (async () => {
					for (let i = 0; i < 8; i++) await queryRunner.query('SELECT pg_sleep(0.2)');
				})();

				for (let i = 0; i < 4; i++) await internals.ping();
				await transaction;
				await queryRunner.commitTransaction();

				expect(logger.warn).not.toHaveBeenCalledWith(
					expect.stringContaining('so the pool is stuck'),
				);
				expect(recoverSpy).not.toHaveBeenCalled();
			} finally {
				await queryRunner.release();
				await monitor.stop();
				if (dataSource.isInitialized) {
					await dataSource.destroy();
				}
			}
		},
		TEST_TIMEOUT_MS,
	);
});
