import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { ExecutionLifecycleHooks, LazyPackageDirectoryLoader, WorkflowExecute } from 'n8n-core';
import { HttpRequest } from 'n8n-nodes-base/dist/nodes/HttpRequest/HttpRequest.node';
import { Set as SetNode } from 'n8n-nodes-base/dist/nodes/Set/Set.node';
import { SplitInBatches } from 'n8n-nodes-base/dist/nodes/SplitInBatches/SplitInBatches.node';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import { SplitOut } from 'n8n-nodes-base/nodes/Transform/SplitOut/SplitOut.node';
import type {
	IConnections,
	IDataObject,
	INodeCredentials,
	INodeType,
	IRunData,
	ITaskData,
	IVersionedNodeType,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import {
	createRunExecutionData,
	jsonParse,
	NodeConnectionTypes,
	NodeHelpers,
	Workflow,
} from 'n8n-workflow';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	type Assignment,
	converter,
	loopNode,
	mainTo,
	makeRunWorkflow,
	setNode,
	splitOutNode,
	toNodeTypes,
	TRIGGER,
} from './acceptance-fixtures';
import { testAdditionalDataFactory, v1Workflow } from './fixtures';
import {
	type ScriptRound,
	TEST_CHAT_MODEL_ANSWER,
	TEST_CHAT_MODEL_FAILING_PROMPT,
	TEST_CHAT_MODEL_TOKEN_USAGE,
	TEST_CHAT_MODEL_TYPE,
	TestChatModel,
	testChatModelNode,
} from './test-chat-model';
import { EngineTestRuntime } from '../testing';
import type { AdditionalDataContext } from '../types';
import { toV1RunExecutionData } from '../v1-execution-read';

// Without this, the test writes `.n8n/config` into the real user folder.
const restoreUserFolder = vi.hoisted(() => {
	const { mkdtempSync, rmSync } = process.getBuiltinModule('fs');
	const { tmpdir } = process.getBuiltinModule('os');
	const { join } = process.getBuiltinModule('path');
	const originalUserFolder = process.env.N8N_USER_FOLDER;
	const testUserFolder = mkdtempSync(join(tmpdir(), 'n8n-engine-agent-test-'));
	process.env.N8N_USER_FOLDER = testUserFolder;
	return () => {
		if (originalUserFolder === undefined) delete process.env.N8N_USER_FOLDER;
		else process.env.N8N_USER_FOLDER = originalUserFolder;
		rmSync(testUserFolder, { recursive: true, force: true });
	};
});

const AGENT_TYPE = '@n8n/n8n-nodes-langchain.agent';
const MEMORY_TYPE = '@n8n/n8n-nodes-langchain.memoryPostgresChat';
const CALCULATOR_TYPE = '@n8n/n8n-nodes-langchain.toolCalculator';
const HTTP_REQUEST_TOOL_TYPE = 'n8n-nodes-base.httpRequestTool';
const HTTP_REQUEST_VERSION = 4.2;
const OPENAI_CHAT_MODEL_TYPE = '@n8n/n8n-nodes-langchain.lmChatOpenAi';

// A reduced copy of convertNodeToAiTool in packages/cli/src/tool-generation/ai-tools.ts: this package cannot depend on the CLI.
// It does not change `displayName`, and does not add `descriptionType` or `usableAsTool`. The engines find
// tools only from the `ai_tool` connection, so these tests do not need these fields.
function asTool(nodeType: INodeType): INodeType {
	const { description } = nodeType;
	return Object.create(nodeType, {
		description: {
			value: {
				...description,
				name: `${description.name}Tool`,
				inputs: [],
				outputs: [NodeConnectionTypes.AiTool],
				properties: [
					{ displayName: 'Description', name: 'toolDescription', type: 'string', default: '' },
					...description.properties,
				],
			},
		},
	}) as INodeType;
}

const registry = new Map<string, INodeType | IVersionedNodeType>([
	['n8n-nodes-base.manualTrigger', new ManualTrigger()],
	['n8n-nodes-base.set', new SetNode()],
	['n8n-nodes-base.splitOut', new SplitOut()],
	['n8n-nodes-base.splitInBatches', new SplitInBatches()],
	[
		HTTP_REQUEST_TOOL_TYPE,
		asTool(NodeHelpers.getVersionedNodeType(new HttpRequest(), HTTP_REQUEST_VERSION)),
	],
	[TEST_CHAT_MODEL_TYPE, new TestChatModel()],
]);
const nodeTypes = toNodeTypes(registry);

