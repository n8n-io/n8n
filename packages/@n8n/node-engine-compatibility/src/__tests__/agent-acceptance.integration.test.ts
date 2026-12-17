import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { ExecutionLifecycleHooks, LazyPackageDirectoryLoader, WorkflowExecute } from 'n8n-core';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import type {
	IDataObject,
	INodeCredentials,
	INodeType,
	IRunData,
	ITaskData,
	IVersionedNodeType,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { createRunExecutionData, jsonParse, Workflow } from 'n8n-workflow';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	acceptanceRuntime,
	converter,
	mainTo,
	makeRunWorkflow,
	toNodeTypes,
	TRIGGER,
} from './acceptance-fixtures';
import { testAdditionalDataFactory, v1Workflow } from './fixtures';
import {
	TEST_CHAT_MODEL_ANSWER,
	TEST_CHAT_MODEL_FAILING_PROMPT,
	TEST_CHAT_MODEL_TOKEN_USAGE,
	TEST_CHAT_MODEL_TYPE,
	TestChatModel,
} from './test-chat-model';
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
const OPENAI_CHAT_MODEL_TYPE = '@n8n/n8n-nodes-langchain.lmChatOpenAi';

const registry = new Map<string, INodeType | IVersionedNodeType>([
	['n8n-nodes-base.manualTrigger', new ManualTrigger()],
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
			{ id: 'model', name: 'Chat Model', type: TEST_CHAT_MODEL_TYPE },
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

const agentWorkflow = agentV1Workflow();

/** Set in `beforeAll`, when the mock server listens. */
let mockServerUrl = '';

/**
 * Set in `beforeAll`, when the Postgres container starts. The memory node stores its
 * chat history in the engine's own database.
 */
let postgresCredential: IDataObject = {};

/**
 * Gives the OpenAI credential of the OpenAI Chat Model, with the URL of the mock server
 * that answers the OpenAI chat completions API, and the Postgres credential of the memory node.
 */
async function additionalDataFactory(
	context: AdditionalDataContext,
): Promise<IWorkflowExecuteAdditionalData> {
	return {
		...(await testAdditionalDataFactory(context)),
		credentialsHelper: {
			getDecrypted: async (_additionalData: unknown, _nodeCredentials: unknown, type: string) =>
				await Promise.resolve(
					type === 'postgres'
						? postgresCredential
						: { apiKey: 'test-key', url: `${mockServerUrl}/v1` },
				),
			isCredentialUsableByNode: () => true,
		} as unknown as IWorkflowExecuteAdditionalData['credentialsHelper'],
	};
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
			{ id: 'calculator', name: 'Calculator', type: CALCULATOR_TYPE },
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

async function runOnEngineV1(workflowBase: IWorkflowBase = agentWorkflow) {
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
	const additionalData = await additionalDataFactory({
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

describe('AI Agent (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let server: Server;
	const engine = acceptanceRuntime(nodeTypes, additionalDataFactory);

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
			if (request.url !== '/v1/chat/completions') {
				response.statusCode = 404;
				response.end();
				return;
			}
			void readBody(request).then((body) => {
				response.setHeader('content-type', 'application/json');
				response.end(JSON.stringify(openAiChatCompletion(JSON.parse(body))));
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		mockServerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		container = await new PostgreSqlContainer('postgres:18-alpine').start();
		postgresCredential = {
			host: container.getHost(),
			port: container.getPort(),
			database: container.getDatabase(),
			user: container.getUsername(),
			password: container.getPassword(),
			maxConnections: 2,
			ssl: 'disable',
			sshTunnel: false,
		};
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
		const graph = converter.convert(agentWorkflow);

		const { execution, view, byNode } = await runWorkflow(graph, [[{ json: {} }]], 'manual');

		expect(byNode('agent')?.error).toBeNull();
		expect(execution.status).toBe('completed');
		const v2RunData = toV1RunExecutionData(graph, view.steps ?? []).resultData.runData;
		const v2Items = v2RunData['AI Agent']?.[0]?.data?.main;
		expect(v2Items).toEqual([
			[expect.objectContaining({ json: { output: TEST_CHAT_MODEL_ANSWER } })],
		]);

		const v1Run = await runOnEngineV1();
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
		const graph = converter.convert(agentWorkflow);

		const { execution, view } = await runWorkflow(graph, [[{ json: {} }]], 'manual');

		expect(execution.status).toBe('completed');
		const v2RunData = toV1RunExecutionData(graph, view.steps ?? [], {
			journal: view.journal ?? [],
		}).resultData.runData;
		// As engine v1 saves it: the JSON drops the `undefined` fields.
		const v1RunData = jsonParse<IRunData>(
			JSON.stringify((await runOnEngineV1()).data.resultData.runData),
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

		const v1Run = await runOnEngineV1(workflow);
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
});
