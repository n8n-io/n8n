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

function isPayload(value: unknown): value is IDataObject {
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
		description: 'Send an event to all subscribed clients of an n8n MCP server',
		defaults: { name: 'Send MCP Event' },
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
				description: 'The MCP server in this project that publishes the event',
				hint: 'The list shows only published servers with events in this project',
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
					'The published event to send. Subscribers can filter by the fields that the list shows for each event. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName:
					'All clients subscribed to this event on the selected server receive the payload. Do not include secrets or personal data.',
				name: 'audienceNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Payload',
				name: 'payloadMode',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Custom JSON',
						value: 'json',
						description: 'Send only the fields you specify below',
					},
					{
						name: 'Entire Input Item',
						value: 'item',
						description: 'Send all JSON fields of each input item',
					},
				],
				default: 'json',
			},
			{
				displayName: 'Payload (JSON)',
				name: 'payload',
				type: 'json',
				default: '{}',
				displayOptions: { show: { payloadMode: ['json'] } },
				description: 'The JSON object to send with each event',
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
				const text = filter?.toLowerCase() ?? '';
				return {
					results: servers
						.filter((server) => server.name.toLowerCase().includes(text))
						.map((server) => ({ name: server.name, value: server.id })),
				};
			},
		},
		loadOptions: {
			async getMcpEvents(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const serverId = this.getNodeParameter('server', '', { extractValue: true });
				if (typeof serverId !== 'string' || !serverId) return [];
				const events = (await this.helpers.listMcpEventTypes?.(serverId)) ?? [];
				return events.map(({ name, description }) => ({ name, value: name, description }));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const warnings = new Set<string>();

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			const pairedItem = { item: itemIndex };
			try {
				if (!this.helpers.sendMcpEvent) {
					throw new NodeOperationError(
						this.getNode(),
						'Custom MCP servers are not available on this n8n instance',
						{ itemIndex },
					);
				}
				const serverId = this.getNodeParameter('server', itemIndex, '', {
					extractValue: true,
				}) as string;
				const eventName = this.getNodeParameter('event', itemIndex) as string;
				const mode = this.getNodeParameter('payloadMode', itemIndex, 'json');
				const raw =
					mode === 'item'
						? items[itemIndex].json
						: this.getNodeParameter('payload', itemIndex, '{}');
				const data =
					typeof raw === 'string' ? jsonParse<unknown>(raw, { fallbackValue: null }) : raw;
				if (!isPayload(data)) {
					throw new NodeOperationError(this.getNode(), 'The payload must be a JSON object', {
						itemIndex,
					});
				}
				const sent = await this.helpers.sendMcpEvent({ serverId, eventName, data });
				sent.warnings?.forEach((warning) => warnings.add(warning));
				returnData.push({ json: sent, pairedItem });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem });
					continue;
				}
				if (error instanceof NodeOperationError) throw error;
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}

		if (warnings.size) {
			this.addExecutionHints({
				message: `Subscribers that filter by these fields do not get the event. ${[...warnings].join(' ')}`,
				type: 'warning',
				location: 'outputPane',
			});
		}
		return [returnData];
	}
}
