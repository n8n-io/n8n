import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { LazyPackageDirectoryLoader } from 'n8n-core';
import { DateTime } from 'n8n-nodes-base/dist/nodes/DateTime/DateTime.node';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import type {
	IConnections,
	IDataObject,
	INodeType,
	IVersionedNodeType,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	NodeConnectionType,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeHelpers } from 'n8n-workflow';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	converter,
	mainTo,
	makeRunWorkflow,
	runOnEngineV1,
	toNodeTypes,
	TRIGGER,
} from './acceptance-fixtures';
import { testAdditionalDataFactory, v1Workflow } from './fixtures';
import { EngineTestRuntime } from '../testing';
import type { AdditionalDataContext } from '../types';
import { toV1RunExecutionData } from '../v1-execution-read';

// Without this, the test writes `.n8n/config` into the real user folder.
const restoreUserFolder = vi.hoisted(() => {
	const { mkdtempSync, rmSync } = process.getBuiltinModule('fs');
	const { tmpdir } = process.getBuiltinModule('os');
	const { join } = process.getBuiltinModule('path');
	const originalUserFolder = process.env.N8N_USER_FOLDER;
	const testUserFolder = mkdtempSync(join(tmpdir(), 'n8n-engine-agent-sub-node-test-'));
	process.env.N8N_USER_FOLDER = testUserFolder;
	return () => {
		if (originalUserFolder === undefined) delete process.env.N8N_USER_FOLDER;
		else process.env.N8N_USER_FOLDER = originalUserFolder;
		rmSync(testUserFolder, { recursive: true, force: true });
	};
});

const LANGCHAIN = '@n8n/n8n-nodes-langchain';
const AGENT_TYPE = `${LANGCHAIN}.agent`;
const OPENAI_CHAT_MODEL_TYPE = `${LANGCHAIN}.lmChatOpenAi`;
const POSTGRES_MEMORY_TYPE = `${LANGCHAIN}.memoryPostgresChat`;
const REDIS_MEMORY_TYPE = `${LANGCHAIN}.memoryRedisChat`;
const MONGODB_MEMORY_TYPE = `${LANGCHAIN}.memoryMongoDbChat`;
const STRUCTURED_OUTPUT_PARSER_TYPE = `${LANGCHAIN}.outputParserStructured`;
const AUTOFIXING_OUTPUT_PARSER_TYPE = `${LANGCHAIN}.outputParserAutofixing`;
const ITEM_LIST_OUTPUT_PARSER_TYPE = `${LANGCHAIN}.outputParserItemList`;
const PGVECTOR_TYPE = `${LANGCHAIN}.vectorStorePGVector`;
const OPENAI_EMBEDDINGS_TYPE = `${LANGCHAIN}.embeddingsOpenAi`;
const DATA_LOADER_TYPE = `${LANGCHAIN}.documentDefaultDataLoader`;
const VECTOR_STORE_QA_TOOL_TYPE = `${LANGCHAIN}.toolVectorStore`;
const COHERE_RERANKER_TYPE = `${LANGCHAIN}.rerankerCohere`;
const CODE_TOOL_TYPE = `${LANGCHAIN}.toolCode`;
const THINK_TOOL_TYPE = `${LANGCHAIN}.toolThink`;
const MCP_CLIENT_TOOL_TYPE = `${LANGCHAIN}.mcpClientTool`;
const DATE_TIME_TOOL_TYPE = 'n8n-nodes-base.dateTimeTool';
const ANTHROPIC_TYPE = `${LANGCHAIN}.anthropic`;
const ANTHROPIC_TOOL_TYPE = `${LANGCHAIN}.anthropicTool`;

/**
 * Makes an AI tool type from a node type that is `usableAsTool`, as the CLI does at
 * run time (`NodeTypes.getByNameAndVersion`). The tool keeps the `execute` method of
 * the node.
 */
function asAiTool(nodeType: INodeType): INodeType {
	const description = Object.create(nodeType.description, {
		name: { value: `${nodeType.description.name}Tool` },
		inputs: { value: [] },
		outputs: { value: [NodeConnectionTypes.AiTool] },
		properties: {
			value: [
				...nodeType.description.properties,
				{ displayName: 'Description', name: 'toolDescription', type: 'string', default: '' },
			],
		},
	}) as INodeType['description'];
	return Object.create(nodeType, { description: { value: description } }) as INodeType;
}

const registry = new Map<string, INodeType | IVersionedNodeType>([
	['n8n-nodes-base.manualTrigger', new ManualTrigger()],
	[DATE_TIME_TOOL_TYPE, asAiTool(NodeHelpers.getVersionedNodeType(new DateTime(), 2))],
]);
const nodeTypes = toNodeTypes(registry);

// ---------------------------------------------------------------------------
// The mock OpenAI chat completions API. It picks its reply from the last user
// message, so each test sends its own prompt.
// ---------------------------------------------------------------------------

type ChatMessage = { role: string; content?: unknown };
type ChatRequest = { messages: ChatMessage[]; tools?: Array<{ function: { name: string } }> };

const NAME_PROMPT = 'My name is Flo.';
const NAME_ANSWER = 'Nice to meet you, Flo.';
const RECALL_PROMPT = 'What is my name?';
const RECALL_ANSWER = 'Your name is Flo.';
const NO_RECALL_ANSWER = 'I do not know your name.';

