import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/**
 * Brave Search connection for web search in n8n Assistant and Agents.
 * The name is not `braveSearchApi`: the verified Brave Search community package owns that name.
 */
export class InstanceAiBraveSearchApi implements ICredentialType {
	name = 'instanceAiBraveSearchApi';

	displayName = 'Brave Search';

	documentationUrl = 'bravesearch';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'X-Subscription-Token': '={{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.search.brave.com',
			headers: { Accept: 'application/json' },
			url: '/res/v1/web/search?q=test&count=1',
		},
	};
}
