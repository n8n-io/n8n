import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { GlobalConfig, InstanceSettingsConfig } from '@n8n/config';
import path from 'path';
import { mock } from 'vitest-mock-extended';

import { postgresMigrations } from '../../migrations/postgresdb';
import { sqliteMigrations } from '../../migrations/sqlite';
import { DbConnectionOptions } from '../db-connection-options';
import { PostgresTls } from '../postgres-tls';

describe('DbConnectionOptions', () => {
	const dbConfig = mock<GlobalConfig['database']>({
		tablePrefix: 'test_prefix_',
		logging: {
			enabled: false,
			maxQueryExecutionTime: 0,
		},
	});
	const n8nFolder = '/test/n8n';
	const instanceSettingsConfig = mock<InstanceSettingsConfig>({ n8nFolder });
	const moduleRegistry = mock<ModuleRegistry>({ entities: [] });
	let postgresTls: PostgresTls;
	let dbConnectionOptions: DbConnectionOptions;

	beforeEach(() => {
		vi.resetAllMocks();
		postgresTls = new PostgresTls(dbConfig, mock<Logger>());
		dbConnectionOptions = new DbConnectionOptions(
			dbConfig,
			instanceSettingsConfig,
			moduleRegistry,
			postgresTls,
		);
	});

	const commonOptions = {
		entityPrefix: 'test_prefix_',
		entities: expect.any(Array),
		subscribers: expect.any(Array),
		migrationsTableName: 'test_prefix_migrations',
		migrationsRun: false,
		synchronize: false,
		maxQueryExecutionTime: 0,
		logging: false,
	};

	describe('getOptions', () => {
		it('should throw an error for unsupported database types', () => {
			// @ts-expect-error invalid type
			dbConfig.type = 'unsupported';

			expect(() => dbConnectionOptions.getOptions()).toThrow(
				'Database type currently not supported',
			);
		});

		describe('for SQLite', () => {
			beforeEach(() => {
				dbConfig.type = 'sqlite';
				dbConfig.sqlite = {
					database: 'test.sqlite',
					poolSize: 3,
					executeVacuumOnStartup: false,
				};
			});

			it('should return SQLite pooled connection options when type is sqlite', () => {
				const result = dbConnectionOptions.getOptions();

				expect(result).toEqual({
					type: 'sqlite-pooled',
					poolSize: 3,
					enableWAL: true,
					acquireTimeout: 60_000,
					destroyTimeout: 5_000,
					...commonOptions,
					database: path.resolve(n8nFolder, 'test.sqlite'),
					migrations: sqliteMigrations,
				});
			});
		});

		describe('PostgreSQL', () => {
			beforeEach(() => {
				dbConfig.type = 'postgresdb';
				dbConfig.postgresdb = {
					database: 'test_db',
					host: 'pg.test.example.com',
					port: 5433,
					user: 'test_user',
					password: 'test_password',
					schema: 'test_schema',
					poolSize: 5,
					connectionTimeoutMs: 15_000,
					destroyTimeoutMs: 10_000,
					idleTimeoutMs: 25_000,
					statementTimeoutMs: 60_000,
					sessionSettingsMode: 'per-connection',
					maxConnectionLifetimeMs: 1_800_000,
					keepAlive: false,
					keepAliveInitialDelayMs: 5_000,
					ssl: {
						enabled: false,
						ca: '',
						cert: '',
						key: '',
						rejectUnauthorized: true,
					},
				};
			});

			it('should return PostgreSQL connection options when type is postgresdb', () => {
				const result = dbConnectionOptions.getOptions();

				expect(result).toEqual({
					type: 'postgres',
					...commonOptions,
					database: 'test_db',
					host: 'pg.test.example.com',
					port: 5433,
					username: 'test_user',
					password: 'test_password',
					schema: 'test_schema',
					poolSize: 5,
					migrations: postgresMigrations,
					connectTimeoutMS: 15_000,
					statementTimeout: 60_000,
					sessionSettingsMode: 'per-connection',
					ssl: false,
					extra: {
						idleTimeoutMillis: 25_000,
						keepAlive: false,
						keepAliveInitialDelayMillis: 5_000,
						maxLifetimeSeconds: 1800,
						connectionTimeoutMillis: 15_000,
					},
				});
			});

			it('should configure SSL options for PostgreSQL when SSL settings are provided', () => {
				const ssl = {
					ca: '-----BEGIN CERTIFICATE----- ca',
					cert: '-----BEGIN CERTIFICATE----- cert',
					key: '-----BEGIN PRIVATE KEY----- key',
					rejectUnauthorized: false,
				};
				dbConfig.postgresdb.ssl = { enabled: true, ...ssl };

				const result = dbConnectionOptions.getOptions();

				expect(result).toMatchObject({ ssl });
			});

			it('should return the enabled flag as SSL option when no SSL material is provided', () => {
				dbConfig.postgresdb.ssl.enabled = true;

				const result = dbConnectionOptions.getOptions();

				expect(result).toMatchObject({ ssl: true });
			});

			it('should return the same SSL object from every call, so a reload reaches it', () => {
				dbConfig.postgresdb.ssl.ca = '-----BEGIN CERTIFICATE----- ca';

				const first = dbConnectionOptions.getOptions() as { ssl: unknown };
				const second = dbConnectionOptions.getOptions() as { ssl: unknown };

				expect(first.ssl).toEqual({
					ca: '-----BEGIN CERTIFICATE----- ca',
					cert: undefined,
					key: undefined,
					rejectUnauthorized: true,
				});
				expect(second.ssl).toBe(first.ssl);
			});

			it('should omit maxLifetimeSeconds when maxConnectionLifetimeMs is 0', () => {
				dbConfig.postgresdb.maxConnectionLifetimeMs = 0;

				const result = dbConnectionOptions.getOptions();

				expect(result.extra).not.toHaveProperty('maxLifetimeSeconds');
			});

			it('should clamp sub-second maxConnectionLifetimeMs values to 1 second', () => {
				// Guards against silent rounding-to-0, which would unintentionally disable the lifetime cap.
				dbConfig.postgresdb.maxConnectionLifetimeMs = 500;

				const result = dbConnectionOptions.getOptions();

				expect(result.extra).toMatchObject({ maxLifetimeSeconds: 1 });
			});

			it('should set connectionTimeoutMillis in extra when connectionTimeoutMs is positive', () => {
				dbConfig.postgresdb.connectionTimeoutMs = 15_000;

				const result = dbConnectionOptions.getOptions();

				expect(result.extra).toMatchObject({ connectionTimeoutMillis: 15_000 });
			});

			it('should omit connectionTimeoutMillis when connectionTimeoutMs is 0', () => {
				dbConfig.postgresdb.connectionTimeoutMs = 0;

				const result = dbConnectionOptions.getOptions();

				expect(result.extra).not.toHaveProperty('connectionTimeoutMillis');
			});
		});

		describe('logging', () => {
			beforeEach(() => {
				dbConfig.type = 'sqlite';
				dbConfig.sqlite = mock<GlobalConfig['database']['sqlite']>({ database: 'test.sqlite' });
			});

			it('should not configure logging by default', () => {
				const result = dbConnectionOptions.getOptions();

				expect(result.logging).toBe(false);
			});

			it('should configure logging when it is enabled', () => {
				dbConfig.logging = {
					enabled: true,
					options: 'all',
					maxQueryExecutionTime: 1000,
				};

				const result = dbConnectionOptions.getOptions();

				expect(result.logging).toBe('all');
				expect(result.maxQueryExecutionTime).toBe(1000);
			});
		});
	});

	describe('close', () => {
		it('should stop watching the Postgres TLS files', () => {
			const close = vi.spyOn(postgresTls, 'close');

			dbConnectionOptions.close();

			expect(close).toHaveBeenCalledOnce();
		});
	});
});
