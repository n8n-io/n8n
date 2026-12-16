import {
	jsonParse,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INodeExecutionData,
	type INodeListSearchResult,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

const MODULE_OFF_MESSAGE = 'Custom MCP servers are not available on this n8n instance';

function isObject(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class SendMcpEvent implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Send MCP Event',
		name: 'sendMcpEvent',
		icon: { light: 'file:mcp.svg', dark: 'file:mcp.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["event"] }}',
		description: 'Send an event to the AI clients that are subscribed to an MCP server of n8n',
		defaults: {
			name: 'Send MCP Event',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: 'MCP Server',
				name: 'server',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'The MCP server of this project that has the event',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchMcpServers',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 0198c0de-7a1b-7c3d-9e4f-0a1b2c3d4e5f',
					},
				],
			},
			{
				displayName: 'Event Name or ID',
				name: 'event',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getMcpEvents',
					loadOptionsDependsOn: ['server.value'],
				},
				default: '',
				required: true,
				description:
					'The event of the server to send. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Payload',
				name: 'payloadMode',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Input Item',
						value: 'item',
						description: 'Send the JSON of each input item as the payload',
					},
					{
						name: 'Define Below',
						value: 'json',
						description: 'Write the payload as JSON',
					},
				],
				default: 'item',
			},
			{
				displayName: 'Payload (JSON)',
				name: 'payload',
				type: 'json',
				default: '{}',
				displayOptions: { show: { payloadMode: ['json'] } },
				description:
					'The facts that identify the event. Keep the payload small. AI clients get the details with a tool of the server.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Event ID',
						name: 'eventId',
						type: 'string',
						default: '',
						description:
							'The ID of the event in the system that it came from. AI clients drop an event that has the same ID as an earlier one.',
					},
					{
						displayName: 'Recipients',
						name: 'recipients',
						type: 'string',
						default: '',
						placeholder: 'e.g. nathan@example.com, ada@example.com',
						description:
							'The emails of the n8n users who get the event, separated by commas. Leave empty to send the event to every subscriber.',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchMcpServers(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const servers = (await this.helpers.listMcpEventServers?.()) ?? [];
				const text = filter?.toLowerCase();
				return {
					results: servers
						.filter((server) => !text || server.name.toLowerCase().includes(text))
						.map((server) => ({ name: server.name, value: server.id })),
				};
			},
		},
		loadOptions: {
			async getMcpEvents(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const serverId = this.getNodeParameter('server', '', { extractValue: true });
				if (typeof serverId !== 'string' || serverId === '') return [];
				const events = (await this.helpers.listMcpEventTypes?.(serverId)) ?? [];
				return events.map((event) => ({
					name: event.name,
					value: event.name,
					...(event.description && { description: event.description }),
				}));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				if (!this.helpers.sendMcpEvent) {
					throw new NodeOperationError(this.getNode(), MODULE_OFF_MESSAGE, { itemIndex });
				}
				const serverId = this.getNodeParameter('server', itemIndex, '', {
					extractValue: true,
				}) as string;
				const eventName = this.getNodeParameter('event', itemIndex) as string;
				const payloadMode = this.getNodeParameter('payloadMode', itemIndex, 'item') as string;
				const options = this.getNodeParameter('options', itemIndex, {}) as {
					eventId?: string;
					recipients?: string;
				};

				let data: IDataObject;
				if (payloadMode === 'json') {
					const raw = this.getNodeParameter('payload', itemIndex, '{}');
					const parsed = typeof raw === 'string' ? jsonParse<unknown>(raw || '{}') : raw;
					if (!isObject(parsed)) {
						throw new NodeOperationError(this.getNode(), 'The payload must be a JSON object', {
							itemIndex,
						});
					}
					data = parsed;
				} else {
					data = items[itemIndex].json;
				}

				const sent = await this.helpers.sendMcpEvent({
					serverId,
					eventName,
					data,
					eventId: options.eventId || undefined,
					recipients: (options.recipients ?? '')
						.split(',')
						.map((recipient) => recipient.trim())
						.filter(Boolean),
				});
				returnData.push({
					json: { sent: true, event: sent.eventName, eventId: sent.eventId },
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { sent: false, error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				if (error instanceof NodeOperationError) throw error;
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}

		return [returnData];
	}
}
