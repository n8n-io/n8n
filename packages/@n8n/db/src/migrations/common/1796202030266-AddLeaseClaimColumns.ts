import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddLeaseClaimColumns1796202030266 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('lease');
		const failedStartAttempts = escape.columnName('failedStartAttempts');
		const nextStartAttemptAt = escape.columnName('nextStartAttemptAt');
		const lastError = escape.columnName('lastError');
		const lastErrorAt = escape.columnName('lastErrorAt');
		const timestamp = isPostgres ? 'timestamptz(3)' : 'datetime(3)';

		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${failedStartAttempts} INTEGER NOT NULL DEFAULT 0`,
		);
		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${nextStartAttemptAt} ${timestamp}`);
		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${lastError} VARCHAR(2048)`);
		await runQuery(`ALTER TABLE ${tableName} ADD COLUMN ${lastErrorAt} ${timestamp}`);

		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${failedStartAttempts} IS 'Consecutive failed attempts to start the lease; reset on a successful start'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${nextStartAttemptAt} IS 'Earliest time the lease may be claimed again after a failed start'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${lastError} IS 'Message of the last failed start attempt, truncated to 2048 characters'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${lastErrorAt} IS 'Time of the last failed start attempt'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('lease');

		// Drops the failed-start counter, the next start time and the last error of each lease.
		for (const column of [
			'failedStartAttempts',
			'nextStartAttemptAt',
			'lastError',
			'lastErrorAt',
		]) {
			await runQuery(`ALTER TABLE ${tableName} DROP COLUMN ${escape.columnName(column)}`);
		}
	}
}
