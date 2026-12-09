import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

import type { TrustedSource, TrustedSourceSummary } from './trusted-sources.types';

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
