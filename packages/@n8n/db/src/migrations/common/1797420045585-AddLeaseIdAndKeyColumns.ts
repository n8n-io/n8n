import type { MigrationContext, ReversibleMigration } from '../migration-types';

type SchemaBuilder = MigrationContext['schemaBuilder'];

/**
 * Drops `lease` and creates it again with a generated `id` and one nullable column for each key field, next to the `key` column that the leases still use. The table has no data to keep.
 *
 * No unique index or foreign key may cover `lease.leaseSessionId`, `lease.fencingToken` or `lease.revokedAt`: updates to them then do not conflict with the `FOR KEY SHARE` lock of a fence check, and holder updates keep the `FOR NO KEY UPDATE` lock.
 */
export class AddLeaseIdAndKeyColumns1797420045585 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await context.schemaBuilder.dropTable('lease');
		await createLeaseTableWithIdAndKeyColumns(context);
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

/** Creates `lease` with a generated `id`, one nullable column for each key field, and a `key` column that is unique within its kind. */
export async function createLeaseTableWithIdAndKeyColumns({
	schemaBuilder: { createTable, createIndex, column },
	escape,
	isPostgres,
	runQuery,
	tablePrefix,
}: MigrationContext) {
	const workflowId = escape.columnName('workflowId');
	const nodeId = escape.columnName('nodeId');

	await createTable('lease')
		.withColumns(
			column('id').int.primary.autoGenerate2,
			column('leaseKind').varchar(24).notNull,
			column('workflowId')
				.varchar(36)
				.comment('The workflow ID part of the lease key, or null when the kind does not use it'),
			column('nodeId')
				.varchar(64)
				.comment('The node ID part of the lease key, or null when the kind does not use it'),
			column('key').varchar(255).notNull.comment('The key of the lease in its kind'),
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
	await createIndex('lease', ['leaseKind', 'key'], true);

	if (isPostgres) {
		await runQuery(`ALTER TABLE ${escape.tableName('lease')} SET (fillfactor = 90)`);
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
