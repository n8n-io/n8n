import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { sapODataListSearch } from './methods/listSearch';
import { sapODataProperties } from './resources';
import { router } from './actions/router';

export class SapOData implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SAP OData (Beta)',
		name: 'sapOData',
		icon: { light: 'file:sap.svg', dark: 'file:sap.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle:
			'={{$parameter["operation"] ? $parameter["operation"] + ": " + $parameter["resource"] : $parameter["resource"]}}',
		description: 'Connect to SAP systems via OData',
		defaults: {
			name: 'SAP OData',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'sapODataApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['sapODataApi'],
					},
				},
			},
			{
				name: 'sapODataOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['sapODataOAuth2Api'],
					},
				},
			},
		],
		properties: sapODataProperties,
		hidden: true,
	};

	methods = {
		listSearch: sapODataListSearch,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await router.call(this);
	}
}
