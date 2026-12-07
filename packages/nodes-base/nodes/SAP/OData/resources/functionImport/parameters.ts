import type { INodeProperties } from 'n8n-workflow';

export const functionImportParameters: INodeProperties[] = [
	// One operation, as an options field like the other resources: the editor
	// replaces an operation left from another resource only in a field with
	// options, and a hidden one kept it, so the run failed with Unknown operation
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['functionImport'] } },
		options: [
			{
				name: 'Call Function Import',
				value: 'functionImport',
				action: 'Call a function import',
			},
		],
		default: 'functionImport',
	},
	{
		displayName: 'Function Import',
		name: 'functionName',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		displayOptions: {
			show: {
				resource: ['functionImport'],
			},
		},
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: {
					searchListMethod: 'functionImportSearch',
					searchable: true,
				},
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder: 'CalculatePrice',
			},
		],
		description: 'The function import to execute. Select from list or enter the name manually.',
	},
	{
		displayName: 'Function Parameters',
		name: 'functionParameters',
		type: 'json',
		required: true,
		displayOptions: {
			show: {
				resource: ['functionImport'],
			},
		},
		default: '{}',
		description:
			'Function import parameters as JSON object. Parameter names and types must match the function definition in $metadata. String values need quotes.',
		placeholder: '{"SalesOrderID": "0500000001", "Action": "RELEASE"}',
	},
];
