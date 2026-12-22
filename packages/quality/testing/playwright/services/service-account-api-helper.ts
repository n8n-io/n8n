import type {
	ServiceAccountCredentialCreatedResponse,
	ServiceAccountResponse,
} from '@n8n/api-types';
import type { APIResponse } from '@playwright/test';

import type { ApiHelpers } from './api-helper';
import { TestError } from '../Types';

/** Helper for the service accounts REST API (`/rest/service-accounts`) and for their login. */
export class ServiceAccountApiHelper {
	constructor(private readonly api: ApiHelpers) {}

	/** Creates an account with the member role. */
	async create(name: string): Promise<ServiceAccountResponse> {
		const response = await this.api.request.post('/rest/service-accounts', {
			data: { name, role: 'global:member' },
		});
		return await this.dataOrFail<ServiceAccountResponse>(response, 'create a service account');
	}

	/** The response holds the secret. No other request shows it again. */
	async createCredential(
		serviceAccountId: string,
		name: string,
	): Promise<ServiceAccountCredentialCreatedResponse> {
		const response = await this.api.request.post(
			`/rest/service-accounts/${serviceAccountId}/credentials`,
			{ data: { name } },
		);
		return await this.dataOrFail<ServiceAccountCredentialCreatedResponse>(
			response,
			'create a service account credential',
		);
	}

	async delete(serviceAccountId: string): Promise<void> {
		const response = await this.api.request.delete(`/rest/service-accounts/${serviceAccountId}`);
		await this.dataOrFail(response, 'delete a service account');
	}

	/**
	 * Logs the account in with the client-credentials grant (RFC 6749 section 4.4)
	 * and returns the access token. `resource` names the surface (RFC 8707).
	 */
	async requestToken(params: {
		clientId: string;
		clientSecret: string;
		resource: string;
		scope?: string;
	}): Promise<string> {
		// RFC 6749 section 2.3.1: both parts are form-encoded before the Basic encoding.
		const credentials = `${encodeURIComponent(params.clientId)}:${encodeURIComponent(params.clientSecret)}`;
		const response = await this.api.request.post('/oauth/token', {
			headers: { Authorization: `Basic ${Buffer.from(credentials).toString('base64')}` },
			form: {
				grant_type: 'client_credentials',
				resource: params.resource,
				...(params.scope && { scope: params.scope }),
			},
		});
		if (!response.ok()) {
			throw new TestError(
				`Failed to log in the service account: ${response.status()} ${await response.text()}`,
			);
		}
		return ((await response.json()) as { access_token: string }).access_token;
	}

	private async dataOrFail<T>(response: APIResponse, action: string): Promise<T> {
		if (!response.ok()) {
			throw new TestError(`Failed to ${action}: ${response.status()} ${await response.text()}`);
		}
		return ((await response.json()) as { data: T }).data;
	}
}
