import type { IConnections, INode, INodeConnections, NodeConnectionType } from 'n8n-workflow';

import {
	checkEngineV2Eligibility,
	type EngineV2EligibilityWorkflow,
	type EngineV2Reason,
} from '../index';

const trigger: INode = {
	id: 'trigger',
	name: 'Trigger',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

function node(name: string, type: string, extra: Partial<INode> = {}): INode {
	return { id: name, name, type, typeVersion: 1, position: [0, 0], parameters: {}, ...extra };
}

const agent = (extra: Partial<INode> = {}) =>
	node('Agent', '@n8n/n8n-nodes-langchain.agent', { typeVersion: 3.1, ...extra });
const chatModel = (name = 'Model', extra: Partial<INode> = {}) =>
	node(name, '@n8n/n8n-nodes-langchain.lmChatOpenAi', { typeVersion: 1.2, ...extra });
const calculator = (extra: Partial<INode> = {}) =>
	node('Calculator', '@n8n/n8n-nodes-langchain.toolCalculator', extra);
const httpRequestTool = (extra: Partial<INode> = {}) =>
	node('HTTP Request', 'n8n-nodes-base.httpRequestTool', { typeVersion: 4.2, ...extra });

const slackApproval = (extra: Partial<INode> = {}) =>
	node('Slack Approval', 'n8n-nodes-base.slackHitlTool', { typeVersion: 2.3, ...extra });
const agentTool = (extra: Partial<INode> = {}) =>
	node('Research Agent', '@n8n/n8n-nodes-langchain.agentTool', { typeVersion: 3, ...extra });

const to = (target: string, type: string, index = 0): INodeConnections => ({
	[type]: [[{ node: target, type: type as NodeConnectionType, index }]],
});
const main = (target: string) => to(target, 'main');

/** Trigger -> Agent, and each sub-node connects to the agent over its connection type. */
function agentWorkflow(
	subNodes: Array<[INode, string]>,
	{ root = agent(), connections = {} }: { root?: INode; connections?: IConnections } = {},
): EngineV2EligibilityWorkflow {
	return {
		nodes: [trigger, root, ...subNodes.map(([subNode]) => subNode)],
		connections: {
			Trigger: main(root.name),
			...Object.fromEntries(subNodes.map(([subNode, type]) => [subNode.name, to(root.name, type)])),
			...connections,
		},
		settings: {},
	};
}

const blocking = (workflow: EngineV2EligibilityWorkflow) =>
	checkEngineV2Eligibility(workflow)
		.reasons.filter((reason) => reason.severity === 'blocking')
		.map(({ code, kind, nodeName }) => ({ code, kind, nodeName }));

describe('sub-node rules', () => {
	it.each<[string, Array<[INode, string]>]>([
		['a chat model', [[chatModel(), 'ai_languageModel']]],
		[
			'a chat model and a fallback chat model of another provider',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Fallback', '@n8n/n8n-nodes-langchain.lmChatAnthropic'), 'ai_languageModel'],
			],
		],
		[
			'a chat model, the Calculator and the HTTP Request tool',
			[
				[chatModel(), 'ai_languageModel'],
				[calculator(), 'ai_tool'],
				[httpRequestTool(), 'ai_tool'],
			],
		],
		[
			'a memory sub-node that keeps its state in Postgres, Redis or MongoDB',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Postgres Memory', '@n8n/n8n-nodes-langchain.memoryPostgresChat'), 'ai_memory'],
				[node('Redis Memory', '@n8n/n8n-nodes-langchain.memoryRedisChat'), 'ai_memory'],
				[node('MongoDB Memory', '@n8n/n8n-nodes-langchain.memoryMongoDbChat'), 'ai_memory'],
			],
		],
		[
			'the Structured Output Parser',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Parser', '@n8n/n8n-nodes-langchain.outputParserStructured'), 'ai_outputParser'],
			],
		],
		[
			'the Item List Output Parser',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Parser', '@n8n/n8n-nodes-langchain.outputParserItemList'), 'ai_outputParser'],
			],
		],
		[
			'the Code Tool and the Date & Time node as a tool',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Code Tool', '@n8n/n8n-nodes-langchain.toolCode'), 'ai_tool'],
				[node('Date & Time', 'n8n-nodes-base.dateTimeTool', { typeVersion: 2 }), 'ai_tool'],
			],
		],
		[
			'the Think, Wikipedia, SearXNG, Wolfram|Alpha and MCP Client tools',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Think', '@n8n/n8n-nodes-langchain.toolThink'), 'ai_tool'],
				[node('Wikipedia', '@n8n/n8n-nodes-langchain.toolWikipedia'), 'ai_tool'],
				[node('SearXNG', '@n8n/n8n-nodes-langchain.toolSearXng'), 'ai_tool'],
				[node('Wolfram', '@n8n/n8n-nodes-langchain.toolWolframAlpha'), 'ai_tool'],
				[
					node('MCP Client', '@n8n/n8n-nodes-langchain.mcpClientTool', { typeVersion: 1.4 }),
					'ai_tool',
				],
			],
		],
		[
			'app nodes as tools',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Slack', 'n8n-nodes-base.slackTool', { typeVersion: 2.3 }), 'ai_tool'],
				[node('Gmail', 'n8n-nodes-base.gmailTool', { typeVersion: 2.1 }), 'ai_tool'],
			],
		],
		[
			'AI vendor nodes as tools',
			[
				[chatModel(), 'ai_languageModel'],
				[node('Anthropic', '@n8n/n8n-nodes-langchain.anthropicTool'), 'ai_tool'],
				[node('Gemini', '@n8n/n8n-nodes-langchain.googleGeminiTool'), 'ai_tool'],
				[node('Ollama', '@n8n/n8n-nodes-langchain.ollamaTool'), 'ai_tool'],
			],
		],
		[
			'a disabled memory sub-node, which engine v2 skips',
			[
				[chatModel(), 'ai_languageModel'],
				[
					node('Memory', '@n8n/n8n-nodes-langchain.memoryBufferWindow', { disabled: true }),
					'ai_memory',
				],
			],
		],
	])('reports an AI Agent v3 with %s as eligible', (_case, subNodes) => {
		expect(checkEngineV2Eligibility(agentWorkflow(subNodes))).toEqual({
			eligible: true,
			reasons: [],
		});
	});

	it('reports an AI Agent v3 with a tool behind an approval tool as eligible', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[slackApproval(), 'ai_tool'],
		]);
		workflow.nodes.push(calculator());
		workflow.connections.Calculator = to('Slack Approval', 'ai_tool');

		expect(checkEngineV2Eligibility(workflow)).toEqual({ eligible: true, reasons: [] });
	});

	it('reports an AI Agent v3 with output parsers that have their own chat model and output parser as eligible', () => {
		const autofixing = node('Auto-fixing', '@n8n/n8n-nodes-langchain.outputParserAutofixing');
		const structured = node('Structured', '@n8n/n8n-nodes-langchain.outputParserStructured', {
			typeVersion: 1.3,
			parameters: { autoFix: true },
		});
		const workflow = agentWorkflow(
			[
				[chatModel(), 'ai_languageModel'],
				[autofixing, 'ai_outputParser'],
			],
			{
				connections: {
					'Fix Model': to('Auto-fixing', 'ai_languageModel'),
					Structured: to('Auto-fixing', 'ai_outputParser'),
					'Structured Fix Model': to('Structured', 'ai_languageModel'),
				},
			},
		);
		workflow.nodes.push(structured, chatModel('Fix Model'), chatModel('Structured Fix Model'));

		expect(checkEngineV2Eligibility(workflow)).toEqual({ eligible: true, reasons: [] });
	});

	it('reports an AI Agent v3 with an AI Agent Tool v3 that has its own chat model and tool as eligible', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[agentTool(), 'ai_tool'],
		]);
		workflow.nodes.push(chatModel('Inner Model'), calculator());
		workflow.connections['Inner Model'] = to('Research Agent', 'ai_languageModel');
		workflow.connections.Calculator = to('Research Agent', 'ai_tool');

		expect(checkEngineV2Eligibility(workflow)).toEqual({ eligible: true, reasons: [] });
	});

	it('reports an AI Agent v3 with vector stores as tools, with their own embeddings, as eligible', () => {
		const workflow = agentWorkflow(
			[
				[chatModel(), 'ai_languageModel'],
				[node('Knowledge Base', '@n8n/n8n-nodes-langchain.vectorStorePGVector'), 'ai_tool'],
				[node('Ask', '@n8n/n8n-nodes-langchain.toolVectorStore', { typeVersion: 1.1 }), 'ai_tool'],
			],
			{
				connections: {
					Embeddings: to('Knowledge Base', 'ai_embedding'),
					'Vector Store': to('Ask', 'ai_vectorStore'),
					'Store Embeddings': to('Vector Store', 'ai_embedding'),
					'Ask Model': to('Ask', 'ai_languageModel'),
				},
			},
		);
		workflow.nodes.push(
			node('Embeddings', '@n8n/n8n-nodes-langchain.embeddingsOpenAi'),
			node('Vector Store', '@n8n/n8n-nodes-langchain.vectorStorePinecone'),
			node('Store Embeddings', '@n8n/n8n-nodes-langchain.embeddingsOpenAi'),
			chatModel('Ask Model'),
		);

		expect(checkEngineV2Eligibility(workflow)).toEqual({ eligible: true, reasons: [] });
	});

	it('refuses a tool that engine v2 does not run behind an approval tool', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[slackApproval(), 'ai_tool'],
		]);
		workflow.nodes.push(node('Old HTTP', '@n8n/n8n-nodes-langchain.toolHttpRequest'));
		workflow.connections['Old HTTP'] = to('Slack Approval', 'ai_tool');

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_TOOL_NOT_SUPPORTED', kind: 'temporary', nodeName: 'Old HTTP' },
		]);
	});

	it('refuses an AI Agent Tool before version 3', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[agentTool({ typeVersion: 2.2 }), 'ai_tool'],
		]);

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_AGENT_VERSION', kind: 'temporary', nodeName: 'Research Agent' },
		]);
	});

	it('refuses an output parser with its own model when engine v2 does not run that model', () => {
		const workflow = agentWorkflow(
			[
				[chatModel(), 'ai_languageModel'],
				[node('Auto-fixing', '@n8n/n8n-nodes-langchain.outputParserAutofixing'), 'ai_outputParser'],
			],
			{ connections: { Completion: to('Auto-fixing', 'ai_languageModel') } },
		);
		workflow.nodes.push(node('Completion', '@n8n/n8n-nodes-langchain.lmOpenAi'));

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_NODE', kind: 'temporary', nodeName: 'Completion' },
		]);
	});

	it('refuses an AI Agent before version 3', () => {
		expect(
			blocking(
				agentWorkflow([[chatModel(), 'ai_languageModel']], { root: agent({ typeVersion: 2.2 }) }),
			),
		).toEqual([{ code: 'AI_AGENT_VERSION', kind: 'temporary', nodeName: 'Agent' }]);
	});

	it.each<[string, INode, string, EngineV2Reason['code']]>([
		[
			'Simple Memory',
			node('Memory', '@n8n/n8n-nodes-langchain.memoryBufferWindow'),
			'ai_memory',
			'AI_MEMORY_NODE',
		],
		[
			'a memory sub-node that no test covers',
			node('Memory', '@n8n/n8n-nodes-langchain.memoryXata'),
			'ai_memory',
			'AI_MEMORY_NODE',
		],
		[
			'a tool of a node that engine v2 does not run',
			node('Message an Agent', 'n8n-nodes-base.messageAnAgentTool'),
			'ai_tool',
			'AI_TOOL_NOT_SUPPORTED',
		],
		[
			'the Chat approval tool',
			node('Chat Approval', '@n8n/n8n-nodes-langchain.chatHitlTool'),
			'ai_tool',
			'AI_TOOL_NOT_SUPPORTED',
		],
		[
			'the Chat node as a tool',
			node('Chat', '@n8n/n8n-nodes-langchain.chatTool'),
			'ai_tool',
			'AI_TOOL_NOT_SUPPORTED',
		],
		[
			'the Simple Vector Store as a tool',
			node('Vector Store', '@n8n/n8n-nodes-langchain.vectorStoreInMemory'),
			'ai_tool',
			'AI_TOOL_NOT_SUPPORTED',
		],
		[
			'a tool from a community package',
			node('Acme', 'n8n-nodes-acme.acmeTool'),
			'ai_tool',
			'COMMUNITY_NODE',
		],
		[
			'the Model Selector',
			node('Model Selector', '@n8n/n8n-nodes-langchain.modelSelector'),
			'ai_languageModel',
			'AI_NODE',
		],
		[
			'the deprecated HTTP Request tool',
			node('Old HTTP', '@n8n/n8n-nodes-langchain.toolHttpRequest'),
			'ai_tool',
			'AI_TOOL_NOT_SUPPORTED',
		],
		[
			'a language model that is not a chat model',
			node('Completion', '@n8n/n8n-nodes-langchain.lmOpenAi'),
			'ai_languageModel',
			'AI_NODE',
		],
		[
			'a Call n8n Workflow tool',
			node('Workflow Tool', '@n8n/n8n-nodes-langchain.toolWorkflow'),
			'ai_tool',
			'AI_WORKFLOW_TOOL',
		],
	])('refuses %s', (_case, subNode, connectionType, code) => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[subNode, connectionType],
		]);

		expect(blocking(workflow)).toEqual([{ code, kind: 'temporary', nodeName: subNode.name }]);
	});

	it.each<[string, Partial<INode>, string, EngineV2Reason['code']]>([
		['Retry On Fail on a chat model', { retryOnFail: true }, 'Model', 'SUB_NODE_RETRY_ON_FAIL'],
		['Execute Once on a chat model', { executeOnce: true }, 'Model', 'SUB_NODE_EXECUTE_ONCE'],
	])('refuses %s', (_case, settings, nodeName, code) => {
		const workflow = agentWorkflow([[chatModel('Model', settings), 'ai_languageModel']]);

		expect(blocking(workflow)).toEqual([{ code, kind: 'temporary', nodeName }]);
	});

	it.each<[string, Partial<INode>]>([
		['continueOnFail', { continueOnFail: true }],
		['onError continueRegularOutput', { onError: 'continueRegularOutput' }],
		['onError stopWorkflow', { onError: 'stopWorkflow' }],
	])('refuses a tool with %s, but not a chat model with it', (_case, settings) => {
		const workflow = agentWorkflow([
			[chatModel('Model', settings), 'ai_languageModel'],
			[calculator(settings), 'ai_tool'],
		]);

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_TOOL_ERROR_SETTING', kind: 'temporary', nodeName: 'Calculator' },
		]);
	});

	it('refuses a Loop Over Items node as a sub-node as invalid', () => {
		const loop = node('Loop', 'n8n-nodes-base.splitInBatches', { typeVersion: 3 });
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[loop, 'ai_tool'],
		]);

		expect(blocking(workflow)).toEqual([
			{ code: 'SUB_NODE_INVALID', kind: 'invalid', nodeName: 'Loop' },
		]);
	});

	it('refuses a trigger as a sub-node as invalid', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[node('Webhook', 'n8n-nodes-base.webhook'), 'ai_tool'],
		]);

		// The check keeps every trigger as a root, so the rule for a main node with a
		// non-main connection also refuses it.
		expect(blocking(workflow)).toEqual([
			{ code: 'NON_MAIN_CONNECTION', kind: 'temporary', nodeName: 'Webhook' },
			{ code: 'SUB_NODE_INVALID', kind: 'invalid', nodeName: 'Webhook' },
		]);
	});

	it('refuses sub-nodes that connect to each other in a cycle as invalid', () => {
		const workflow = agentWorkflow([[chatModel(), 'ai_languageModel']], {
			connections: {
				Model: { ...to('Agent', 'ai_languageModel'), ...to('Embeddings', 'ai_embedding') },
			},
		});
		workflow.nodes.push(node('Embeddings', '@n8n/n8n-nodes-langchain.embeddingsOpenAi'));
		workflow.connections.Embeddings = to('Model', 'ai_embedding');

		expect(blocking(workflow)).toEqual(
			expect.arrayContaining([{ code: 'SUB_NODE_INVALID', kind: 'invalid', nodeName: 'Model' }]),
		);
	});

	it('refuses a connection stored under a key other than its type as invalid', () => {
		const workflow = agentWorkflow([], {
			connections: {
				Model: { ai_tool: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
			},
		});
		workflow.nodes.push(chatModel());

		expect(blocking(workflow)).toEqual([
			{ code: 'SUB_NODE_INVALID', kind: 'invalid', nodeName: 'Model' },
		]);
	});

	it('reads the sub-nodes of a sub-node', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[node('Ask', '@n8n/n8n-nodes-langchain.toolVectorStore', { typeVersion: 1.1 }), 'ai_tool'],
		]);
		workflow.nodes.push(
			node('Vector Store', '@n8n/n8n-nodes-langchain.vectorStoreInMemory'),
			node('Embeddings', 'n8n-nodes-custom.embeddingsCustom'),
		);
		workflow.connections['Vector Store'] = to('Ask', 'ai_vectorStore');
		workflow.connections.Embeddings = to('Vector Store', 'ai_embedding');

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_NODE', kind: 'temporary', nodeName: 'Vector Store' },
			{ code: 'COMMUNITY_NODE', kind: 'temporary', nodeName: 'Embeddings' },
		]);
	});

	it('accepts a vector store tool with a reranker', () => {
		const workflow = agentWorkflow([
			[chatModel(), 'ai_languageModel'],
			[
				node('Knowledge Base', '@n8n/n8n-nodes-langchain.vectorStorePGVector', {
					typeVersion: 1.3,
					parameters: { mode: 'retrieve-as-tool', useReranker: true },
				}),
				'ai_tool',
			],
		]);
		workflow.nodes.push(
			node('Embeddings', '@n8n/n8n-nodes-langchain.embeddingsOpenAi'),
			node('Reranker', '@n8n/n8n-nodes-langchain.rerankerCohere'),
		);
		workflow.connections.Embeddings = to('Knowledge Base', 'ai_embedding');
		workflow.connections.Reranker = to('Knowledge Base', 'ai_reranker');

		expect(blocking(workflow)).toEqual([]);
	});

	it('reports a sub-node that connects to two agents once', () => {
		const second = agent({ id: 'Agent 2', name: 'Agent 2' });
		const workflow = agentWorkflow([], {
			connections: {
				Agent: main('Agent 2'),
				Memory: {
					ai_memory: [
						[
							{ node: 'Agent', type: 'ai_memory', index: 0 },
							{ node: 'Agent 2', type: 'ai_memory', index: 0 },
						],
					],
				},
			},
		});
		workflow.nodes.push(second, node('Memory', '@n8n/n8n-nodes-langchain.memoryBufferWindow'));

		expect(blocking(workflow)).toEqual([
			{ code: 'AI_MEMORY_NODE', kind: 'temporary', nodeName: 'Memory' },
		]);
	});

	it.each<[string, Partial<INode>]>([
		['the agent is disabled', { disabled: true }],
		['nothing connects the agent to the trigger', {}],
	])('ignores the sub-nodes of an agent when %s', (_case, settings) => {
		const workflow = agentWorkflow(
			[[node('Memory', '@n8n/n8n-nodes-langchain.memoryBufferWindow'), 'ai_memory']],
			{ root: agent(settings) },
		);
		if (settings.disabled !== true) workflow.connections.Trigger = {};

		expect(checkEngineV2Eligibility(workflow).eligible).toBe(true);
	});
});
