import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IRequestOptions,
	JsonObject,
	WithRequestTarget,
} from 'n8n-workflow';
import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	decodePathValue,
	getCredentialAllowedDomains,
	requestPath,
	requestUrl,
} from 'n8n-workflow';

const HOST_URL_OPTIONS = [
	{ name: 'Default', value: 'graph.facebook.com' },
	{ name: 'Video Uploads', value: 'graph-video.facebook.com' },
];

export class FacebookGraphApi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Facebook Graph API',
		name: 'facebookGraphApi',
		icon: 'file:facebook.svg',
		group: ['transform'],
		version: [1, 1.1],
		defaultVersion: 1.1,
		description: 'Interacts with Facebook using the Graph API',
		defaults: {
			name: 'Facebook Graph API',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'facebookGraphApi',
				required: true,
				displayOptions: {
					show: {
						authType: ['accessToken'],
					},
				},
			},
			{
				name: 'facebookGraphApiOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authType: ['oAuth2'],
					},
				},
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authType',
				type: 'options',
				options: [
					{
						name: 'Access Token',
						value: 'accessToken',
					},
					{
						name: 'OAuth2',
						value: 'oAuth2',
					},
				],
				default: 'accessToken',
				description: 'The authentication method to use',
			},
			{
				displayName: 'Host URL',
				name: 'hostUrl',
				type: 'options',
				options: HOST_URL_OPTIONS,
				default: 'graph.facebook.com',
				description:
					'The Host URL of the request. Almost all requests are passed to the graph.facebook.com host URL. The single exception is video uploads, which use graph-video.facebook.com.',
				required: true,
			},
			{
				displayName: 'HTTP Request Method',
				name: 'httpRequestMethod',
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
					{
						name: 'DELETE',
						value: 'DELETE',
					},
				],
				default: 'GET',
				description: 'The HTTP Method to be used for the request',
				required: true,
			},
			{
				displayName: 'Graph API Version',
				name: 'graphApiVersion',
				type: 'options',
				options: [
					{
						name: 'Default',
						value: '',
					},
					{
						name: 'v25.0',
						value: 'v25.0',
					},
					{
						name: 'v24.0',
						value: 'v24.0',
					},
					{
						name: 'v23.0',
						value: 'v23.0',
					},
					{
						name: 'v22.0',
						value: 'v22.0',
					},
					{
						name: 'v21.0',
						value: 'v21.0',
					},
					{
						name: 'v20.0',
						value: 'v20.0',
					},
					{
						name: 'v19.0',
						value: 'v19.0',
					},
					{
						name: 'v18.0',
						value: 'v18.0',
					},
					{
						name: 'v17.0',
						value: 'v17.0',
					},
					{
						name: 'v16.0',
						value: 'v16.0',
					},
					{
						name: 'v15.0',
						value: 'v15.0',
					},
					{
						name: 'v14.0',
						value: 'v14.0',
					},
					{
						name: 'v13.0',
						value: 'v13.0',
					},
					{
						name: 'v12.0',
						value: 'v12.0',
					},
					{
						name: 'v11.0',
						value: 'v11.0',
					},
					{
						name: 'v10.0',
						value: 'v10.0',
					},
					{
						name: 'v9.0',
						value: 'v9.0',
					},
					{
						name: 'v8.0',
						value: 'v8.0',
					},
					{
						name: 'v7.0',
						value: 'v7.0',
					},
					{
						name: 'v6.0',
						value: 'v6.0',
					},
					{
						name: 'v5.0',
						value: 'v5.0',
					},
					{
						name: 'v4.0',
						value: 'v4.0',
					},
					{
						name: 'v3.3',
						value: 'v3.3',
					},
					{
						name: 'v3.2',
						value: 'v3.2',
					},
					{
						name: 'v3.1',
						value: 'v3.1',
					},
					{
						name: 'v3.0',
						value: 'v3.0',
					},
				],
				default: '',
				description: 'The version of the Graph API to be used in the request',
				required: true,
			},
			{
				displayName: 'Node',
				name: 'node',
				type: 'string',
				default: '',
				description:
					'The node on which to operate. A node is an individual object with a unique ID. For example, there are many User node objects, each with a unique ID representing a person on Facebook.',
				placeholder: 'me',
				required: true,
			},
			{
				displayName: 'Edge',
				name: 'edge',
				type: 'string',
				default: '',
				description:
					'Edge of the node on which to operate. Edges represent collections of objects which are attached to the node.',
				placeholder: 'videos',
			},
			{
				displayName: 'Ignore SSL Issues (Insecure)',
				name: 'allowUnauthorizedCerts',
				type: 'boolean',
				default: false,
				description: 'Whether to connect even if SSL certificate validation is not possible',
			},
			{
				displayName: 'Send Binary File',
				name: 'sendBinaryData',
				type: 'boolean',
				displayOptions: {
					show: {
						httpRequestMethod: ['POST', 'PUT'],
					},
				},
				default: false,
				required: true,
				hint: 'Page <code>/photos</code> and <code>/videos</code> edges accept binary uploads. Instagram container endpoints (e.g. <code>/media</code>) require <code>image_url</code> or <code>video_url</code> as Query Parameters instead.',
				description: 'Whether to upload binary data as multipart/form-data',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: '',
				placeholder: 'file:data',
				displayOptions: {
					hide: {
						sendBinaryData: [false],
					},
					show: {
						httpRequestMethod: ['POST', 'PUT'],
					},
				},
				hint: 'The name of the input binary field containing the file to be uploaded',
				description:
					'For Form-Data Multipart, multiple files can be provided in the format: <code>sendKey1:binaryProperty1,sendKey2:binaryProperty2</code>',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Fields',
						name: 'fields',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						typeOptions: {
							multipleValues: true,
						},
						displayOptions: {
							show: {
								'/httpRequestMethod': ['GET'],
							},
						},
						description: 'The list of fields to request in the GET request',
						default: {},
						options: [
							{
								name: 'field',
								displayName: 'Field',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										description: 'Name of the field',
									},
								],
							},
						],
					},
					{
						displayName: 'Query Parameters',
						name: 'queryParameters',
						placeholder: 'Add Parameter',
						type: 'fixedCollection',
						typeOptions: {
							multipleValues: true,
						},
						description: 'The query parameters to send',
						default: {},
						options: [
							{
								name: 'parameter',
								displayName: 'Parameter',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										description: 'Name of the parameter',
									},
									{
										displayName: 'Value',
										name: 'value',
										type: 'string',
										default: '',
										description: 'Value of the parameter',
									},
								],
							},
						],
					},
					{
						displayName: 'Query Parameters JSON',
						name: 'queryParametersJson',
						type: 'json',
						default: '{}',
						placeholder: '{"field_name": "field_value"}',
						description: 'The query parameters to send, defined as a JSON object',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const toPathValue = (value: string) =>
			this.getNode().typeVersion < 1.1 ? decodePathValue(value) : value;

		let response: any;
		const returnItems: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			const authType = this.getNodeParameter('authType', itemIndex, 'accessToken') as string;
			const qs: IDataObject = {};

			const credentialName =
				authType === 'oAuth2' ? 'facebookGraphApiOAuth2Api' : 'facebookGraphApi';
			const credentialData = await this.getCredentials(credentialName);

			let graphApiAccessToken: string | undefined;
			if (authType === 'accessToken') {
				graphApiAccessToken = credentialData.accessToken as string;
				qs.access_token = graphApiAccessToken;
			}
			// OAuth2: token is injected automatically via requestWithAuthentication

			const hostUrl = this.getNodeParameter('hostUrl', itemIndex) as string;
			const httpRequestMethod = this.getNodeParameter(
				'httpRequestMethod',
				itemIndex,
			) as IHttpRequestMethods;
			const graphApiVersion = this.getNodeParameter('graphApiVersion', itemIndex) as string;
			const node = String(this.getNodeParameter('node', itemIndex));
			const edge = String(this.getNodeParameter('edge', itemIndex) ?? '');
			const options = this.getNodeParameter('options', itemIndex, {});

			// The Host URL check before the request rejects every other host, in all credential
			// modes. The credential setting then only limits where redirects can go.
			const isBuiltInHost = HOST_URL_OPTIONS.some((option) => option.value === hostUrl);
			let allowedDomains: string | undefined;
			if (isBuiltInHost) {
				allowedDomains = getCredentialAllowedDomains({
					node: this.getNode(),
					credentialData,
					surface: 'Facebook Graph API',
					credentialOwnedSurface: true,
					nodeEndpointUrl: `https://${hostUrl}/`,
				});
				// "None" returns no list for a built-in host. Keep its redirects on the built-in hosts.
				if (allowedDomains === undefined && credentialData.allowedHttpRequestDomains === 'none') {
					allowedDomains = HOST_URL_OPTIONS.map((option) => option.value).join(', ');
				}
			}

			const requestOptions: Omit<IRequestOptions, 'uri' | 'url' | 'baseURL'> = {
				headers: {
					accept: 'application/json,text/*;q=0.99',
				},
				method: httpRequestMethod,
				json: true,
				gzip: true,
				rejectUnauthorized: !this.getNodeParameter('allowUnauthorizedCerts', itemIndex, false),
				// Also checks each redirect hop
				allowedDomains,
			};

			if (options !== undefined) {
				// Build fields query parameter as a comma separated list
				if (options.fields !== undefined) {
					const fields = options.fields as IDataObject;
					if (fields.field !== undefined) {
						const fieldsCsv = (fields.field as IDataObject[]).map((field) => field.name).join(',');
						qs.fields = fieldsCsv;
					}
				}

				// Add the query parameters defined in the UI
				if (options.queryParameters !== undefined) {
					const queryParameters = options.queryParameters as IDataObject;

					if (queryParameters.parameter !== undefined) {
						for (const queryParameter of queryParameters.parameter as IDataObject[]) {
							qs[queryParameter.name as string] = queryParameter.value;
						}
					}
				}

				requestOptions.qs = qs;

				// Add the query parameters defined as a JSON object
				if (options.queryParametersJson) {
					let queryParametersJsonObj = {};
					try {
						queryParametersJsonObj = JSON.parse(options.queryParametersJson as string);
					} catch {
						/* Do nothing, at least for now */
					}
					requestOptions.qs = {
						...qs,
						...queryParametersJsonObj,
					};
				}
			}

			const sendBinaryData = this.getNodeParameter('sendBinaryData', itemIndex, false) as boolean;
			if (sendBinaryData) {
				const binaryPropertyNameFull = this.getNodeParameter('binaryPropertyName', itemIndex);

				let propertyName = 'file';
				let binaryPropertyName = binaryPropertyNameFull;
				if (binaryPropertyNameFull.includes(':')) {
					const binaryPropertyNameParts = binaryPropertyNameFull.split(':');
					propertyName = binaryPropertyNameParts[0];
					binaryPropertyName = binaryPropertyNameParts[1];
				}

				const binaryData = this.helpers.assertBinaryData(itemIndex, binaryPropertyName);
				const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(
					itemIndex,
					binaryPropertyName,
				);
				requestOptions.formData = {
					[propertyName]: {
						value: binaryDataBuffer,
						options: {
							filename: binaryData.fileName,
							contentType: binaryData.mimeType,
						},
					},
				};
			}

			try {
				if (!isBuiltInHost) {
					throw new NodeOperationError(
						this.getNode(),
						`The Host URL "${hostUrl}" is not supported`,
						{ itemIndex },
					);
				}
				const base = graphApiVersion !== '' ? requestPath`/${graphApiVersion}` : requestPath``;
				let path = node
					.split('/')
					.reduce(
						(parent, part) =>
							part ? requestPath`${parent}/${toPathValue(part)}` : requestPath`${parent}/`,
						base,
					);
				if (edge) {
					path = requestPath`${path}/${toPathValue(edge)}`;
				}
				const request: WithRequestTarget<IRequestOptions, 'uri'> = {
					...requestOptions,
					uri: requestUrl`https://${hostUrl}${path}`,
				};
				// Now that the options are all set make the actual http request
				if (authType === 'oAuth2') {
					response = await this.helpers.requestWithAuthentication.call(
						this,
						'facebookGraphApiOAuth2Api',
						request,
					);
				} else {
					response = await this.helpers.request(request);
				}
			} catch (error) {
				const apiError = new NodeApiError(this.getNode(), error as JsonObject);
				if (!this.continueOnFail()) {
					throw apiError;
				}

				let errorItem;
				if (error.response !== undefined) {
					// Since this is a Graph API node and we already know the request was
					// not successful, we'll go straight to the error details.
					const graphApiErrors = error.response.body?.error ?? {};

					errorItem = {
						statusCode: error.statusCode,
						...graphApiErrors,
						headers: error.response.headers,
					};
				} else {
					// Unknown Graph API response, we'll dump everything in the response item
					errorItem = error;
				}
				// Attach the error and pairedItem so the engine can route this item to
				// the error output when "Continue (using error output)" is selected.
				returnItems.push({
					json: { ...errorItem },
					error: apiError,
					pairedItem: { item: itemIndex },
				});

				continue;
			}

			if (typeof response === 'string') {
				const invalidJsonError = new NodeOperationError(
					this.getNode(),
					'Response body is not valid JSON.',
					{ itemIndex },
				);
				if (!this.continueOnFail()) {
					throw invalidJsonError;
				}

				returnItems.push({
					json: { message: response },
					error: invalidJsonError,
					pairedItem: { item: itemIndex },
				});
				continue;
			}

			returnItems.push({ json: response, pairedItem: { item: itemIndex } });
		}

		return [returnItems];
	}
}
