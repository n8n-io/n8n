import { GlobalConfig, InstanceSettingsConfig } from '@n8n/config';
import type { entities } from '@n8n/db';
import { AuthRolesService, DbConnection, DbConnectionOptions } from '@n8n/db';
import { Container } from '@n8n/di';
import type { DataSourceOptions } from '@n8n/typeorm';
import { DataSource as Connection } from '@n8n/typeorm';
import assert from 'assert';
import { randomString } from 'n8n-workflow';
import path from 'node:path';

export const testDbPrefix = 'n8n_test_';
let isInitialized = false;
let testDbName: string | undefined;
let originalDatabase: string | undefined;

/**
 * Generate options for a bootstrap DB connection, to create and drop test databases.
 */
export const getBootstrapDBOptions = (): DataSourceOptions => {
	const globalConfig = Container.get(GlobalConfig);
	assert(globalConfig.database.type === 'postgresdb', 'Database type must be postgresdb');

	return {
		type: 'postgres',
		...Container.get(DbConnectionOptions).getPostgresOverrides(),
		database: globalConfig.database.postgresdb.database,
		entityPrefix: globalConfig.database.tablePrefix,
		schema: globalConfig.database.postgresdb.schema,
	};
};

/** Path of the SQLite database file for the current config. Mirrors `DbConnectionOptions`. */
function getSqliteDatabasePath() {
	const { n8nFolder } = Container.get(InstanceSettingsConfig);
	return path.resolve(n8nFolder, Container.get(GlobalConfig).database.sqlite.database);
}

/**
 * Initialize one test DB per suite run, with bootstrap connection if needed.
 *
 * When `N8N_TEST_TEMPLATE_DB` is set (Postgres only), the new test DB is created
 * via `CREATE DATABASE ... TEMPLATE <name>`, which clones the schema as a file
 * copy and skips the multi-second migration replay per file.
 *
 * When `N8N_TEST_SQLITE_TEMPLATE` is set (SQLite only) and the database file
 * does not exist yet, init copies the template file instead of migrating.
 */
export async function init() {
	if (isInitialized) return;

	const globalConfig = Container.get(GlobalConfig);
	const dbType = globalConfig.database.type;
	testDbName = `${testDbPrefix}${randomString(6, 10).toLowerCase()}_${Date.now()}`;

	const templateDb = dbType === 'postgresdb' ? process.env.N8N_TEST_TEMPLATE_DB : undefined;
	let fromTemplate = Boolean(templateDb);

	const sqliteTemplate = dbType === 'sqlite' ? process.env.N8N_TEST_SQLITE_TEMPLATE : undefined;
	if (sqliteTemplate) {
		// Some test files mock `fs`, so use the real module.
		const { vi } = await import('vitest');
		const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
		// An existing file keeps its data, as it does without a template.
		const databasePath = getSqliteDatabasePath();
		if (!fs.existsSync(databasePath)) {
			await fs.promises.mkdir(path.dirname(databasePath), { recursive: true });
			await fs.promises.copyFile(sqliteTemplate, databasePath);
			fromTemplate = true;
		}
	}

	if (dbType === 'postgresdb') {
		originalDatabase = globalConfig.database.postgresdb.database;
		const bootstrapPostgres = await new Connection(getBootstrapDBOptions()).initialize();
		if (templateDb) {
			await bootstrapPostgres.query(`CREATE DATABASE ${testDbName} TEMPLATE ${templateDb}`);
		} else {
			await bootstrapPostgres.query(`CREATE DATABASE ${testDbName}`);
		}
		await bootstrapPostgres.destroy();

		globalConfig.database.postgresdb.database = testDbName;
	}

	const dbConnection = Container.get(DbConnection);
	await dbConnection.init();

	if (fromTemplate) {
		// Template already carries migrations + seeded roles — just mark state.
		dbConnection.connectionState.migrated = true;
	} else {
		await dbConnection.migrate();
		await Container.get(AuthRolesService).init();
	}

	isInitialized = true;
}

/**
 * Build a Postgres template DB with all migrations + auth roles seeded.
 * Idempotent: drops any existing DB with the same name first.
 * Called from Vitest globalSetup (orchestrator process) before workers fork —
 * each worker's `init()` then clones from the template instead of replaying
 * the full migration history.
 */
