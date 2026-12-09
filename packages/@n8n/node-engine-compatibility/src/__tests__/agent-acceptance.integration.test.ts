import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { ExecutionLifecycleHooks, LazyPackageDirectoryLoader, WorkflowExecute } from 'n8n-core';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import type {
	IDataObject,
	INodeType,
	IVersionedNodeType,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { createRunExecutionData, Workflow } from 'n8n-workflow';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { converter, mainTo, makeRunWorkflow, toNodeTypes, TRIGGER } from './acceptance-fixtures';
import { testAdditionalDataFactory, v1Workflow } from './fixtures';
import {
	TEST_CHAT_MODEL_ANSWER,
	TEST_CHAT_MODEL_FAILING_PROMPT,
	TEST_CHAT_MODEL_TOKEN_USAGE,
	TEST_CHAT_MODEL_TYPE,
	TestChatModel,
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

async function runOnEngineV1() {
	const workflow = new Workflow({
		id: agentWorkflow.id,
		nodes: agentWorkflow.nodes,
		connections: agentWorkflow.connections,
		active: false,
		nodeTypes,
	});
	const trigger = workflow.getNode(TRIGGER.name);
	if (!trigger) throw new Error('The workflow has no trigger');

	const mode = 'manual';
	const executionId = 'exec-v1';
	const additionalData = await testAdditionalDataFactory({
		executionId,
		workflowId: agentWorkflow.id,
		mode,
	});
	additionalData.hooks = new ExecutionLifecycleHooks(mode, executionId, agentWorkflow);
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
	const engine = new EngineTestRuntime({
		nodeTypes,
		additionalDataFactory: async (context: AdditionalDataContext) => ({
			...(await testAdditionalDataFactory(context)),
			credentialsHelper: {
				getDecrypted: async () => await Promise.resolve(postgresCredential()),
				isCredentialUsableByNode: () => true,
			} as unknown as IWorkflowExecuteAdditionalData['credentialsHelper'],
		}),
	});

	beforeAll(async () => {
		const loader = new LazyPackageDirectoryLoader(
			dirname(require.resolve('@n8n/n8n-nodes-langchain/package.json')),
			[],
			[AGENT_TYPE, MEMORY_TYPE],
		);
		await loader.loadAll();
		registry.set(AGENT_TYPE, loader.getNode('agent').type);
		registry.set(MEMORY_TYPE, loader.getNode('memoryPostgresChat').type);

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
				restoreUserFolder();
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

	it.todo('labels the entries of a two-round agent run with rounds 0 and 1');
});
