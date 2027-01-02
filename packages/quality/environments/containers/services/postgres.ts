import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';

import {
	certFingerprint,
	createPrivateCa,
	normalizeSubjectAltNames,
	type PrivateCaFixture,
} from '../helpers/tls-certs';
import { createSilentLogConsumer } from '../helpers/utils';
import { findStackTemplate } from '../stack-template';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import { ENGINE_DATABASE } from './engine';
import type { FileToMount, HelperContext, Service, ServiceResult, StartContext } from './types';

const HOSTNAME = 'postgres';
const POSTGRES_PORT = 5432;
const POSTGRES_HBA_PATH = '/tmp/testcontainers-node/postgres/pg_hba.conf';

export const DEFAULT_POSTGRES_TLS_SANS = ['DNS:postgres', 'DNS:localhost', 'IP:127.0.0.1'] as const;

export interface PostgresTlsOptions {
	/**
	 * Existing private CA fixture to reuse or issue the `postgres` server leaf certificate from.
	 * When omitted, an ephemeral CA is created and removed automatically on `stack.stop()`.
	 */
	ca?: PrivateCaFixture;
	/**
	 * Subject Alternative Names for the PostgreSQL server certificate.
	 * Replaces the default list `['DNS:postgres', 'DNS:localhost', 'IP:127.0.0.1']`.
	 * Include `'DNS:postgres'` unless you intentionally test a hostname mismatch or connect to a different host.
	 */
	subjectAltNames?: readonly string[];
	/**
	 * Require TLS on all TCP connections via `pg_hba.conf` (`hostssl` + `hostnossl reject`).
	 * Defaults to `true`.
	 */
	requireTls?: boolean;
}

export interface ResolvedPostgresTlsOptions {
	ca?: PrivateCaFixture;
	subjectAltNames: readonly string[];
	hasExplicitSubjectAltNames: boolean;
	requireTls: boolean;
}

export interface PostgresTlsMeta {
	caCertFile: string;
	caCertPem: string;
	serverCertFile: string;
	serverKeyFile: string;
	n8nCaCertPath: string;
	subjectAltNames: readonly string[];
	requireTls: boolean;
}

export interface PostgresMeta {
	database: string;
	username: string;
	password: string;
	tls?: PostgresTlsMeta;
	n8nFilesToMount?: FileToMount[];
}

export type PostgresResult = ServiceResult<PostgresMeta>;

const BASE_POSTGRES_COMMAND = [
	'postgres',
	'-c',
	'fsync=off',
	'-c',
	'synchronous_commit=off',
	'-c',
	'full_page_writes=off',
	'-c',
	'max_connections=200',
	// Migration tests drop all tables of several databases at the same time.
	'-c',
	'max_locks_per_transaction=256',
	'-c',
	'shared_preload_libraries=pg_stat_statements',
	'-c',
	'pg_stat_statements.track=all',
	'-c',
	'pg_stat_statements.max=10000',
	// Track plan time so query CPU includes planner overhead (often >50%
	// for TypeORM's parameterized-but-not-prepared statements).
	'-c',
	'pg_stat_statements.track_planning=on',
	'-c',
	'track_io_timing=on',
] as const;

function sameSubjectAltNames(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value) => b.includes(value));
}

/** Validate and normalize the opt-in `postgresTls` stack option. Returns `undefined` when off. */
export function resolvePostgresTlsOptions(
	option: boolean | PostgresTlsOptions | undefined,
): ResolvedPostgresTlsOptions | undefined {
	if (!option) return undefined;

	if (option === true) {
		return {
			subjectAltNames: [...DEFAULT_POSTGRES_TLS_SANS],
			hasExplicitSubjectAltNames: false,
			requireTls: true,
		};
	}

	const hasExplicitSubjectAltNames = option.subjectAltNames !== undefined;
	const subjectAltNames = hasExplicitSubjectAltNames
		? normalizeSubjectAltNames(option.subjectAltNames!)
		: [...DEFAULT_POSTGRES_TLS_SANS];

	const existingLeaf = option.ca?.leaves[HOSTNAME];
	if (
		existingLeaf &&
		hasExplicitSubjectAltNames &&
		!sameSubjectAltNames(existingLeaf.subjectAltNames, subjectAltNames)
	) {
		throw new Error(
			`Provided CA already has a "${HOSTNAME}" leaf certificate with SANs [${existingLeaf.subjectAltNames.join(', ')}], which conflicts with requested SANs [${subjectAltNames.join(', ')}]`,
		);
	}

	return {
		ca: option.ca,
		subjectAltNames: existingLeaf ? existingLeaf.subjectAltNames : subjectAltNames,
		hasExplicitSubjectAltNames,
		requireTls: option.requireTls ?? true,
	};
}

