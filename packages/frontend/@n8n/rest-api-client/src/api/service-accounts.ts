import type { ServiceAccountListResponse, ServiceAccountResponse } from '@n8n/api-types';

import type { IRestApiContext } from '../types';
import { makeRestApiRequest } from '../utils';

export type CreateServiceAccountPayload = {
	name: string;
	description?: string;
	/** Slug of a global role. The server decides which roles a service account can hold. */
	role: string;
};

export async function getServiceAccounts(
	context: IRestApiContext,
	options: { skip: number; take: number; search?: string },
): Promise<ServiceAccountListResponse> {
	return await makeRestApiRequest(context, 'GET', '/service-accounts', options);
}

export async function createServiceAccount(
	context: IRestApiContext,
	payload: CreateServiceAccountPayload,
): Promise<ServiceAccountResponse> {
	return await makeRestApiRequest(context, 'POST', '/service-accounts', payload);
}
