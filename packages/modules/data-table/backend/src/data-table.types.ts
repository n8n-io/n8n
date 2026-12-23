import type { DataTablesSizeData, FieldTypeMap } from 'n8n-workflow';

export type DataTableUserTableName = `${string}data_table_user_${string}`;

/**
 * `allocated`: the disk space of the tables.
 * `used`: the live rows and their indexes.
 */
export type DataTableStorageMeasurement = 'allocated' | 'used';

export type DataTablesStorageData = DataTablesSizeData & {
	measurement?: DataTableStorageMeasurement;
	/** Duration of the used storage scan, when one ran. */
	scanDurationMs?: number;
};

export const columnTypeToFieldType: Record<string, keyof FieldTypeMap> = {
	// eslint-disable-next-line id-denylist
	number: 'number',
	// eslint-disable-next-line id-denylist
	string: 'string',
	// eslint-disable-next-line id-denylist
	boolean: 'boolean',
	date: 'dateTime',
};
