import type { AgentJsonConfig } from '@n8n/api-types';

import { agentToolNodes } from '../agent-sim';

describe('agentToolNodes', () => {
	it('lists a node tool as a node, and a workflow tool as the nodes of its workflow', async () => {
		const tools = [
			{
				type: 'node',
				name: 'Read leads',
				node: {
					nodeType: 'n8n-nodes-base.googleSheetsTool',
					nodeTypeVersion: 4.7,
					nodeParameters: { operation: 'read' },
					credentials: { googleSheetsOAuth2Api: { id: '1', name: 'Sheets' } },
				},
			},
			{ type: 'workflow', name: 'get_invoices', workflowId: 'wf1', workflow: 'Invoices' },
			{ type: 'custom', id: 'get_today' },
		] as unknown as AgentJsonConfig['tools'];
		const workflowNodes = vi.fn().mockResolvedValue([
			{ name: 'Get invoices', type: 'n8n-nodes-base.httpRequest' },
			{ name: 'Off', type: 'n8n-nodes-base.slack', disabled: true },
		]);

		expect(await agentToolNodes({ tools }, workflowNodes)).toEqual([
			{
				name: 'Read leads',
				type: 'n8n-nodes-base.googleSheetsTool',
				typeVersion: 4.7,
				parameters: { operation: 'read' },
				credentials: { googleSheetsOAuth2Api: { id: '1', name: 'Sheets' } },
			},
			{ name: 'get_invoices › Get invoices', type: 'n8n-nodes-base.httpRequest' },
		]);
		expect(workflowNodes).toHaveBeenCalledWith('wf1');
	});
});
