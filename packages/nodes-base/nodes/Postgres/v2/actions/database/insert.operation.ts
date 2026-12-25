import {
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeProperties,
} from 'n8n-workflow';

import { createEventLoopYielder } from '@n8n/utils/promise/create-event-loop-yielder';

import { generatePairedItemData, updateDisplayOptions } from '@utils/utilities';

import { copyRows, type CopyRow } from '../../helpers/copy';
import type {
	PgpClient,
	PgpDatabase,
	PostgresNodeOptions,
	QueriesRunner,
	QueryValues,
	QueryWithValues,
} from '../../helpers/interfaces';
import {
	addReturning,
	checkItemAgainstSchema,
	configureTableSchemaUpdater,
	getTableSchema,
	prepareItem,
	convertArraysToPostgresFormat,
	replaceEmptyStringsByNulls,
	hasJsonDataTypeInSchema,
	convertValuesToJsonWithPgp,
	runQueriesAndHandleErrors,
} from '../../helpers/utils';
import { optionsCollection } from '../common.descriptions';

const properties: INodeProperties[] = [
	{
		displayName: 'Data Mode',
		name: 'dataMode',
		type: 'options',
		options: [
			{
				name: 'Auto-Map Input Data to Columns',
				value: 'autoMapInputData',
				description: 'Use when node input properties names exactly match the table column names',
			},
			{
				name: 'Map Each Column Manually',
				value: 'defineBelow',
				description: 'Set the value for each destination column manually',
			},
		],
		default: 'autoMapInputData',
		description:
			'Whether to map node input properties and the table data automatically or manually',
		displayOptions: {
			show: {
				'@version': [2, 2.1],
			},
		},
	},
	{
		displayName: `
		In this mode, make sure incoming data fields are named the same as the columns in your table. If needed, use an 'Edit Fields' node before this node to change the field names.
		`,
		name: 'notice',
		type: 'notice',
		default: '',
		displayOptions: {
			show: {
				dataMode: ['autoMapInputData'],
				'@version': [2, 2.1],
			},
		},
	},
	{
		displayName: 'Values to Send',
		name: 'valuesToSend',
		placeholder: 'Add Value',
		type: 'fixedCollection',
		typeOptions: {
			multipleValueButtonText: 'Add Value',
			multipleValues: true,
		},
		displayOptions: {
			show: {
				dataMode: ['defineBelow'],
				'@version': [2, 2.1],
			},
		},
		default: {},
		options: [
			{
				displayName: 'Values',
				name: 'values',
				values: [
					{
						// eslint-disable-next-line n8n-nodes-base/node-param-display-name-wrong-for-dynamic-options
						displayName: 'Column',
						name: 'column',
						type: 'options',
						// eslint-disable-next-line n8n-nodes-base/node-param-description-wrong-for-dynamic-options
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/" target="_blank">expression</a>',
						typeOptions: {
							loadOptionsMethod: 'getColumns',
							loadOptionsDependsOn: ['schema.value', 'table.value'],
						},
						default: [],
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
					},
				],
			},
		],
	},
	{
		displayName: 'Columns',
		name: 'columns',
		type: 'resourceMapper',
		default: {
			mappingMode: 'defineBelow',
			value: null,
		},
		noDataExpression: true,
		required: true,
		typeOptions: {
			loadOptionsDependsOn: ['table.value', 'operation'],
			resourceMapper: {
				resourceMapperMethod: 'getMappingColumns',
				mode: 'add',
				fieldWords: {
					singular: 'column',
					plural: 'columns',
				},
				addAllFields: true,
				multiKeyMatch: true,
			},
		},
		displayOptions: {
			show: {
				'@version': [{ _cnd: { gte: 2.2 } }],
			},
		},
	},
	optionsCollection,
];

const displayOptions = {
	show: {
		resource: ['database'],
		operation: ['insert'],
	},
	hide: {
		table: [''],
	},
};

export const description = updateDisplayOptions(displayOptions, properties);