const PARSER_PROMPT = 'Give the result of 2+2 as JSON.';

const FIX_PROMPT = 'Give the result of 2+2 as JSON, and let the parser fix it.';
/** Not JSON, so the first parse fails and the parser asks its own model for a fix. */
const FIX_FIRST_ANSWER = 'The answer is four.';
/** The fixing prompt of the Auto-fixing Output Parser starts with this text. */
const FIX_REQUEST_START = 'Instructions:';

const LIST_PROMPT = 'Name three fruits, one on each line.';
const LIST_ANSWER = 'apple\nbanana\ncherry';

/** The document that the vector store tests insert, and then search for. */
const DOCUMENT = 'The secret word is pineapple.';
const VECTOR_STORE_PROMPT = 'Search the knowledge base for the secret word.';
const VECTOR_STORE_ANSWER = 'The knowledge base says the secret word is pineapple.';
const RERANK_PROMPT = 'Search the ranked knowledge base for the secret word.';
const RERANK_ANSWER = 'The ranked knowledge base says the secret word is pineapple.';
const QA_PROMPT = 'Ask the knowledge base for the secret word.';
const QA_TOOL_ANSWER = 'The QA chain found: pineapple.';
const QA_ANSWER = 'The QA tool says the secret word is pineapple.';
/**
 * The system message of the QA chain of the Vector Store Question Answer Tool starts with
 * this text. The system message contains the documents that the vector store found. The
 * user message contains only the question of the AI Agent.
 */
const QA_CHAIN_PROMPT_START = 'Use the following pieces of context';

const CODE_PROMPT = 'What is 21 doubled?';
const CODE_ANSWER = '21 doubled is 42.';

const DATE_PROMPT = 'In which year is 2024-03-05?';
const DATE_ANSWER = 'The year is 2024.';

const THINK_PROMPT = 'Think before you answer.';
const THINK_ANSWER = 'I thought about it.';

const MCP_PROMPT = 'What is 2 plus 3?';
const MCP_ANSWER = '2 plus 3 is 5.';

const VENDOR_PROMPT = 'Ask Claude for the capital of France.';
const VENDOR_QUESTION = 'What is the capital of France?';
const VENDOR_TOOL_ANSWER = 'The capital of France is Paris.';
const VENDOR_ANSWER = 'Claude says the capital of France is Paris.';

const NO_TOOL_RESULT_ANSWER = 'The tool did not return the expected result.';

const answer = (content: string) => ({ role: 'assistant', content });

