import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { ExecutionLifecycleHooks, LazyPackageDirectoryLoader, WorkflowExecute } from 'n8n-core';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import type { INodeType, IVersionedNodeType } from 'n8n-workflow';
import { createRunExecutionData, Workflow } from 'n8n-workflow';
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
import { TEST_CHAT_MODEL_ANSWER, TEST_CHAT_MODEL_TYPE, TestChatModel } from './test-chat-model';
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

const registry = new Map<string, INodeType | IVersionedNodeType>([
	['n8n-nodes-base.manualTrigger', new ManualTrigger()],
	[TEST_CHAT_MODEL_TYPE, new TestChatModel()],
]);
const nodeTypes = toNodeTypes(registry);

const agentWorkflow = v1Workflow(
	[
		TRIGGER,
		{
			id: 'agent',
			name: 'AI Agent',
			type: AGENT_TYPE,
			typeVersion: 3.1,
			parameters: { promptType: 'define', text: 'Say hello', options: {} },
		},
		{ id: 'model', name: 'Chat Model', type: TEST_CHAT_MODEL_TYPE },
	],
	{
		'When clicking Execute': mainTo('AI Agent'),
		'Chat Model': {
			ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
		},
	},
);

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
	const engine = acceptanceRuntime(nodeTypes);

	beforeAll(async () => {
		const loader = new LazyPackageDirectoryLoader(
			dirname(require.resolve('@n8n/n8n-nodes-langchain/package.json')),
			[],
			[AGENT_TYPE],
		);
		await loader.loadAll();
		registry.set(AGENT_TYPE, loader.getNode('agent').type);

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
});