const agentV1Workflow = ({
	text = 'Say hello',
	withMemory = false,
}: { text?: string; withMemory?: boolean } = {}) =>
	v1Workflow(
		[
			TRIGGER,
			{
				id: 'agent',
				name: 'AI Agent',
				type: AGENT_TYPE,
				typeVersion: 3.1,
				parameters: { promptType: 'define', text, options: {} },
			},
			testChatModelNode([{ text: TEST_CHAT_MODEL_ANSWER }]),
			...(withMemory
				? [
						{
							id: 'memory',
							name: 'Memory',
							type: MEMORY_TYPE,
							typeVersion: 1.3,
							parameters: { sessionIdType: 'customKey', sessionKey: 'session-1' },
							credentials: { postgres: { id: 'cred-pg', name: 'Postgres account' } },
						},
					]
				: []),
		],
		{
			'When clicking Execute': mainTo('AI Agent'),
			'Chat Model': {
				ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
			},
			...(withMemory
				? { Memory: { ai_memory: [[{ node: 'AI Agent', type: 'ai_memory', index: 0 }]] } }
				: {}),
		},
	);

const calculator = { id: 'calculator', name: 'Calculator', type: CALCULATOR_TYPE };

const httpTool = (id: string, name: string, url: string) => ({
	id,
	name,
	type: HTTP_REQUEST_TOOL_TYPE,
	typeVersion: HTTP_REQUEST_VERSION,
	parameters: { toolDescription: 'Sends a request', url, options: {} },
});

const ECHO_TOOL_ID = 'echo';

const echoTool = (url: string) => httpTool(ECHO_TOOL_ID, 'Echo', url);

const afterNode = (assignments: Assignment[]) => setNode('after', 'After', assignments);

const RESULTS_AFTER = afterNode([
	{ name: 'answer', value: '={{ $json.output }}', type: 'string' },
	{
		name: 'results',
		value: '={{ $json.intermediateSteps.map((step) => step.observation) }}',
		type: 'array',
	},
]);

function agentWorkflow({
	items = [{}],
	script,
	tools,
	inLoop = false,
	after = RESULTS_AFTER,
}: {
	items?: IDataObject[];
	script: ScriptRound[];
	tools: Array<{ id: string; name: string; type: string }>;
	inLoop?: boolean;
	after?: ReturnType<typeof afterNode>;
}) {
	const connections: IConnections = {
		'When clicking Execute': mainTo('Input'),
		Input: mainTo('Split'),
		'Chat Model': {
			ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
		},
	};
	for (const tool of tools) {
		connections[tool.name] = { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] };
	}
	const loopNodes = [];
	if (inLoop) {
		loopNodes.push(loopNode('loop', 'Loop Over Items', 1));
		connections.Split = mainTo('Loop Over Items');
		connections['Loop Over Items'] = {
			main: [
				[{ node: 'After', type: 'main', index: 0 }],
				[{ node: 'AI Agent', type: 'main', index: 0 }],
			],
		};
		connections['AI Agent'] = mainTo('Loop Over Items');
	} else {
		connections.Split = mainTo('AI Agent');
		connections['AI Agent'] = mainTo('After');
	}

	return v1Workflow(
		[
			TRIGGER,
			{
				id: 'input',
				name: 'Input',
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				parameters: { mode: 'raw', jsonOutput: JSON.stringify({ items }), options: {} },
			},
			splitOutNode('split', 'Split', 'items'),
			...loopNodes,
			{
				id: 'agent',
				name: 'AI Agent',
				type: AGENT_TYPE,
				typeVersion: 3.1,
				parameters: {
					promptType: 'define',
					text: 'Say hello',
					options: { returnIntermediateSteps: true },
				},
			},
			testChatModelNode(script),
			...tools,
			after,
		],
		connections,
	);
}