/** Build `pg_hba.conf` content that keeps local socket access and optionally requires TLS on TCP. */
export function buildPostgresHbaConf(requireTls = true): string {
	if (!requireTls) {
		return ['local all all trust', 'host all all all scram-sha-256', ''].join('\n');
	}
	return [
		'local all all trust',
		'hostssl all all all scram-sha-256',
		'hostnossl all all all reject',
		'',
	].join('\n');
}

/** Build the PostgreSQL server command arguments, optionally pointing at a custom `pg_hba.conf`. */
export function buildPostgresServerCommand(options: { hbaFile?: string } = {}): string[] {
	const command: string[] = [...BASE_POSTGRES_COMMAND];
	if (options.hbaFile) {
		command.push('-c', `hba_file=${options.hbaFile}`);
	}
	return command;
}

/** Build a deterministic per-CA container path for mounting the PostgreSQL CA into n8n containers. */
export function buildPostgresN8nCaPath(caCertPem: string): string {
	return `/tmp/postgres-ca-${certFingerprint(caCertPem)}.crt`;
}

/** Build the Docker container name, using a distinct suffix when TLS disables container reuse. */
export function buildPostgresContainerName(projectName: string, tlsEnabled: boolean): string {
	return tlsEnabled ? `${projectName}-${HOSTNAME}-tls` : `${projectName}-${HOSTNAME}`;
}

