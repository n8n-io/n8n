import type { INodeProperties } from 'n8n-workflow';

export const entityOperations: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: {
		show: {
			resource: ['entity'],
		},
	},
	options: [
		{
			name: 'Get',
			value: 'get',
			description: 'Get a single entity',
			action: 'Get an entity',
		},
		{
			name: 'Get Many',
			value: 'getAll',
			description: 'Get multiple entities',
			action: 'Get many entities',
		},
	],
	default: 'getAll',
};
