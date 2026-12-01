import type {
	InstanceAiAgentAttachment,
	InstanceAiElementAttachment,
	InstanceAiGatewayActionAttachment,
	InstanceAiNodesAttachment,
	InstanceAiResourceAttachment,
	InstanceAiWorkflowAttachment,
} from '@n8n/api-types';

import { InstanceAiService } from '../instance-ai.service';

function nodesAttachment(
	overrides: Partial<InstanceAiNodesAttachment> = {},
): InstanceAiNodesAttachment {
	return {
		type: 'nodes',
		workflowId: 'wf-1',
		sets: [{ nodes: [{ id: 'n1', name: 'HTTP Request' }] }],
		...overrides,
	};
}

describe('InstanceAiService — resolveContextAttachments gating', () => {
	type GatedService = {
		resolveContextAttachments: (
			attachments: InstanceAiResourceAttachment[] | undefined,
			nodeContextEnabled: boolean,
		) => InstanceAiResourceAttachment[];
	};

	function createService(): GatedService {
		return Object.create(InstanceAiService.prototype) as GatedService;
	}

	it('includes the nodes attachment when the flag is on', () => {
		const service = createService();

		const result = service.resolveContextAttachments([nodesAttachment()], true);

		expect(result).toEqual([nodesAttachment()]);
	});

	it('drops the nodes attachment when the flag is off, without throwing', () => {
		const service = createService();

		const result = service.resolveContextAttachments([nodesAttachment()], false);

		expect(result).toEqual([]);
	});

	it('keeps workflow and agent attachments when node context is off', () => {
		const service = createService();
		const workflowAttachment: InstanceAiWorkflowAttachment = { type: 'workflow', id: 'wf-1' };
		const agentAttachment: InstanceAiAgentAttachment = {
			type: 'agent',
			id: 'agent-1',
			projectId: 'project-1',
		};

		const result = service.resolveContextAttachments([workflowAttachment, agentAttachment], false);

		expect(result).toEqual([workflowAttachment, agentAttachment]);
	});

	it.each([true, false])('keeps an element attachment when node context is %s', (enabled) => {
		const service = createService();
		const elementAttachment: InstanceAiElementAttachment = {
			type: 'element',
			appId: 'app-1',
			tagName: 'button',
		};

		const result = service.resolveContextAttachments([elementAttachment], enabled);

		expect(result).toEqual([elementAttachment]);
	});

	// The chosen actions must reach the context block: the model reads them there,
	// and the reload rebuilds the message pills from it.
	it.each([true, false])('keeps a gateway-action attachment when node context is %s', (enabled) => {
		const service = createService();
		const gatewayActionAttachment: InstanceAiGatewayActionAttachment = {
			type: 'gateway-action',
			slug: 'n8n-connect-read-web-page',
			nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
			title: 'Read web page',
		};

		const result = service.resolveContextAttachments([gatewayActionAttachment], enabled);

		expect(result).toEqual([gatewayActionAttachment]);
	});

	it('keeps a workflow attachment alongside an enabled nodes attachment', () => {
		const service = createService();
		const workflowAttachment: InstanceAiWorkflowAttachment = { type: 'workflow', id: 'wf-1' };

		const result = service.resolveContextAttachments([workflowAttachment, nodesAttachment()], true);

		expect(result).toEqual([workflowAttachment, nodesAttachment()]);
	});
});