export const postgres: Service<PostgresResult> = {
	description: 'PostgreSQL database',
	shouldStart: (ctx) => ctx.usePostgres,

	getOptions(ctx): ResolvedPostgresTlsOptions | undefined {
		return resolvePostgresTlsOptions(ctx.config.postgresTls);
	},

	async start(
		network: StartedNetwork,
		projectName: string,
		options?: unknown,
		ctx?: StartContext,
	): Promise<PostgresResult> {
		const tlsOptions = options as ResolvedPostgresTlsOptions | undefined;
		const { consumer, throwWithLogs } = createSilentLogConsumer();

		let ownedCa: PrivateCaFixture | undefined;
		let tlsMeta: PostgresTlsMeta | undefined;
		let n8nFilesToMount: FileToMount[] | undefined;

		try {
			const builder = new PostgreSqlContainer(TEST_CONTAINER_IMAGES.postgres)
				.withNetwork(network)
				.withNetworkAliases(HOSTNAME)
				.withDatabase('n8n_db')
				.withUsername('n8n_user')
				.withPassword('test_password')
				.withStartupTimeout(60000)
				.withLabels({
					'com.docker.compose.project': projectName,
					'com.docker.compose.service': HOSTNAME,
				})
				.withName(buildPostgresContainerName(projectName, Boolean(tlsOptions)))
				.withAddedCapabilities('NET_ADMIN') // Allows us to drop IP tables and block traffic
				.withTmpFs({ '/var/lib/postgresql': 'rw' })
				.withCommand(
					buildPostgresServerCommand(
						tlsOptions?.requireTls ? { hbaFile: POSTGRES_HBA_PATH } : undefined,
					),
				)
				.withLogConsumer(consumer);

			if (tlsOptions) {
				const ca =
					tlsOptions.ca ??
					createPrivateCa({
						tempDirPrefix: `${projectName}-postgres-tls-`,
						leaves: { [HOSTNAME]: tlsOptions.subjectAltNames },
					});
				if (!tlsOptions.ca) {
					ownedCa = ca;
					ctx?.registerPath?.(ca.dir);
				}

				const leaf = ca.leaves[HOSTNAME] ?? ca.issueLeaf(HOSTNAME, tlsOptions.subjectAltNames);
				const n8nCaCertPath = buildPostgresN8nCaPath(ca.caCertPem);

				// PostgreSqlContainer.withSSL copies cert/key/CA into the container, sets
				// postgres:postgres 0600 ownership/permissions via its SSL wrapper entrypoint,
				// and appends `-c ssl=on -c ssl_cert_file=... -c ssl_key_file=... -c ssl_ca_file=...`.
				builder.withSSL(leaf.certFile, leaf.keyFile, ca.caCertFile);
				if (tlsOptions.requireTls) {
					builder.withCopyContentToContainer([
						{
							content: buildPostgresHbaConf(true),
							target: POSTGRES_HBA_PATH,
							mode: 0o644,
						},
					]);
				}

				tlsMeta = {
					caCertFile: ca.caCertFile,
					caCertPem: ca.caCertPem,
					serverCertFile: leaf.certFile,
					serverKeyFile: leaf.keyFile,
					n8nCaCertPath,
					subjectAltNames: leaf.subjectAltNames,
					requireTls: tlsOptions.requireTls,
				};
				n8nFilesToMount = [{ content: ca.caCertPem.trim(), target: n8nCaCertPath }];
			} else {
				const template = ctx && (await findStackTemplate(ctx.config, 'postgres'));
				if (template) {
					// The official entrypoint runs this only on an empty data directory.
					builder.withCopyFilesToContainer([
						{ source: template, target: '/docker-entrypoint-initdb.d/n8n.sql', mode: 0o644 },
					]);
				}
				builder.withReuse();
			}

			const container = await builder.start();
			ctx?.registerContainer?.(container);

			// shared_preload_libraries loads the C library; CREATE EXTENSION makes
			// the view queryable. Idempotent — safe across container reuse.
			await container.exec([
				'psql',
				'-U',
				container.getUsername(),
				'-d',
				container.getDatabase(),
				'-c',
				'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;',
			]);

			if (ctx?.config.engine === 'in-process') await createEngineDatabase(container);

			return {
				container,
				meta: {
					database: container.getDatabase(),
					username: container.getUsername(),
					password: container.getPassword(),
					...(tlsMeta ? { tls: tlsMeta } : {}),
					...(n8nFilesToMount ? { n8nFilesToMount } : {}),
				},
			};
		} catch (error: unknown) {
			if (ownedCa && !ctx?.registerPath) {
				ownedCa.cleanup();
			}
			return throwWithLogs(error);
		}
	},

	env(result: PostgresResult, external?: boolean): Record<string, string> {
		const env: Record<string, string> = {
			DB_TYPE: 'postgresdb',
			DB_POSTGRESDB_HOST: external ? result.container.getHost() : HOSTNAME,
			DB_POSTGRESDB_PORT: external
				? String(result.container.getMappedPort(POSTGRES_PORT))
				: String(POSTGRES_PORT),
			DB_POSTGRESDB_DATABASE: result.meta.database,
			DB_POSTGRESDB_USER: result.meta.username,
			DB_POSTGRESDB_PASSWORD: result.meta.password,
		};

		if (result.meta.tls) {
			env.DB_POSTGRESDB_SSL_ENABLED = 'true';
			env.DB_POSTGRESDB_SSL_CA_FILE = external
				? result.meta.tls.caCertFile
				: result.meta.tls.n8nCaCertPath;
			env.DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED = 'true';
		}

		return env;
	},
};

/**
 * Gives the engine v2 data plane its own database, next to the n8n one. The
 * separation is deliberate: neither plane can read the other's tables, so a
 * cross-plane query fails in a test instead of passing by accident.
 *
 * `CREATE DATABASE` has no `IF NOT EXISTS`, so ask the catalog first. A reused
 * container already has the database, and two stacks can reach this at the
 * same time, so a failed create asks again before it gives up.
 */
