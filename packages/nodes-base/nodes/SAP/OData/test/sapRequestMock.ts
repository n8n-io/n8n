import type { IDataObject } from 'n8n-workflow';
import type { IPaginationConfig } from '../transport/PaginationHandler';
import { fetchAllItems } from '../transport/PaginationHandler';

/**
 * Module mock of the SAP transport for tests that answer with a mocked
 * sapODataApiRequest. Get Many reads through sapODataApiRequestAllItems; here
 * it pages with the real fetchAllItems over the same mock, so the mock answers
 * every page with the arguments of sapODataApiRequest.
 *
 * vi.mock('../transport/SapRequest', async () => await (await import('./sapRequestMock')).mockSapRequest());
 */
export async function mockSapRequest(): Promise<Record<string, unknown>> {
	const actual = await vi.importActual<Record<string, unknown>>('../transport/SapRequest');
	const sapODataApiRequest = vi.fn();
	const sapODataApiRequestAllItems = vi.fn(async function (
		this: unknown,
		method: string,
		resource: string,
		body: IDataObject = {},
		query: IDataObject = {},
		maxItems = 0,
		customServicePath?: string,
		onPage?: IPaginationConfig['onPage'],
		pageSize?: number,
		itemIndex = 0,
	) {
		return await fetchAllItems(
			async (qs?: IDataObject, uri?: string) =>
				(await sapODataApiRequest.call(
					this,
					method,
					uri ? '' : resource,
					body,
					uri ? {} : { ...query, ...qs },
					uri,
					{},
					customServicePath,
					undefined,
					itemIndex,
				)) as Record<string, unknown>,
			{ maxItems, onPage, pageSize },
		);
	});
	return { ...actual, sapODataApiRequest, sapODataApiRequestAllItems };
}
