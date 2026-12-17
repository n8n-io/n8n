import {
	getNodeParameters,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INode,
	type INodeParameters,
	type McpEventFunctions,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { SendMcpEvent } from '../SendMcpEvent.node';

const node = new SendMcpEvent();

function setup(values: INodeParameters = {}) {
	const parameters = getNodeParameters(
		node.description.properties,
		values,
		true,
		false,
		{ typeVersion: 1 },
		node.description,
	);
	const sendMcpEvent = vi.fn<NonNullable<McpEventFunctions['sendMcpEvent']>>().mockResolvedValue({
		eventId: 'event-1',
		eventName: 'order.created',
		serverId: 'server-1',
	});
	const context = mock<IExecuteFunctions>({ helpers: mock({ sendMcpEvent }) });
	context.getNode.mockReturnValue(mock<INode>({ name: 'Send MCP Event', typeVersion: 1 }));
	context.getInputData.mockReturnValue([{ json: { privateNote: 'internal' } }]);
	context.getNodeParameter.mockImplementation((name, _index, fallback, options) => {
		if (name === 'server' && options?.extractValue) return 'server-1';
		if (name === 'event') return 'order.created';
		return parameters?.[name] ?? fallback;
	});
	return { context, sendMcpEvent };
}

describe('Send MCP Event', () => {
	it('filters servers by name without matching case', async () => {
		const context = mock<ILoadOptionsFunctions>({
			helpers: mock({
				listMcpEventServers: async () => [
					{ id: 'server-1', name: 'Orders' },
					{ id: 'server-2', name: 'Shipping' },
				],
			}),
		});

		const result = await node.methods.listSearch.searchMcpServers.call(context, 'ord');

		expect(result).toEqual({ results: [{ name: 'Orders', value: 'server-1' }] });
	});

	it('shows published event names and descriptions for the selected server', async () => {
		const context = mock<ILoadOptionsFunctions>({
			helpers: mock({
				listMcpEventTypes: async (serverId: string) =>
					serverId === 'server-1' ? [{ name: 'order.created', description: 'New order' }] : [],
			}),
		});
		context.getNodeParameter.mockReturnValue('server-1');

		const result = await node.methods.loadOptions.getMcpEvents.call(context);

		expect(result).toEqual([
			{ name: 'order.created', value: 'order.created', description: 'New order' },
		]);
	});

	it('explains when the instance cannot send MCP events', async () => {
		const { context } = setup();
		context.helpers.sendMcpEvent = undefined;

		await expect(node.execute.call(context)).rejects.toThrow(
			'Custom MCP servers are not available on this n8n instance',
		);
	});

	it('sends each entire item only on request and pairs errors when continuing', async () => {
		const { context, sendMcpEvent } = setup({ payloadMode: 'item' });
		context.getInputData.mockReturnValue([{ json: { id: 1 } }, { json: { id: 2 } }]);
		context.continueOnFail.mockReturnValue(true);
		sendMcpEvent.mockRejectedValueOnce(new Error('Event unavailable'));

		const [result] = await node.execute.call(context);

		expect(sendMcpEvent).toHaveBeenNthCalledWith(2, {
			serverId: 'server-1',
			eventName: 'order.created',
			data: { id: 2 },
		});
		expect(result).toEqual([
			{ json: { error: 'Event unavailable' }, pairedItem: { item: 0 } },
			{
				json: { eventId: 'event-1', eventName: 'order.created', serverId: 'server-1' },
				pairedItem: { item: 1 },
			},
		]);
	});

	it.each(['[1,2]', 'null', '42', 'not JSON'])('rejects %s before sending', async (payload) => {
		const { context, sendMcpEvent } = setup({ payload });

		await expect(node.execute.call(context)).rejects.toThrow('The payload must be a JSON object');
		expect(sendMcpEvent).not.toHaveBeenCalled();
	});

	it('shows each filter warning once when several items do not satisfy a filter field', async () => {
		const { context, sendMcpEvent } = setup({ payloadMode: 'item' });
		context.getInputData.mockReturnValue([{ json: { id: 1 } }, { json: { id: 2 } }]);
		sendMcpEvent.mockResolvedValue({
			eventId: 'event-1',
			eventName: 'order.created',
			serverId: 'server-1',
			warnings: ['The payload has no "region" field.'],
		});

		const [result] = await node.execute.call(context);

		expect(result).toHaveLength(2);
		expect(context.addExecutionHints).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				message:
					'Subscribers that filter by these fields do not get the event. The payload has no "region" field.',
			}),
		);
	});

	it('sends only the custom JSON by default and returns the event identifiers', async () => {
		const { context, sendMcpEvent } = setup({ payload: '{"orderId":42}' });

		const [result] = await node.execute.call(context);

		expect(sendMcpEvent).toHaveBeenCalledExactlyOnceWith({
			serverId: 'server-1',
			eventName: 'order.created',
			data: { orderId: 42 },
		});
		expect(result).toEqual([
			{
				json: { eventId: 'event-1', eventName: 'order.created', serverId: 'server-1' },
				pairedItem: { item: 0 },
			},
		]);
	});
});
