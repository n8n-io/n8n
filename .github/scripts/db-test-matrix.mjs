// Builds the job matrices for test-db-reusable.yml. Node builtins only: it runs in a
// job that installs the monorepo's dependencies, not this folder's.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const POSTGRES_VERSIONS_PATH =
	'packages/quality/environments/containers/postgres-versions.json';

/** Integration shards are I/O-bound, so 4vcpu runners balance wall clock and cost. */
const INTEGRATION_RUNNER = 'blacksmith-4vcpu-bmi-n8n';
/** Postgres migration suites are CPU-bound, so run them on 8vcpu runners. */
const POSTGRES_MIGRATION_RUNNER = 'blacksmith-8vcpu-bmi-n8n';
/** SQLite migration files run serially per process, so shard across 2vcpu runners. */
const SQLITE_MIGRATION_RUNNER = 'blacksmith-2vcpu-bmi-n8n';

/**
 * Every leg splits its integration suite across this many runners. One runner per
 * leg takes more than 10 minutes. Vitest splits files by path hash, not by duration,
 * so the shards are not equal.
 */
export const INTEGRATION_SHARDS = 3;

/**
 * SQLite migration tests run serially inside one process, so split them across
 * smaller runners to cut wall clock and spend.
 */
export const SQLITE_MIGRATION_SHARDS = 2;

// Each shard of a leg runs one suite on its own runner, so use every CPU. The CI
// default (half the CPUs) is for jobs that run many suites at once. Every test file
// gets its own database, so more workers do not share state.
const MAX_WORKERS = '--maxWorkers=100%';

/**
 * The same setting for a command that runs through turbo. Turbo hashes the
 * arguments after `--` into every task of the run, so they would make the test step
 * build again what Setup and Build built. Vitest reads this variable itself.
 */
const TURBO_MAX_WORKERS = 'VITEST_MAX_WORKERS="$(nproc)"';

/**
 * `janitor test-run` replays a cached suite result when turbo's hash for the
 * package is unchanged, and skips a package that the change cannot reach. It
 * does not scope a DB suite to the changed files: a DB change can reach any test.
 */
const TEST_RUN = 'node packages/quality/testing/janitor/dist/cli.js test-run';

/**
 * @typedef {Object} PostgresVersions
 * @property {string} primary
 * @property {Array<{ major: number, image: string, support?: string }>} matrix
 */

