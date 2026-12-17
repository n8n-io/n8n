import { SecurityConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { OperationalError, UserError } from '@n8n/errors';

import { getTokenRequestClient, hasAccessToken, TOKEN_REQUEST_TIMEOUT } from './token-request';

const CLIENT_ID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;

/**
 * Gets a token of the Azure managed identity of the host that runs n8n.
 *
 * The identity belongs to the n8n instance, not to a user. Each user who can save a
 * credential that calls this function can sign in as that identity, so the owner of
 * the instance can turn it off with `N8N_AZURE_MANAGED_IDENTITY_ACCESS_ENABLED=false`.
 *
 * `clientId` selects a user-assigned identity. Without it, the host uses its
 * system-assigned identity.
 */
export async function getAzureManagedIdentityToken(
	resource: string,
	clientId?: string,
): Promise<string> {
	if (!Container.get(SecurityConfig).azureManagedIdentityAccess) {
		throw new UserError(
			'Access to the Azure managed identity of this n8n instance is disabled, contact your administrator.',
		);
	}

	// ponytail: only the identity endpoint of Azure App Service and Azure Container Apps.
	// A virtual machine (instance metadata address) and AKS (token file) have other
	// sources. Use `@azure/identity` when those hosts are necessary.
	const endpoint = process.env.IDENTITY_ENDPOINT;
	const header = process.env.IDENTITY_HEADER;
	if (!endpoint || !header) {
		throw new OperationalError('The host of this n8n instance has no Azure managed identity');
	}
	if (clientId && !CLIENT_ID.test(clientId)) {
		throw new OperationalError('The client ID of the managed identity is not a valid GUID');
	}

	const url = new URL(endpoint);
	url.searchParams.set('resource', resource);
	url.searchParams.set('api-version', '2019-08-01');
	if (clientId) url.searchParams.set('client_id', clientId);

	// The address comes from the environment of the host, not from the user, and it is a
	// local address. Thus the SSRF guard, which refuses local addresses, stays off.
	const http = getTokenRequestClient('fixed-vendor');

	const response = await http.request({
		url: url.toString(),
		method: 'GET',
		headers: { 'X-IDENTITY-HEADER': header },
		json: true,
		timeout: TOKEN_REQUEST_TIMEOUT,
		ignoreHttpStatusErrors: true,
	});

	// Static message only: the response can carry data of the host.
	if (!hasAccessToken(response)) {
		throw new OperationalError('The Azure managed identity did not return a token');
	}

	return response.access_token;
}