const OPENAI_CREDENTIALS: INodeCredentials = { openAiApi: { id: 'openai', name: 'OpenAI' } };

const OPENAI_ANSWER = 'The answer is 4.';

const OPENAI_NO_RESULT_ANSWER = 'The Calculator did not return 4.';

/** An AI Agent with the real OpenAI Chat Model and the Calculator tool. */
const openAiAgentV1Workflow = () =>
	v1Workflow(
		[
			TRIGGER,
			{
				id: 'agent',
				name: 'AI Agent',
				type: AGENT_TYPE,
				typeVersion: 3.1,
				parameters: { promptType: 'define', text: 'What is 2+2?', options: {} },
			},
			{
				id: 'model',
				name: 'Chat Model',
				type: OPENAI_CHAT_MODEL_TYPE,
				typeVersion: 1.2,
				parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' }, options: {} },
				credentials: OPENAI_CREDENTIALS,
			},
			calculator,
		],
		{
			'When clicking Execute': mainTo('AI Agent'),
			'Chat Model': {
				ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
			},
			Calculator: { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] },
		},
	);

/**
 * Tells if the content of a `tool` message is the Calculator result for 2+2. Engine v1
 * sends the tool output as it is. Engine v2 sends the tool items as a JSON array.
 */
function isCalculatorResult(content: unknown): boolean {
	if (typeof content !== 'string') return false;
	if (content.trim() === '4') return true;
	try {
		const parsed: unknown = JSON.parse(content);
		return (
			Array.isArray(parsed) &&
			parsed.some(
				(item: unknown) =>
					typeof item === 'object' &&
					item !== null &&
					String((item as { response?: unknown }).response) === '4',
			)
		);
	} catch {
		return false;
	}
}

/**
 * The mock OpenAI chat completions API. It asks for one Calculator call. It gives the
 * final answer only when the request contains the Calculator result 4, and a different
 * answer for all other tool results (for example, an error).
 */
function openAiChatCompletion(body: { messages: Array<{ role: string; content?: unknown }> }) {
	const toolResult = body.messages.find((message) => message.role === 'tool');
	const hasToolResult = toolResult !== undefined;
	const message = hasToolResult
		? {
				role: 'assistant',
				content: isCalculatorResult(toolResult.content) ? OPENAI_ANSWER : OPENAI_NO_RESULT_ANSWER,
			}
		: {
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_1',
						type: 'function',
						function: { name: 'Calculator', arguments: JSON.stringify({ input: '2+2' }) },
					},
				],
			};
	return {
		id: 'chatcmpl-test',
		object: 'chat.completion',
		created: 0,
		model: 'gpt-4.1-mini',
		choices: [
			{ index: 0, message, finish_reason: hasToolResult ? 'stop' : 'tool_calls', logprobs: null },
		],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	};
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

async function runOnEngineV1(
	workflowBase: IWorkflowBase,
	createAdditionalData: (
		context: AdditionalDataContext,
	) => Promise<IWorkflowExecuteAdditionalData> = testAdditionalDataFactory,
) {
	const workflow = new Workflow({
		id: workflowBase.id,
		nodes: workflowBase.nodes,
		connections: workflowBase.connections,
		active: false,
		nodeTypes,
	});
	const trigger = workflow.getNode(TRIGGER.name);
	if (!trigger) throw new Error('The workflow has no trigger');

	const mode = 'manual';
	const executionId = 'exec-v1';
	const additionalData = await createAdditionalData({
		executionId,
		workflowId: workflowBase.id,
		mode,
	});
	additionalData.hooks = new ExecutionLifecycleHooks(mode, executionId, workflowBase);
	const runExecutionData = createRunExecutionData({
		executionData: {
			nodeExecutionStack: [{ node: trigger, data: { main: [[{ json: {} }]] }, source: null }],
		},
	});

	return await new WorkflowExecute(additionalData, mode, runExecutionData).processRunExecutionData(
		workflow,
	);
}

const outputsOf = (runData: IRunData, nodeName: string) =>
	runData[nodeName]?.map((run) => run.data?.main);

const afterItems = (runData: IRunData) =>
	runData.After?.[0]?.data?.main[0]?.map(({ json }) => json);

