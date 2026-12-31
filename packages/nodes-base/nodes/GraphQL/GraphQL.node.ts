/* eslint-disable n8n-nodes-base/node-filename-against-convention */
import type {
	IExecuteFunctions,
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
	IRequestOptionsSimplified,
	IRequestOptions,
	IHttpRequestMethods,
} from 'n8n-workflow';
import get from 'lodash/get';
import {
	ExecutionBaseError,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	isSafeObjectProperty,
	jsonParse,
} from 'n8n-workflow';
import { z } from 'zod';

import { getAllowedDomains, getOAuth2AdditionalParameters } from '../HttpRequest/GenericFunctions';

const cursorPaginationSchema = z.object({
	pageInfoPath: z.string().trim().min(1, 'Page Info Path must not be empty'),
	cursorVariableName: z
		.string()
		.trim()
		.min(1, 'Cursor Variable Name must not be empty')
		.regex(
			/^[_A-Za-z][_0-9A-Za-z]*$/,
			'Cursor Variable Name must be a GraphQL variable name without the leading "$", such as "after"',
		)
		.refine(isSafeObjectProperty, 'Cursor Variable Name is not a valid variable name')
		.default('after'),
	maxPages: z.number().int().min(1, 'Max Pages must be 1 or more').default(100),
});

type CursorPagination = z.infer<typeof cursorPaginationSchema>;

function getCursorPagination(
	context: IExecuteFunctions,
	itemIndex: number,
	requestMethod: IHttpRequestMethods,
	requestFormat: string,
): CursorPagination | undefined {
	const settings = context.getNodeParameter('pagination.pagination', itemIndex, null);
	if (settings === null || settings === undefined) return undefined;

	if (requestMethod !== 'POST' || requestFormat !== 'json') {
		throw new NodeOperationError(
			context.getNode(),
			'Pagination works only with the POST method and the JSON request format',
			{ itemIndex },
		);
	}

	const result = cursorPaginationSchema.safeParse(settings);
	if (!result.success) {
		throw new NodeOperationError(
			context.getNode(),
			`Invalid pagination settings: ${result.error.issues.map((issue) => issue.message).join(', ')}`,
			{ itemIndex },
		);
	}
	return result.data;
}

