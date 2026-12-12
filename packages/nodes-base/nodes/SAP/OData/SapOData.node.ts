import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

export class SapOData implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SAP OData (Beta)',
		name: 'sapOData',
		icon: { light: 'file:sap.svg', dark: 'file:sap.dark.svg' },
		group: ['transform'],
		version: 1,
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
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{
						name: 'Basic Auth / API Key',
						value: 'sapODataApi',
						description:
							'Use the SAP OData API credential. Basic Auth or API key is chosen inside the credential.',
					},
					{
						name: 'OAuth2',
						value: 'sapODataOAuth2Api',
						description: 'Use OAuth2 authentication (SAP Cloud, SAP BTP)',
					},
				],
				default: 'sapODataApi',
				description: 'Authentication method to use for connecting to SAP',
			},
		],
		hidden: true,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		throw new NodeOperationError(this.getNode(), 'The SAP OData node has no operations yet');
	}
}