export async function initTemplateDb(templateName: string): Promise<void> {
	const globalConfig = Container.get(GlobalConfig);
	if (globalConfig.database.type !== 'postgresdb') {
		throw new Error('initTemplateDb only supports postgresdb');
	}

	const originalDb = globalConfig.database.postgresdb.database;

	const bootstrap = await new Connection(getBootstrapDBOptions()).initialize();
	await bootstrap.query(
		`UPDATE pg_database SET datistemplate = false WHERE datname = '${templateName}'`,
	);
	await bootstrap.query(`DROP DATABASE IF EXISTS ${templateName}`);
	await bootstrap.query(`CREATE DATABASE ${templateName}`);
	await bootstrap.destroy();

	globalConfig.database.postgresdb.database = templateName;
	const dbConnection = Container.get(DbConnection);
	await dbConnection.init();
	await dbConnection.migrate();
	await Container.get(AuthRolesService).init();
	await dbConnection.close();
	globalConfig.database.postgresdb.database = originalDb;

	// Mark as template so CREATE DATABASE ... TEMPLATE will accept it.
	const finalizer = await new Connection(getBootstrapDBOptions()).initialize();
	await finalizer.query(
		`UPDATE pg_database SET datistemplate = true WHERE datname = '${templateName}'`,
	);
	await finalizer.destroy();
}

/**
 * Build a SQLite template database with all migrations + auth roles seeded,
 * and return its file path. Called from Vitest globalSetup before the workers
 * start. Each worker's `init()` then copies the file instead of migrating.
 *
 * Some migrations read the n8n folder, so the config must already point at
 * `n8nFolder`. The function refuses to migrate a database outside that folder.
 */
export async function initSqliteTemplateDb(n8nFolder: string): Promise<string> {
	const databasePath = getSqliteDatabasePath();
	if (
		Container.get(GlobalConfig).database.type !== 'sqlite' ||
		Container.get(InstanceSettingsConfig).n8nFolder !== n8nFolder ||
		path.dirname(databasePath) !== n8nFolder
	) {
		throw new Error(`initSqliteTemplateDb expected a SQLite database in ${n8nFolder}`);
	}

	const dbConnection = Container.get(DbConnection);
	await dbConnection.init();
	try {
		await dbConnection.migrate();
		await Container.get(AuthRolesService).init();
		// Move all WAL content into the main file, so a copy of that file is complete.
		await Container.get(Connection).query('PRAGMA wal_checkpoint(TRUNCATE)');
	} finally {
		await dbConnection.close();
	}

	return databasePath;
}

export function isReady() {
	const { connectionState } = Container.get(DbConnection);
	return connectionState.connected && connectionState.migrated;
}

/**
 * Drop test DB, closing bootstrap connection if existing.
 */
export async function terminate() {
	const dbConnection = Container.get(DbConnection);
	await dbConnection.close();
	dbConnection.connectionState.connected = false;

	if (testDbName && originalDatabase) {
		const globalConfig = Container.get(GlobalConfig);
		if (globalConfig.database.type === 'postgresdb') {
			try {
				globalConfig.database.postgresdb.database = originalDatabase;
				const bootstrap = await new Connection(getBootstrapDBOptions()).initialize();
				await bootstrap.query(`DROP DATABASE IF EXISTS "${testDbName}"`);
				await bootstrap.destroy();
			} catch (error) {
				// Best effort - don't fail tests over cleanup
				console.warn(`Failed to drop test database "${testDbName}":`, error);
			}
		}
		testDbName = undefined;
	}

	// Clear all cached DI singletons (DbConnection, DataSource, GlobalConfig,
	// AuthRolesService, …). With persistent Vitest workers (no per-file process
	// recycling), the next test file's testDb.init() would otherwise reuse the
	// DbConnection instance whose DataSource we just destroyed — and try to
	// .initialize() it again, which hangs. Resetting forces the next get() to
	// rebuild the whole chain from the freshly-set env vars (e.g. the new
	// per-file Postgres database name we just switched to).
	Container.reset();

	isInitialized = false;
}