const callTool = (name: string, args: IDataObject) => ({
	role: 'assistant',
	content: null,
	tool_calls: [
		{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
	],
});

/**
 * Asks for one call of the tool `name`. Gives `finalAnswer` only when the tool result
 * contains `expected`. Engine v1 sends the tool output as it is. Engine v2 sends the
 * tool items as a JSON array.
 */
const toolScript =
	(name: string, args: IDataObject, expected: string, finalAnswer: string) =>
	({ messages, tools = [] }: ChatRequest) => {
		const toolResult = messages.find((message) => message.role === 'tool');
		if (toolResult === undefined) {
			// The MCP Client tool adds a prefix to the names of the server tools.
			const offered = tools.find((tool) =>
				tool.function.name.toLowerCase().endsWith(name.toLowerCase()),
			);
			return callTool(offered?.function.name ?? name, args);
		}
		const found = typeof toolResult.content === 'string' && toolResult.content.includes(expected);
		return answer(found ? finalAnswer : NO_TOOL_RESULT_ANSWER);
	};

const SCRIPTS: Record<string, (request: ChatRequest) => object> = {
	[NAME_PROMPT]: () => answer(NAME_ANSWER),
	// Gives the name only when the memory loaded the first round of the conversation.
	[RECALL_PROMPT]: ({ messages }) =>
		answer(
			messages.some((message) => message.role === 'user' && message.content === NAME_PROMPT)
				? RECALL_ANSWER
				: NO_RECALL_ANSWER,
		),
	// The AI Agent adds this tool when an output parser is connected. Its schema wraps
	// the parser schema in `output`.
	[PARSER_PROMPT]: () => callTool('format_final_json_response', { output: { answer: 4 } }),
	[FIX_PROMPT]: () => answer(FIX_FIRST_ANSWER),
	[LIST_PROMPT]: () => answer(LIST_ANSWER),
	[VECTOR_STORE_PROMPT]: toolScript(
		'Knowledge_Base',
		{ input: 'secret word' },
		'pineapple',
		VECTOR_STORE_ANSWER,
	),
	[RERANK_PROMPT]: toolScript(
		'Ranked_Knowledge_Base',
		{ input: 'secret word' },
		'pineapple',
		RERANK_ANSWER,
	),
	[QA_PROMPT]: toolScript(
		'Ask_Knowledge_Base',
		{ input: 'What is the secret word?' },
		QA_TOOL_ANSWER,
		QA_ANSWER,
	),
	[CODE_PROMPT]: toolScript('Double', { input: '21' }, '42', CODE_ANSWER),
	[DATE_PROMPT]: toolScript('Format_Date', { date: '2024-03-05' }, '2024', DATE_ANSWER),
	[THINK_PROMPT]: toolScript('think', { input: 'a thought' }, 'a thought', THINK_ANSWER),
	[MCP_PROMPT]: toolScript('add', { a: 2, b: 3 }, '5', MCP_ANSWER),
	[VENDOR_PROMPT]: toolScript('Ask_Claude', { question: VENDOR_QUESTION }, 'Paris', VENDOR_ANSWER),
};

/** The requests that the mock Anthropic messages API got. */
const anthropicRequests: Array<{ model: string; messages: Array<{ content: unknown }> }> = [];

/**
 * The mock Anthropic messages API. It answers only the question that the AI Agent
 * gives to the Anthropic tool.
 */
function anthropicMessage(request: (typeof anthropicRequests)[number]) {
	anthropicRequests.push(request);
	const question = request.messages.at(-1)?.content;
	return {
		id: 'msg_test',
		type: 'message',
		role: 'assistant',
		model: request.model,
		content: [
			{ type: 'text', text: question === VENDOR_QUESTION ? VENDOR_TOOL_ANSWER : 'I do not know.' },
		],
		stop_reason: 'end_turn',
		usage: { input_tokens: 1, output_tokens: 1 },
	};
}

/**
 * The model of the output parser fixes the answer only when the fixing prompt contains
 * the answer that the parser could not parse.
 */
const fixScript = (prompt: string) => () =>
	answer(
		prompt.includes(FIX_FIRST_ANSWER)
			? JSON.stringify({ output: { answer: 4 } })
			: 'The fixing prompt does not contain the first answer.',
	);

/** The model of the QA tool answers only when the vector store found the document. */
const qaChainScript = (context: string) => () =>
	answer(context.includes(DOCUMENT) ? QA_TOOL_ANSWER : 'The QA chain found nothing.');

/**
 * The mock OpenAI embeddings API. All texts get the same vector, so a search finds
 * every document in the store.
 */
function embeddings(request: { input: string | string[]; encoding_format?: string }) {
	const inputs = Array.isArray(request.input) ? request.input : [request.input];
	const vector = [1, 0, 0];
	const embedding =
		request.encoding_format === 'base64'
			? Buffer.from(new Float32Array(vector).buffer).toString('base64')
			: vector;
	return {
		object: 'list',
		model: 'text-embedding-3-small',
		data: inputs.map((_, index) => ({ object: 'embedding', index, embedding })),
		usage: { prompt_tokens: 1, total_tokens: 1 },
	};
}

function chatCompletion(request: ChatRequest) {
	const prompt = request.messages.findLast((message) => message.role === 'user')?.content;
	const system = request.messages.find((message) => message.role === 'system')?.content;
	const script =
		typeof system === 'string' && system.startsWith(QA_CHAIN_PROMPT_START)
			? qaChainScript(system)
			: typeof prompt !== 'string'
				? undefined
				: prompt.startsWith(FIX_REQUEST_START)
					? fixScript(prompt)
					: SCRIPTS[prompt];
	if (script === undefined)
		throw new Error(`The mock OpenAI server has no script for ${String(prompt)}`);
	const message = script(request);
	return {
		id: 'chatcmpl-test',
		object: 'chat.completion',
		created: 0,
		model: 'gpt-4.1-mini',
		choices: [
			{
				index: 0,
				message,
				finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop',
				logprobs: null,
			},
		],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	};
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

// ---------------------------------------------------------------------------
// Credentials and the Code Tool runner
// ---------------------------------------------------------------------------

/** Set in `beforeAll`, when the mock server and the containers start. */
const credentialsByType: Record<string, IDataObject> = {};

/**
 * Runs the code of the Code Tool in this process. In n8n a task runner runs it, out of
 * the process of either engine, so the runner is not part of what this test compares.
 */
async function startRunnerTask(
	_additionalData: unknown,
	_jobType: string,
	settings: { code: string; additionalProperties: { query: unknown } },
) {
	// eslint-disable-next-line @typescript-eslint/no-implied-eval -- test code from this file only
	const run = new Function('query', settings.code) as (query: unknown) => unknown;
	return await Promise.resolve({ ok: true, result: run(settings.additionalProperties.query) });
}

async function additionalDataFactory(
	context: AdditionalDataContext,
): Promise<IWorkflowExecuteAdditionalData> {
	return {
		...(await testAdditionalDataFactory(context)),
		startRunnerTask,
		credentialsHelper: {
			// The PGVector Store has its own Postgres, with the pgvector extension.
			getDecrypted: async (
				_additionalData: unknown,
				nodeCredentials: { id: string | null },
				type: string,
			) =>
				await Promise.resolve(
					credentialsByType[nodeCredentials.id === 'pgvector' ? 'pgvector' : type],
				),
			isCredentialUsableByNode: () => true,
			// The mock APIs do not check the credentials.
			getParentTypes: () => [],
			preAuthentication: async () => await Promise.resolve(undefined),
			authenticate: async (_credentials: unknown, _type: string, requestOptions: unknown) =>
				await Promise.resolve(requestOptions),
		} as unknown as IWorkflowExecuteAdditionalData['credentialsHelper'],
	} as IWorkflowExecuteAdditionalData;
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

type SubNode = Parameters<typeof v1Workflow>[0][number] & {
	connectionType: NodeConnectionType;
	/** The node that the sub-node connects to. The default is the AI Agent. */
	connectTo?: string;
};

/** An AI Agent with the OpenAI Chat Model and `subNodes`. */
function agentV1Workflow(
	text: string,
	subNodes: SubNode[],
	agentParameters: IDataObject = {},
): IWorkflowBase {
	const connections: IConnections = {
		[TRIGGER.name]: mainTo('AI Agent'),
		'Chat Model': {
			ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
		},
	};
	for (const { name, connectionType, connectTo = 'AI Agent' } of subNodes) {
		connections[name] = {
			[connectionType]: [[{ node: connectTo, type: connectionType, index: 0 }]],
		};
	}
	return v1Workflow(
		[
			TRIGGER,
			{
				id: 'agent',
				name: 'AI Agent',
				type: AGENT_TYPE,
				typeVersion: 3.1,
				parameters: { promptType: 'define', text, options: {}, ...agentParameters },
			},
			{
				id: 'model',
				name: 'Chat Model',
				type: OPENAI_CHAT_MODEL_TYPE,
				typeVersion: 1.2,
				parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' }, options: {} },
				credentials: { openAiApi: { id: 'openai', name: 'OpenAI' } },
			},
			...subNodes.map(({ connectionType: _, connectTo: __, ...node }) => node),
		],
		connections,
	);
}

type MemoryCase = {
	label: string;
	type: string;
	typeVersion: number;
	credentialType: string;
	parameters?: IDataObject;
};

const MEMORY_CASES: MemoryCase[] = [
	{
		label: 'Postgres Chat Memory',
		type: POSTGRES_MEMORY_TYPE,
		typeVersion: 1.3,
		credentialType: 'postgres',
	},
	{
		label: 'Redis Chat Memory',
		type: REDIS_MEMORY_TYPE,
		typeVersion: 1.5,
		credentialType: 'redis',
	},
	{
		label: 'MongoDB Chat Memory',
		type: MONGODB_MEMORY_TYPE,
		typeVersion: 1.1,
		credentialType: 'mongoDb',
		parameters: { collectionName: 'n8n_chat_histories' },
	},
];

const memoryV1Workflow = (memory: MemoryCase, text: string, sessionKey: string) =>
	agentV1Workflow(text, [
		{
			id: 'memory',
			name: 'Memory',
			type: memory.type,
			typeVersion: memory.typeVersion,
			parameters: { sessionIdType: 'customKey', sessionKey, ...memory.parameters },
			credentials: { [memory.credentialType]: { id: 'store', name: 'Store' } },
			connectionType: 'ai_memory',
		},
	]);

const outputParserV1Workflow = () =>
	agentV1Workflow(
		PARSER_PROMPT,
		[
			{
				id: 'parser',
				name: 'Structured Output Parser',
				type: STRUCTURED_OUTPUT_PARSER_TYPE,
				typeVersion: 1.3,
				parameters: { schemaType: 'fromJson', jsonSchemaExample: '{ "answer": 4 }' },
				connectionType: 'ai_outputParser',
			},
		],
		{ hasOutputParser: true },
	);

/** A second OpenAI Chat Model, for the output parser to fix the answer with. */
const fixModel = (connectTo: string): SubNode => ({
	id: 'fix-model',
	name: 'Fix Model',
	type: OPENAI_CHAT_MODEL_TYPE,
	typeVersion: 1.2,
	parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' }, options: {} },
	credentials: { openAiApi: { id: 'openai', name: 'OpenAI' } },
	connectionType: 'ai_languageModel',
	connectTo,
});

/** The Structured Output Parser with "Auto-Fix Format" on, and its own model. */
const structuredAutoFixV1Workflow = () =>
	agentV1Workflow(
		FIX_PROMPT,
		[
			{
				id: 'parser',
				name: 'Structured Output Parser',
				type: STRUCTURED_OUTPUT_PARSER_TYPE,
				typeVersion: 1.3,
				parameters: { schemaType: 'fromJson', jsonSchemaExample: '{ "answer": 4 }', autoFix: true },
				connectionType: 'ai_outputParser',
			},
			fixModel('Structured Output Parser'),
		],
		{ hasOutputParser: true },
	);

/** The Auto-fixing Output Parser, with its own model and a Structured Output Parser. */
const autofixingV1Workflow = () =>
	agentV1Workflow(
		FIX_PROMPT,
		[
			{
				id: 'autofixing-parser',
				name: 'Auto-fixing Output Parser',
				type: AUTOFIXING_OUTPUT_PARSER_TYPE,
				typeVersion: 1,
				parameters: { options: {} },
				connectionType: 'ai_outputParser',
			},
			fixModel('Auto-fixing Output Parser'),
			{
				id: 'parser',
				name: 'Structured Output Parser',
				type: STRUCTURED_OUTPUT_PARSER_TYPE,
				typeVersion: 1.3,
				parameters: { schemaType: 'fromJson', jsonSchemaExample: '{ "answer": 4 }' },
				connectionType: 'ai_outputParser',
				connectTo: 'Auto-fixing Output Parser',
			},
		],
		{ hasOutputParser: true },
	);

const itemListV1Workflow = () =>
	agentV1Workflow(
		LIST_PROMPT,
		[
			{
				id: 'parser',
				name: 'Item List Output Parser',
				type: ITEM_LIST_OUTPUT_PARSER_TYPE,
				typeVersion: 1,
				parameters: { options: {} },
				connectionType: 'ai_outputParser',
			},
		],
		{ hasOutputParser: true },
	);

const embeddingsNode = (connectTo: string): SubNode => ({
	id: 'embeddings',
	name: 'Embeddings',
	type: OPENAI_EMBEDDINGS_TYPE,
	typeVersion: 1.2,
	parameters: { model: 'text-embedding-3-small', options: {} },
	credentials: { openAiApi: { id: 'openai', name: 'OpenAI' } },
	connectionType: 'ai_embedding',
	connectTo,
});

const pgVectorNode = (name: string, parameters: IDataObject) => ({
	id: name,
	name,
	type: PGVECTOR_TYPE,
	typeVersion: 1.3,
	parameters: { tableName: 'n8n_vectors', options: {}, ...parameters },
	credentials: { postgres: { id: 'pgvector', name: 'PGVector' } },
});

/** Trigger -> Postgres PGVector Store in insert mode, with a data loader and embeddings. */
const insertV1Workflow = () =>
	v1Workflow(
		[
			TRIGGER,
			pgVectorNode('Insert', { mode: 'insert' }),
			{
				id: 'loader',
				name: 'Data Loader',
				type: DATA_LOADER_TYPE,
				typeVersion: 1.1,
				parameters: { jsonMode: 'expressionData', jsonData: DOCUMENT, options: {} },
			},
			(({ connectionType: _, connectTo: __, ...node }) => node)(embeddingsNode('Insert')),
		],
		{
			[TRIGGER.name]: mainTo('Insert'),
			'Data Loader': { ai_document: [[{ node: 'Insert', type: 'ai_document', index: 0 }]] },
			Embeddings: { ai_embedding: [[{ node: 'Insert', type: 'ai_embedding', index: 0 }]] },
		},
	);

/** The Postgres PGVector Store as a tool of the AI Agent. */
const vectorStoreToolV1Workflow = () =>
	agentV1Workflow(VECTOR_STORE_PROMPT, [
		{
			...pgVectorNode('Knowledge Base', {
				mode: 'retrieve-as-tool',
				toolDescription: 'Searches the knowledge base',
			}),
			connectionType: 'ai_tool',
		},
		embeddingsNode('Knowledge Base'),
	]);

/** The Postgres PGVector Store as a tool of the AI Agent, with the Cohere reranker. */
const rerankerV1Workflow = () =>
	agentV1Workflow(RERANK_PROMPT, [
		{
			...pgVectorNode('Ranked Knowledge Base', {
				mode: 'retrieve-as-tool',
				toolDescription: 'Searches the knowledge base',
				useReranker: true,
			}),
			connectionType: 'ai_tool',
		},
		embeddingsNode('Ranked Knowledge Base'),
		{
			id: 'reranker',
			name: 'Reranker Cohere',
			type: COHERE_RERANKER_TYPE,
			typeVersion: 1,
			parameters: { modelName: 'rerank-v3.5', topN: 3 },
			credentials: { cohereApi: { id: 'cohere', name: 'Cohere' } },
			connectionType: 'ai_reranker',
			connectTo: 'Ranked Knowledge Base',
		},
	]);

/**
 * Catches the calls of the Cohere client to its rerank API. The Cohere client has no
 * setting for the base URL, and it uses the global `fetch`. Both engines run the node
 * code in the process of this test. The mock gives each document the same score, and
 * keeps the documents that it got for the assertions.
 */
function mockCohereRerank() {
	const requests: Array<{ query: string; documents: unknown[] }> = [];
	const originalFetch = globalThis.fetch;
	const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!url.startsWith('https://api.cohere.com/')) return await originalFetch(input, init);
		if (typeof init?.body !== 'string') throw new Error('The Cohere client sent no JSON body');
		const body = JSON.parse(init.body) as { query: string; documents: unknown[] };
		requests.push(body);
		const results = body.documents.map((_, index) => ({ index, relevance_score: 0.9 }));
		return new Response(JSON.stringify({ id: 'rerank-test', results }), {
			headers: { 'content-type': 'application/json' },
		});
	});
	return { requests, restore: () => spy.mockRestore() };
}

