import type { Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

const GRAPH = 'https://graph.microsoft.com';

/**
 * `.default` asks for every permission on the app registration, so a first
 * consent covers Azure as well as Graph. Azure is not named here: n8n redeems
 * the code without a scope, which fails for a grant that spans two resources.
 * `TeamsManagerTokenService` mints the Azure token from the refresh token.
 *
 * Entra grants only what the registration lists, so an operator's own app must
 * list every scope in `RESOURCE_SCOPES` plus Azure Service Management
 * `user_impersonation`.
 */
const scopes = ['openid', 'profile', 'offline_access', `${GRAPH}/.default`];

export class MicrosoftTeamsManagerOAuth2Api implements ICredentialType {
	name = 'microsoftTeamsManagerOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'Microsoft Teams Manager OAuth2 API';

	icon: Icon = 'file:icons/Microsoft.svg';

	documentationUrl = 'microsoftteams';

	hideDomainRestrictionFields = true;

	hidden = true;

	restrictToSupportedNodes = true as const;

	supportedNodes = [];

	properties: INodeProperties[] = [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'authorizationCode',
		},
		{
			// `organizations` lets any work or school tenant sign in, which is the
			// whole point: the app is registered once by n8n and used by many. It
			// differs from `common` only in refusing personal accounts, which have
			// no Teams organisation to set anything up in — so Microsoft turns them
			// away at its own sign-in screen rather than letting the setup fail
			// several steps later.
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token',
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default: scopes.join(' '),
		},
		{
			// Same pair the Microsoft node credentials use. `select_account` matters
			// here because the account that provisions is often not the one the
			// browser is already signed in as.
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: 'response_mode=query&prompt=select_account',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'body',
		},
		{
			displayName: 'Allowed Domains',
			name: 'allowedHttpRequestDomains',
			type: 'hidden',
			default: 'none',
		},
	];
}
