import { regions } from 'n8n-nodes-base/google-service-account';
import type { ICredentialType, INodeProperties, Icon } from 'n8n-workflow';

export class GoogleVertexAiAdcApi implements ICredentialType {
	name = 'googleVertexAiAdcApi';

	displayName = 'Google Vertex AI (Application Default Credentials)';

	documentationUrl = 'googlevertexai';

	icon: Icon = 'file:icons/google.svg';

	properties: INodeProperties[] = [
		{
			displayName:
				'Uses the Application Default Credentials of the host that runs n8n, such as GKE Workload Identity, an attached service account, or <code>gcloud auth application-default login</code>. An administrator must set <code>N8N_GCP_SYSTEM_CREDENTIALS_ACCESS_ENABLED=true</code>. <a href="https://cloud.google.com/docs/authentication/application-default-credentials" target="_blank">More info</a>',
			name: 'adcNotice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Region',
			name: 'region',
			type: 'options',
			options: [
				{ name: 'Global (multi-region) - global', value: 'global' },
				{ name: 'EU (multi-region) - eu', value: 'eu' },
				{ name: 'US (multi-region) - us', value: 'us' },
				...regions.map((r) => ({
					name: `${r.displayName} (${r.location}) - ${r.name}`,
					value: r.name,
				})),
			],
			default: 'global',
			description: 'The Vertex AI region to send requests to',
		},
		{
			displayName: 'Project ID',
			name: 'projectId',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'my-project-id',
			description: 'Google Cloud project to use with Vertex AI',
		},
	];
}