describe('AI Agent (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let server: Server;
	let baseUrl = '';
	// The memory node stores its chat history in the engine's own database.
	const postgresCredential = () => ({
		host: container.getHost(),
		port: container.getPort(),
		database: container.getDatabase(),
		user: container.getUsername(),
		password: container.getPassword(),
		maxConnections: 2,
		ssl: 'disable',
		sshTunnel: false,
	});
	/**
	 * Gives the Postgres credential of the memory node, and the OpenAI credential of the
	 * OpenAI Chat Model with the URL of the mock server.
	 */
	const additionalDataFactory = async (
		context: AdditionalDataContext,
	): Promise<IWorkflowExecuteAdditionalData> => ({
		...(await testAdditionalDataFactory(context)),
		credentialsHelper: {
			getDecrypted: async (_additionalData: unknown, _nodeCredentials: unknown, type: string) =>
				await Promise.resolve(
					type === 'postgres' ? postgresCredential() : { apiKey: 'test-key', url: `${baseUrl}/v1` },
				),
			isCredentialUsableByNode: () => true,
		} as unknown as IWorkflowExecuteAdditionalData['credentialsHelper'],
	});
	const engine = new EngineTestRuntime({ nodeTypes, additionalDataFactory });

	beforeAll(async () => {
		const loader = new LazyPackageDirectoryLoader(
			dirname(require.resolve('@n8n/n8n-nodes-langchain/package.json')),
			[],
			[AGENT_TYPE, CALCULATOR_TYPE, MEMORY_TYPE, OPENAI_CHAT_MODEL_TYPE],
		);
		await loader.loadAll();
		registry.set(AGENT_TYPE, loader.getNode('agent').type);
		registry.set(CALCULATOR_TYPE, loader.getNode('toolCalculator').type);
		registry.set(MEMORY_TYPE, loader.getNode('memoryPostgresChat').type);
		registry.set(OPENAI_CHAT_MODEL_TYPE, loader.getNode('lmChatOpenAi').type);

		server = createServer((request, response) => {
			const url = request.url ?? '';
			if (url === '/v1/chat/completions') {
				void readBody(request).then((body) => {
					response.setHeader('content-type', 'application/json');
					response.end(JSON.stringify(openAiChatCompletion(JSON.parse(body))));
				});
				return;
			}
			response.statusCode = url.startsWith('/fail') ? 500 : 200;
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ url }));
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		container = await new PostgreSqlContainer('postgres:18-alpine').start();
		await engine.start(container.getConnectionUri());
	}, 120_000);

	afterAll(async () => {
		try {
			await engine.stop();
		} finally {
			try {
				if (container) await container.stop();
			} finally {
				try {
					if (server) await new Promise((resolve) => server.close(resolve));
				} finally {
					restoreUserFolder();
				}
			}
		}
	});

	const runWorkflow = makeRunWorkflow(() => engine);

	async function runOnEngineV2(workflow: IWorkflowBase) {
		const graph = converter.convert(workflow);
		const run = await runWorkflow(graph, [[{ json: {} }]], 'manual');
		return {
			...run,
			runData: toV1RunExecutionData(graph, run.view.steps ?? []).resultData.runData,
		};
	}

	const journalOf = async (executionId: string) =>
		await engine.dataSource.query<
			Array<{ step_id: string; attempt: number; round: number; payload: IDataObject }>
		>(
			'SELECT step_id, attempt, round, payload FROM workflow_step_journal WHERE execution_id = $1 ORDER BY id',
			[executionId],
		);

	const modelCall = {
		type: 'sub-node-run',
		node: 'Chat Model',
		connectionType: 'ai_languageModel',
		status: 'success',
		output: [
			[
				{
					json: {
						response: {
							generations: [[expect.objectContaining({ text: TEST_CHAT_MODEL_ANSWER })]],
						},
						tokenUsage: TEST_CHAT_MODEL_TOKEN_USAGE,
					},
				},
			],
		],
	};

	const memoryCall = (action: string) => ({
		type: 'sub-node-run',
		node: 'Memory',
		connectionType: 'ai_memory',
		status: 'success',
		output: [[{ json: expect.objectContaining({ action }) }]],
	});

	it('completes an AI Agent V3 with a chat model sub-node and no tool on engine v2 with the model answer as output, and the same output items as engine v1', async () => {
		const workflow = agentWorkflow({ script: [{ text: TEST_CHAT_MODEL_ANSWER }], tools: [] });

		const v2 = await runOnEngineV2(workflow);

		expect(v2.byNode('agent')?.error).toBeNull();
		expect(v2.execution.status).toBe('completed');
		const v2Items = v2.runData['AI Agent']?.[0]?.data?.main;
		expect(v2Items).toEqual([
			[
				expect.objectContaining({
					json: { output: TEST_CHAT_MODEL_ANSWER, intermediateSteps: [] },
				}),
			],
		]);

		const v1Run = await runOnEngineV1(workflow);
		expect(v1Run.data.resultData.error).toBeUndefined();
		expect(v2Items).toEqual(v1Run.data.resultData.runData['AI Agent']?.[0]?.data?.main);
	});

	it('writes one journal entry with token usage for each of the two chat model calls of the agent step, at attempt 1 and round 0', async () => {
		const graph = converter.convert(agentV1Workflow({ text: '={{ $json.text }}' }));

		const { execution, byNode } = await runWorkflow(
			graph,
			[[{ json: { text: 'Say hello' } }, { json: { text: 'Say hello again' } }]],
			'manual',
		);

		expect(execution.status).toBe('completed');
		const agentModelCall = {
			step_id: byNode('agent')?.id,
			attempt: 1,
			round: 0,
			payload: expect.objectContaining({ ...modelCall, parentNode: 'AI Agent' }),
		};
		expect(await journalOf(execution.id)).toEqual([agentModelCall, agentModelCall]);
	});

	it('fails the agent step and keeps the journal entries of the successful and the failed chat model call when the model fails on the second item', async () => {
		const graph = converter.convert(agentV1Workflow({ text: '={{ $json.text }}' }));

		const { execution, byNode } = await runWorkflow(
			graph,
			[[{ json: { text: 'Say hello' } }, { json: { text: TEST_CHAT_MODEL_FAILING_PROMPT } }]],
			'manual',
		);

		expect(byNode('agent')?.status).toBe('failed');
		expect(byNode('agent')?.error).toMatchObject({ message: 'The test chat model failed' });
		expect((await journalOf(execution.id)).map(({ payload }) => payload)).toEqual([
			expect.objectContaining(modelCall),
			expect.objectContaining({
				node: 'Chat Model',
				connectionType: 'ai_languageModel',
				status: 'error',
				error: expect.objectContaining({ message: 'The test chat model failed' }),
			}),
		]);
	});

	it('writes the journal entries of the memory load, the chat model call and the memory save in call order', async () => {
		const graph = converter.convert(agentV1Workflow({ withMemory: true }));

		const { execution } = await runWorkflow(graph, [[{ json: {} }]], 'manual');

		expect(execution.status).toBe('completed');
		expect((await journalOf(execution.id)).map(({ payload }) => payload)).toEqual([
			expect.objectContaining(memoryCall('loadMemoryVariables')),
			expect.objectContaining(modelCall),
			expect.objectContaining(memoryCall('saveContext')),
		]);
	});

	it('reads the chat model call under the agent run, with the same source, data and token usage as engine v1', async () => {
		const graph = converter.convert(agentV1Workflow());

		const { execution, view } = await runWorkflow(graph, [[{ json: {} }]], 'manual');

		expect(execution.status).toBe('completed');
		const v2RunData = toV1RunExecutionData(graph, view.steps ?? [], {
			journal: view.journal ?? [],
		}).resultData.runData;
		// As engine v1 saves it: the JSON drops the `undefined` fields.
		const v1RunData = jsonParse<IRunData>(
			JSON.stringify((await runOnEngineV1(agentV1Workflow())).data.resultData.runData),
		);
		const comparable = ({ source, data, executionStatus }: ITaskData) => ({
			source,
			data,
			executionStatus,
		});
		expect(v2RunData['Chat Model']?.map(comparable)).toEqual(
			v1RunData['Chat Model']?.map(comparable),
		);
		expect(v2RunData['Chat Model']?.[0]?.source).toEqual([
			expect.objectContaining({ previousNode: 'AI Agent', previousNodeRun: 0 }),
		]);
	});

	it.todo('labels the entries of a two-round agent run with rounds 0 and 1');

	it('runs one Calculator call with the OpenAI Chat Model against a mock OpenAI server on engine v1 and engine v2 with the same AI Agent output', async () => {
		const workflow = openAiAgentV1Workflow();

		const v1Run = await runOnEngineV1(workflow, additionalDataFactory);
		expect(v1Run.data.resultData.error).toBeUndefined();
		const v1Items = v1Run.data.resultData.runData['AI Agent']?.[0]?.data?.main;
		// The mock server gives the answer only after it gets the Calculator result.
		expect(v1Items).toEqual([[expect.objectContaining({ json: { output: OPENAI_ANSWER } })]]);

		const graph = converter.convert(workflow);
		const { execution, view } = await runWorkflow(graph, [[{ json: {} }]], 'manual');
		expect(execution.status).toBe('completed');
		const v2RunData = toV1RunExecutionData(graph, view.steps ?? []).resultData.runData;
		expect(v2RunData['AI Agent']?.[0]?.data?.main).toEqual(v1Items);
	});

	const calculatorCall = (input: string) => ({ name: 'Calculator', args: { input } });
	const echoCall = (args: IDataObject = {}) => ({ name: 'Echo', args });
	const httpCall = (name: string, args: IDataObject) => ({ name, args });
	const echoed = (url: string) => JSON.stringify([{ url }]);
	const calculated = (response: string) => JSON.stringify([{ response }]);

	const failingToolCase = {
		title: 'an HTTP Request Tool call whose server answers 500',
		workflow: () =>
			agentWorkflow({
				script: [{ toolCalls: [echoCall()] }, { text: 'done' }],
				tools: [echoTool(`=${baseUrl}/fail`)],
			}),
		expected: () => [
			{
				answer: 'done',
				results: [JSON.stringify([{ error: 'The service was not able to process your request' }])],
			},
		],
	};

	const comparedCases = [
		{
			title: 'one Calculator call',
			workflow: () =>
				agentWorkflow({
					script: [{ toolCalls: [calculatorCall('2+2')] }, { text: 'done' }],
					tools: [calculator],
				}),
			expected: () => [{ answer: 'done', results: [calculated('4')] }],
		},
		{
			title: 'two parallel Calculator calls in one round',
			workflow: () =>
				agentWorkflow({
					script: [{ toolCalls: [calculatorCall('2+2'), calculatorCall('3*3')] }, { text: 'done' }],
					tools: [calculator],
				}),
			expected: () => [{ answer: 'done', results: [calculated('4'), calculated('9')] }],
		},
		{
			title:
				'two parallel calls of one HTTP Request Tool in one round, each with its own `$fromAI` value',
			workflow: () =>
				agentWorkflow({
					script: [
						{ toolCalls: [echoCall({ city: 'Berlin' }), echoCall({ city: 'Paris' })] },
						{ text: 'done' },
					],
					tools: [echoTool(`=${baseUrl}/echo?city={{ $fromAI('city', 'a city', 'string') }}`)],
				}),
			expected: () => [
				{ answer: 'done', results: [echoed('/echo?city=Berlin'), echoed('/echo?city=Paris')] },
			],
		},
		{
			title: 'a Calculator call in each of two rounds',
			workflow: () =>
				agentWorkflow({
					script: [
						{ toolCalls: [calculatorCall('2+2')] },
						{ toolCalls: [calculatorCall('3*3')] },
						{ text: 'done' },
					],
					tools: [calculator],
				}),
			expected: () => [{ answer: 'done', results: [calculated('4'), calculated('9')] }],
		},
		{
			title:
				'calls of two HTTP Request Tools in one round, each with its own `$fromAI` key, one of them with a default key that is missing from the arguments but is a field of the agent item',
			workflow: () =>
				agentWorkflow({
					items: [{ id: 'from-item' }],
					script: [
						{
							toolCalls: [
								httpCall('Weather', { city: 'Berlin' }),
								httpCall('News', { topic: 'sports' }),
							],
						},
						{ text: 'done' },
					],
					tools: [
						httpTool(
							'weather',
							'Weather',
							`=${baseUrl}/weather?city={{ $fromAI('city', 'a city', 'string') }}&id={{ $fromAI('id', 'an id', 'string', 'DEFAULT') }}`,
						),
						httpTool(
							'news',
							'News',
							`=${baseUrl}/news?topic={{ $fromAI('topic', 'a topic', 'string') }}`,
						),
					],
				}),
			expected: () => [
				{
					answer: 'done',
					results: [echoed('/weather?city=Berlin&id=DEFAULT'), echoed('/news?topic=sports')],
				},
			],
		},
		failingToolCase,
		{
			title: 'two agent items with one HTTP Request Tool call each that sends `$json.id`',
			workflow: () =>
				agentWorkflow({
					items: [{ id: 'a' }, { id: 'b' }],
					script: [{ toolCalls: [echoCall()] }, { text: 'done' }],
					tools: [echoTool(`=${baseUrl}/echo?id={{ $json.id }}`)],
				}),
			expected: () => [
				{ answer: 'done', results: [echoed('/echo?id=a')] },
				{ answer: 'done', results: [echoed('/echo?id=b')] },
			],
		},
		{
			title:
				'an agent in a Loop Over Items of two passes with one HTTP Request Tool call per pass that sends `$fromAI` and `$json.id`',
			workflow: () =>
				agentWorkflow({
					items: [{ id: 'a' }, { id: 'b' }],
					inLoop: true,
					script: [{ toolCalls: [echoCall({ city: 'Berlin' })] }, { text: 'done' }],
					tools: [
						echoTool(
							`=${baseUrl}/echo?city={{ $fromAI('city', 'a city', 'string') }}&id={{ $json.id }}`,
						),
					],
				}),
			expected: () => [
				{ answer: 'done', results: [echoed('/echo?city=Berlin&id=a')] },
				{ answer: 'done', results: [echoed('/echo?city=Berlin&id=b')] },
			],
		},
		{
			title:
				'an agent in a Loop Over Items of two passes with one HTTP Request Tool call per pass that sends `$runIndex`',
			workflow: () =>
				agentWorkflow({
					items: [{ id: 'a' }, { id: 'b' }],
					inLoop: true,
					script: [{ toolCalls: [echoCall()] }, { text: 'done' }],
					tools: [echoTool(`=${baseUrl}/echo?run={{ $runIndex }}`)],
				}),
			expected: () => [
				{ answer: 'done', results: [echoed('/echo?run=0')] },
				{ answer: 'done', results: [echoed('/echo?run=1')] },
			],
		},
	];

	// `%s` with the title, because `$title` cuts long titles.
	it.each(comparedCases.map((testCase) => [testCase.title, testCase] as const))(
		'runs %s on engine v1 and engine v2 with the expected After items, and the same AI Agent and After outputs on both',
		async (_title, { workflow, expected }) => {
			const v1Run = await runOnEngineV1(workflow());
			const v1RunData = v1Run.data.resultData.runData;
			expect(v1Run.data.resultData.error).toBeUndefined();
			expect(afterItems(v1RunData)).toEqual(expected());

			const v2 = await runOnEngineV2(workflow());
			expect(v2.execution.status).toBe('completed');
			expect(afterItems(v2.runData)).toEqual(expected());
			expect(outputsOf(v2.runData, 'AI Agent')).toEqual(outputsOf(v1RunData, 'AI Agent'));
			expect(outputsOf(v2.runData, 'After')).toEqual(outputsOf(v1RunData, 'After'));
		},
	);

	it('stores the spawned step of an HTTP Request Tool call whose server answers 500 as failed on engine v2', async () => {
		const v2 = await runOnEngineV2(failingToolCase.workflow());

		expect(
			v2.steps.filter((step) => step.nodeId === ECHO_TOOL_ID).map((step) => step.status),
		).toEqual(['failed']);
	});

	describe('where engine v2 differs from engine v1 by design', () => {
		it.each([
			[
				"$('Calculator').first().json",
				'No data found from `main` input',
				"Node 'Calculator' hasn't been executed",
			],
			["$('Calculator').item.json", 'Invalid expression', 'Invalid expression'],
		])(
			'fails the node after the agent on engine v1 and engine v2 when its expression reads the tool output with `%s`, with the error "%s" on engine v1 and "%s" on engine v2',
			async (expression, v1Message, v2Message) => {
				const workflow = () =>
					agentWorkflow({
						script: [{ toolCalls: [calculatorCall('2+2')] }, { text: 'done' }],
						tools: [calculator],
						after: afterNode([{ name: 'tool', value: `={{ ${expression} }}`, type: 'object' }]),
					});

				const v1Run = await runOnEngineV1(workflow());
				expect(v1Run.data.resultData.runData['AI Agent']?.[0]?.error).toBeUndefined();
				expect(v1Run.data.resultData.runData.After?.[0]?.error).toMatchObject({
					message: v1Message,
				});
				expect(v1Run.status).toBe('error');

				const v2 = await runOnEngineV2(workflow());
				expect(v2.byNode('agent')?.error).toBeNull();
				expect(v2.byNode('after')?.error).toMatchObject({ message: v2Message });
				expect(v2.execution.status).toBe('failed');
			},
		);

		const differingCases = [
			{
				title:
					'`$runIndex` of two parallel calls of one tool outside a loop is 0 for both on engine v2, and 0 and 1 on engine v1',
				workflow: () =>
					agentWorkflow({
						script: [{ toolCalls: [echoCall(), echoCall()] }, { text: 'done' }],
						tools: [echoTool(`=${baseUrl}/echo?run={{ $runIndex }}`)],
					}),
				v2Expected: () => [
					{ answer: 'done', results: [echoed('/echo?run=0'), echoed('/echo?run=0')] },
				],
				v1Expected: () => [
					{ answer: 'done', results: [echoed('/echo?run=0'), echoed('/echo?run=1')] },
				],
			},
			{
				title:
					"`$('Loop Over Items').item` in a tool is the item of its loop pass on engine v2, and fails the call in pass 2 on engine v1",
				workflow: () =>
					agentWorkflow({
						items: [{ id: 'a' }, { id: 'b' }],
						inLoop: true,
						script: [{ toolCalls: [echoCall()] }, { text: 'done' }],
						tools: [echoTool(`=${baseUrl}/echo?id={{ $('Loop Over Items').item.json.id }}`)],
					}),
				v2Expected: () => [
					{ answer: 'done', results: [echoed('/echo?id=a')] },
					{ answer: 'done', results: [echoed('/echo?id=b')] },
				],
				v1Expected: () => [
					{ answer: 'done', results: [echoed('/echo?id=a')] },
					{
						answer: 'done',
						results: [
							JSON.stringify([
								{
									error:
										"Paired item data for item from node 'Loop Over Items' is unavailable. Ensure 'Loop Over Items' is providing the required output.",
								},
							]),
						],
					},
				],
			},
			{
				title:
					"`$('Split').item` in a tool is the agent item that made the call on engine v2, and the first agent item for both calls on engine v1",
				workflow: () =>
					agentWorkflow({
						items: [{ id: 'a' }, { id: 'b' }],
						script: [{ toolCalls: [echoCall()] }, { text: 'done' }],
						tools: [echoTool(`=${baseUrl}/echo?id={{ $('Split').item.json.id }}`)],
					}),
				v2Expected: () => [
					{ answer: 'done', results: [echoed('/echo?id=a')] },
					{ answer: 'done', results: [echoed('/echo?id=b')] },
				],
				v1Expected: () => [
					{ answer: 'done', results: [echoed('/echo?id=a')] },
					{ answer: 'done', results: [echoed('/echo?id=a')] },
				],
			},
		];

		it.each(differingCases.map((testCase) => [testCase.title, testCase] as const))(
			'%s',
			async (_title, { workflow, v1Expected, v2Expected }) => {
				const v1Run = await runOnEngineV1(workflow());
				expect(v1Run.data.resultData.error).toBeUndefined();
				expect(afterItems(v1Run.data.resultData.runData)).toEqual(v1Expected());

				const v2 = await runOnEngineV2(workflow());
				expect(v2.execution.status).toBe('completed');
				expect(afterItems(v2.runData)).toEqual(v2Expected());
			},
		);
	});
});