/** The Vector Store Question Answer Tool, with the Postgres PGVector Store and its own model. */
const vectorStoreQaToolV1Workflow = () =>
	agentV1Workflow(QA_PROMPT, [
		{
			id: 'qa-tool',
			name: 'Ask Knowledge Base',
			type: VECTOR_STORE_QA_TOOL_TYPE,
			typeVersion: 1.1,
			parameters: { description: 'Answers questions about the knowledge base', topK: 4 },
			connectionType: 'ai_tool',
		},
		{
			...pgVectorNode('Vector Store', { mode: 'retrieve' }),
			connectionType: 'ai_vectorStore',
			connectTo: 'Ask Knowledge Base',
		},
		embeddingsNode('Vector Store'),
		{ ...fixModel('Ask Knowledge Base'), id: 'qa-model', name: 'QA Model' },
	]);

const codeToolV1Workflow = () =>
	agentV1Workflow(CODE_PROMPT, [
		{
			id: 'code-tool',
			name: 'Double',
			type: CODE_TOOL_TYPE,
			typeVersion: 1.3,
			parameters: {
				description: 'Doubles the number in the input',
				language: 'javaScript',
				jsCode: 'return String(Number(query) * 2);',
			},
			connectionType: 'ai_tool',
		},
	]);

/** The Anthropic node as a tool. It stands for all the AI vendor nodes as tools. */
const anthropicToolV1Workflow = () =>
	agentV1Workflow(VENDOR_PROMPT, [
		{
			id: 'anthropic-tool',
			name: 'Ask Claude',
			type: ANTHROPIC_TOOL_TYPE,
			typeVersion: 1,
			parameters: {
				toolDescription: 'Asks Claude a question',
				resource: 'text',
				operation: 'message',
				modelId: { __rl: true, mode: 'list', value: 'claude-sonnet-4-5' },
				messages: {
					values: [
						{
							content: "={{ $fromAI('question', 'The question for Claude', 'string') }}",
							role: 'user',
						},
					],
				},
				options: {},
			},
			credentials: { anthropicApi: { id: 'anthropic', name: 'Anthropic' } },
			connectionType: 'ai_tool',
		},
	]);

