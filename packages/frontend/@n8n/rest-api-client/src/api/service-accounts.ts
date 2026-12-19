import type {
	ServiceAccountCredentialCreatedResponse,
	ServiceAccountCredentialResponse,
	ServiceAccountListResponse,
	ServiceAccountResponse,
} from '@n8n/api-types';

import type { IRestApiContext } from '../types';
import { makeRestApiRequest } from '../utils';

export type CreateServiceAccountPayload = {
	name: string;
	description?: string;
	/** Slug of a global role. The server decides which roles a service account can hold. */
	role: string;
};

export type CreateServiceAccountCredentialPayload = {
	name: string;
	/** An ISO 8601 date-time. Without it, the credential stays valid until a revoke. */
	expiresAt?: string;
};

export async function getServiceAccounts(
	context: IRestApiContext,
	options: { skip: number; take: number; search?: string },
): Promise<ServiceAccountListResponse> {
	return await makeRestApiRequest(context, 'GET', '/service-accounts', options);
}

export async function disableServiceAccount(
	context: IRestApiContext,
	id: string,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'POST', `/service-accounts/${id}/disable`);
}

export async function enableServiceAccount(
	context: IRestApiContext,
	id: string,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'POST', `/service-accounts/${id}/enable`);
}

export async function deleteServiceAccount(context: IRestApiContext, id: string): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', `/service-accounts/${id}`);
}

export async function createServiceAccount(
	context: IRestApiContext,
	payload: CreateServiceAccountPayload,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'POST', '/service-accounts', payload);
}

/** The response holds the client secret. No later request returns it. */
export async function createServiceAccountCredential(
	context: IRestApiContext,
	serviceAccountId: string,
	payload: CreateServiceAccountCredentialPayload,
): Promise<ServiceAccountCredentialCreatedResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`/service-accounts/${serviceAccountId}/credentials`,
		payload,
	);
}

export type UpdateServiceAccountPayload = {
	name?: string;
	/** An empty description removes the description. */
	description?: string;
	/** Slug of a global role. The server decides which roles a service account can hold. */
	role?: string;
};

/** Changes one or more of the name, the description and the role. */
export async function updateServiceAccount(
	context: IRestApiContext,
	id: string,
	payload: UpdateServiceAccountPayload,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'PATCH', `/service-accounts/${id}`, payload);
}

export async function getServiceAccount(
	context: IRestApiContext,
	id: string,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'GET', `/service-accounts/${id}`);
}

/** Every credential of the account, revoked and expired ones too, newest first. Never the secret. */
export async function getServiceAccountCredentials(
	context: IRestApiContext,
	serviceAccountId: string,
): Promise<ServiceAccountCredentialResponse[]> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/service-accounts/${serviceAccountId}/credentials`,
	);
}

export async function revokeServiceAccountCredential(
	context: IRestApiContext,
	serviceAccountId: string,
	credentialId: string,
): Promise<ServiceAccountCredentialResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`/service-accounts/${serviceAccountId}/credentials/${credentialId}/revoke`,
	);
}
