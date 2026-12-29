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
			name: 'Call Action or Function on Entity',
			value: 'callEntityOperation',
			description: 'Call a V4 action or function bound to a single entity',
			action: 'Call a bound action or function on an entity',
		},
		{
			name: 'Call Action or Function on Entity Set',
			value: 'callCollectionOperation',
			description: 'Call a V4 action or function bound to the entity set',
			action: 'Call a bound action or function on an entity set',
		},
		{
			name: 'Create',
			value: 'create',
			description: 'Create a new entity',
			action: 'Create an entity',
		},
		{
			name: 'Delete',
			value: 'delete',
			description: 'Delete an entity',
			action: 'Delete an entity',
		},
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
		{
			name: 'Update',
			value: 'update',
			description: 'Update an entity',
			action: 'Update an entity',
		},
	],
	default: 'getAll',
};
