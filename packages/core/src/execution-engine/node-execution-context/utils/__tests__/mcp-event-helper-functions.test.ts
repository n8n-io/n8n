import type { IWorkflowExecuteAdditionalData, McpEventsProvider, Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	getMcpEventHelperFunctions,
	getMcpEventListFunctions,
} from '../mcp-event-helper-functions';

describe('MCP event helpers', () => {
	const workflow = mock<Workflow>();

	function setup() {
		const provider = {
			listServers: vi.fn<McpEventsProvider['listServers']>(),
			listEventTypes: vi.fn<McpEventsProvider['listEventTypes']>(),
			send: vi.fn<McpEventsProvider['send']>(),
		};
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			'mcp-servers': { mcpEventsProvider: provider },
			projectId: 'project-1',
			executionId: 'execution-1',
		});
		return { provider, additionalData };
	}

	it('limits the pickers to read access in the workflow project', async () => {
		const { provider, additionalData } = setup();
		const helpers = getMcpEventListFunctions(additionalData, workflow);

		await helpers.listMcpEventServers?.();
		await helpers.listMcpEventTypes?.('server-1');

		expect(provider.listServers).toHaveBeenCalledWith(workflow, 'project-1');
		expect(provider.listEventTypes).toHaveBeenCalledWith(workflow, 'server-1', 'project-1');
		expect(helpers).not.toHaveProperty('sendMcpEvent');
	});

	it('identifies the workflow, project and execution that sent an event', async () => {
		const { provider, additionalData } = setup();
		const helpers = getMcpEventHelperFunctions(additionalData, workflow);
		const input = { serverId: 'server-1', eventName: 'order.created', data: { orderId: 42 } };

		await helpers.sendMcpEvent?.(input);

		expect(provider.send).toHaveBeenCalledWith(workflow, input, {
			projectId: 'project-1',
			executionId: 'execution-1',
		});
	});

	it('omits the helpers when the module is disabled', () => {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({ 'mcp-servers': undefined });

		expect(getMcpEventListFunctions(additionalData, workflow)).toEqual({});
		expect(getMcpEventHelperFunctions(additionalData, workflow)).toEqual({});
	});
});
