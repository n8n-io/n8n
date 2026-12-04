import type { RowDataPacket } from 'mysql2/promise';
import type {
	IDataObject,
	ILoadOptionsFunctions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { MysqlNodeCredentials } from '../helpers/interfaces';
import { mapMySqlType, showTableSource } from '../helpers/utils';
import { createPool } from '../transport';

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

		// ON DUPLICATE KEY UPDATE acts on any unique index, so upsert matches on the columns of one
		const uniqueColumns = new Set(
			indexes
				.filter((index) => Number(index.Non_unique) === 0 && index.Column_name != null)
				.map((index) => String(index.Column_name).toLowerCase()),
		);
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
				...mapMySqlType(String(column.Type)),
			};
		});

		return { fields };
	} finally {
		await pool.end();
	}
}
