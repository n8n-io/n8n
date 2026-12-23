import type { ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';
import {
	SAP_METADATA_CREDENTIAL_TEST,
	TEST_SERVICE_PATH_FIELD,
} from '../nodes/SAP/OData/helpers/CredentialTest';

/**
 * SAP OData OAuth2 API Credentials
 *
 * Extends n8n's built-in OAuth2 credential type for SAP Cloud systems.
 * This uses n8n's native OAuth helpers for token management.
 *
 * The id `sapODataOAuth2Api` stays stable for the same reason as
 * `sapODataApi`; a unit test pins it.
 */
export class SapODataOAuth2Api implements ICredentialType {
	name = 'sapODataOAuth2Api';
	extends = ['oAuth2Api'];
	displayName = 'SAP OData OAuth2 API';
	documentationUrl = 'sapodata';
	icon = { light: 'file:icons/sap.svg', dark: 'file:icons/sap.dark.svg' } as const;
	// Hidden as long as the node is, for the same reason as SapODataApi
	hidden = true;
	properties: INodeProperties[] = [
		{
			// Pinned: SAP BTP (XSUAA) and CAP services use client credentials;
			// the open selector of oAuth2Api would show the authorization code fields
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'clientCredentials',
		},
		{
			displayName: 'Host',
			name: 'host',
			type: 'string',
			default: '',
			placeholder: 'https://your-sap-system.com:8443',
			description:
				'The SAP system URL including protocol and port. May carry a path prefix when the system is published behind a gateway (e.g., https://proxy.example.com/gw); query strings are not supported.',
			required: true,
		},
		TEST_SERVICE_PATH_FIELD,
		{
			displayName: 'SAP Client',
			name: 'sapClient',
			type: 'string',
			default: '',
			placeholder: '100',
			description: 'SAP Client number (Mandant). Not required for SAP Cloud.',
		},
		{
			displayName: 'Ignore SSL Issues (Insecure)',
			name: 'ignoreSSLIssues',
			type: 'boolean',
			default: false,
			description:
				'Whether to connect even if SSL certificate validation fails. Only use in development environments.',
		},
	];

	test: ICredentialTestRequest = SAP_METADATA_CREDENTIAL_TEST;
}
