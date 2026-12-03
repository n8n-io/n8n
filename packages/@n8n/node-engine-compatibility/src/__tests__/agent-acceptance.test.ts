import {
	ExecutionLifecycleHooks,
	LazyPackageDirectoryLoader,
	UnrecognizedNodeTypeError,
	WorkflowExecute,
} from 'n8n-core';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import type { IDataObject, INodeType, INodeTypes, IVersionedNodeType } from 'n8n-workflow';
import { createRunExecutionData, NodeHelpers, Workflow } from 'n8n-workflow';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { V1StepExecutor } from '../v1-step-executor';
import { V1WorkflowConverter } from '../v1-workflow-converter';
import {
	items,
	noSubWorkflows,
	stepRequest,
	testAdditionalDataFactory,
	v1Workflow,
} from './fixtures';
import { TEST_CHAT_MODEL_TYPE, TestChatModel } from './test-chat-model';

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

afterAll(restoreUserFolder);

const AGENT_TYPE = '@n8n/n8n-nodes-langchain.agent';

const registry = new Map<string, INodeType | IVersionedNodeType>([
	['n8n-nodes-base.manualTrigger', new ManualTrigger()],
	[TEST_CHAT_MODEL_TYPE, new TestChatModel()],
]);

// The package exports no node files, so the agent loads as n8n loads it.
beforeAll(async () => {
	const loader = new LazyPackageDirectoryLoader(
		dirname(require.resolve('@n8n/n8n-nodes-langchain/package.json')),
		[],
		[AGENT_TYPE],
	);
	await loader.loadAll();
	registry.set(AGENT_TYPE, loader.getNode('agent').type);
});

const nodeTypes: INodeTypes = {
	getByName: (type) => {
		const found = registry.get(type);
		if (!found) throw new UnrecognizedNodeTypeError('test', type);
		return found;
	},
	getByNameAndVersion: (type, version) => {
		const found = registry.get(type);
		if (!found) throw new UnrecognizedNodeTypeError('test', type);
		return NodeHelpers.getVersionedNodeType(found, version);
	},
	getKnownTypes: (): IDataObject => ({}),
};

const ANSWER = 'Hello from the test model';

// ┌───────┐    ┌────────┐
// │Trigger├───►│AI Agent│
// └───────┘    └▲───────┘
//  Chat Model ┄┄┘ ai_languageModel
const agentWorkflow = v1Workflow(
	[
		{ id: 'trigger', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
		{
			id: 'agent',
			name: 'AI Agent',
			type: '@n8n/n8n-nodes-langchain.agent',
			typeVersion: 3.1,
			parameters: { promptType: 'define', text: 'Say hello', options: {} },
		},
		{
			id: 'model',
			name: 'Chat Model',
			type: TEST_CHAT_MODEL_TYPE,
			parameters: { answer: ANSWER },
		},
	],
	{
		Trigger: { main: [[{ node: 'AI Agent', type: 'main', index: 0 }]] },
		'Chat Model': {
			ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
		},
	},
);

/**
 * Runs the AI Agent step on engine v2 and returns its outputs. The eligibility
 * check still refuses an agent, so the test calls the converter and the executor directly.
 */
async function runOnEngineV2() {
	const graph = new V1WorkflowConverter().convert(agentWorkflow);
	const executor = new V1StepExecutor({
		nodeTypes,
		additionalDataFactory: testAdditionalDataFactory,
		resolveSubWorkflow: noSubWorkflows,
		loadStepData: async () =>
			await Promise.resolve({ graph, outputsByNode: { trigger: { 0: items({}) } } }),
	});

	const result = await executor.execute(stepRequest(graph, 'agent', items({})));
	if (result.wait || result.subExecution) throw new Error('The agent step did not finish');
	return result.outputs;
}

/** Runs the workflow on engine v1 and returns the outputs of the AI Agent. */
async function runOnEngineV1() {
	const workflow = new Workflow({
		id: agentWorkflow.id,
		nodes: agentWorkflow.nodes,
		connections: agentWorkflow.connections,
		active: false,
		nodeTypes,
	});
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
			nodeExecutionStack: [
				{ node: workflow.getNode('Trigger')!, data: { main: [[{ json: {} }]] }, source: null },
			],
		},
	});

	const run = await new WorkflowExecute(
		additionalData,
		mode,
		runExecutionData,
	).processRunExecutionData(workflow);
	expect(run.data.resultData.error).toBeUndefined();
	return run.data.resultData.runData['AI Agent'][0].data!.main;
}

describe('AI Agent on engine v2', () => {
	it('reads its chat model through the attachment and returns the final answer, as on engine v1', async () => {
		const v2Outputs = await runOnEngineV2();
		const v1Outputs = await runOnEngineV1();

		expect(v2Outputs).toEqual([[expect.objectContaining({ json: { output: ANSWER } })]]);
		expect(v2Outputs).toEqual(v1Outputs);
	});
});