export async function execute(
	this: IExecuteFunctions,
	runQueries: QueriesRunner,
	items: INodeExecutionData[],
	nodeOptions: PostgresNodeOptions,
	db: PgpDatabase,
	pgp: PgpClient,
): Promise<INodeExecutionData[]> {
	items = replaceEmptyStringsByNulls(items, nodeOptions.replaceEmptyStrings as boolean);
	const nodeVersion = nodeOptions.nodeVersion as number;

	let schema = this.getNodeParameter('schema', 0, undefined, {
		extractValue: true,
	}) as string;

	let table = this.getNodeParameter('table', 0, undefined, {
		extractValue: true,
	}) as string;

	const updateTableSchema = configureTableSchemaUpdater(schema, table);

	let tableSchema = await getTableSchema(db, schema, table);

	const useCopy = nodeOptions.useCopy === true;
	const rowsToCopy: CopyRow[] = [];
	const queries: QueryWithValues[] = [];
	const errorItemsMap = new Map<number, INodeExecutionData>();
	const yieldToEventLoop = createEventLoopYielder();
	for (let i = 0; i < items.length; i++) {
		await yieldToEventLoop();
		try {
			schema = this.getNodeParameter('schema', i, undefined, {
				extractValue: true,
			}) as string;

			table = this.getNodeParameter('table', i, undefined, {
				extractValue: true,
			}) as string;

			const options = this.getNodeParameter('options', i, {});

			let onConflict = '';
			if (options.skipOnConflict) {
				onConflict = ' ON CONFLICT DO NOTHING';
			}

			let query = `INSERT INTO $1:name.$2:name($3:name) VALUES($3:csv)${onConflict}`;
			let values: QueryValues = [schema, table];

			const dataMode =
				nodeVersion < 2.2
					? (this.getNodeParameter('dataMode', i) as string)
					: (this.getNodeParameter('columns.mappingMode', i) as string);

			let item: IDataObject = {};

			if (dataMode === 'autoMapInputData') {
				item = items[i].json;
			}

			if (dataMode === 'defineBelow') {
				const valuesToSend =
					nodeVersion < 2.2
						? ((this.getNodeParameter('valuesToSend', i, []) as IDataObject)
								.values as IDataObject[])
						: ((this.getNodeParameter('columns.values', i, []) as IDataObject)
								.values as IDataObject[]);

				item =
					nodeVersion < 2.2
						? prepareItem(valuesToSend)
						: hasJsonDataTypeInSchema(tableSchema)
							? convertValuesToJsonWithPgp(
									pgp,
									tableSchema,
									(this.getNodeParameter('columns', i) as IDataObject)?.value as IDataObject,
								)
							: (this.getNodeParameter('columns.value', i) as IDataObject);
			}

			tableSchema = await updateTableSchema(db, tableSchema, schema, table);

			if (nodeVersion >= 2.4 || useCopy) {
				item = convertArraysToPostgresFormat(item, tableSchema, this.getNode(), i);
			}

			checkItemAgainstSchema(this.getNode(), item, tableSchema, i);

			if (useCopy) {
				if (Object.keys(item).length === 0) {
					throw new NodeOperationError(
						this.getNode(),
						'Load Rows With COPY needs at least one column value in each item',
						{ itemIndex: i },
					);
				}
				rowsToCopy.push({ itemIndex: i, schema, table, item });
				continue;
			}

			values.push(item);

			const outputColumns = this.getNodeParameter('options.outputColumns', i, ['*']) as string[];

			if (nodeVersion >= 2.6 && Object.keys(item).length === 0) {
				query = 'INSERT INTO $1:name.$2:name DEFAULT VALUES';
			}

			[query, values] = addReturning(query, outputColumns, values);

			queries.push(queries.length === i ? { query, values } : { query, values, itemIndex: i });
		} catch (e) {
			if (this.continueOnFail()) {
				const error = e instanceof Error ? e : String(e);
				errorItemsMap.set(i, { json: { error }, pairedItem: { item: i } });
				continue;
			}

			throw e;
		}
	}

	if (useCopy) {
		return await insertWithCopy.call(this, items, rowsToCopy, errorItemsMap, db, pgp);
	}

	return await runQueriesAndHandleErrors(runQueries, queries, nodeOptions, errorItemsMap);
}

async function insertWithCopy(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
	rowsToCopy: CopyRow[],
	errorItemsMap: Map<number, INodeExecutionData>,
	db: PgpDatabase,
	pgp: PgpClient,
): Promise<INodeExecutionData[]> {
	// COPY loads all rows or none
	if (errorItemsMap.size > 0) return Array.from(errorItemsMap.values());

	const allItems = generatePairedItemData(items.length);

	try {
		const rows = await copyRows(this.getNode(), db, pgp, rowsToCopy);
		return [{ json: { rows }, pairedItem: allItems }];
	} catch (error) {
		if (!this.continueOnFail() || !(error instanceof NodeOperationError)) throw error;
		const { itemIndex } = error.context;
		const pairedItem = typeof itemIndex === 'number' ? { item: itemIndex } : allItems;
		return [{ json: { error: { ...error, message: error.message } }, pairedItem }];
	}
}