type EntityName =
	| keyof typeof entities
	| 'InsightsRaw'
	| 'InsightsByPeriod'
	| 'InsightsMetadata'
	| 'InstanceMonitoringReport'
	| 'DataTable'
	| 'DataTableColumn'
	| 'App'
	| 'ChatHubSession'
	| 'ChatHubMessage'
	| 'ChatHubAgent'
	| 'ChatHubTool'
	| 'OAuthClient'
	| 'OAuthClientCredential'
	| 'ServiceAccountClientCredential'
	| 'AuthorizationCode'
	| 'AccessToken'
	| 'RefreshToken'
	| 'UserConsent'
	| 'DynamicCredentialEntry'
	| 'DynamicCredentialResolver'
	| 'DynamicCredentialUserEntry'
	| 'TypeAvailabilityPolicy'
	| 'TypeAvailabilityPolicyScope'
	| 'TypeAvailabilityPolicyAttachment'
	| 'TokenExchangeJti'
	| 'TrustedKeySourceEntity'
	| 'TrustedKeyEntity'
	| 'TrustedSourceEntity'
	| 'TrustedSourceIdentityEntity'
	| 'WorkflowStatisticsDelta'
	| 'AgentExecutionStatisticsDelta'
	| 'ExecutionLedgerEntity'
	| 'ExecutionLedgerParkedEntity'
	| 'ExecutionLimitAudit'
	| 'ProjectExecutionLimit'
	| 'McpServer'
	| 'McpServerTool'
	| 'McpServerConnection'
	| 'McpServerBlock'
	| 'McpServerReservedSlug';

/**
 * Truncate specific DB tables in a test DB.
 */
export async function truncate(entities: EntityName[]) {
	const connection = Container.get(Connection);

	// Collect junction tables to clean
	const junctionTablesToClean = new Set<string>();

	// Find all junction tables associated with the entities being truncated
	for (const name of entities) {
		try {
			const metadata = connection.getMetadata(name);
			for (const relation of metadata.manyToManyRelations) {
				if (relation.junctionEntityMetadata) {
					const junctionTableName = relation.junctionEntityMetadata.tablePath;
					junctionTablesToClean.add(junctionTableName);
				}
			}
		} catch (error) {
			// Skip
		}
	}

	// Clean junction tables first (since they reference the entities)
	for (const tableName of junctionTablesToClean) {
		await connection.query(`DELETE FROM ${tableName}`);
	}

	// `workflow_published_version` references workflows and history rows with
	// RESTRICT, so it has to go before either of them.
	if (entities.includes('WorkflowEntity') || entities.includes('WorkflowHistory')) {
		await connection.getRepository('WorkflowPublishedVersion').delete({});
	}

	// `agents.identityId` references `user` with RESTRICT, so agents go first.
	if (entities.includes('User') && connection.hasMetadata('Agent')) {
		await connection.getRepository('Agent').delete({});
	}

	for (const name of entities) {
		// PostgreSQL statistics buffers have no TypeORM entity.
		if (name === 'WorkflowStatisticsDelta' || name === 'AgentExecutionStatisticsDelta') {
			const { type, tablePrefix } = Container.get(GlobalConfig).database;
			if (type === 'postgresdb') {
				const tableName =
					name === 'WorkflowStatisticsDelta'
						? 'workflow_statistics_delta'
						: 'agent_execution_statistics_delta';
				const table = connection.driver.escape(`${tablePrefix}${tableName}`);
				await connection.query(`DELETE FROM ${table}`);
			}
			continue;
		}
		await connection.getRepository(name).delete({});
	}
}

export async function resetDeploymentKeys() {
	const connection = Container.get(Connection);
	const { type, tablePrefix } = Container.get(GlobalConfig).database;
	const table = connection.driver.escape(`${tablePrefix}deployment_key`);
	const deleteTrigger = connection.driver.escape(`${tablePrefix}prevent_deployment_key_delete`);

	if (type === 'postgresdb') {
		const truncateTrigger = connection.driver.escape(
			`${tablePrefix}prevent_deployment_key_truncate`,
		);
		await connection.transaction(async (tx) => {
			await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER ${deleteTrigger}`);
			await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER ${truncateTrigger}`);
			await tx.query(`DELETE FROM ${table}`);
			await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER ${deleteTrigger}`);
			await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER ${truncateTrigger}`);
		});
		return;
	}

	await connection.transaction(async (tx) => {
		await tx.query(`DROP TRIGGER ${deleteTrigger}`);
		await tx.query(`DELETE FROM ${table}`);
		await tx.query(`
			CREATE TRIGGER ${deleteTrigger}
			BEFORE DELETE ON ${table}
			BEGIN
				SELECT RAISE(ABORT, 'Deployment keys must not be deleted');
			END
		`);
	});
}
