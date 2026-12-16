import type { MigrationContext, ReversibleMigration } from '../migration-types';

const chunkSize = 500;
const progressLogEveryChunks = 100;

/**
 * Flags each MCP version that has no write after its insert, in chunks that commit alone on SQLite.
 * The filter on `isMcpVersion` lets a restart after a stop skip the rows that are done.
 */
export class BackfillIsMcpVersionInWorkflowHistory1797424539977 implements ReversibleMigration {
	transaction = false;

	async up({ escape, runQuery, logger, migrationName }: MigrationContext) {
		const tableName = escape.tableName('workflow_history');
		const versionId = escape.columnName('versionId');
		const isMcpVersion = escape.columnName('isMcpVersion');
		const createdAt = escape.columnName('createdAt');
		const updatedAt = escape.columnName('updatedAt');

		let after = '';
		let chunks = 0;
		let hasMore = true;
		while (hasMore) {
			const rows = await runQuery<Array<{ versionId: string }>>(
				`SELECT ${versionId} AS ${versionId} FROM ${tableName}
				 WHERE ${versionId} > :after
				   AND authors LIKE '% (via MCP)' AND ${updatedAt} <= ${createdAt}
				   AND ${isMcpVersion} = FALSE
				 ORDER BY ${versionId} LIMIT ${chunkSize}`,
				{ after },
			);
			hasMore = rows.length > 0;
			if (hasMore) {
				await runQuery(
					`UPDATE ${tableName} SET ${isMcpVersion} = TRUE WHERE ${versionId} IN (:...versionIds)`,
					{ versionIds: rows.map((row) => row.versionId) },
				);
				after = rows[rows.length - 1].versionId;
				chunks += 1;
				if (chunks % progressLogEveryChunks === 0) {
					logger.info(`[${migrationName}] Flagged ${chunks * chunkSize} MCP versions so far`);
				}
			}
		}
	}

	/** Clears every flag, as the old code does not clear the flag when a person names a version. */
	async down({ escape, runQuery }: MigrationContext) {
		const tableName = escape.tableName('workflow_history');
		const versionId = escape.columnName('versionId');
		const isMcpVersion = escape.columnName('isMcpVersion');

		let after = '';
		let hasMore = true;
		while (hasMore) {
			const rows = await runQuery<Array<{ versionId: string }>>(
				`SELECT ${versionId} AS ${versionId} FROM ${tableName}
				 WHERE ${versionId} > :after AND ${isMcpVersion} = TRUE
				 ORDER BY ${versionId} LIMIT ${chunkSize}`,
				{ after },
			);
			hasMore = rows.length > 0;
			if (hasMore) {
				await runQuery(
					`UPDATE ${tableName} SET ${isMcpVersion} = FALSE WHERE ${versionId} IN (:...versionIds)`,
					{ versionIds: rows.map((row) => row.versionId) },
				);
				after = rows[rows.length - 1].versionId;
			}
		}
	}
}
