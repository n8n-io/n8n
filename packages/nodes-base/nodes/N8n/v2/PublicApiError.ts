import { isRecord } from '@n8n/utils/is-record';
import { STATUS_CODES } from 'node:http';
import {
	NodeApiError,
	type IExecuteSingleFunctions,
	type IN8nHttpFullResponse,
	type INodeExecutionData,
	type INodePropertyRouting,
	type JsonObject,
} from 'n8n-workflow';

function isJsonObject(value: unknown): value is JsonObject {
	return isRecord(value);
}

function messageOf(body: unknown): string | undefined {
	if (!isRecord(body)) return undefined;

	const { message } = body;
	return typeof message === 'string' && message !== '' ? message : undefined;
}

function isBareStatusText(message: string, statusCode: number): boolean {
	// A bare status text says less than the default status message.
	return message.toLowerCase() === STATUS_CODES[statusCode]?.toLowerCase();
}

function headlineOf(statusCode: number, apiMessage: string | undefined): string | undefined {
	if (apiMessage === undefined) return undefined;

	// A 5xx message describes a server fault the user cannot change.
	if (statusCode >= 500) return undefined;
	if (isBareStatusText(apiMessage, statusCode)) return undefined;

	return apiMessage;
}

function errorResponseOf(body: unknown): JsonObject {
	return isJsonObject(body) ? body : {};
}

export async function throwPublicApiError(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	response: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	if (response.statusCode < 400) return items;

	const apiMessage = messageOf(response.body);
	const headline = headlineOf(response.statusCode, apiMessage);

	throw new NodeApiError(this.getNode(), errorResponseOf(response.body), {
		httpCode: String(response.statusCode),
		message: headline,
	});
}

export const publicApiErrorRouting: INodePropertyRouting = {
	request: { ignoreHttpStatusErrors: true },
	output: { postReceive: [throwPublicApiError] },
};
