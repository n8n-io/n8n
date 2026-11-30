import {
	requestUrl,
	type IAuthenticateGeneric,
	type ICredentialDataDecryptedObject,
	type ICredentialTestRequest,
	type ICredentialType,
	type IHttpRequestHelper,
	type INodeProperties,
} from 'n8n-workflow';

import { PLATFORM_PROPERTIES, POD_HOSTS, resolveHosts } from '../nodes/Qualys/transport/hosts';
import { describeTokenFailure, extractToken } from '../nodes/Qualys/transport/token';

/** `pod` -> gateway host, inlined into the credential test's URL expression. */
const GATEWAY_BY_POD = JSON.stringify(
	Object.fromEntries(Object.entries(POD_HOSTS).map(([pod, hosts]) => [pod, hosts.gateway])),
);

/**
 * Which gateway to authenticate against, as an n8n expression.
 *
 * A pod selects a known host; Custom takes the URL as typed and defaults to
 * HTTPS, the same way the transport resolves it. Built from `POD_HOSTS` rather
 * than written out, so the test cannot drift from the hosts the node uses.
 */
const GATEWAY_URL =
	"={{ $credentials.pod === 'custom'" +
	" ? ($credentials.baseUrl.startsWith('http')" +
	' ? $credentials.baseUrl' +
	" : 'https://' + $credentials.baseUrl)" +
	` : 'https://' + (${GATEWAY_BY_POD})[$credentials.pod] }}`;

/**
 * A Qualys API client (Auth ID Client Management).
 *
 * Qualys takes the client ID and secret only as custom headers on
 * `POST /auth/oidc`, and answers with a bare JWT, not an OAuth2 token response.
 * The built-in OAuth2 credential cannot send either, so this credential gets
 * the token in `preAuthentication`. n8n stores the token encrypted in the
 * `accessToken` field and gets a new one when a request returns 401. The
 * credential thus also works with the HTTP Request node.
 */
export class QualysApiClientApi implements ICredentialType {
	name = 'qualysApiClientApi';

	displayName = 'Qualys API Client API';

	icon = 'file:icons/Qualys.svg' as const;

	documentationUrl = 'qualys';

	properties: INodeProperties[] = [
		{
			displayName: 'Access Token',
			name: 'accessToken',
			type: 'hidden',
			typeOptions: { expirable: true },
			default: '',
		},
		...PLATFORM_PROPERTIES,
		{
			displayName: 'Client Type',
			name: 'clientGrant',
			type: 'options',
			default: 'oidc',
			description:
				'Which kind of client this is, which decides the token endpoint. Auth ID Client Management in the Qualys UI shows which one you created.',
			options: [{ name: 'User Level (/auth/oidc)', value: 'oidc' }],
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			default: '',
			required: true,
			description: 'Client ID from Auth ID Client Management in the Qualys UI',
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
		{
			displayName: 'Requested With',
			name: 'requestedWith',
			type: 'string',
			default: 'n8n application',
			description:
				'Sent as the X-Requested-With header. The VMDR platform API requires it; the value is arbitrary.',
		},
	];

	/** n8n calls this when `accessToken` is empty, or when a request returned 401. */
	async preAuthentication(this: IHttpRequestHelper, credentials: ICredentialDataDecryptedObject) {
		const { gateway } = resolveHosts({
			pod: credentials.pod as string | undefined,
			baseUrl: credentials.baseUrl as string | undefined,
			platformUrl: credentials.platformUrl as string | undefined,
		});
		if (!gateway) {
			throw new Error('Qualys API Gateway Base URL is required to get a token');
		}
		const grant = credentials.clientGrant === 'oauth' ? 'oauth' : 'oidc';

		const response = (await this.helpers.httpRequest({
			method: 'POST',
			url: requestUrl`${gateway}/auth/${grant}`,
			headers: {
				clientId: String(credentials.clientId ?? '').trim(),
				clientSecret: String(credentials.clientSecret ?? '').trim(),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: '',
			json: false,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		})) as { statusCode?: number; body?: unknown };

		const statusCode = response.statusCode ?? 0;
		if (statusCode < 200 || statusCode > 299) {
			throw new Error(
				`Qualys authentication failed: ${describeTokenFailure(response.body, statusCode)}`,
			);
		}

		const accessToken = extractToken(response.body);
		if (!accessToken) {
			throw new Error('Qualys authentication returned no token');
		}

		return { accessToken };
	}

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.accessToken}}',
				'X-Requested-With': '={{$credentials.requestedWith || "n8n application"}}',
			},
		},
	};

	/**
	 * n8n gets a new token before it runs the test, so a wrong client type or a
	 * bad secret fails in the credential dialog. The test calls the token
	 * endpoint because it needs no module entitlement.
	 */
	test: ICredentialTestRequest = {
		request: {
			baseURL: GATEWAY_URL,
			url: "={{ '/auth/' + $credentials.clientGrant }}",
			method: 'POST',
			headers: {
				clientId: '={{ $credentials.clientId }}',
				clientSecret: '={{ $credentials.clientSecret }}',
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: '',
		},
	};
}