async function createEngineDatabase(container: StartedPostgreSqlContainer): Promise<void> {
	const psql = async (sql: string) =>
		await container.exec([
			'psql',
			'-U',
			container.getUsername(),
			'-d',
			container.getDatabase(),
			'-tAc',
			sql,
		]);

	const exists = async () => {
		const result = await psql(`SELECT 1 FROM pg_database WHERE datname = '${ENGINE_DATABASE}';`);

		if (result.exitCode !== 0) {
			throw new Error(`Failed to look for the engine database: ${result.output}`);
		}

		return result.output.trim() === '1';
	};

	if (await exists()) return;

	const created = await psql(`CREATE DATABASE ${ENGINE_DATABASE};`);
	if (created.exitCode === 0 || (await exists())) return;

	throw new Error(`Failed to create the engine database: ${created.output}`);
}

/** Runs introspection SQL via `psql` inside the container. */
export class PostgresHelper {
	constructor(
		private readonly container: StartedTestContainer,
		private readonly meta: PostgresMeta,
	) {}

	/** Run an arbitrary SQL statement and return the raw psql output. */
	async exec(sql: string): Promise<string> {
		const { output } = await this.runIn(this.meta.database, sql);
		return output;
	}

	/**
	 * Empties the engine v2 data plane database. The E2E reset endpoint cannot:
	 * it runs on the control plane connection, and Postgres does not read across
	 * databases. Every table but the migration bookkeeping, so a new engine table
	 * needs no change here.
	 */
	async truncateEngineDatabase(): Promise<void> {
		const result = await this.runIn(
			ENGINE_DATABASE,
			`DO $$
			DECLARE target text;
			BEGIN
				FOR target IN
					SELECT tablename FROM pg_tables
					WHERE schemaname = 'public' AND tablename <> 'migrations'
				LOOP
					EXECUTE format('TRUNCATE TABLE %I RESTART IDENTITY CASCADE', target);
				END LOOP;
			END $$;`,
		);

		// The caller gets no rows back, so a failure has no other way to show.
		if (result.exitCode !== 0) {
			throw new Error(`Failed to empty the engine database: ${result.output}`);
		}
	}

	private async runIn(database: string, sql: string) {
		return await this.container.exec([
			'psql',
			'-U',
			this.meta.username,
			'-d',
			database,
			'-A', // unaligned output
			'-t', // tuples only (no headers)
			'-F',
			'\t', // tab-separated
			'-c',
			sql,
		]);
	}

	/** Reset pg_stat_statements counters — call before measuring. */
	async resetStatStatements(): Promise<void> {
		await this.exec('SELECT pg_stat_statements_reset();');
	}

	async countCompletedEngineV2Executions(workflowId: string): Promise<number> {
		if (!/^[A-Za-z0-9_-]+$/.test(workflowId)) {
			throw new Error(`Unexpected workflow ID: ${workflowId}`);
		}
		const { output } = await this.runIn(
			ENGINE_DATABASE,
			`
			SELECT COUNT(*)::bigint
			FROM workflow_execution
			WHERE status = 'completed' AND workflow_id = '${workflowId}';
		`,
		);
		return parseInt(output.trim(), 10);
	}

	/** Top N statements ordered by call count descending. */
	async topStatements(limit = 15): Promise<
		Array<{
			calls: number;
			meanMs: number;
			totalExecMs: number;
			totalPlanMs: number;
			totalMs: number;
			query: string;
		}>
	> {
		const output = await this.exec(`
			SELECT calls,
			       ROUND(mean_exec_time::numeric, 2),
			       ROUND(total_exec_time::numeric, 2),
			       ROUND(COALESCE(total_plan_time, 0)::numeric, 2),
			       LEFT(REGEXP_REPLACE(query, '\\s+', ' ', 'g'), 120)
			FROM pg_stat_statements
			ORDER BY calls DESC
			LIMIT ${limit};
		`);
		return output
			.trim()
			.split('\n')
			.filter((line) => line.length > 0)
			.map((line) => {
				const [callsStr, meanStr, execStr, planStr, ...queryParts] = line.split('\t');
				const totalExecMs = parseFloat(execStr ?? '0');
				const totalPlanMs = parseFloat(planStr ?? '0');
				return {
					calls: parseInt(callsStr ?? '0', 10),
					meanMs: parseFloat(meanStr ?? '0'),
					totalExecMs,
					totalPlanMs,
					totalMs: totalExecMs + totalPlanMs,
					query: queryParts.join('\t'),
				};
			});
	}

