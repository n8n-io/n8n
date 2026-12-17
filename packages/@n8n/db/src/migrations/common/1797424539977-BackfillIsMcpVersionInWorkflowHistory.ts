import type { MigrationContext, ReversibleMigration } from '../migration-types';

const chunkSize = 500;
const chunkByteBudget = 32 * 1024 * 1024;
const progressLogEveryChunks = 100;

type SizedVersion = { versionId: string; bytes: number | string };

/** The leading versions whose sizes fit the byte budget, and always the first one. */
function versionIdsWithinByteBudget(rows: SizedVersion[]): string[] {
	let bytes = 0;
	let count = 0;
	while (
		count < rows.length &&
		(count === 0 || bytes + Number(rows[count].bytes) <= chunkByteBudget)
	) {
		bytes += Number(rows[count].bytes);
		count += 1;
	}
	return rows.slice(0, count).map((row) => row.versionId);
}

/**
 * Flags each MCP version that has no write after its insert, in chunks that commit alone on SQLite.
 * The filter on `isMcpVersion` lets a restart after a stop skip the rows that are done.
 */
export class BackfillIsMcpVersionInWorkflowHistory1797424539977 implements ReversibleMigration {
	transaction = false;

	async up({ escape, runQuery, logger, migrationName, isSqlite }: MigrationContext) {
		const tableName = escape.tableName('workflow_history');
		const versionId = escape.columnName('versionId');
		const isMcpVersion = escape.columnName('isMcpVersion');
		const createdAt = escape.columnName('createdAt');
		const updatedAt = escape.columnName('updatedAt');
		// SQLite writes each flagged row again in full, Postgres keeps the large values in place.
		const rowBytes = isSqlite
			? `octet_length(nodes) + octet_length(connections) + octet_length(${escape.columnName('nodeGroups')})`
			: '0';

		// Clears a flag that older code kept when a person named the version after a stopped run.
		await runQuery(
			`UPDATE ${tableName} SET ${isMcpVersion} = FALSE WHERE ${isMcpVersion} = TRUE AND ${updatedAt} > ${createdAt}`,
		);

		let after = '';
		let chunks = 0;
		let flagged = 0;
		let hasMore = true;
		while (hasMore) {
			const rows = await runQuery<SizedVersion[]>(
				`SELECT ${versionId} AS ${versionId}, ${rowBytes} AS bytes FROM ${tableName}
				 WHERE ${versionId} > :after
				   AND authors LIKE '% (via MCP)' AND ${updatedAt} <= ${createdAt}
				   AND ${isMcpVersion} = FALSE
				 ORDER BY ${versionId} LIMIT ${chunkSize}`,
				{ after },
			);
			hasMore = rows.length > 0;
			if (hasMore) {
				const versionIds = versionIdsWithinByteBudget(rows);
				await runQuery(
					`UPDATE ${tableName} SET ${isMcpVersion} = TRUE WHERE ${versionId} IN (:...versionIds)`,
					{ versionIds },
				);
				after = versionIds[versionIds.length - 1];
				chunks += 1;
				flagged += versionIds.length;
				if (chunks % progressLogEveryChunks === 0) {
					logger.info(`[${migrationName}] Flagged ${flagged} MCP versions so far`);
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
