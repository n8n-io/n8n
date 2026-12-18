import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestHelper,
	IHttpRequestOptions,
	INodeProperties,
	Icon,
} from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';

import { getAzureManagedIdentityToken } from './common/azure-managed-identity';
import {
	assertValidTenantId,
	assertionFields,
	clientAuthenticationFields,
	requestEntraToken,
} from './common/microsoft-entra-token';

// Global cloud only. The other clouds use another login host and another exchange audience.
const LOGIN_HOST = 'https://login.microsoftonline.com';
const TOKEN_EXCHANGE_AUDIENCE = 'api://AzureADTokenExchange';
const TOKEN_EXCHANGE_SCOPE = `${TOKEN_EXCHANGE_AUDIENCE}/.default`;
const DEFAULT_SCOPE = 'https://graph.microsoft.com/.default';
const ON_BEHALF_OF_FLOW = 'onBehalfOf';
const MANAGED_IDENTITY = 'managedIdentity';

const GUID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;

/**
 * Gets an access token for one agent identity of an agent identity blueprint.
 *
 * The blueprint holds the credential. It gets a token that names the agent identity,
 * and the agent identity uses that token as its client assertion. In the agent user
 * flow, the agent identity then signs in as its own user account. In the on-behalf-of
 * flow, it exchanges the token of a signed-in user for a token that acts as that user.
 *
 * Exported for unit testing and for consumers that cannot run `preAuthentication`.
 */
export async function getAgentAccessToken(
	credentials: ICredentialDataDecryptedObject,
): Promise<string> {
	const read = (name: string) => {
		const value = credentials[name];
		return typeof value === 'string' ? value.trim() : '';
	};
	const authentication = read('authentication') || 'clientSecret';
	const tenantId = read('tenantId');
	const clientId = read('clientId');
	const clientSecret = read('clientSecret');
	const privateKey = read('privateKey');
	const certificate = read('certificate');
	const managedIdentityClientId = read('managedIdentityClientId');
	const agentIdentityId = read('agentIdentityId');
	const agentUser = read('agentUser');
	// An expression can take the token from an `Authorization` header as it is.
	const userToken = read('userToken').replace(/^Bearer\s+/i, '');
	const flow = read('flow');
	const isAgentUserFlow = flow === 'agentUser';
	const isOnBehalfOfFlow = flow === ON_BEHALF_OF_FLOW;
	const scope = read('scope') || DEFAULT_SCOPE;

	const isManagedIdentity = authentication === MANAGED_IDENTITY;
	// A managed identity needs no stored secret: the host of n8n gives the token.
	const hasAuthSecret =
		isManagedIdentity ||
		(authentication === 'certificate' ? Boolean(privateKey && certificate) : Boolean(clientSecret));
	if (
		!tenantId ||
		!clientId ||
		!agentIdentityId ||
		!hasAuthSecret ||
		(isAgentUserFlow && !agentUser) ||
		(isOnBehalfOfFlow && !userToken)
	) {
		throw new OperationalError('Microsoft Entra Agent ID credentials are incomplete');
	}
	assertValidTenantId(tenantId);

	const tokenUrl = `${LOGIN_HOST}/${tenantId}/oauth2/v2.0/token`;

	// With a managed identity, its token is the client assertion of the blueprint. The
	// blueprint must have a federated credential that trusts this identity.
	const clientAuthentication = isManagedIdentity
		? assertionFields(
				await getAzureManagedIdentityToken(TOKEN_EXCHANGE_AUDIENCE, managedIdentityClientId),
			)
		: clientAuthenticationFields(
				{ authentication, clientId, clientSecret, privateKey, certificate },
				tokenUrl,
			);

	// The only request that carries the blueprint credential.
	const blueprintToken = await requestEntraToken(
		tokenUrl,
		{
			grant_type: 'client_credentials',
			client_id: clientId,
			scope: TOKEN_EXCHANGE_SCOPE,
			fmi_path: agentIdentityId,
			...clientAuthentication,
		},
		'blueprint token',
	);

	const asAgentIdentity = { client_id: agentIdentityId, ...assertionFields(blueprintToken) };

	if (isOnBehalfOfFlow) {
		return await requestEntraToken(
			tokenUrl,
			{
				grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
				scope,
				...asAgentIdentity,
				assertion: userToken,
				requested_token_use: 'on_behalf_of',
			},
			'on-behalf-of token',
		);
	}

	if (!isAgentUserFlow) {
		return await requestEntraToken(
			tokenUrl,
			{ grant_type: 'client_credentials', scope, ...asAgentIdentity },
			'agent identity token',
		);
	}

	const agentIdentityToken = await requestEntraToken(
		tokenUrl,
		{ grant_type: 'client_credentials', scope: TOKEN_EXCHANGE_SCOPE, ...asAgentIdentity },
		'agent identity token',
	);

	return await requestEntraToken(
		tokenUrl,
		{
			grant_type: 'user_fic',
			scope,
			...asAgentIdentity,
			[GUID.test(agentUser) ? 'user_id' : 'username']: agentUser,
			user_federated_identity_credential: agentIdentityToken,
		},
		'agent user token',
	);
}

export class MicrosoftEntraAgentIdApi implements ICredentialType {
	name = 'microsoftEntraAgentIdApi';

	displayName = 'Microsoft Entra Agent ID';

	documentationUrl = 'microsoftentraagentid';

	icon: Icon = 'file:icons/Microsoft.svg';

