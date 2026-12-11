import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodeProperties,
	JsonObject,
	IRequestOptions,
	IHttpRequestMethods,
	RequestPath,
	WithRequestTarget,
} from 'n8n-workflow';
import { NodeApiError, requestUrl } from 'n8n-workflow';

export interface IProduct {
	fields: {
		item?: object[];
	};
}

/**
 * Make an API request to ActiveCampaign
 *
 */
export async function activeCampaignApiRequest(
	this: IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: RequestPath,
	body: IDataObject,
	query?: IDataObject,
	dataKey?: string,
): Promise<any> {
	const credentials = await this.getCredentials('activeCampaignApi');

	if (query === undefined) {
		query = {};
	}

	const options: WithRequestTarget<IRequestOptions, 'uri'> = {
		headers: {},
		method,
		qs: query,
		uri: requestUrl`${credentials.apiUrl}${endpoint}`,
		json: true,
	};

	if (Object.keys(body).length !== 0) {
		options.body = body;
	}

	try {
		const responseData = await this.helpers.requestWithAuthentication.call(
			this,
			'activeCampaignApi',
			options,
		);

		if (responseData.success === false) {
			throw new NodeApiError(this.getNode(), responseData as JsonObject);
		}

		if (dataKey === undefined) {
			return responseData;
		} else {
			return responseData[dataKey] as IDataObject;
		}
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
}

/**
 * Make an API request to paginated ActiveCampaign endpoint
 * and return all results
 *
 * @param {(IHookFunctions | IExecuteFunctions)} this
 */
export async function activeCampaignApiRequestAllItems(
	this: IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: RequestPath,
	body: IDataObject,
	query?: IDataObject,
	dataKey?: string,
	paginationKey?: string,
): Promise<any> {
	if (query === undefined) {
		query = {};
	}
	const pageLimit = 100;
	query.limit = pageLimit;
	query.offset = 0;

	const returnData: IDataObject[] = [];

	let responseData;

	let itemsReceived = 0;
	let total = 0;
	do {
		responseData = await activeCampaignApiRequest.call(this, method, endpoint, body, { ...query });

		if (responseData === undefined || responseData === null) {
			break;
		}

		let pageItemsCount = 0;
		if (dataKey === undefined) {
			if (Array.isArray(responseData)) {
				returnData.push(...(responseData as IDataObject[]));
				pageItemsCount = responseData.length;
			} else {
				returnData.push(responseData as IDataObject);
				const pageItems = paginationKey ? responseData[paginationKey] : undefined;
				if (Array.isArray(pageItems)) {
					pageItemsCount = pageItems.length;
				} else {
					const appliedLimit = Number(responseData.meta?.page_input?.limit);
					pageItemsCount =
						Number.isFinite(appliedLimit) && appliedLimit > 0 ? appliedLimit : pageLimit;
				}
			}
		} else {
			const pageItems = responseData[dataKey];
			if (Array.isArray(pageItems)) {
				returnData.push(...(pageItems as IDataObject[]));
				pageItemsCount = pageItems.length;
			}
		}

		if (pageItemsCount === 0) {
			break;
		}

		itemsReceived += pageItemsCount;
		query.offset = itemsReceived;
		total = Number(responseData.meta?.total);
	} while (Number.isFinite(total) && total > itemsReceived);

	return returnData;
}

export function activeCampaignDefaultGetAllProperties(
	resource: string,
	operation: string,
): INodeProperties[] {
	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			displayOptions: {
				show: {
					operation: [operation],
					resource: [resource],
				},
			},
			default: false,
			description: 'Whether to return all results or only up to a given limit',
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			displayOptions: {
				show: {
					operation: [operation],
					resource: [resource],
					returnAll: [false],
				},
			},
			typeOptions: {
				minValue: 1,
				maxValue: 500,
			},
			default: 100,
			description: 'Max number of results to return',
		},
		{
			displayName: 'Simplify',
			name: 'simple',
			type: 'boolean',
			displayOptions: {
				show: {
					operation: [operation],
					resource: [resource],
				},
			},
			default: true,
			description: 'Whether to return a simplified version of the response instead of the raw data',
		},
	];
}
