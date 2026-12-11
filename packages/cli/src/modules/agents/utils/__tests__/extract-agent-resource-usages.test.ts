import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';

import { extractAgentResourceUsages, nodeToolResourceRefs } from '../extract-agent-resource-usages';

const nodeTool = (name: string, credentialId: string) => ({
	type: 'node',
	name,
	node: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: 2,
		nodeParameters: {},
		credentials: { slackApi: { id: credentialId, name: 'Slack' } },
	},
});

describe('extractAgentResourceUsages', () => {
	it('names each credential by the config entry that uses it', () => {
		const usages = extractAgentResourceUsages({
			credential: 'model-cred',
			tools: [nodeTool('Post update', 'slack'), nodeTool('Reply', 'slack')],
			mcpServers: [{ name: 'Linear', credential: 'linear-cred' }],
			integrations: [{ type: 'slack', credentialId: 'slack-bot' }],
		}).map(({ resourceId, usageKey }) => `${resourceId} ${usageKey}`);

		expect(usages).toEqual([
			'model-cred model',
			'slack-bot integration:slack',
			'linear-cred mcp:Linear',
			'slack tool:Post update',
			'slack tool:Reply',
		]);
	});

	it('grants only the channel capabilities the config lists', () => {
		const usages = extractAgentResourceUsages({
			integrations: [
				{
					type: 'slack',
					credentialId: 'slack-bot',
					enabledCapabilities: ['send_dm', 'search_users'],
				},
			],
		});

		expect(usages).toEqual([
			{
				resourceType: 'credential',
				resourceId: 'slack-bot',
				usageKey: 'integration:slack',
				access: 'use',
			},
			{
				resourceType: 'integration',
				resourceId: 'slack:send_dm',
				usageKey: 'integration:slack',
				access: 'use',
			},
			{
				resourceType: 'integration',
				resourceId: 'slack:search_users',
				usageKey: 'integration:slack',
				access: 'use',
			},
		]);
	});

	it('grants no capability rows when the channel lists none', () => {
		const usages = extractAgentResourceUsages({
			integrations: [{ type: 'slack', credentialId: 'slack-bot' }],
		});

		expect(usages.filter((u) => u.resourceType === 'integration')).toEqual([]);
	});

	it('keeps the usage key of a tool when the tool list order changes', () => {
		const a = extractAgentResourceUsages({ tools: [nodeTool('A', 'x'), nodeTool('B', 'y')] });
		const b = extractAgentResourceUsages({ tools: [nodeTool('B', 'y'), nodeTool('A', 'x')] });

		expect(new Set(a.map((u) => `${u.resourceId}:${u.usageKey}`))).toEqual(
			new Set(b.map((u) => `${u.resourceId}:${u.usageKey}`)),
		);
	});

	it('gives workflow tools and guardrail workflows their own keys', () => {
		const usages = extractAgentResourceUsages({
			tools: [{ type: 'workflow', workflow: 'Refund', workflowId: 'wf-1' }],
			config: { guardrails: { tools: [{ kind: 'workflow', workflowId: 'wf-2' }] } },
		});

		expect(usages).toEqual([
			{
				resourceType: 'workflow',
				resourceId: 'wf-1',
				usageKey: 'workflowTool:wf-1',
				access: 'use',
			},
			{ resourceType: 'workflow', resourceId: 'wf-2', usageKey: 'guardrail:wf-2', access: 'use' },
		]);
	});

	it('skips managed credentials, which have no stored row', () => {
		expect(extractAgentResourceUsages({ credential: AI_GATEWAY_MANAGED_TAG })).toEqual([]);
	});

	const keys = (config: unknown, skills = {}) =>
		extractAgentResourceUsages(config, skills).map(
			({ resourceType, resourceId, usageKey }) => `${resourceType} ${resourceId} ${usageKey}`,
		);

	it('gives a human review workflow and channel credential to their configuration', () => {
		expect(
			keys({
				hitlConfigurations: [
					{ id: 'review', name: 'Review', method: 'workflow', workflowId: 'wf-review' },
					{
						id: 'slack-review',
						name: 'Slack review',
						method: 'channel',
						channel: 'slack',
						credentialId: 'slack-bot',
						recipient: { kind: 'channel', id: 'C1' },
					},
				],
			}),
		).toEqual(['credential slack-bot hitl:slack-review', 'workflow wf-review hitl:review']);
	});

	it('gives the sub-workflow and the data table of a node tool to that tool', () => {
		expect(
			keys({
				tools: [
					{
						type: 'node',
						name: 'Refund',
						node: {
							nodeType: 'n8n-nodes-base.executeWorkflow',
							nodeTypeVersion: 1.2,
							nodeParameters: {
								source: 'database',
								workflowId: { __rl: true, mode: 'list', value: 'wf-refund' },
							},
						},
					},
					{
						type: 'node',
						name: 'Orders',
						node: {
							nodeType: 'n8n-nodes-base.dataTableTool',
							nodeTypeVersion: 1,
							nodeParameters: { dataTableId: { __rl: true, mode: 'name', value: 'orders' } },
						},
					},
				],
			}),
		).toEqual(['workflow wf-refund tool:Refund', 'dataTable name:orders tool:Orders']);
	});

	it('marks a sub-workflow or data table that an expression picks as dynamic', () => {
		expect(
			nodeToolResourceRefs({
				type: 'n8n-nodes-base.executeWorkflow',
				parameters: {
					source: 'database',
					workflowId: { __rl: true, mode: 'id', value: "={{ $fromAI('workflowId') }}" },
				},
			}),
		).toEqual({ workflowIds: [], dataTableRefs: [], dynamic: ['workflow'] });
		expect(
			nodeToolResourceRefs({
				type: 'n8n-nodes-base.dataTable',
				parameters: { dataTableId: { __rl: true, mode: 'id', value: "={{ $fromAI('table') }}" } },
			}),
		).toEqual({ workflowIds: [], dataTableRefs: [], dynamic: ['dataTable'] });
	});

	it('gives a wildcard to a tool that picks its workflow at run time only when the builder allows it', () => {
		const dynamicTool = (extra: Record<string, unknown>) => ({
			type: 'node',
			name: 'Run flow',
			node: {
				nodeType: 'n8n-nodes-base.executeWorkflow',
				nodeTypeVersion: 1.2,
				nodeParameters: {
					workflowId: { __rl: true, mode: 'id', value: "={{ $fromAI('workflowId') }}" },
				},
			},
			...extra,
		});

		expect(keys({ tools: [dynamicTool({})] })).toEqual([]);
		expect(keys({ tools: [dynamicTool({ allowAnyWorkflow: true })] })).toEqual([
			'workflow * tool:Run flow',
		]);
	});

	it('gives an enabled sub-agent to the parent that delegates to it', () => {
		expect(
			keys({
				subAgents: {
					agents: [{ agentId: 'child-1' }, { agentId: 'child-2', enabled: false }],
				},
			}),
		).toEqual(['agent child-1 subAgent:child-1']);
	});

	it('gives a workflow that a skill names to its workflow tool', () => {
		expect(
			keys(
				{ skills: [{ type: 'skill', id: 'refunds' }] },
				{
					refunds: {
						name: 'Refunds',
						description: 'Refund orders',
						instructions: 'Run [Refund order](n8n://workflow/wf-refund) for each order.',
					},
				},
			),
		).toEqual(['workflow wf-refund workflowTool:wf-refund']);
	});
});
