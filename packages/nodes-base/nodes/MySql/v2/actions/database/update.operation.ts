import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { updateDisplayOptions } from '@utils/utilities';

import type { QueryRunner, QueryValues, QueryWithValues } from '../../helpers/interfaces';
import { AUTO_MAP, DATA_MODE } from '../../helpers/interfaces';
import {
	escapeSqlIdentifier,
	getMappedColumns,
	getTableName,
	prepareErrorItem,
	replaceEmptyStringsByNulls,
} from '../../helpers/utils';
import { columnsResourceMapper, optionsCollection } from '../common.descriptions';

const properties: INodeProperties[] = [
	{
		displayName: 'Data Mode',
		name: 'dataMode',
		type: 'options',
		options: [
			{
				name: 'Auto-Map Input Data to Columns',
				value: DATA_MODE.AUTO_MAP,
				description: 'Use when node input properties names exactly match the table column names',
			},
			{
				name: 'Map Each Column Below',
				value: DATA_MODE.MANUAL,
				description: 'Set the value for each destination column manually',
			},
		],
		default: AUTO_MAP,
		description:
			'Whether to map node input properties and the table data automatically or manually',
		displayOptions: {
			show: {
				'@version': [{ _cnd: { lt: 2.7 } }],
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
				'@version': [{ _cnd: { lt: 2.7 } }],
				dataMode: [DATA_MODE.AUTO_MAP],
			},
		},
	},
	{
		// eslint-disable-next-line n8n-nodes-base/node-param-display-name-wrong-for-dynamic-options
		displayName: 'Column to Match On',
		name: 'columnToMatchOn',
		type: 'options',
		required: true,
		// eslint-disable-next-line n8n-nodes-base/node-param-description-wrong-for-dynamic-options
		description:
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/" target="_blank">expression</a>',
		typeOptions: {
			loadOptionsMethod: 'getColumns',
			loadOptionsDependsOn: ['database.value', 'table.value'],
		},
		default: '',
		hint: "Used to find the correct row to update. Doesn't get changed.",
		displayOptions: {
			show: {
				'@version': [{ _cnd: { lt: 2.7 } }],
			},
		},
	},
	{
		displayName: 'Value of Column to Match On',
		name: 'valueToMatchOn',
		type: 'string',
		default: '',
		description:
			'Rows with a value in the specified "Column to Match On" that corresponds to the value in this field will be updated',
		displayOptions: {
			show: {
				'@version': [{ _cnd: { lt: 2.7 } }],
				dataMode: [DATA_MODE.MANUAL],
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
				'@version': [{ _cnd: { lt: 2.7 } }],
				dataMode: [DATA_MODE.MANUAL],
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
							loadOptionsMethod: 'getColumnsWithoutColumnToMatchOn',
							loadOptionsDependsOn: ['database.value', 'table.value'],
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
	columnsResourceMapper('update'),
	optionsCollection,
];

const displayOptions = {
	show: {
		resource: ['database'],
		operation: ['update'],
	},
	hide: {
		table: [''],
	},
};

export const description = updateDisplayOptions(displayOptions, properties);

export async function execute(
	this: IExecuteFunctions,
	inputItems: INodeExecutionData[],
	runQueries: QueryRunner,
	nodeOptions: IDataObject,
): Promise<INodeExecutionData[]> {
	let returnData: INodeExecutionData[] = [];
	const items = replaceEmptyStringsByNulls(inputItems, nodeOptions.replaceEmptyStrings as boolean);
	const useResourceMapper = Number(nodeOptions.nodeVersion) >= 2.7;

	const queries: QueryWithValues[] = [];

	for (let i = 0; i < items.length; i++) {
		try {
			const table = getTableName(this, i);

			let columnToMatchOn: string;
			let item: IDataObject = {};
			let valueToMatchOn: string | IDataObject = '';

			if (useResourceMapper) {
				({ item, columnToMatchOn } = getMappedColumns(this, items[i].json, i));

				if (!Object.hasOwn(item, columnToMatchOn) || item[columnToMatchOn] === undefined) {
					throw new NodeOperationError(
						this.getNode(),
						`The column to match on, "${columnToMatchOn}", has no value`,
						{
							itemIndex: i,
							description: `Map a value to "${columnToMatchOn}" in Columns, or add a "${columnToMatchOn}" field to the input item`,
						},
					);
				}
				valueToMatchOn = item[columnToMatchOn] as string;
			} else {
				columnToMatchOn = this.getNodeParameter('columnToMatchOn', i) as string;

				const dataMode = this.getNodeParameter('dataMode', i) as string;

				if (dataMode === DATA_MODE.AUTO_MAP) {
					item = items[i].json;
					valueToMatchOn = item[columnToMatchOn] as string;
				}

				if (dataMode === DATA_MODE.MANUAL) {
					const valuesToSend = (this.getNodeParameter('valuesToSend', i, []) as IDataObject)
						.values as IDataObject[];

					item = valuesToSend.reduce((acc, { column, value }) => {
						acc[column as string] = value;
						return acc;
					}, {} as IDataObject);

					valueToMatchOn = this.getNodeParameter('valueToMatchOn', i) as string;
				}
			}

			const values: QueryValues = [];

			const updateColumns = Object.keys(item).filter((column) => column !== columnToMatchOn);

			const updates: string[] = [];

			for (const column of updateColumns) {
				updates.push(`${escapeSqlIdentifier(column)} = ?`);
				values.push(item[column] as string);
			}

			const condition = `${escapeSqlIdentifier(columnToMatchOn)} = ?`;
			values.push(valueToMatchOn);

			const query = `UPDATE ${escapeSqlIdentifier(table)} SET ${updates.join(
				', ',
			)} WHERE ${condition}`;

			queries.push({ query, values, itemIndex: i });
		} catch (error) {
			if (!this.continueOnFail()) throw error;

			const nodeError =
				error instanceof NodeOperationError
					? error
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });

			returnData.push(prepareErrorItem(items[i].json, nodeError, i));
		}
	}

	if (queries.length > 0) {
		returnData = returnData.concat(await runQueries(queries));
	}

	return returnData;
}