const dateTimeToolV1Workflow = () =>
	agentV1Workflow(DATE_PROMPT, [
		{
			id: 'date-tool',
			name: 'Format Date',
			type: DATE_TIME_TOOL_TYPE,
			typeVersion: 2,
			parameters: {
				toolDescription: 'Formats a date',
				operation: 'formatDate',
				date: "={{ $fromAI('date', 'The date to format', 'string') }}",
				format: 'custom',
				customFormat: 'yyyy',
				outputFieldName: 'formattedDate',
				options: {},
			},
			connectionType: 'ai_tool',
		},
	]);

const thinkToolV1Workflow = () =>
	agentV1Workflow(THINK_PROMPT, [
		{
			id: 'think-tool',
			name: 'Think',
			type: THINK_TOOL_TYPE,
			typeVersion: 1.1,
			parameters: {},
			connectionType: 'ai_tool',
		},
	]);

const mcpClientToolV1Workflow = (endpointUrl: string) =>
	agentV1Workflow(MCP_PROMPT, [
		{
			id: 'mcp-tool',
			name: 'MCP Client',
			type: MCP_CLIENT_TOOL_TYPE,
			typeVersion: 1.4,
			parameters: { endpointUrl, serverTransport: 'httpStreamable', include: 'all', options: {} },
			connectionType: 'ai_tool',
		},
	]);

