import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

import type {
	TrustedSource,
	TrustedSourceConfigPayload,
	TrustedSourceSummary,
} from './trusted-sources.types';

const ENDPOINT = '/trusted-sources';

const sourceUrl = (id: string) => `${ENDPOINT}/${encodeURIComponent(id)}`;

export const getTrustedSourceSummaries = async (
	context: IRestApiContext,
): Promise<TrustedSourceSummary[]> =>
	await makeRestApiRequest<TrustedSourceSummary[]>(context, 'GET', ENDPOINT);

export const getTrustedSource = async (
	context: IRestApiContext,
	id: string,
): Promise<TrustedSource> => await makeRestApiRequest<TrustedSource>(context, 'GET', sourceUrl(id));

export const createTrustedSource = async (
	context: IRestApiContext,
	body: { name: string; issuer: string; config: TrustedSourceConfigPayload },
): Promise<TrustedSource> =>
	await makeRestApiRequest<TrustedSource>(context, 'POST', ENDPOINT, body);

export const updateTrustedSource = async (
	context: IRestApiContext,
	id: string,
	body: { name?: string; issuer?: string; config?: TrustedSourceConfigPayload },
): Promise<TrustedSource> =>
	await makeRestApiRequest<TrustedSource>(context, 'PATCH', sourceUrl(id), body);

export const deleteTrustedSource = async (context: IRestApiContext, id: string): Promise<void> => {
	await makeRestApiRequest(context, 'DELETE', sourceUrl(id));
};

export const checkTrustedSource = async (
	context: IRestApiContext,
	id: string,
): Promise<TrustedSource> =>
	await makeRestApiRequest<TrustedSource>(context, 'POST', `${sourceUrl(id)}/check`);
