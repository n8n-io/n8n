import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	IRequestOptions,
	JsonObject,
	RequestPath,
} from 'n8n-workflow';
import { BINARY_ENCODING, NodeApiError, requestUrl } from 'n8n-workflow';

export async function freshdeskApiRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	resource: RequestPath,

	body: any = {},
	query: IDataObject = {},
	uri?: string,
	option: Pick<IRequestOptions, 'resolveWithFullResponse'> = {},
) {
	const authentication = this.getNodeParameter('authentication', 0);
	const credentialType = authentication === 'oAuth2' ? 'freshdeskOAuth2Api' : 'freshdeskApi';
	const credentials = await this.getCredentials(credentialType);

	let options: Omit<IRequestOptions, 'uri' | 'url' | 'baseURL'> = {
		headers: {
			'Content-Type': 'application/json',
		},
		method,
		body,
		qs: query,
		json: true,
	};
	if (!Object.keys(body as IDataObject).length) {
		delete options.body;
	}
	if (!Object.keys(query).length) {
		delete options.qs;
	}
	options = Object.assign({}, options, option);
	const requestOptions = uri
		? { ...options, uri }
		: {
				...options,
				uri: requestUrl`https://${credentials.domain}.freshdesk.com/api/v2${resource}`,
			};
	try {
		if (credentialType === 'freshdeskOAuth2Api') {
			// Adds the Bearer token and refreshes it when it expires
			return await this.helpers.requestWithAuthentication.call(
				this,
				credentialType,
				requestOptions,
			);
		}

		// Keep the existing API key header so current workflows send the same request
		const apiKey = `${credentials.apiKey}:X`;
		requestOptions.headers = {
			...requestOptions.headers,
			Authorization: Buffer.from(apiKey).toString(BINARY_ENCODING),
		};
		return await this.helpers.request(requestOptions);
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
}

export async function freshdeskApiRequestAllItems(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: RequestPath,

	body: any = {},
	query: IDataObject = {},
) {
	const returnData: IDataObject[] = [];

	let responseData;
	let uri: string | undefined;
	query.per_page = 100;
	do {
		responseData = await freshdeskApiRequest.call(this, method, endpoint, body, query, uri, {
			resolveWithFullResponse: true,
		});
		if (responseData.headers.link) {
			uri = responseData.headers.link.split(';')[0].replace('<', '').replace('>', '');
		}
		returnData.push.apply(returnData, responseData.body as IDataObject[]);
	} while (responseData.headers.link?.includes('rel="next"'));
	return returnData;
}

export function validateJSON(json: string | undefined): any {
	let result;
	try {
		result = JSON.parse(json!);
	} catch (exception) {
		result = [];
	}
	return result;
}

export function capitalize(s: string): string {
	if (typeof s !== 'string') return '';
	return s.charAt(0).toUpperCase() + s.slice(1);
}