/**
 * Starts an MCP server with one tool, `add`. Each request gets its own server and
 * transport, because a stateless transport handles one request only.
 */
async function startMcpServer(): Promise<Server> {
	const mcpServer = createServer((request, response) => {
		const server = new McpServer({ name: 'test-mcp-server', version: '1.0.0' });
		server.registerTool(
			'add',
			{
				description: 'Adds two numbers',
				inputSchema: { a: z.number(), b: z.number() },
			},
			async ({ a, b }) =>
				await Promise.resolve({ content: [{ type: 'text', text: String(a + b) }] }),
		);
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
		void server
			.connect(transport)
			.then(async () => await transport.handleRequest(request, response))
			.catch(() => {
				if (!response.headersSent) response.writeHead(500).end();
			});
	});
	await new Promise<void>((resolve) => mcpServer.listen(0, '127.0.0.1', resolve));
	return mcpServer;
}

/** The node types that the test loads from the langchain package. */
const LANGCHAIN_NODE_TYPES = [
	AGENT_TYPE,
	OPENAI_CHAT_MODEL_TYPE,
	POSTGRES_MEMORY_TYPE,
	REDIS_MEMORY_TYPE,
	MONGODB_MEMORY_TYPE,
	STRUCTURED_OUTPUT_PARSER_TYPE,
	AUTOFIXING_OUTPUT_PARSER_TYPE,
	ITEM_LIST_OUTPUT_PARSER_TYPE,
	PGVECTOR_TYPE,
	OPENAI_EMBEDDINGS_TYPE,
	DATA_LOADER_TYPE,
	VECTOR_STORE_QA_TOOL_TYPE,
	COHERE_RERANKER_TYPE,
	CODE_TOOL_TYPE,
	THINK_TOOL_TYPE,
	MCP_CLIENT_TOOL_TYPE,
	ANTHROPIC_TYPE,
];

