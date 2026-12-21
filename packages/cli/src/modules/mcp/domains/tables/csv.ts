import { dataTableIdParamSchema } from '@n8n/api-types';
import type { DataTableColumnJsType } from 'n8n-workflow';
import { z } from 'zod';

import { enabled, openTable } from './access';
import { operation, OperationError } from '../../operation';

const maxBytes = 128 * 1024;
const maxRows = 500;
const maxColumns = 100;

// The module CSV importer requires an uploaded file. Accept only bounded, inline records here.
function parseRecords(csv: string) {
	const records: string[][] = [];
	let row: string[] = [];
	// Match one complete field at the current position, including its separator.
	const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
	do {
		const match = field.exec(csv);
		if (!match) throw new OperationError('Invalid CSV quoting.');
		const [, quoted, plain, separator] = match;
		row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
		if (row.length > maxColumns) throw new OperationError('CSV exceeds 100 columns.');
		if (separator === ',') continue;
		records.push(row);
		if (records.length > maxRows + 1) throw new OperationError('CSV exceeds 500 rows.');
		row = [];
	} while (row.length || field.lastIndex < csv.length);
	return records;
}

export const importCsv = operation({
	name: 'import_data_table_csv',
	description:
		'Append inline CSV to an existing data table. Use a header of unique user column names. Empty cells become null. Maximum 500 rows, 100 columns and 128 KiB.',
	risk: 'write',
	scope: 'dataTableRow:create',
	enabled,
	input: z.strictObject({
		dataTableId: dataTableIdParamSchema,
		csv: z
			.string()
			.min(1)
			.max(maxBytes)
			.refine((value) => Buffer.byteLength(value) <= maxBytes && !value.includes('\0')),
	}),
	run: async (call, { dataTableId, csv }) => {
		const { service, projectId } = await openTable(call, dataTableId, 'create');
		const [headers, ...records] = parseRecords(csv.replace(/^\uFEFF/, ''));
		if (!records.length) throw new OperationError('Provide a CSV header and at least one row.');
		const columns = await service.getColumns(dataTableId, projectId);
		const names = new Set(columns.map(({ name }) => name));
		if (new Set(headers).size !== headers.length || headers.some((name) => !names.has(name))) {
			throw new OperationError('Use distinct user column names from the table.');
		}
		const rows = records.map((record) => {
			if (record.length !== headers.length) {
				throw new OperationError('CSV row width differs from header.');
			}
			return Object.fromEntries(
				headers.map((key, i) => [key, record[i] === '' ? null : record[i]]),
			);
		});
		call.signal.throwIfAborted();
		try {
			const { insertedRows } = await service.insertRows(dataTableId, projectId, rows, 'count');
			return { importedRows: insertedRows };
		} catch (error) {
			const { DataTableValidationError } = await import('@n8n/backend-module-data-table');
			if (error instanceof DataTableValidationError) {
				throw new OperationError('Check CSV values against the table column types.');
			}
			throw error;
		}
	},
});

function formatCell(value: DataTableColumnJsType) {
	if (value === null) return '';
	if (value instanceof Date) return value.toISOString();
	if (typeof value !== 'string') return String(value);
	const text = /^(?:[\t\r\n]|\s*[=+@-])/.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const exportCsv = operation({
	name: 'export_data_table_csv',
	description:
		'Export user columns as inline CSV in row ID order. Each page includes headers. Use nextOffset for more rows. Formula-like text starts with an added apostrophe. Maximum 128 KiB per page.',
	risk: 'read',
	scope: 'dataTableRow:read',
	enabled,
	input: z.strictObject({
		dataTableId: dataTableIdParamSchema,
		offset: z.int().nonnegative().default(0),
		limit: z.int().min(1).max(maxRows).default(100),
	}),
	run: async (call, { dataTableId, offset, limit }) => {
		const { service, projectId } = await openTable(call, dataTableId, 'read');
		const columns = await service.getColumns(dataTableId, projectId);
		if (!columns.length || columns.length > maxColumns) {
			throw new OperationError('Export requires 1 to 100 user columns.');
		}
		const headers = columns.sort((a, b) => a.index - b.index).map(({ name }) => name);
		const { data, count } = await service.getManyRowsAndCount(dataTableId, projectId, {
			skip: offset,
			take: limit,
			sortBy: ['id', 'ASC'],
		});
		const lines = [headers.map(formatCell).join(',')];
		let bytes = Buffer.byteLength(lines[0]);
		for (const row of data) {
			const line = headers.map((name) => formatCell(row[name])).join(',') || '""';
			bytes += 2 + Buffer.byteLength(line);
			if (bytes > maxBytes) {
				if (lines.length === 1) throw new OperationError('Row exceeds the 128 KiB CSV limit.');
				break;
			}
			lines.push(line);
		}
		const exportedRows = lines.length - 1;
		const end = offset + exportedRows;
		return {
			csv: lines.join('\r\n'),
			totalRows: count,
			exportedRows,
			nextOffset: end < count ? end : undefined,
		};
	},
});
