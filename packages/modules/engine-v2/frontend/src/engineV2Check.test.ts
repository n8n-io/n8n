import type { INode } from 'n8n-workflow';

import { engineV2Check } from './engineV2Check';

function node(type: string, overrides: Partial<INode> = {}): INode {
	return {
		id: `id-${type}`,
		name: type.split('.').pop() ?? type,
		type,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...overrides,
	};
}

describe('engineV2Check.checkWorkflow', () => {
	it('reports an empty workflow as eligible', () => {
		expect(engineV2Check.checkWorkflow({ nodes: [], connections: {}, settings: {} })).toEqual({
			eligible: true,
			reasons: [],
		});
	});

	it('returns the reason of a workflow setting', () => {
		const result = engineV2Check.checkWorkflow({
			nodes: [],
			connections: {},
			settings: { credentialResolverId: 'resolver-1' },
		});

		expect(result.eligible).toBe(false);
		expect(result.reasons).toEqual([
			expect.objectContaining({ code: 'END_USER_CREDENTIALS', severity: 'blocking' }),
		]);
	});

	it('returns the reason of a node, with its name', () => {
		const result = engineV2Check.checkWorkflow({
			nodes: [node('n8n-nodes-base.formTrigger', { name: 'On form submission' })],
			connections: {},
			settings: {},
		});

		expect(result.reasons).toContainEqual(
			expect.objectContaining({ code: 'FORM_NODE', nodeName: 'On form submission' }),
		);
	});
});

describe('engineV2Check.isNodeTypeSupported', () => {
	it.each([
		['n8n-nodes-base.formTrigger', 'FORM_NODE'],
		['@n8n/n8n-nodes-langchain.chainLlm', 'AI_NODE'],
		['n8n-nodes-base.kafkaTrigger', 'TRIGGER_WAITS_FOR_RUN'],
		['n8n-nodes-acme.example', 'COMMUNITY_NODE'],
	])('reports %s as unsupported (%s)', (type) => {
		expect(engineV2Check.isNodeTypeSupported(type)).toBe(false);
	});

	it.each([
		'n8n-nodes-base.set',
		'n8n-nodes-base.webhook',
		'n8n-nodes-base.splitInBatches',
		// Type-only: the workflow check refuses an agent before v3 and unsupported sub-nodes.
		'@n8n/n8n-nodes-langchain.agent',
	])('reports %s as supported', (type) => {
		expect(engineV2Check.isNodeTypeSupported(type)).toBe(true);
	});

	it.each([
		['@n8n/n8n-nodes-langchain.lmChatOpenAi', 'ai_languageModel', true],
		['@n8n/n8n-nodes-langchain.memoryPostgresChat', 'ai_memory', true],
		['@n8n/n8n-nodes-langchain.memoryBufferWindow', 'ai_memory', false],
		['@n8n/n8n-nodes-langchain.toolThink', 'ai_tool', true],
		['@n8n/n8n-nodes-langchain.toolWorkflow', 'ai_tool', false],
		['@n8n/n8n-nodes-langchain.vectorStorePGVector', 'ai_tool', true],
		['@n8n/n8n-nodes-langchain.vectorStoreInMemory', 'ai_vectorStore', false],
		['@n8n/n8n-nodes-langchain.embeddingsOpenAi', 'ai_embedding', true],
	])('reports %s on %s as supported: %s', (type, connectionType, supported) => {
		expect(engineV2Check.isNodeTypeSupported(type, connectionType)).toBe(supported);
	});
});