	/** Plan + exec time summed across ALL statements since the last reset. */
	async totalStatementsCost(): Promise<{
		totalCalls: number;
		totalExecMs: number;
		totalPlanMs: number;
		statementCount: number;
	}> {
		const output = await this.exec(`
			SELECT COALESCE(SUM(calls), 0)::bigint,
			       ROUND(COALESCE(SUM(total_exec_time), 0)::numeric, 2),
			       ROUND(COALESCE(SUM(total_plan_time), 0)::numeric, 2),
			       COUNT(*)::bigint
			FROM pg_stat_statements;
		`);
		const [callsStr, execStr, planStr, countStr] = output.trim().split('\n')[0]?.split('\t') ?? [];
		return {
			totalCalls: parseInt(callsStr ?? '0', 10),
			totalExecMs: parseFloat(execStr ?? '0'),
			totalPlanMs: parseFloat(planStr ?? '0'),
			statementCount: parseInt(countStr ?? '0', 10),
		};
	}

	/** Cumulative `pg_stat_wal` counters (PG 14+). Caller computes deltas. */
	async pgStatWal(): Promise<{ walRecords: number; walBytes: number; walFpi: number } | null> {
		try {
			const output = await this.exec(`
				SELECT COALESCE(wal_records, 0)::bigint,
				       COALESCE(wal_bytes, 0)::bigint,
				       COALESCE(wal_fpi, 0)::bigint
				FROM pg_stat_wal;
			`);
			const [recordsStr, bytesStr, fpiStr] = output.trim().split('\n')[0]?.split('\t') ?? [];
			return {
				walRecords: parseInt(recordsStr ?? '0', 10),
				walBytes: parseInt(bytesStr ?? '0', 10),
				walFpi: parseInt(fpiStr ?? '0', 10),
			};
		} catch {
			return null;
		}
	}

	/** `pg_stat_io` aggregated by backend type (PG 16+; empty on older). */
	async pgStatIo(): Promise<
		Array<{ backendType: string; reads: number; writes: number; extends: number }>
	> {
		try {
			const output = await this.exec(`
				SELECT backend_type,
				       COALESCE(SUM(reads), 0)::bigint,
				       COALESCE(SUM(writes), 0)::bigint,
				       COALESCE(SUM(extends), 0)::bigint
				FROM pg_stat_io
				GROUP BY backend_type
				ORDER BY backend_type;
			`);
			return output
				.trim()
				.split('\n')
				.filter((line) => line.length > 0)
				.map((line) => {
					const [backendType, readsStr, writesStr, extendsStr] = line.split('\t');
					return {
						backendType: backendType ?? 'unknown',
						reads: parseInt(readsStr ?? '0', 10),
						writes: parseInt(writesStr ?? '0', 10),
						extends: parseInt(extendsStr ?? '0', 10),
					};
				});
		} catch {
			// PG < 16 doesn't have pg_stat_io. Caller can fall back to bgwriter / database stats.
			return [];
		}
	}
}

export function createPostgresHelper(ctx: HelperContext): PostgresHelper {
	const result = ctx.serviceResults.postgres as PostgresResult | undefined;
	if (!result) {
		throw new Error('Postgres service not found in context');
	}
	return new PostgresHelper(result.container, result.meta);
}

declare module './types' {
	interface ServiceHelpers {
		postgres: PostgresHelper;
	}
}