function isPlainObject(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getNextCursor(response: unknown, pageInfoPath: string): string | undefined {
	const pageInfo: unknown = get(response, pageInfoPath);
	if (!isPlainObject(pageInfo) || pageInfo.hasNextPage !== true) return undefined;
	const { endCursor } = pageInfo;
	return typeof endCursor === 'string' && endCursor !== '' ? endCursor : undefined;
}

export class GraphQL implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'GraphQL',
		name: 'graphql',
		// eslint-disable-next-line n8n-nodes-base/node-class-description-icon-not-svg
		icon: 'file:graphql.png',
		group: ['input'],
		version: [1, 1.1],
		description: 'Makes a GraphQL request and returns the received data',
		defaults: {
			name: 'GraphQL',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'httpBasicAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['basicAuth'],
					},
				},
			},
			{
				name: 'httpCustomAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['customAuth'],
					},
				},
			},
			{
				name: 'httpDigestAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['digestAuth'],
					},
				},
			},
			{
				name: 'httpHeaderAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['headerAuth'],
					},
				},
			},
			{
				name: 'httpMultipleHeadersAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['multipleHeadersAuth'],
					},
				},
			},
			{
				name: 'httpQueryAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['queryAuth'],
					},
				},
			},
			{
				name: 'oAuth1Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['oAuth1'],
					},
				},
			},
			{
				name: 'oAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['oAuth2'],
					},
				},
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				noDataExpression: true,
				// eslint-disable-next-line n8n-nodes-base/node-param-options-type-unsorted-items
				options: [
					{
						name: 'Predefined Credential Type',
						value: 'predefinedCredentialType',
						description:
							"We've already implemented auth for many services so that you don't have to set it up manually",
					},
					{
						name: 'Basic Auth',
						value: 'basicAuth',
					},
					{
						name: 'Custom Auth',
						value: 'customAuth',
					},
					{
						name: 'Digest Auth',
						value: 'digestAuth',
					},
					{
						name: 'Header Auth',
						value: 'headerAuth',
					},
					{
						name: 'Multiple Headers Auth',
						value: 'multipleHeadersAuth',
					},
					{
						name: 'None',
						value: 'none',
					},
					{
						name: 'OAuth1',
						value: 'oAuth1',
					},
					{
						name: 'OAuth2',
						value: 'oAuth2',
					},
					{
						name: 'Query Auth',
						value: 'queryAuth',
					},
				],
				default: 'none',
				description: 'The way to authenticate',
			},
			{
				displayName: 'Credential Type',
				name: 'nodeCredentialType',
				type: 'credentialsSelect',
				noDataExpression: true,
				required: true,
				default: '',
				credentialTypes: ['extends:oAuth2Api', 'extends:oAuth1Api', 'has:authenticate'],
				displayOptions: {
					show: {
						authentication: ['predefinedCredentialType'],
					},
				},
			},
			{
				displayName: 'HTTP Request Method',
				name: 'requestMethod',
				type: 'options',
				options: [
					{
						name: 'GET',
						value: 'GET',
					},
					{
						name: 'POST',
						value: 'POST',
					},
				],
				default: 'POST',
				description: 'The underlying HTTP request method to use',
			},
			{
				displayName: 'Endpoint',
				name: 'endpoint',
				type: 'string',
				default: '',
				placeholder: 'http://example.com/graphql',
				description: 'The GraphQL endpoint',
				required: true,
			},
			{
				displayName: 'Ignore SSL Issues (Insecure)',
				name: 'allowUnauthorizedCerts',
				type: 'boolean',
				default: false,
				// eslint-disable-next-line n8n-nodes-base/node-param-description-wrong-for-ignore-ssl-issues
				description:
					'Whether to download the response even if SSL certificate validation is not possible',
			},
			{
				displayName: 'Request Format',
				name: 'requestFormat',
				type: 'options',
				required: true,
				options: [
					{
						name: 'GraphQL (Raw)',
						value: 'graphql',
					},
					{
						name: 'JSON',
						value: 'json',
					},
				],
				displayOptions: {
					show: {
						requestMethod: ['POST'],
						'@version': [1],
					},
				},
				default: 'graphql',
				description: 'The format for the query payload',
			},
			{
				displayName: 'Request Format',
				name: 'requestFormat',
				type: 'options',
				required: true,
				options: [
					{
						name: 'JSON (Recommended)',
						value: 'json',
						description:
							'JSON object with query, variables, and operationName properties. The standard and most widely supported format for GraphQL requests.',
					},
					{
						name: 'GraphQL (Raw)',
						value: 'graphql',
						description:
							'Raw GraphQL query string. Not all servers support this format. Use JSON for better compatibility.',
					},
				],
				displayOptions: {
					show: {
						requestMethod: ['POST'],
						'@version': [{ _cnd: { gte: 1.1 } }],
					},
				},
				default: 'json',
				description: 'The request format for the query payload',
			},
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				description: 'GraphQL query',
				required: true,
				typeOptions: {
					rows: 6,
				},
			},
			{
				displayName: 'Variables',
				name: 'variables',
				type: 'json',
				default: '',
				description: 'Query variables as JSON object',
				displayOptions: {
					show: {
						requestFormat: ['json'],
						requestMethod: ['POST'],
					},
				},
			},
			{
				displayName: 'Operation Name',
				name: 'operationName',
				type: 'string',
				default: '',
				description: 'Name of operation to execute',
				displayOptions: {
					show: {
						requestFormat: ['json'],
						requestMethod: ['POST'],
					},
				},
			},
			{
				displayName: 'Pagination',
				name: 'pagination',
				placeholder: 'Add Pagination',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: false,
				},
				description:
					'Get all pages of a cursor-based (Relay) connection. The node returns one item for each page.',
				default: {},
				displayOptions: {
					show: {
						requestFormat: ['json'],
						requestMethod: ['POST'],
					},
				},
				options: [
					{
						displayName: 'Cursor Pagination',
						name: 'pagination',
						values: [
							{
								displayName: 'Page Info Path',
								name: 'pageInfoPath',
								type: 'string',
								default: '',
								required: true,
								placeholder: 'data.issues.pageInfo',
								description:
									'Dot path to the pageInfo object in the response. The object must contain hasNextPage and endCursor.',
							},
							{
								displayName: 'Cursor Variable Name',
								name: 'cursorVariableName',
								type: 'string',
								default: 'after',
								required: true,
								description:
									'Name of the query variable that gets the endCursor of the previous page',
							},
							{
								displayName: 'Max Pages',
								name: 'maxPages',
								type: 'number',
								typeOptions: {
									minValue: 1,
								},
								default: 100,
								description: 'Maximum number of pages to get',
							},
						],
					},
				],
			},
			{
				displayName: 'Response Format',
				name: 'responseFormat',
				type: 'options',
				options: [
					{
						name: 'JSON',
						value: 'json',
					},
					{
						name: 'String',
						value: 'string',
					},
				],
				default: 'json',
				description: 'The format in which the data gets returned from the URL',
			},
			{
				displayName: 'Response Data Property Name',
				name: 'dataPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						responseFormat: ['string'],
					},
				},
				description: 'Name of the property to which to write the response data',
			},

			// Header Parameters
			{
				displayName: 'Headers',
				name: 'headerParametersUi',
				placeholder: 'Add Header',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				description: 'The headers to send',
				default: {},
				options: [
					{
						name: 'parameter',
						displayName: 'Header',
						values: [
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								description: 'Name of the header',
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								description: 'Value to set for the header',
							},
						],
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		let httpBasicAuth;
		let httpDigestAuth;
		let httpCustomAuth;
		let httpHeaderAuth;
		let httpQueryAuth;
		let oAuth1Api;
		let oAuth2Api;
		let nodeCredentialType;
		let predefinedCredentialData;

		const authentication = this.getNodeParameter('authentication', 0) as string;
		try {
			if (authentication === 'basicAuth') {
				httpBasicAuth = await this.getCredentials('httpBasicAuth');
			} else if (authentication === 'customAuth') {
				httpCustomAuth = await this.getCredentials('httpCustomAuth');
			} else if (authentication === 'digestAuth') {
				httpDigestAuth = await this.getCredentials('httpDigestAuth');
			} else if (authentication === 'headerAuth') {
				httpHeaderAuth = await this.getCredentials('httpHeaderAuth');
			} else if (authentication === 'multipleHeadersAuth') {
				nodeCredentialType = 'httpMultipleHeadersAuth';
				predefinedCredentialData = await this.getCredentials(nodeCredentialType);
			} else if (authentication === 'queryAuth') {
				httpQueryAuth = await this.getCredentials('httpQueryAuth');
			} else if (authentication === 'oAuth1') {
				oAuth1Api = await this.getCredentials('oAuth1Api');
			} else if (authentication === 'oAuth2') {
				oAuth2Api = await this.getCredentials('oAuth2Api');
			} else if (authentication === 'predefinedCredentialType') {
				nodeCredentialType = this.getNodeParameter('nodeCredentialType', 0) as string;
				predefinedCredentialData = await this.getCredentials(nodeCredentialType);
			}
		} catch {}

		let requestOptions: IRequestOptions;

		const returnItems: INodeExecutionData[] = [];
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const requestMethod = this.getNodeParameter(
					'requestMethod',
					itemIndex,
					'POST',
				) as IHttpRequestMethods;
				const endpoint = this.getNodeParameter('endpoint', itemIndex, '') as string;
				const requestFormat = this.getNodeParameter('requestFormat', itemIndex, 'json') as string;
				const responseFormat = this.getNodeParameter('responseFormat', 0) as string;
				const { parameter }: { parameter?: Array<{ name: string; value: string }> } =
					this.getNodeParameter('headerParametersUi', itemIndex, {}) as IDataObject;
				const headerParameters = (parameter || []).reduce(
					(result, item) => ({
						...result,
						[item.name]: item.value,
					}),
					{},
				);

				let allowedDomains: string | undefined;
				if (httpBasicAuth !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), httpBasicAuth);
				} else if (httpCustomAuth !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), httpCustomAuth);
				} else if (httpDigestAuth !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), httpDigestAuth);
				} else if (httpHeaderAuth !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), httpHeaderAuth);
				} else if (httpQueryAuth !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), httpQueryAuth);
				} else if (oAuth1Api !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), oAuth1Api);
				} else if (oAuth2Api !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), oAuth2Api);
				} else if (predefinedCredentialData !== undefined) {
					allowedDomains = getAllowedDomains(this.getNode(), predefinedCredentialData);
				}

				requestOptions = {
					headers: {
						'content-type': `application/${requestFormat}`,
						...headerParameters,
					},
					method: requestMethod,
					uri: endpoint,
					simple: false,
					rejectUnauthorized: !this.getNodeParameter('allowUnauthorizedCerts', itemIndex, false),
					allowedDomains,
				};

				// Add credentials if any are set
				if (httpBasicAuth !== undefined) {
					requestOptions.auth = {
						user: httpBasicAuth.user as string,
						pass: httpBasicAuth.password as string,
					};
				} else if (httpCustomAuth !== undefined) {
					const customAuth = jsonParse<IRequestOptionsSimplified>(
						(httpCustomAuth.json as string) || '{}',
						{ errorMessage: 'Invalid Custom Auth JSON' },
					);
					if (customAuth.headers) {
						requestOptions.headers = { ...requestOptions.headers, ...customAuth.headers };
					}
					if (customAuth.body) {
						requestOptions.body = { ...requestOptions.body, ...customAuth.body };
					}
					if (customAuth.qs) {
						requestOptions.qs = { ...requestOptions.qs, ...customAuth.qs };
					}
				} else if (httpHeaderAuth !== undefined) {
					requestOptions.headers![httpHeaderAuth.name as string] = httpHeaderAuth.value;
				} else if (httpQueryAuth !== undefined) {
					if (!requestOptions.qs) {
						requestOptions.qs = {};
					}
					requestOptions.qs[httpQueryAuth.name as string] = httpQueryAuth.value;
				} else if (httpDigestAuth !== undefined) {
					requestOptions.auth = {
						user: httpDigestAuth.user as string,
						pass: httpDigestAuth.password as string,
						sendImmediately: false,
					};
				}

				const pagination = getCursorPagination(this, itemIndex, requestMethod, requestFormat);
				let paginatedVariables: IDataObject = {};

				const gqlQuery = this.getNodeParameter('query', itemIndex, '') as string;
				if (requestMethod === 'GET') {
					requestOptions.qs = requestOptions.qs ?? {};
					requestOptions.qs.query = gqlQuery;
				}

				if (requestFormat === 'json') {
					const variables = this.getNodeParameter('variables', itemIndex, {});

					let parsedVariables;
					if (typeof variables === 'string') {
						try {
							parsedVariables = JSON.parse(variables || '{}');
						} catch (error) {
							throw new NodeOperationError(
								this.getNode(),
								`Using variables failed:\n${variables}\n\nWith error message:\n${error}`,
								{ itemIndex },
							);
						}
					} else if (typeof variables === 'object' && variables !== null) {
						parsedVariables = variables;
					} else {
						throw new NodeOperationError(
							this.getNode(),
							`Using variables failed:\n${variables}\n\nGraphQL variables should be either an object or a string.`,
							{ itemIndex },
						);
					}

					if (pagination) {
						if (!isPlainObject(parsedVariables)) {
							throw new NodeOperationError(
								this.getNode(),
								'Pagination needs the variables to be a JSON object',
								{ itemIndex },
							);
						}
						paginatedVariables = parsedVariables;
					}

					const jsonBody = {
						...requestOptions.body,
						query: gqlQuery,
						variables: parsedVariables,
						operationName: this.getNodeParameter('operationName', itemIndex, '') as string,
					};

					if (jsonBody.operationName === '') {
						jsonBody.operationName = null;
					}

					requestOptions.json = true;
					requestOptions.body = jsonBody;
				} else {
					requestOptions.body = gqlQuery;
				}

				for (let page = 1; ; page++) {
					let response;
					// Now that the options are all set make the actual http request
					if (oAuth1Api !== undefined) {
						response = await this.helpers.requestOAuth1.call(this, 'oAuth1Api', requestOptions);
					} else if (oAuth2Api !== undefined) {
						response = await this.helpers.requestOAuth2.call(
							this,
							'oAuth2Api',
							{
								...requestOptions,
								// needed for the refresh mechanism to work properly
								resolveWithFullResponse: true,
							},
							{
								tokenType: 'Bearer',
							},
						);
						// since we are using `resolveWithFullResponse: true`, we need to grab the body
						response = response.body;
					} else if (nodeCredentialType !== undefined) {
						const additionalOAuth2Options = getOAuth2AdditionalParameters(nodeCredentialType);
						response = await this.helpers.requestWithAuthentication.call(
							this,
							nodeCredentialType,
							requestOptions,
							additionalOAuth2Options && { oauth2: additionalOAuth2Options },
							itemIndex,
						);
					} else {
						response = await this.helpers.request(requestOptions);
					}
					if (responseFormat !== 'string' && typeof response === 'string') {
						try {
							response = JSON.parse(response);
						} catch (error) {
							throw new NodeOperationError(
								this.getNode(),
								'Response body is not valid JSON. Change "Response Format" to "String"',
								{ itemIndex },
							);
						}
					}

					let nextCursor: string | undefined;
					if (pagination && page < pagination.maxPages) {
						nextCursor = getNextCursor(response, pagination.pageInfoPath);
						if (
							nextCursor !== undefined &&
							nextCursor === paginatedVariables[pagination.cursorVariableName]
						) {
							throw new NodeOperationError(
								this.getNode(),
								`The server returned the same endCursor that was sent ("${nextCursor}"), so the next page would repeat this one`,
								{
									itemIndex,
									description: `Check that the Cursor Variable Name "${pagination.cursorVariableName}" matches the variable that the query uses for the cursor`,
								},
							);
						}
					}

					const outputItems =
						responseFormat === 'string'
							? [{ json: { [this.getNodeParameter('dataPropertyName', 0)]: response } }]
							: this.helpers.returnJsonArray(response as IDataObject);
					returnItems.push(
						...this.helpers.constructExecutionMetaData(outputItems, {
							itemData: { item: itemIndex },
						}),
					);

					// parse error string messages
					if (typeof response === 'string' && response.startsWith('{"errors":')) {
						try {
							const errorResponse = JSON.parse(response) as IDataObject;
							if (Array.isArray(errorResponse.errors)) {
								response = errorResponse;
							}
						} catch (e) {}
					}
					// throw from response object.errors[]
					if (typeof response === 'object' && response.errors) {
						let message = 'Unexpected error';
						if (Array.isArray(response.errors)) {
							message = (response.errors as IDataObject[])
								.map((error) => error.message ?? error)
								.join(', ');
						} else if (typeof response.errors === 'string') {
							message = response.errors;
						}

						throw new NodeApiError(this.getNode(), response.errors as JsonObject, { message });
					}

					if (!pagination || nextCursor === undefined) break;
					paginatedVariables = {
						...paginatedVariables,
						[pagination.cursorVariableName]: nextCursor,
					};
					requestOptions.body = { ...requestOptions.body, variables: paginatedVariables };
				}
			} catch (error) {
				if (!this.continueOnFail()) {
					if (error instanceof ExecutionBaseError) throw error;
					throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
				}

				const errorData = this.helpers.returnJsonArray({
					error: error.message,
				});
				const exectionErrorWithMetaData = this.helpers.constructExecutionMetaData(errorData, {
					itemData: { item: itemIndex },
				});
				returnItems.push(...exectionErrorWithMetaData);
			}
		}
		return [returnItems];
	}
}
