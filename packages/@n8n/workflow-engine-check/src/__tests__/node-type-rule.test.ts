import type { IConnections, INode } from 'n8n-workflow';

import { checkEngineV2Eligibility, isNodeTypeSupported, type EngineV2Reason } from '../index';
import { NODE_TYPE_DENYLIST } from '../node-type-denylist';
import { findNodeTypeReasons } from '../node-type-rule';

const manualTrigger: INode = {
	id: 'manual-id',
	name: 'When clicking Execute',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

function node(type: string, typeVersion = 1, extra: Partial<INode> = {}): INode {
	return {
		id: 'node-id',
		name: 'Node',
		type,
		typeVersion,
		position: [0, 0],
		parameters: {},
		...extra,
	};
}

const main = (...targets: string[]) => ({
	main: [targets.map((target) => ({ node: target, type: 'main' as const, index: 0 }))],
});

/** The manual trigger feeds every node, so each node runs. */
function check(nodes: INode[]) {
	return checkEngineV2Eligibility({
		nodes: [manualTrigger, ...nodes],
		connections: { [manualTrigger.name]: main(...nodes.map(({ name }) => name)) },
		settings: {},
	});
}

describe('node type rule', () => {
	it.each<{ case: string; node: INode; reason: Pick<EngineV2Reason, 'code' | 'severity'> }>([
		{
			case: 'an exact type match',
			node: node('n8n-nodes-base.formTrigger', 2.6),
			reason: { code: 'FORM_NODE', severity: 'blocking' },
		},
		{
			case: 'an AI node of the main flow',
			node: node('@n8n/n8n-nodes-langchain.chainLlm', 1.7),
			reason: { code: 'AI_NODE', severity: 'blocking' },
		},
		{
			case: 'a vector store in the main flow',
			node: node('@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.3),
			reason: { code: 'AI_NODE', severity: 'blocking' },
		},
		{
			case: 'a trigger that can wait for its run, whatever its settings',
			node: node('n8n-nodes-base.rabbitmqTrigger', 1, {
				parameters: { options: { acknowledge: 'immediately' } },
			}),
			reason: { code: 'TRIGGER_WAITS_FOR_RUN', severity: 'blocking' },
		},
		{
			case: 'a community node',
			node: node('n8n-nodes-community-example.example'),
			reason: { code: 'COMMUNITY_NODE', severity: 'blocking' },
		},
		{
			case: 'a scoped community node',
			node: node('@acme/n8n-nodes-example.example'),
			reason: { code: 'COMMUNITY_NODE', severity: 'blocking' },
		},
	])('reports $case', ({ node: denied, reason }) => {
		expect(check([denied]).reasons).toEqual([
			{
				...reason,
				kind: 'temporary',
				nodeId: 'node-id',
				nodeName: 'Node',
				message: expect.stringContaining('"Node"'),
			},
		]);
	});

	it.each<[string, INode]>([
		['a disabled denylisted node', node('n8n-nodes-base.form', 1, { disabled: true })],
		[
			'a disabled community node',
			node('n8n-nodes-community-example.example', 1, { disabled: true }),
		],
		['an allowed core node', node('n8n-nodes-base.set', 3.4)],
	])('does not report %s', (_, allowed) => {
		expect(check([allowed])).toEqual({ eligible: true, reasons: [] });
	});

	// Engine v2 runs only the live triggers and the nodes they reach over main connections.
	it.each<{ case: string; nodes: INode[]; connections: IConnections; eligible: boolean }>([
		{
			case: 'ignores a denylisted node that nothing connects to',
			nodes: [manualTrigger, node('n8n-nodes-base.executionData')],
			connections: {},
			eligible: true,
		},
		{
			case: 'ignores a denylisted node that only a disabled trigger reaches',
			nodes: [
				manualTrigger,
				node('@n8n/n8n-nodes-langchain.chatTrigger', 1.1, { name: 'Chat', disabled: true }),
				node('@n8n/n8n-nodes-langchain.chainLlm', 1.7),
			],
			connections: { Chat: main('Node') },
			eligible: true,
		},
		{
			case: 'reports a denylisted node that a trigger reaches through a disabled node',
			nodes: [
				manualTrigger,
				node('n8n-nodes-base.set', 3.4, { name: 'Set', disabled: true }),
				node('n8n-nodes-base.form'),
			],
			connections: { [manualTrigger.name]: main('Set'), Set: main('Node') },
			eligible: false,
		},
		{
			case: 'reports a denylisted trigger that nothing connects to',
			nodes: [manualTrigger, node('n8n-nodes-base.formTrigger', 2.6)],
			connections: {},
			eligible: false,
		},
		{
			case: 'reports every node when the workflow has no live trigger',
			nodes: [node('n8n-nodes-base.executionData')],
			connections: {},
			eligible: false,
		},
	])('$case', ({ nodes, connections, eligible }) => {
		expect(checkEngineV2Eligibility({ nodes, connections, settings: {} }).eligible).toBe(eligible);
	});

	it('reports every denylisted node, not only the first', () => {
		const result = check([
			node('n8n-nodes-base.executionData', 1, { id: 'a', name: 'A' }),
			node('n8n-nodes-base.timeSaved', 1, { id: 'b', name: 'B' }),
		]);

		expect(result.eligible).toBe(false);
		expect(result.reasons.map(({ code, nodeName }) => [code, nodeName])).toEqual([
			['EXECUTION_DATA_NODE', 'A'],
			['TIME_SAVED_NODE', 'B'],
		]);
	});

	// Removing an entry lets workflows publish on engine v2. Do it only when the ticket lands.
	it('pins the denylist', () => {
		const entries = NODE_TYPE_DENYLIST.map(
			({ type, code, ticket }) => `${type}: ${code} ${ticket}`,
		);
		expect(entries).toMatchInlineSnapshot(`
			[
			  "n8n-nodes-base.form: FORM_NODE CET-331",
			  "n8n-nodes-base.formTrigger: FORM_NODE CET-331",
			  "@n8n/n8n-nodes-langchain.chat: CHAT_NODE CET-1187",
			  "@n8n/n8n-nodes-langchain.chatTrigger: CHAT_NODE CET-291",
			  "@n8n/n8n-nodes-langchain.mcpTrigger: MCP_SERVER_TRIGGER CET-781",
			  "@n8n/n8n-nodes-langchain.microsoftAgent365Trigger: MICROSOFT_AGENT365_TRIGGER CET-787",
			  "n8n-nodes-base.executionData: EXECUTION_DATA_NODE CET-782",
			  "n8n-nodes-base.timeSaved: TIME_SAVED_NODE CET-782",
			  "n8n-nodes-base.messageAnAgent: MESSAGE_AN_AGENT_NODE CET-783",
			  "n8n-nodes-base.evaluation: EVALUATION_NODE CET-784",
			  "n8n-nodes-base.evaluationTrigger: EVALUATION_NODE CET-784",
			  "n8n-nodes-base.kafkaTrigger: TRIGGER_WAITS_FOR_RUN CET-299",
			  "n8n-nodes-base.rabbitmqTrigger: TRIGGER_WAITS_FOR_RUN CET-299",
			  "n8n-nodes-base.amqpTrigger: TRIGGER_WAITS_FOR_RUN CET-299",
			  "n8n-nodes-base.mqttTrigger: TRIGGER_WAITS_FOR_RUN CET-299",
			  "@n8n/n8n-nodes-langchain.alibabaCloud: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.anthropic: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chainLlm: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chainRetrievalQa: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chainSummarization: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.customModelEndpoint: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.databricksAiAgent: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.googleGemini: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.guardrails: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.informationExtractor: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.mcpClient: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.memoryManager: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.minimax: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.moonshot: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.ollama: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.openAi: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.sentimentAnalysis: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.textClassifier: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.toolExecutor: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chatHubVectorStorePGVector: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chatHubVectorStorePinecone: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.chatHubVectorStoreQdrant: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreAzureAISearch: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreChromaDB: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreDatabricks: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreInMemory: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreMilvus: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreMongoDBAtlas: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreOracleDBVector: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStorePGVector: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStorePinecone: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreQdrant: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreRedis: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreSupabase: AI_NODE CET-780",
			  "@n8n/n8n-nodes-langchain.vectorStoreWeaviate: AI_NODE CET-780",
			]
		`);
	});
});

describe('isNodeTypeSupported', () => {
	it.each(NODE_TYPE_DENYLIST.map((entry) => entry.type))(
		'refuses the denylisted type %s',
		(type) => {
			expect(isNodeTypeSupported(type)).toBe(false);
		},
	);

	it.each([
		['a community node', 'n8n-nodes-acme.example'],
		['a type with no package', 'example'],
	])('refuses %s', (_case, type) => {
		expect(isNodeTypeSupported(type)).toBe(false);
	});

	it.each([
		'n8n-nodes-base.set',
		'n8n-nodes-base.webhook',
		'n8n-nodes-base.splitInBatches',
		// The sub-node rules check the version of the AI Agent.
		'@n8n/n8n-nodes-langchain.agent',
		// A sub-node cannot be in the main flow, so the sub-node denylist decides.
		'@n8n/n8n-nodes-langchain.lmChatOpenAi',
	])('accepts %s', (type) => {
		expect(isNodeTypeSupported(type)).toBe(true);
	});

	it.each([
		['@n8n/n8n-nodes-langchain.lmChatOpenAi', 'ai_languageModel'],
		['@n8n/n8n-nodes-langchain.toolCalculator', 'ai_tool'],
		['@n8n/n8n-nodes-langchain.toolThink', 'ai_tool'],
		['n8n-nodes-base.slackTool', 'ai_tool'],
	])('accepts the sub-node %s on %s', (type, connectionType) => {
		expect(isNodeTypeSupported(type, connectionType)).toBe(true);
	});

	it.each([
		['@n8n/n8n-nodes-langchain.toolWorkflow', 'ai_tool'],
		['@n8n/n8n-nodes-langchain.memoryBufferWindow', 'ai_memory'],
		['@n8n/n8n-nodes-langchain.lmOpenAi', 'ai_languageModel'],
		['n8n-nodes-base.messageAnAgentTool', 'ai_tool'],
		['n8n-nodes-acme.acmeTool', 'ai_tool'],
	])('refuses the sub-node %s on %s', (type, connectionType) => {
		expect(isNodeTypeSupported(type, connectionType)).toBe(false);
	});

	it('uses the node-type rule for the main connection type', () => {
		expect(isNodeTypeSupported('@n8n/n8n-nodes-langchain.chainLlm', 'main')).toBe(false);
		expect(isNodeTypeSupported('n8n-nodes-base.set', 'main')).toBe(true);
	});

	// The editor asks before the node exists, so the answer must match what the check says later.
	it.each([
		...NODE_TYPE_DENYLIST.map((entry) => entry.type),
		'@n8n/n8n-nodes-langchain.agent',
		'@n8n/n8n-nodes-langchain.chainLlm',
		'@n8n/n8n-nodes-langchain.lmChatOpenAi',
		'n8n-nodes-acme.example',
		'n8n-nodes-base.set',
		'n8n-nodes-base.httpRequest',
	])('agrees with the node type rule of the check for %s', (type) => {
		expect(isNodeTypeSupported(type)).toBe(findNodeTypeReasons([node(type)]).length === 0);
	});
});
