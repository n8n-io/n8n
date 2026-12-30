export {
	WithStringId,
	WithCreatedAt,
	WithTimestamps,
	WithTimestampsAndStringId,
	WithUpdatedAt,
	jsonColumnType,
	datetimeColumnType,
	binaryColumnType,
	dbType,
	JsonColumn,
	DateTimeColumn,
	BinaryColumn,
} from './entities/abstract-entity';

export { generateNanoId } from '@n8n/utils/generate-nano-id';
export { chunkIds } from './utils/chunk-ids';
export {
	dbTxNowLiteral,
	dbTxNowPlusMsLiteral,
	dbClockNowLiteral,
	dbClockNowPlusMsLiteral,
	parseDbTime,
	toSqliteDbTime,
} from './utils/dialect-time';
export { toDialectQuery } from './utils/dialect-sql';
export { escapeLike, LIKE_ESCAPE_CLAUSE } from './utils/escape-like';
export { generateHostInstanceId } from './utils/generators';
export { isDatabaseConnectionError } from './utils/is-database-connection-error';
export { isEntityNotFoundError } from './utils/is-entity-not-found-error';
export { isForeignKeyConstraintError } from './utils/is-foreign-key-constraint-error';
export { isStringArray } from './utils/is-string-array';
export {
	applyCustomFieldsFilter,
	buildCustomFieldValueSubquery,
	isCustomFieldsFilter,
	type CustomFieldsFilter,
} from './utils/custom-field-value-subquery';
export { isUniqueConstraintError } from './utils/is-unique-constraint-error';
export { isValidEmail } from './utils/is-valid-email';
export { principalFromUser } from './utils/principal-from-user';
export { isPerson, isServiceAccount } from './utils/account-guards';
export {
	accountFirstName,
	accountFullName,
	accountSummary,
	type AccountSummary,
} from './utils/account-display-name';
export { parseListQuerySortBy } from './utils/list-query-sort';
export type { ListQuerySort, ListQuerySortDirection } from './utils/list-query-sort';
export { separate } from './utils/separate';
export { sql } from './utils/sql';
export {
	bigintStringToNumber,
	idStringifier,
	lowerCaser,
	objectRetriever,
	sqlite,
} from './utils/transformers';
export { withTransaction } from './utils/transaction';

export * from './constants';
export * from './entities';
export * from './entities/types-db';
export { NoXss } from './utils/validators/no-xss.validator';
export { NoUrl } from './utils/validators/no-url.validator';

export * from './repositories';
export * from './subscribers';

export { Column as DslColumn } from './migrations/dsl/column';
export { CreateTable } from './migrations/dsl/table';
export { sqliteMigrations } from './migrations/sqlite';
export { postgresMigrations } from './migrations/postgresdb';

export { wrapMigration } from './migrations/migration-helpers';
export * from './migrations/migration-types';
export { DbConnection, type ManagedPostgresMarkers } from './connection/db-connection';
export { DbConnectionMetrics } from './connection/db-connection-metrics';
export { DbConnectionOptions } from './connection/db-connection-options';
export { readPoolStats, type DbPoolStats } from './connection/db-pool-stats';

export { AuthRolesService } from './services/auth.roles.service';
export { DbLock, DbLockService } from './services/db-lock.service';
export { DbLockUnavailableError } from './services/db-lock-unavailable.error';

export * from './execution-ledger';

export { TransactionRunner } from './services/transaction';
export type {
	Transaction,
	OperationContext,
	IsolationLevel,
	RunOptions,
} from './services/transaction';

export { In, Like, MoreThanOrEqual, Not, DataSource } from '@n8n/typeorm';
export type { FindManyOptions, FindOptionsWhere } from '@n8n/typeorm';
export type { EntityManager } from '@n8n/typeorm';