/** @returns {PostgresVersions} */
export function readPostgresVersions(repoRoot = REPO_ROOT) {
	const file = path.join(repoRoot, POSTGRES_VERSIONS_PATH);
	return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const SCOPES = new Set(['pr', 'queue', 'full']);

/**
 * The schema-docs check runs on the primary Postgres leg only, since the
 * committed docs come from that one version. Scope 'pr' collects coverage on
 * that leg. Scopes 'queue' and 'full' collect no coverage.
 *
 * Scopes 'pr' and 'queue' keep SQLite plus the primary Postgres leg. Scope 'full'
 * keeps every Postgres major. PRs run 'pr', the merge queue runs 'queue'.
 *
 * @param {PostgresVersions} versions
 * @param {'pr' | 'queue' | 'full'} scope
 */
export function buildMatrix(versions, scope = 'full') {
	if (!SCOPES.has(scope)) {
		throw new Error(`Unknown scope "${scope}", expected "pr", "queue" or "full"`);
	}

	const { primary, matrix } = versions;

	if (!Array.isArray(matrix) || matrix.length === 0) {
		throw new Error(`${POSTGRES_VERSIONS_PATH}: "matrix" must be a non-empty array`);
	}

	// Checked first: everything below treats the last entry as the newest.
	const majors = matrix.map((entry) => entry.major);
	for (let i = 1; i < majors.length; i++) {
		if (majors[i] <= majors[i - 1]) {
			throw new Error(
				`${POSTGRES_VERSIONS_PATH}: "matrix" must be sorted by ascending major, got ${majors.join(', ')}`,
			);
		}
	}

	const newest = matrix[matrix.length - 1];
	if (newest.image !== primary) {
		throw new Error(
			`${POSTGRES_VERSIONS_PATH}: "primary" (${primary}) must be the newest "matrix" entry's image (${newest.image})`,
		);
	}

	// An exact minor keeps CI reproducible across Postgres point releases.
	for (const { major, image } of matrix) {
		const pinned = /^postgres:(\d+)\.\d+-alpine$/.exec(image);
		if (!pinned) {
			throw new Error(
				`${POSTGRES_VERSIONS_PATH}: "${image}" must pin an exact minor, e.g. postgres:${major}.4-alpine`,
			);
		}
		if (Number(pinned[1]) !== major) {
			throw new Error(`${POSTGRES_VERSIONS_PATH}: "${image}" does not match major ${major}`);
		}
	}

	// Validation always runs on the full list; scope only trims the output.
	const postgresLegs = scope === 'full' ? matrix : matrix.filter(({ image }) => image === primary);

	return [
		{
			name: 'SQLite Pooled',
			runner: INTEGRATION_RUNNER,
			migrationRunner: SQLITE_MIGRATION_RUNNER,
			migrationShards: SQLITE_MIGRATION_SHARDS,
			'test-cmd': `pnpm --filter=n8n test:sqlite ${MAX_WORKERS}`,
			'migration-cmd': 'pnpm test:sqlite:migrations',
			'schema-check-cmd': 'pnpm --filter=@n8n/db schema:check:sqlite',
			TEST_IMAGE_POSTGRES: undefined,
			collectCoverage: 'false',
		},
		...postgresLegs.map(({ major, image }) => ({
			name: `Postgres ${major}`,
			runner: INTEGRATION_RUNNER,
			migrationRunner: POSTGRES_MIGRATION_RUNNER,
			migrationShards: 1,
			'test-cmd': `${TURBO_MAX_WORKERS} ${TEST_RUN} --full-task=test:postgres:integration:tc --filter=n8n --only`,
			'migration-cmd': `pnpm test:postgres:migrations:tc ${MAX_WORKERS}`,
			'schema-check-cmd': image === primary ? 'pnpm --filter=@n8n/db schema:check:postgres' : '',
			TEST_IMAGE_POSTGRES: image,
			collectCoverage: scope === 'pr' && image === primary ? 'true' : 'false',
		})),
	];
}

const PACKAGED_MODULES_CMD = `${TURBO_MAX_WORKERS} ${TEST_RUN} --full-task=test:postgres --filter='./packages/modules/*/backend' --only`;

/**
 * Expands the legs into the jobs of test-db-reusable.yml. The workflow runs each
 * entry as given, so shard and leg decisions stay in this file.
 *
 * Integration: one job per leg and shard. The packaged backend module tests and the
 * schema-docs check do not shard, so only the first shard runs them.
 * Migration: SQLite shards across 2vcpu runners; each Postgres leg runs one job on
 * an 8vcpu runner.
 *
 * @param {PostgresVersions} versions
 * @param {'pr' | 'queue' | 'full'} scope
 * @param {{ cliIntegrationRuns?: boolean }} [options] `cliIntegrationRuns`: the
 *   caller runs the CLI Integration Tests job in full on SQLite.
 */
export function buildJobMatrices(versions, scope = 'full', { cliIntegrationRuns = false } = {}) {
	const legs = buildMatrix(versions, scope);
	// When the CLI Integration Tests job runs the same SQLite suite (same config
	// and pool size) in full, the SQLite leg only keeps its migrations. Its
	// schema-docs check moves to the first Postgres job.
	const integrationLegs = cliIntegrationRuns ? legs.filter((leg) => leg.TEST_IMAGE_POSTGRES) : legs;
	const movedSchemaChecks = cliIntegrationRuns
		? legs.filter((leg) => !leg.TEST_IMAGE_POSTGRES).map((leg) => leg['schema-check-cmd'])
		: [];

	const integration = integrationLegs.flatMap((leg, legIndex) =>
		Array.from({ length: INTEGRATION_SHARDS }, (_, i) => {
			const shard = `${i + 1}/${INTEGRATION_SHARDS}`;
			const isFirstShard = i === 0;
			const schemaChecks = [
				leg['schema-check-cmd'],
				...(legIndex === 0 ? movedSchemaChecks : []),
			].filter(Boolean);
			return {
				name: `${leg.name} Integration (${shard})`,
				runner: leg.runner,
				// The shared vitest config reads VITEST_SHARD, also on the legs that turbo runs.
				'test-cmd': `VITEST_SHARD=${shard} ${leg['test-cmd']}`,
				'packaged-modules-cmd': isFirstShard && leg.TEST_IMAGE_POSTGRES ? PACKAGED_MODULES_CMD : '',
				'schema-check-cmd': isFirstShard ? schemaChecks.join(' && ') : '',
				TEST_IMAGE_POSTGRES: leg.TEST_IMAGE_POSTGRES,
				collectCoverage: leg.collectCoverage,
			};
		}),
	);

	const migration = legs.flatMap((leg) => {
		if (leg.migrationShards <= 1) {
			return [
				{
					name: `${leg.name} Migrations`,
					runner: leg.migrationRunner,
					'migration-cmd': leg['migration-cmd'],
					TEST_IMAGE_POSTGRES: leg.TEST_IMAGE_POSTGRES,
				},
			];
		}

		return Array.from({ length: leg.migrationShards }, (_, i) => {
			const shard = `${i + 1}/${leg.migrationShards}`;
			return {
				name: `${leg.name} Migrations (${shard})`,
				runner: leg.migrationRunner,
				'migration-cmd': `${leg['migration-cmd']} --shard=${shard}`,
				TEST_IMAGE_POSTGRES: leg.TEST_IMAGE_POSTGRES,
			};
		});
	});

	return { integration, migration };
}

// Skipped when imported by the tests.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const scopeArg = process.argv.find((arg) => arg.startsWith('--scope='));
	const scope = scopeArg ? scopeArg.slice('--scope='.length) : 'full';
	const cliIntegrationRuns = process.argv.includes('--cli-integration-runs=true');
	console.log(
		JSON.stringify(buildJobMatrices(readPostgresVersions(), scope, { cliIntegrationRuns })),
	);
}
