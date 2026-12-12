import type {
	IAuthenticate,
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import { getApiKeyHeader } from '../nodes/SAP/OData/helpers/ApiKeyAuth';
import {
	SAP_METADATA_CREDENTIAL_TEST,
	TEST_SERVICE_PATH_FIELD,
} from '../nodes/SAP/OData/helpers/CredentialTest';

/**
 * SAP OData API Credentials
 *
 * Basic Auth or an API key header for SAP systems reached over OData.
 * For OAuth2 (SAP Cloud/BTP), use SapODataOAuth2Api instead.
 *
 * The id `sapODataApi` names the protocol, not the system. It stays stable
 * because stored credentials refer to it; a future SAP node that does not
 * speak OData gets a credential of its own. A unit test pins the id.
 */
export class SapODataApi implements ICredentialType {
	name = 'sapODataApi';
	displayName = 'SAP OData API';
	documentationUrl = 'sapodata';
	icon = { light: 'file:icons/sap.svg', dark: 'file:icons/sap.dark.svg' } as const;
	// Hidden as long as the node is. The Add Credential modal filters on the
	// credential type only, so a visible type would let users save one, and
	// its id and field names would be fixed from then on.
	hidden = true;
	properties: INodeProperties[] = [
		{
			displayName: 'Host',
			name: 'host',
			type: 'string',
			default: '',
			placeholder: 'https://your-sap-system.com:8443',
			description:
				'The SAP system URL including protocol and port (e.g., https://sap-server.com:8443). May carry a path prefix when the system is published behind a gateway (e.g., https://proxy.example.com/gw); query strings are not supported.',
			required: true,
		},
		TEST_SERVICE_PATH_FIELD,
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{
					name: 'Basic Auth',
					value: 'basicAuth',
					description: 'Username and password (On-Premise SAP systems)',
				},
				{
					name: 'API Key',
					value: 'apiKey',
					description: 'API key sent as HTTP header (e.g. SAP Business Accelerator Hub)',
				},
			],
			default: 'basicAuth',
			description: 'Authentication method to use',
		},

		// ============================================
		// Basic Auth Fields
		// ============================================
		{
			displayName: 'Username',
			name: 'username',
			type: 'string',
			default: '',
			displayOptions: {
				show: {
					authentication: ['basicAuth'],
				},
			},
			required: true,
		},
		{
			displayName: 'Password',
			name: 'password',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			displayOptions: {
				show: {
					authentication: ['basicAuth'],
				},
			},
			required: true,
		},

		// ============================================
		// API Key Fields
		// ============================================
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			displayOptions: {
				show: {
					authentication: ['apiKey'],
				},
			},
			description:
				'The API key sent with every request. For the SAP Business Accelerator Hub this is the key from your account page.',
			required: true,
		},
		{
			displayName: 'API Key Header Name',
			name: 'headerName',
			type: 'string',
			default: 'APIKey',
			placeholder: 'APIKey',
			displayOptions: {
				show: {
					authentication: ['apiKey'],
				},
			},
			description:
				'Name of the HTTP header carrying the API key. SAP Business Accelerator Hub uses APIKey; other gateways may expect X-API-Key or apikey.',
		},

		// ============================================
		// Common Fields
		// ============================================
		{
			displayName: 'Ignore SSL Issues (Insecure)',
			name: 'ignoreSSLIssues',
			type: 'boolean',
			default: false,
			description:
				'Whether to connect even if SSL certificate validation is not possible. Only use in development environments.',
		},

		{
			displayName: 'SAP Client',
			name: 'sapClient',
			type: 'string',
			default: '',
			placeholder: '100',
			description:
				'SAP client number (Mandant), sent as the sap-client query parameter of every request. Common values: 100 (DEV), 200 (QA), 300 (PROD)',
		},
	];

	/**
	 * Applied by n8n on every request made through
	 * `helpers.httpRequestWithAuthentication`.
	 *
	 * A function instead of IAuthenticateGeneric because the credential covers
	 * two mutually exclusive modes: the declarative form would send empty
	 * Basic Auth credentials for "apiKey" and cannot express a header whose
	 * name is itself configurable.
	 *
	 * sap-client / sap-language are deliberately not set here — they apply to
	 * the OAuth2 credential as well and are therefore owned by RequestBuilder.
	 */
	authenticate: IAuthenticate = async (
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> => {
		if (
			credentials.authentication === 'basicAuth' &&
			credentials.username &&
			credentials.password
		) {
			requestOptions.auth = {
				username: credentials.username as string,
				password: credentials.password as string,
			};
		}

		const apiKeyHeader = getApiKeyHeader(credentials);
		if (apiKeyHeader) {
			requestOptions.headers = {
				...requestOptions.headers,
				[apiKeyHeader.name]: apiKeyHeader.value,
			};
		}

		return requestOptions;
	};

	test: ICredentialTestRequest = SAP_METADATA_CREDENTIAL_TEST;
}
