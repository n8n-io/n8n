import type { RowDataPacket } from 'mysql2/promise';
import type {
	IDataObject,
	ILoadOptionsFunctions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { MysqlNodeCredentials } from '../helpers/interfaces';
import { showTableSource } from '../helpers/utils';
import { createPool } from '../transport';

// ON DUPLICATE KEY UPDATE conflicts on a whole unique index. Upsert matches on one column,
// so only the column of a unique index with one key part can be matched on.
function singleColumnUniqueKeys(indexes: RowDataPacket[]): Set<string> {
	const keyParts = new Map<string, Array<string | null>>();
	for (const index of indexes) {
		if (Number(index.Non_unique) !== 0) continue;
		const keyName = String(index.Key_name);
		const parts = keyParts.get(keyName) ?? [];
		parts.push(index.Column_name == null ? null : String(index.Column_name).toLowerCase());
		keyParts.set(keyName, parts);
	}

	const columns = new Set<string>();
	for (const parts of keyParts.values()) {
		if (parts.length === 1 && parts[0] !== null) columns.add(parts[0]);
	}
	return columns;
}

export async function getMappingColumns(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const credentials = await this.getCredentials<MysqlNodeCredentials>('mySql');
	const nodeOptions = this.getNodeParameter('options', 0) as IDataObject;
	const operation = this.getNodeParameter('operation', 0) as string;

	const pool = await createPool.call(this, credentials, nodeOptions);

	try {
		const connection = await pool.getConnection();
		const source = showTableSource(this, credentials);

		let columns: RowDataPacket[];
		let indexes: RowDataPacket[] = [];
		try {
			[columns] = await connection.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${source}`);
			if (operation === 'upsert') {
				[indexes] = await connection.query<RowDataPacket[]>(`SHOW INDEX FROM ${source}`);
			}
		} finally {
			connection.release();
		}

		const uniqueColumns = singleColumnUniqueKeys(indexes);
		const primaryKey = columns.filter((column) => column.Key === 'PRI');

		const fields: ResourceMapperField[] = columns.map((column) => {
			const name = String(column.Field);
			const extra = String(column.Extra ?? '').toLowerCase();
			const canBeUsedToMatch =
				operation === 'upsert' ? uniqueColumns.has(name.toLowerCase()) : true;
			const isGenerated = extra.includes('auto_increment') || extra.includes('generated');

			return {
				id: name,
				displayName: name,
				required: column.Null === 'NO' && column.Default === null && !isGenerated,
				defaultMatch: canBeUsedToMatch && primaryKey.length === 1 && column.Key === 'PRI',
				display: true,
				canBeUsedToMatch,
				// Every column is text: the mapper then passes the value on unchanged and MySQL
				// converts it, as in version 2.6. A number type turns '' into 0, and the other
				// types reject values that MySQL accepts, such as 'DONE' for ENUM('done').
				type: 'string',
			};
		});

		return { fields };
	} finally {
		await pool.end();
	}
}
