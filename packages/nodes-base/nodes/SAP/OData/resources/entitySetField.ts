import type { INodeProperties } from 'n8n-workflow';

/** Entity Set field of the Entity resource; the Metadata resource shows the same field for Get Entity Type */
export const ENTITY_SET_FIELD: INodeProperties = {
	displayName: 'Entity Set',
	name: 'entitySet',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	displayOptions: {
		show: {
			resource: ['entity'],
		},
		hide: {
			operation: ['getMetadata'],
		},
	},
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: {
				searchListMethod: 'entitySetSearch',
				searchable: true,
			},
		},
		{
			displayName: 'By Name',
			name: 'name',
			type: 'string',
			placeholder: 'e.g. A_SalesOrder',
		},
		{
			displayName: 'By URL',
			name: 'url',
			type: 'string',
			placeholder: 'https://sap-system.com/sap/opu/odata/sap/SERVICE/EntitySet',
			// The node extracts the entity set from the last path segment at run time
			// (StrategyHelpers.parseEntityUrl); requests go to the credential host and
			// the selected service, so a URL of another service or client is refused
			validation: [
				{
					type: 'regex',
					properties: {
						regex: '^https?://[^/?#\\s]+/[^?#\\s]+(?:\\?[^#\\s]*)?(?:#[^\\s]*)?$',
						errorMessage:
							'Please provide an absolute OData URL ending with the entity set, e.g. https://host/service/EntitySet',
					},
				},
			],
		},
	],
	description:
		'The entity set to query. Select from list or enter the name directly (e.g. A_SalesOrder, ProductSet).',
	hint: 'When changing the Service, you may need to re-select the Entity Set from the updated list.',
};
