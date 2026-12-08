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

function isBareStatusText(message: string, statusCode: number): boolean {
	return message.toLowerCase() === STATUS_CODES[statusCode]?.toLowerCase();
}

function headlineOf(statusCode: number, apiMessage: string | undefined): string | undefined {
	if (apiMessage === undefined || statusCode >= 500 || isBareStatusText(apiMessage, statusCode)) {
		return undefined;
	}

	return apiMessage;
}

export async function throwPublicApiError(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	response: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	const statusCode = response.statusCode;
	if (statusCode < 400) {
		return items;
	}

	const body = isJsonObject(response.body) ? response.body : {};
	const message =
		typeof body.message === 'string' && body.message !== '' ? body.message : undefined;

	const headline = headlineOf(statusCode, message);

	throw new NodeApiError(this.getNode(), body, {
		httpCode: String(statusCode),
		message: headline,
	});
}

export const publicApiErrorRouting: INodePropertyRouting = {
	request: { ignoreHttpStatusErrors: true },
	output: { postReceive: [throwPublicApiError] },
};
