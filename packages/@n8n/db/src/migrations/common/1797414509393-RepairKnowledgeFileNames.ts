import type { IrreversibleMigration, MigrationContext } from '../migration-types';

type FileRow = { id: string; ownerId: string; name: string };

const tables = [
	{ table: 'knowledge_file', ownerColumn: 'knowledgeCollectionId', nameColumn: 'name' },
	{ table: 'agent_files', ownerColumn: 'agentId', nameColumn: 'fileName' },
] as const;

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** The name as uploaded, or undefined when the stored name was not read as Latin-1. */
function repairName(stored: string): string | undefined {
	if (!/[\u0080-\u00FF]/.test(stored) || /[\u0100-\uFFFF]/.test(stored)) return undefined;
	try {
		return strictUtf8.decode(Buffer.from(stored, 'latin1'));
	} catch {
		// A correct name such as "café" is not valid UTF-8 as bytes.
		return undefined;
	}
}

/**
 * Uploads read UTF-8 file names as Latin-1, so non-English names were stored garbled.
 *
 * Irreversible: a repaired name cannot be told apart from a name that was correct.
 */
export class RepairKnowledgeFileNames1797414509393 implements IrreversibleMigration {
	async up({ escape, runQuery, runInBatches, logger }: MigrationContext) {
		for (const { table, ownerColumn, nameColumn } of tables) {
			const tableName = escape.tableName(table);
			const id = escape.columnName('id');
			const owner = escape.columnName(ownerColumn);
			const name = escape.columnName(nameColumn);

			await runInBatches<FileRow>(
				`SELECT ${id} AS id, ${owner} AS ${escape.columnName('ownerId')}, ${name} AS name FROM ${tableName} ORDER BY ${id}`,
				async (rows) => {
					for (const row of rows) {
						const repaired = repairName(row.name);
						if (!repaired) continue;

						// A failed UPDATE aborts the transaction on Postgres, so check the unique name first.
						const clashes = await runQuery<unknown[]>(
							`SELECT 1 FROM ${tableName} WHERE ${owner} = :owner AND ${name} = :repaired`,
							{ owner: row.ownerId, repaired },
						);
						if (clashes.length > 0) {
							logger.warn(
								`Kept the stored file name of ${table} row ${row.id}: the repaired name exists`,
							);
							continue;
						}

						await runQuery(`UPDATE ${tableName} SET ${name} = :repaired WHERE ${id} = :id`, {
							repaired,
							id: row.id,
						});
					}
				},
			);
		}
	}
}
