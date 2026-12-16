import type { IDataObject, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';

export async function sendArrayBodyAsJson(
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (Array.isArray(requestOptions.body)) {
		requestOptions.body = JSON.stringify(requestOptions.body);
	}
	return requestOptions;
}

export async function splitArrayResponse(
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	return items.flatMap((item) =>
		Array.isArray(item.json) ? item.json.map((json: IDataObject) => ({ json })) : [item],
	);
}
