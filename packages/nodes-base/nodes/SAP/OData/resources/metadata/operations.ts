import type { INodeProperties } from 'n8n-workflow';

export const metadataOperations: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: {
		show: {
			resource: ['metadata'],
		},
	},
	options: [
		{
			name: 'Get $Metadata',
			value: 'getMetadata',
			description: 'The raw $metadata XML of the service in the field content',
			action: 'Get the metadata xml',
		},
		{
			name: 'Get Entity Sets',
			value: 'getEntitySets',
			description:
				'One item per entity set with its entity type, key properties and property count, from $metadata',
			action: 'List the entity sets of a service',
		},
		{
			name: 'Get Entity Type',
			value: 'getEntityType',
			description:
				'Properties, keys and navigation properties of one entity set, with types and facets from $metadata',
			action: 'Describe the entity type of an entity set',
		},
		{
			name: 'Get Operations',
			value: 'getOperations',
			description:
				'One item per function import, action or function, bound ones with their binding type and parameters',
			action: 'List the actions and functions of a service',
		},
		{
			name: 'Get Service Document',
			value: 'getServiceDocument',
			description: 'The service document as the server sends it: entity sets with names and URLs',
			action: 'Get the service document',
		},
	],
	default: 'getEntitySets',
};