describe('AI Agent sub-nodes (integration)', () => {
	let postgres: StartedPostgreSqlContainer;
	let redis: StartedRedisContainer;
	let mongo: StartedTestContainer;
	let pgvector: StartedPostgreSqlContainer;
	let server: Server;
	let mcpServer: Server;
	let mcpEndpointUrl: string;
	const engine = new EngineTestRuntime({ nodeTypes, additionalDataFactory });

	beforeAll(async () => {
		const loader = new LazyPackageDirectoryLoader(
			dirname(require.resolve(`${LANGCHAIN}/package.json`)),
			[],
			LANGCHAIN_NODE_TYPES,
		);
		await loader.loadAll();
		for (const type of LANGCHAIN_NODE_TYPES) {
			registry.set(type, loader.getNode(type.slice(LANGCHAIN.length + 1)).type);
		}
		registry.set(ANTHROPIC_TOOL_TYPE, asAiTool(registry.get(ANTHROPIC_TYPE) as INodeType));

		server = createServer((request, response) => {
			if (request.url === '/v1/embeddings') {
				void readBody(request).then((body) => {
					response.setHeader('content-type', 'application/json');
					response.end(JSON.stringify(embeddings(JSON.parse(body) as never)));
				});
				return;
			}
			if (request.url === '/v1/messages') {
				void readBody(request).then((body) => {
					response.setHeader('content-type', 'application/json');
					response.end(JSON.stringify(anthropicMessage(JSON.parse(body) as never)));
				});
				return;
			}
			if (request.url !== '/v1/chat/completions') {
				response.statusCode = 404;
				response.end();
				return;
			}
			void readBody(request).then((body) => {
				try {
					const completion = chatCompletion(JSON.parse(body) as ChatRequest);
					response.setHeader('content-type', 'application/json');
					response.end(JSON.stringify(completion));
				} catch (error) {
					response.statusCode = 500;
					response.end(JSON.stringify({ error: { message: (error as Error).message } }));
				}
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const mockServerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		credentialsByType.openAiApi = { apiKey: 'test-key', url: `${mockServerUrl}/v1` };
		credentialsByType.cohereApi = { apiKey: 'test-key' };
		credentialsByType.anthropicApi = { apiKey: 'test-key', url: mockServerUrl };

		mcpServer = await startMcpServer();
		mcpEndpointUrl = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}/mcp`;

		[postgres, redis, mongo, pgvector] = await Promise.all([
			new PostgreSqlContainer('postgres:18-alpine').start(),
			new RedisContainer('redis:7-alpine').start(),
			new GenericContainer('mongo:8')
				.withExposedPorts(27017)
				.withWaitStrategy(Wait.forListeningPorts())
				.start(),
			new PostgreSqlContainer('pgvector/pgvector:pg17').start(),
		]);
		// The Postgres memory stores its chat history in the engine's own database.
		credentialsByType.postgres = {
			host: postgres.getHost(),
			port: postgres.getPort(),
			database: postgres.getDatabase(),
			user: postgres.getUsername(),
			password: postgres.getPassword(),
			maxConnections: 2,
			ssl: 'disable',
			sshTunnel: false,
		};
		credentialsByType.pgvector = {
			host: pgvector.getHost(),
			port: pgvector.getPort(),
			database: pgvector.getDatabase(),
			user: pgvector.getUsername(),
			password: pgvector.getPassword(),
			maxConnections: 2,
			ssl: 'disable',
			sshTunnel: false,
		};
		credentialsByType.redis = {
			host: redis.getHost(),
			port: redis.getPort(),
			database: 0,
			ssl: false,
		};
		credentialsByType.mongoDb = {
			configurationType: 'connectionString',
			connectionString: `mongodb://${mongo.getHost()}:${mongo.getMappedPort(27017)}`,
			database: 'n8n',
		};
		await engine.start(postgres.getConnectionUri());
	}, 180_000);

	afterAll(async () => {
		try {
			await engine.stop();
		} finally {
			await Promise.allSettled([
				postgres?.stop(),
				redis?.stop(),
				mongo?.stop(),
				pgvector?.stop(),
				server && new Promise((resolve) => server.close(resolve)),
				mcpServer &&
					new Promise((resolve) => {
						mcpServer.closeAllConnections();
						mcpServer.close(resolve);
					}),
			]);
			restoreUserFolder();
		}
	});

	const runWorkflow = makeRunWorkflow(() => engine);

	/** The output items of the AI Agent on engine v1. */
	async function agentOutputOnEngineV1(workflow: IWorkflowBase) {
		const run = await runOnEngineV1(workflow, nodeTypes, additionalDataFactory);
		expect(run.data.resultData.error).toBeUndefined();
		return run.data.resultData.runData['AI Agent']?.[0]?.data?.main;
	}

	/** The output items of the AI Agent on engine v2. */
	async function agentOutputOnEngineV2(workflow: IWorkflowBase) {
		const graph = converter.convert(workflow);
		const { execution, view, byNode } = await runWorkflow(graph, [[{ json: {} }]], 'manual');
		expect(byNode('agent')?.error).toBeNull();
		expect(execution.status).toBe('completed');
		return toV1RunExecutionData(graph, view.steps ?? []).resultData.runData['AI Agent']?.[0]?.data
			?.main;
	}

	const output = (json: IDataObject) => [[expect.objectContaining({ json })]];

	it.each(MEMORY_CASES)(
		'recalls the first round of a conversation in a second execution with the $label on engine v2, with the same AI Agent output as engine v1',
		async (memory) => {
			const v1First = await agentOutputOnEngineV1(memoryV1Workflow(memory, NAME_PROMPT, 'v1'));
			const v1Second = await agentOutputOnEngineV1(memoryV1Workflow(memory, RECALL_PROMPT, 'v1'));
			expect(v1First).toEqual(output({ output: NAME_ANSWER }));
			expect(v1Second).toEqual(output({ output: RECALL_ANSWER }));

			// Another session, so engine v2 cannot read what engine v1 stored.
			const v2First = await agentOutputOnEngineV2(memoryV1Workflow(memory, NAME_PROMPT, 'v2'));
			const v2Second = await agentOutputOnEngineV2(memoryV1Workflow(memory, RECALL_PROMPT, 'v2'));
			expect(v2First).toEqual(v1First);
			expect(v2Second).toEqual(v1Second);
		},
	);

	it('parses the final answer with the Structured Output Parser on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(outputParserV1Workflow());
		expect(v1Items).toEqual(output({ output: { answer: 4 } }));

		expect(await agentOutputOnEngineV2(outputParserV1Workflow())).toEqual(v1Items);
	});

	it.each([
		{
			label: 'Structured Output Parser with Auto-Fix Format on',
			workflow: structuredAutoFixV1Workflow,
		},
		{ label: 'Auto-fixing Output Parser', workflow: autofixingV1Workflow },
	])(
		'fixes the final answer with the model of the $label on engine v2, with the same AI Agent output as engine v1',
		async ({ workflow }) => {
			const v1Items = await agentOutputOnEngineV1(workflow());
			// The mock server gives valid JSON only when the parser asks its own model for a fix.
			expect(v1Items).toEqual(output({ output: { answer: 4 } }));

			expect(await agentOutputOnEngineV2(workflow())).toEqual(v1Items);
		},
	);

	it('splits the final answer into items with the Item List Output Parser on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(itemListV1Workflow());
		expect(JSON.stringify(v1Items)).toContain('banana');

		expect(await agentOutputOnEngineV2(itemListV1Workflow())).toEqual(v1Items);
	});

	describe('vector stores', () => {
		beforeAll(async () => {
			// Engine v1 inserts the document that the tests search for.
			const run = await runOnEngineV1(insertV1Workflow(), nodeTypes, additionalDataFactory);
			expect(run.data.resultData.error).toBeUndefined();
		});

		it('finds a document with the Postgres PGVector Store as a tool on engine v2, with the same AI Agent output as engine v1', async () => {
			const v1Items = await agentOutputOnEngineV1(vectorStoreToolV1Workflow());
			// The mock server gives the answer only after the tool finds the document.
			expect(v1Items).toEqual(output({ output: VECTOR_STORE_ANSWER }));

			expect(await agentOutputOnEngineV2(vectorStoreToolV1Workflow())).toEqual(v1Items);
		});

		it('reranks the documents that the PGVector Store tool finds with the Cohere reranker on engine v2, with the same AI Agent output as engine v1', async () => {
			const cohere = mockCohereRerank();
			try {
				const v1Items = await agentOutputOnEngineV1(rerankerV1Workflow());
				expect(v1Items).toEqual(output({ output: RERANK_ANSWER }));
				expect(await agentOutputOnEngineV2(rerankerV1Workflow())).toEqual(v1Items);

				// One rerank call for each engine, with the document that the store found.
				expect(cohere.requests).toHaveLength(2);
				for (const request of cohere.requests) {
					expect(request.query).toBe('secret word');
					expect(JSON.stringify(request.documents)).toContain(DOCUMENT);
				}
			} finally {
				cohere.restore();
			}
		});

		it('answers with the Vector Store Question Answer Tool on engine v2, with the same AI Agent output as engine v1', async () => {
			const v1Items = await agentOutputOnEngineV1(vectorStoreQaToolV1Workflow());
			// The mock server gives the answer only after the QA chain finds the document.
			expect(v1Items).toEqual(output({ output: QA_ANSWER }));

			expect(await agentOutputOnEngineV2(vectorStoreQaToolV1Workflow())).toEqual(v1Items);
		});
	});

	it('runs one Code Tool call on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(codeToolV1Workflow());
		// The mock server gives the answer only after it gets the Code Tool result.
		expect(v1Items).toEqual(output({ output: CODE_ANSWER }));

		expect(await agentOutputOnEngineV2(codeToolV1Workflow())).toEqual(v1Items);
	});

	it('runs one call of the Date & Time node as a tool, with a $fromAI parameter, on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(dateTimeToolV1Workflow());
		// The mock server gives the answer only after it gets the formatted date.
		expect(v1Items).toEqual(output({ output: DATE_ANSWER }));

		expect(await agentOutputOnEngineV2(dateTimeToolV1Workflow())).toEqual(v1Items);
	});

	it('runs one call of the Anthropic node as a tool, with a $fromAI parameter, on engine v2, with the same AI Agent output as engine v1', async () => {
		anthropicRequests.length = 0;
		const v1Items = await agentOutputOnEngineV1(anthropicToolV1Workflow());

		expect(v1Items).toEqual(output({ output: VENDOR_ANSWER }));
		expect(await agentOutputOnEngineV2(anthropicToolV1Workflow())).toEqual(v1Items);
		// One request of the tool on each engine.
		expect(anthropicRequests).toHaveLength(2);
	});

	it('runs one Think tool call on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(thinkToolV1Workflow());
		// The mock server gives the answer only after it gets the thought back.
		expect(v1Items).toEqual(output({ output: THINK_ANSWER }));

		expect(await agentOutputOnEngineV2(thinkToolV1Workflow())).toEqual(v1Items);
	});

	it('runs one call of a tool of an MCP server through the MCP Client tool on engine v2, with the same AI Agent output as engine v1', async () => {
		const v1Items = await agentOutputOnEngineV1(mcpClientToolV1Workflow(mcpEndpointUrl));
		// The mock server gives the answer only after it gets the sum from the MCP server.
		expect(v1Items).toEqual(output({ output: MCP_ANSWER }));

		expect(await agentOutputOnEngineV2(mcpClientToolV1Workflow(mcpEndpointUrl))).toEqual(v1Items);
	});
});
