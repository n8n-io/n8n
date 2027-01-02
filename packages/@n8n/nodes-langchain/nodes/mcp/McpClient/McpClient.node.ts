import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
	IBinaryKeyData,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	NodeExecutionWithMetadata,
} from 'n8n-workflow';
import {
	jsonParse,
	NodeConnectionTypes,
	NodeOperationError,
	throwIfExecutionCancelled,
} from 'n8n-workflow';
import { ZodError } from 'zod/v3';
import { prettifyError } from 'zod/v4/core';

import * as listSearch from './listSearch';
import * as resourceMapping from './resourceMapping';
import { credentials, transportSelect } from '../shared/descriptions';
import type { McpAuthenticationOption, McpServerTransport } from '../shared/types';
import {
	connectMcpClientForCredential,
	getMcpHttpErrorMessage,
	isStructuredContent,
	mapToNodeOperationError,
} from '../shared/utils';

export class McpClient implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'MCP Client',
		description: 'Standalone MCP Client',
		name: 'mcpClient',
		icon: {
			light: 'file:../mcp.svg',
			dark: 'file:../mcp.dark.svg',
		},
		group: ['transform'],
		version: [1, 1.1],
		defaultVersion: 1.1,
		defaults: {
			name: 'MCP Client',
		},
		credentials,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			transportSelect({
				defaultOption: 'httpStreamable',
			}),
			{
				displayName: 'MCP Endpoint URL',
				name: 'endpointUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. https://my-mcp-server.ai/mcp',
				required: true,
				description: 'The URL of the MCP server to connect to',
			},
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{
						name: 'Bearer Auth',
						value: 'bearerAuth',
					},
					{
						name: 'Generic OAuth2 API',
						value: 'oAuth2Api',
						description:
							'Use a generic OAuth2 API credential. It has no Resource URL field. If your server needs one, use MCP OAuth2.',
					},
					{
						name: 'Header Auth',
						value: 'headerAuth',
					},
					{
						name: 'MCP OAuth2',
						value: 'mcpOAuth2Api',
					},
					{
						name: 'Multiple Headers Auth',
						value: 'multipleHeadersAuth',
					},
					{
						name: 'None',
						value: 'none',
					},
				],
				default: 'none',
				description: 'The way to authenticate with your endpoint',
			},
			{
				displayName: 'Credentials',
				name: 'credentials',
				type: 'credentials',
				default: '',
				displayOptions: {
					show: {
						authentication: [
							'headerAuth',
							'bearerAuth',
							'mcpOAuth2Api',
							'oAuth2Api',
							'multipleHeadersAuth',
						],
					},
				},
			},
			{
				displayName: 'Tool',
				name: 'tool',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'The tool to use',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'getTools',
							searchable: true,
							skipCredentialsCheckInRLC: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
					},
				],
			},
			{
				displayName: 'Input Mode',
				name: 'inputMode',
				type: 'options',
				default: 'manual',
				noDataExpression: true,
				options: [
					{
						name: 'Manual',
						value: 'manual',
						description: 'Manually specify the input data for each tool parameter',
					},
					{
						name: 'JSON',
						value: 'json',
						description: 'Specify the input data as a JSON object',
					},
				],
			},
			{
				displayName: 'Parameters',
				name: 'parameters',
				type: 'resourceMapper',
				default: {
					mappingMode: 'defineBelow',
					value: null,
				},
				noDataExpression: true,
				required: true,
				typeOptions: {
					loadOptionsDependsOn: ['tool.value'],
					resourceMapper: {
						resourceMapperMethod: 'getToolParameters',
						hideNoDataError: true,
						addAllFields: false,
						supportAutoMap: false,
						mode: 'add',
						fieldWords: {
							singular: 'parameter',
							plural: 'parameters',
						},
					},
				},
				displayOptions: {
					show: {
						inputMode: ['manual'],
					},
				},
			},
			{
				displayName: 'JSON',
				name: 'jsonInput',
				type: 'json',
				typeOptions: {
					rows: 5,
				},
				default: '{\n  "my_field_1": "value",\n  "my_field_2": 1\n}\n',
				validateType: 'object',
				displayOptions: {
					show: {
						inputMode: ['json'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				placeholder: 'Add Option',
				description: 'Additional options to add',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Convert to Binary',
						name: 'convertToBinary',
						type: 'boolean',
						default: true,
						description:
							'Whether to convert images and audio to binary data. If false, images and audio will be returned as base64 encoded strings.',
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						type: 'number',
						typeOptions: {
							minValue: 1,
						},
						default: 60000,
						description: 'Time in ms to wait for tool calls to finish',
					},
				],
			},
		],
	};

	methods = {
		listSearch,
		resourceMapping,
	};

	async execute(
		this: IExecuteFunctions,
	): Promise<INodeExecutionData[][] | NodeExecutionWithMetadata[][] | null> {
		const authentication = this.getNodeParameter('authentication', 0) as McpAuthenticationOption;
		const serverTransport = this.getNodeParameter('serverTransport', 0) as McpServerTransport;
		const endpointUrl = this.getNodeParameter('endpointUrl', 0) as string;
		const node = this.getNode();
		const signal = this.getExecutionCancelSignal();
		const client = await connectMcpClientForCredential(this, {
			authentication,
			serverTransport,
			endpointUrl,
			surface: 'MCP Client',
			signal,
		});
		if (!client.ok) {
			throw mapToNodeOperationError(node, client.error);
		}

		try {
			const inputMode = this.getNodeParameter('inputMode', 0, 'manual') as 'manual' | 'json';
			const items = this.getInputData();
			const returnData: INodeExecutionData[] = [];
			for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
				throwIfExecutionCancelled(this);
				try {
					const tool = this.getNodeParameter('tool.value', itemIndex) as string;
					const options = this.getNodeParameter('options', itemIndex);
					let parameters: IDataObject = {};
					if (inputMode === 'manual') {
						parameters = this.getNodeParameter('parameters.value', itemIndex) as IDataObject;
					} else {
						parameters = this.getNodeParameter('jsonInput', itemIndex) as IDataObject;
					}

					// The SDK keeps abort listeners after a call resolves. Only cancel the pending request.
					const call = signal ? new AbortController() : undefined;
					const cancel = () => call?.abort(signal?.reason);
					signal?.addEventListener('abort', cancel, { once: true });
					let result: CallToolResult;
					try {
						result = (await client.result.callTool(
							{ name: tool, arguments: parameters },
							undefined,
							{
								timeout: options.timeout ? Number(options.timeout) : undefined,
								signal: call?.signal,
							},
						)) as CallToolResult;
					} finally {
						signal?.removeEventListener('abort', cancel);
					}

					if (node.typeVersion >= 1.1 && result.isError) {
						const textContent = result.content.find((item) => item.type === 'text');
						const errorMessage =
							textContent && 'text' in textContent
								? textContent.text
								: `Tool "${tool}" returned an error`;
						const serverMessage = `MCP server returned an error for tool "${tool}"`;
						const description = `${errorMessage}\n\nCheck the tool parameters and permissions on the MCP server. If you use OAuth2, check that the credential has the required scopes for this operation.`;
						const continueOnFail = this.continueOnFail();
						throw new NodeOperationError(node, errorMessage, {
							itemIndex,
							// Keep the message used by existing continue-on-fail expressions.
							message: continueOnFail ? errorMessage : serverMessage,
							description: continueOnFail ? `${serverMessage}\n\n${description}` : description,
						});
					}

					let binaryIndex = 0;
					const binary: IBinaryKeyData = {};
					const content: IDataObject[] = [];
					const convertToBinary = options.convertToBinary ?? true;
					for (const contentItem of result.content) {
						if (contentItem.type === 'text') {
							content.push({
								...contentItem,
								text: jsonParse(contentItem.text, { fallbackValue: contentItem.text }),
							});
							continue;
						}

						if (convertToBinary && (contentItem.type === 'image' || contentItem.type === 'audio')) {
							binary[`data_${binaryIndex}`] = await this.helpers.prepareBinaryData(
								Buffer.from(contentItem.data, 'base64'),
								undefined,
								contentItem.mimeType,
							);
							binaryIndex++;
							continue;
						}

						content.push(contentItem as IDataObject);
					}

					const outputJson: IDataObject = {};
					if (isStructuredContent(result.structuredContent)) {
						outputJson.structuredContent = { ...result.structuredContent };
					}
					if (content.length > 0) {
						outputJson.content = content;
					}

					returnData.push({
						json: outputJson,
						binary: Object.keys(binary).length > 0 ? binary : undefined,
						pairedItem: {
							item: itemIndex,
						},
					});
				} catch (e) {
					throwIfExecutionCancelled(this);
					const errorMessage =
						getMcpHttpErrorMessage(e) ??
						(e instanceof ZodError ? prettifyError(e) : e instanceof Error ? e.message : String(e));
					if (this.continueOnFail()) {
						returnData.push({
							json: {
								error: {
									message: errorMessage,
									description: e instanceof NodeOperationError ? e.description : undefined,
									issues: e instanceof ZodError ? e.issues : undefined,
								},
							},
							pairedItem: {
								item: itemIndex,
							},
						});
						continue;
					}

					if (e instanceof NodeOperationError) {
						throw e;
					}

					throw new NodeOperationError(node, errorMessage, {
						itemIndex,
					});
				}
			}

			return [returnData];
		} finally {
			await client.result.close();
		}
	}
}
