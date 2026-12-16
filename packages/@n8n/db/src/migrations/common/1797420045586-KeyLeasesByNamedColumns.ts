import type { MigrationContext, ReversibleMigration } from '../migration-types';

type SchemaBuilder = MigrationContext['schemaBuilder'];

/**
 * Drops `lease` and creates it again with a generated `id` and one nullable column for each key field. The table has no data to keep.
 *
 * No unique index or foreign key may cover `lease.leaseSessionId`, `lease.fencingToken` or `lease.revokedAt`: updates to them then do not conflict with the `FOR KEY SHARE` lock of a fence check, and holder updates keep the `FOR NO KEY UPDATE` lock.
 * Postgres does not count columns in an expression or partial unique index as key columns, and nothing updates `id` or the key columns of a row.
 */
export class KeyLeasesByNamedColumns1797420045586 implements ReversibleMigration {
	async up({
		schemaBuilder: { createTable, createIndex, dropTable, column },
		escape,
		isPostgres,
		isSqlite,
		runQuery,
		tablePrefix,
	}: MigrationContext) {
		const tableName = escape.tableName('lease');
		const leaseKind = escape.columnName('leaseKind');
		const workflowId = escape.columnName('workflowId');
		const nodeId = escape.columnName('nodeId');

		await dropTable('lease');

		const id = isSqlite
			? column('id').int.primary.autoGenerate
			: column('id').int.primary.autoGenerate2;
		await createTable('lease')
			.withColumns(
				id,
				column('leaseKind').varchar(24).notNull,
				column('workflowId')
					.varchar(36)
					.comment('The workflow ID part of the lease key, or null when the kind does not use it'),
				column('nodeId')
					.varchar(64)
					.comment('The node ID part of the lease key, or null when the kind does not use it'),
				...leaseStateColumns(column),
			)
			.withTimestamps.withCheck(
				`CHK_${tablePrefix}lease_fencingToken`,
				`${escape.columnName('fencingToken')} >= 0`,
			)
			.withCheck(`CHK_${tablePrefix}lease_workflowId`, `${workflowId} <> ''`)
			.withCheck(`CHK_${tablePrefix}lease_nodeId`, `${nodeId} <> ''`)
			.withForeignKey('leaseKind', {
				tableName: 'lease_kind',
				columnName: 'kind',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}lease_leaseKind`,
			});
		await createIndex('lease', ['leaseKind', 'leaseSessionId']);
		await createIndex('lease', ['leaseKind', 'workflowId', 'nodeId']);
		// An absent key field is null, and null values are distinct in a unique index.
		await runQuery(
			`CREATE UNIQUE INDEX ${escape.indexName('lease_key')} ON ${tableName} (${leaseKind}, COALESCE(${workflowId}, ''), COALESCE(${nodeId}, ''))`,
		);

		if (isPostgres) {
			await runQuery(`ALTER TABLE ${tableName} SET (fillfactor = 90)`);
		}
	}

	async down({
		schemaBuilder: { createTable, createIndex, dropTable, column },
		escape,
		isPostgres,
		runQuery,
		tablePrefix,
	}: MigrationContext) {
		await dropTable('lease');

		await createTable('lease')
			.withColumns(
				column('leaseKind').varchar(24).primary,
				column('key').varchar(255).primary.comment('The key of the lease in its kind'),
				...leaseStateColumns(column),
			)
			.withTimestamps.withCheck(
				`CHK_${tablePrefix}lease_fencingToken`,
				`${escape.columnName('fencingToken')} >= 0`,
			)
			.withForeignKey('leaseKind', {
				tableName: 'lease_kind',
				columnName: 'kind',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}lease_leaseKind`,
			});
		await createIndex('lease', ['leaseKind', 'leaseSessionId']);

		if (isPostgres) {
			await runQuery(`ALTER TABLE ${escape.tableName('lease')} SET (fillfactor = 90)`);
		}
	}
}

function leaseStateColumns(column: SchemaBuilder['column']) {
	return [
		column('data').json.notNull.comment('The data that the holder needs, as canonical JSON'),
		column('dataHash')
			.varchar(64)
			.notNull.comment('The SHA-256 of data, which sync compares to find changed leases'),
		column('leaseSessionId').uuid.comment(
			'The holder session, or null when the lease is free, with no foreign key or unique index so that updates stay no-key updates',
		),
		column('fencingToken')
			.bigint.notNull.default(0)
			.comment('The fencing token of the current or last holder'),
		column('claimedAt')
			.timestampTimezone()
			.comment('The time at which the holder claimed the lease'),
		column('readyAt')
			.timestampTimezone()
			.comment('The time at which the holder reported the lease as ready'),
		column('revokedAt')
			.timestampTimezone()
			.comment(
				'The time at which sync revoked the lease because it changed or went, or null when not revoked; the hand-over deadline counts from it',
			),
		column('failedStartAttempts')
			.int.notNull.default(0)
			.comment('Consecutive failed attempts to start the lease; reset on a successful start'),
		column('nextStartAttemptAt')
			.timestampTimezone()
			.comment('Earliest time the lease may be claimed again after a failed start'),
		column('lastError')
			.varchar(2048)
			.comment('Message of the last failed start attempt, truncated to 2048 characters'),
		column('lastErrorAt').timestampTimezone().comment('Time of the last failed start attempt'),
		column('removedAt')
			.timestampTimezone()
			.comment(
				"Time sync removed a lease that was still held; the holder's release deletes the row",
			),
	];
}