	properties: INodeProperties[] = [
		{
			displayName: 'Access Token',
			name: 'accessToken',
			type: 'hidden',
			typeOptions: {
				expirable: true,
				// The API must not return the cached token as text.
				password: true,
			},
			default: '',
		},
		{
			displayName:
				'One credential is one agent identity with one scope. An admin must grant the permissions to the agent identity, not to the blueprint. The connection test only checks that the agent can sign in to Microsoft Graph.',
			name: 'setupNotice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Directory (Tenant) ID',
			name: 'tenantId',
			type: 'string',
			default: '',
			required: true,
			description: 'The ID of the Microsoft Entra tenant that holds the agent identity',
		},
		{
			displayName: 'Agent Identity Blueprint (Client) ID',
			name: 'clientId',
			type: 'string',
			default: '',
			required: true,
			description: 'The application (client) ID of the agent identity blueprint',
		},
		{
			displayName: 'Blueprint Authentication',
			name: 'authentication',
			type: 'options',
			// The form shows fields for the selected value. An expression has no value there.
			noDataExpression: true,
			options: [
				{ name: 'Client Secret', value: 'clientSecret' },
				{ name: 'Certificate', value: 'certificate' },
				{
					name: 'Managed Identity',
					value: MANAGED_IDENTITY,
					description:
						'The Azure managed identity of the host that runs n8n. n8n stores no secret.',
				},
			],
			default: 'clientSecret',
		},
		{
			displayName:
				'The blueprint must have a federated credential that trusts the managed identity. An administrator of this n8n instance must turn on the access to the managed identity.',
			name: 'managedIdentityNotice',
			type: 'notice',
			default: '',
			displayOptions: {
				show: {
					authentication: [MANAGED_IDENTITY],
				},
			},
		},
		{
			displayName: 'Managed Identity Client ID',
			name: 'managedIdentityClientId',
			type: 'string',
			default: '',
			noDataExpression: true,
			displayOptions: {
				show: {
					authentication: [MANAGED_IDENTITY],
				},
			},
			description:
				'The client ID of a user-assigned managed identity. Leave empty to use the system-assigned identity of the host.',
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			displayOptions: {
				show: {
					authentication: ['clientSecret'],
				},
			},
			description: 'A client secret of the agent identity blueprint',
		},
		{
			displayName: 'Private Key',
			name: 'privateKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			displayOptions: {
				show: {
					authentication: ['certificate'],
				},
			},
			description:
				'The PEM-encoded RSA private key matching the certificate uploaded to the blueprint. Line breaks may be flattened.',
		},
		{
			displayName: 'Certificate',
			name: 'certificate',
			type: 'string',
			typeOptions: {
				rows: 4,
			},
			default: '',
			required: true,
			displayOptions: {
				show: {
					authentication: ['certificate'],
				},
			},
			description: 'The PEM-encoded public certificate uploaded to the blueprint',
		},
		{
			displayName: 'Agent Identity ID',
			name: 'agentIdentityId',
			type: 'string',
			default: '',
			required: true,
			noDataExpression: true,
			description: 'The ID of the agent identity that this credential signs in as',
		},
		{
			displayName: 'Acts As',
			name: 'flow',
			type: 'options',
			// The form shows fields for the selected value. An expression has no value there.
			noDataExpression: true,
			options: [
				{
					name: 'The Agent Identity',
					value: 'autonomous',
					description: 'App-only access with the application permissions of the agent identity',
				},
				{
					name: "The Agent's User Account",
					value: 'agentUser',
					description: 'Access as the user account of the agent, with delegated permissions',
				},
				{
					name: 'A Signed-In User (On-Behalf-Of)',
					value: ON_BEHALF_OF_FLOW,
					description:
						'Access as the user whose token the workflow supplies, with delegated permissions',
				},
			],
			default: 'autonomous',
		},
		{
			displayName: 'User Access Token',
			name: 'userToken',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			displayOptions: {
				show: {
					flow: [ON_BEHALF_OF_FLOW],
				},
			},
			description:
				'An access token of the signed-in user, issued for a scope of the blueprint. Use an expression to take it from the request that starts the workflow. n8n exchanges it on each request and does not store the result.',
		},
		{
			displayName: 'Agent User',
			name: 'agentUser',
			type: 'string',
			default: '',
			required: true,
			noDataExpression: true,
			displayOptions: {
				show: {
					flow: ['agentUser'],
				},
			},
			description: "The object ID or the user principal name of the agent's user account",
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'string',
			default: DEFAULT_SCOPE,
			required: true,
			description: 'The scope of the access token. The token is valid for one resource only.',
		},
	];

	// Only called when "accessToken" (the expirable property) is empty or on a 401 retry.
	async preAuthentication(this: IHttpRequestHelper, credentials: ICredentialDataDecryptedObject) {
		// An on-behalf-of token belongs to one user. It must not go into the stored
		// credential, which the next run can use for a different user.
		if (credentials.flow === ON_BEHALF_OF_FLOW) return {};

		return { accessToken: await getAgentAccessToken(credentials) };
	}

	async authenticate(
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		// ponytail: the on-behalf-of flow makes two token requests for each API request.
		// Add a cache with the user token as key if the request count matters.
		const accessToken =
			credentials.flow === ON_BEHALF_OF_FLOW
				? await getAgentAccessToken(credentials)
				: (credentials.accessToken as string);

		requestOptions.headers = {
			...requestOptions.headers,
			Authorization: `Bearer ${accessToken}`,
		};

		return requestOptions;
	}

	// The service document needs no permission, so the test passes on the token alone.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://graph.microsoft.com',
			url: '/v1.0/',
			method: 'GET',
		},
	};
}
