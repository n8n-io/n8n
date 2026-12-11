import type { ICredentialType, INodeProperties } from 'n8n-workflow';

// Freshworks rejects scopes that are not selected on the OAuth client in the developer portal
const defaultScopes = [
	'freshdesk.tickets.create',
	'freshdesk.tickets.view',
	'freshdesk.tickets.view_all',
	'freshdesk.tickets.edit',
	'freshdesk.tickets.delete',
	'freshdesk.contacts.create',
	'freshdesk.contacts.view',
	'freshdesk.contacts.view_all',
	'freshdesk.contacts.edit',
	'freshdesk.contacts.delete',
	'freshdesk.agents.view_all',
	'freshdesk.groups.view_all',
	'freshdesk.products.view_all',
	'freshdesk.companies.view_all',
];

export class FreshdeskOAuth2Api implements ICredentialType {
	name = 'freshdeskOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'Freshdesk OAuth2 API';

	documentationUrl = 'freshdesk';

	properties: INodeProperties[] = [
		{
			displayName: 'Freshworks Organization Domain',
			name: 'orgDomain',
			type: 'string',
			placeholder: 'company.myfreshworks.com',
			description:
				'The domain of your Freshworks organization, without "https://". OAuth authorization happens on this domain.',
			default: '',
			required: true,
		},
		{
			displayName: 'Freshdesk Domain',
			name: 'domain',
			type: 'string',
			placeholder: 'company',
			description:
				'If the URL you get displayed on Freshdesk is "https://company.freshdesk.com" enter "company"',
			default: '',
			required: true,
		},
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'authorizationCode',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: '=https://{{$self["orgDomain"]}}/org/oauth/v2/authorize',
			required: true,
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: '=https://{{$self["orgDomain"]}}/org/oauth/v2/token',
			required: true,
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: '',
		},
		{
			// Freshworks expects the client ID and secret in a Basic auth header on the token request
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'header',
		},
		{
			displayName: 'Custom Scopes',
			name: 'customScopes',
			type: 'boolean',
			default: false,
			description: 'Define custom scopes',
		},
		{
			displayName:
				'The default scopes needed for the node to work are already set. If you change these the node may not function correctly.',
			name: 'customScopesNotice',
			type: 'notice',
			default: '',
			displayOptions: { show: { customScopes: [true] } },
		},
		{
			displayName: 'Enabled Scopes',
			name: 'enabledScopes',
			type: 'string',
			displayOptions: { show: { customScopes: [true] } },
			default: defaultScopes.join(' '),
			description: 'Scopes that should be enabled',
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default:
				'={{$self["customScopes"] ? $self["enabledScopes"] : "' + defaultScopes.join(' ') + '"}}',
		},
	];
}
