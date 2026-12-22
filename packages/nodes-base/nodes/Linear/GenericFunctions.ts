import get from 'lodash/get';
import { DateTime } from 'luxon';
import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IHookFunctions,
	IWebhookFunctions,
	IHttpRequestOptions,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import { query } from './Queries';

type LinearError = { message?: string; extensions?: { userPresentableMessage?: string } };

export function getCredentialType(authenticationMethod: string): string {
	if (authenticationMethod === 'apiToken') return 'linearApi';
	if (authenticationMethod === 'clientCredentials') return 'linearClientCredentialsOAuth2Api';
	return 'linearOAuth2Api';
}

export async function linearApiRequest(
	this: IExecuteFunctions | IWebhookFunctions | IHookFunctions | ILoadOptionsFunctions,

	body: IDataObject = {},
	option: IDataObject = {},
): Promise<IDataObject> {
	const endpoint = 'https://api.linear.app/graphql';
	const authenticationMethod = this.getNodeParameter('authentication', 0, 'apiToken') as string;

	let options: IHttpRequestOptions = {
		headers: {
			'Content-Type': 'application/json',
		},
		method: 'POST',
		body,
		url: endpoint,
		json: true,
	};
	options = Object.assign({}, options, option);
	try {
		const response = await this.helpers.httpRequestWithAuthentication.call(
			this,
			getCredentialType(authenticationMethod),
			options,
		);

		if (response?.errors) {
			throw new NodeApiError(this.getNode(), response.errors, {
				message: response.errors[0].message ?? 'Unknown API Error',
			});
		}

		return response as IDataObject;
	} catch (error) {
		const errorResponse = get(error, 'errorResponse') as LinearError[] | undefined;
		const contextErrors = get(error, 'context.data.errors') as LinearError[] | undefined;

		throw new NodeApiError(
			this.getNode(),
			{},
			{
				message:
					errorResponse?.[0]?.message ||
					contextErrors?.[0]?.message ||
					(get(error, 'message') as string | undefined) ||
					'Unknown API error',
				description:
					errorResponse?.[0]?.extensions?.userPresentableMessage ||
					contextErrors?.[0]?.extensions?.userPresentableMessage,
			},
		);
	}
}

export function capitalizeFirstLetter(data: string) {
	return data.charAt(0).toUpperCase() + data.slice(1);
}

export async function linearApiRequestAllItems(
	this: IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions,
	propertyName: string,
	body: IDataObject & { variables: IDataObject } = { variables: {} },
	limit?: number,
	pageSize = 50,
): Promise<IDataObject[]> {
	const returnData: IDataObject[] = [];

	const variables: IDataObject = {
		...body.variables,
		first: limit && limit < pageSize ? limit : pageSize,
		after: null,
	};
	const requestBody = { ...body, variables };

	let responseData;

	const propertyPath = propertyName.split('.');
	const nodesPath = [...propertyPath, 'nodes'];
	const endCursorPath = [...propertyPath, 'pageInfo', 'endCursor'];
	const hasNextPagePath = [...propertyPath, 'pageInfo', 'hasNextPage'];

	do {
		responseData = await linearApiRequest.call(this, requestBody);
		const nodes = get(responseData, nodesPath) as IDataObject[];
		returnData.push(...nodes);
		requestBody.variables.after = get(responseData, endCursorPath);
		// Version 1 returns the complete last page, so it can return more items than the limit
		if (limit && returnData.length >= limit) {
			return returnData;
		}
	} while (get(responseData, hasNextPagePath));

	return returnData;
}

export async function validateCredentials(
	this: ICredentialTestFunctions,
	decryptedCredentials: ICredentialDataDecryptedObject,
): Promise<IDataObject> {
	const credentials = decryptedCredentials;

	const options: IHttpRequestOptions = {
		headers: {
			'Content-Type': 'application/json',
			Authorization: credentials.apiKey as string,
		},
		method: 'POST',
		body: {
			query: query.getIssues(),
			variables: {
				first: 1,
			},
		},
		url: 'https://api.linear.app/graphql',
		json: true,
	};

	return (await this.helpers.request(options)) as IDataObject;
}

export const sort = (a: { name: string }, b: { name: string }) => {
	if (a.name.toLocaleLowerCase() < b.name.toLocaleLowerCase()) {
		return -1;
	}
	if (a.name.toLocaleLowerCase() > b.name.toLocaleLowerCase()) {
		return 1;
	}
	return 0;
};

/**
 * Linear's `TimelessDate` scalar expects `YYYY-MM-DD`. The dateTime control and
 * expressions can give a full ISO timestamp, which the API rejects.
 */
export function normalizeTimelessDates(
	fields: IDataObject,
	keys = ['dueDate', 'targetDate'],
): void {
	for (const key of keys) {
		const value: unknown = fields[key];
		if (typeof value === 'string' && value !== '') {
			fields[key] = value.slice(0, 10);
		} else if (value instanceof Date || DateTime.isDateTime(value)) {
			// A JS Date comes from an expression. When n8n resolves expressions, it sets the
			// default zone to the workflow time zone.
			const date = value instanceof Date ? DateTime.fromJSDate(value) : value;
			// Leave out an invalid date. null would clear the date on update.
			if (date.isValid) fields[key] = date.toISODate();
			else delete fields[key];
		}
	}
}
