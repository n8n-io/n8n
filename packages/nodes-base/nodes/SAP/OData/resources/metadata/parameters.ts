import type { INodeProperties } from 'n8n-workflow';
import { ENTITY_SET_FIELD } from '../entitySetField';

export const metadataParameters: INodeProperties[] = [
	{
		...ENTITY_SET_FIELD,
		displayOptions: {
			show: {
				resource: ['metadata'],
				operation: ['getEntityType'],
			},
		},
		description: 'The entity set whose entity type is described',
		hint: undefined,
	},
];
