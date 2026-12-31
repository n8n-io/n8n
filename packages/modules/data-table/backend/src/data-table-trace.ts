import { MCP_ATTR, traceMcpStep } from '@n8n/backend-services/observability';

type DataTableOperation =
	| 'list_tables'
	| 'create_table'
	| 'update_table'
	| 'delete_table'
	| 'delete_all_tables'
	| 'get_columns'
	| 'add_column'
	| 'move_column'
	| 'rename_column'
	| 'delete_column'
	| 'get_rows'
	| 'insert_rows'
	| 'update_rows'
	| 'upsert_row'
	| 'delete_rows'
	| 'clear_rows';

interface TracedOperation<T> {
	operation: DataTableOperation;
	/** Absent for an operation on a project. */
	dataTableId?: string;
	/** The rows that the operation returned or changed. */
	rowCount?: (result: NoInfer<T>) => number;
	/** For a table that has no ID before the operation. */
	resultTableId?: (result: NoInfer<T>) => string;
}

/** Shows engineers the Data Table operations of an MCP call. It never records a row or a filter. */
export async function traceDataTableOperation<T>(
	{ operation, dataTableId, rowCount, resultTableId }: TracedOperation<T>,
	run: () => Promise<T>,
): Promise<T> {
	return await traceMcpStep(
		{
			name: `data_table ${operation}`,
			attributes: {
				[MCP_ATTR.DATA_TABLE_OPERATION]: operation,
				...(dataTableId !== undefined && { [MCP_ATTR.DATA_TABLE_ID]: dataTableId }),
			},
			resultAttributes: (result) => ({
				...(rowCount && { [MCP_ATTR.DATA_TABLE_ROW_COUNT]: rowCount(result) }),
				...(resultTableId && { [MCP_ATTR.DATA_TABLE_ID]: resultTableId(result) }),
			}),
		},
		run,
	);
}

/** A dry run returns each row two times: before and after the change. */
export const changedRowCount =
	(dryRun: boolean | undefined) =>
	(rows: unknown[]): number =>
		dryRun ? rows.length / 2 : rows.length;
