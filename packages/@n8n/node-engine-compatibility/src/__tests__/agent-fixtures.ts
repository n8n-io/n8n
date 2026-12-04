import {
	ExecutionLifecycleHooks,
	LazyPackageDirectoryLoader,
	UnrecognizedNodeTypeError,
	WorkflowExecute,
} from 'n8n-core';
import type {
	IConnections,
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypes,
	IVersionedNodeType,
	IWorkflowBase,
} from 'n8n-workflow';
import { createRunExecutionData, NodeConnectionTypes, NodeHelpers, Workflow } from 'n8n-workflow';
import path from 'node:path';

import { mainTo, setNode, TRIGGER } from './acceptance-fixtures';
import { testAdditionalDataFactory, v1Workflow } from './fixtures';
import type { ScriptedRound } from './scripted-chat-model';
import { LmChatScripted, SCRIPTED_CHAT_MODEL_TYPE } from './scripted-chat-model';

/** The real nodes the agent fixtures use, by package. */
const REAL_NODES = {
	'n8n-nodes-base': ['manualTrigger', 'set'],
	'@n8n/n8n-nodes-langchain': ['agent', 'toolCalculator'],
};

/**
 * Loads the real AI Agent and Calculator nodes from the built packages, as the
 * instance does, next to the scripted chat model.
 */
export async function loadAgentNodeTypes(): Promise<INodeTypes> {
	const loaders = new Map<string, LazyPackageDirectoryLoader>();
	for (const [packageName, nodes] of Object.entries(REAL_NODES)) {
		const loader = new LazyPackageDirectoryLoader(
			path.dirname(require.resolve(`${packageName}/package.json`)),
			[],
			nodes.map((node) => `${packageName}.${node}`),
		);
		await loader.loadAll();
		loaders.set(loader.packageName, loader);
	}

	const scriptedChatModel = new LmChatScripted();
	const getByName = (type: string): INodeType | IVersionedNodeType => {
		if (type === SCRIPTED_CHAT_MODEL_TYPE) return scriptedChatModel;
		const separator = type.lastIndexOf('.');
		const packageName = type.slice(0, separator);
		const nodeName = type.slice(separator + 1);
		const loader = loaders.get(packageName);
		if (!loader) throw new UnrecognizedNodeTypeError(packageName, nodeName);
		return loader.getNode(nodeName).type;
	};

	return {
		getByName,
		getByNameAndVersion: (type, version) =>
			NodeHelpers.getVersionedNodeType(getByName(type), version),
		getKnownTypes: (): IDataObject => ({}),
	};
}

export const AGENT = 'AI Agent';
export const MODEL = 'Scripted Chat Model';
export const CALCULATOR = 'Calculator';
export const ANSWER = 'Answer';

const aiTo = (type: 'ai_languageModel' | 'ai_tool', target: string): IConnections[string] => ({
	[type]: [[{ node: target, type, index: 0 }]],
});

/**
 * The real AI Agent V3 with the scripted chat model and the real Calculator
 * tool, and a Set node that copies the agent's answer.
 *
 * ┌─────────┐    ┌──────────┐    ┌────────┐
 * │ trigger ├───►│ AI Agent ├───►│ Answer │
 * └─────────┘    └──▲────▲──┘    └────────┘
 *                   │    │
 *   ┌───────────────┴┐  ┌┴───────────┐
 *   │ Scripted Model │  │ Calculator │
 *   └────────────────┘  └────────────┘
 */
export function agentV1Workflow({ prompt, rounds }: { prompt: string; rounds: ScriptedRound[] }) {
	return v1Workflow(
		[
			TRIGGER,
			{
				id: 'agent',
				name: AGENT,
				type: '@n8n/n8n-nodes-langchain.agent',
				typeVersion: 3.1,
				parameters: { promptType: 'define', text: prompt, options: {} },
			},
			{
				id: 'model',
				name: MODEL,
				type: SCRIPTED_CHAT_MODEL_TYPE,
				typeVersion: 1,
				parameters: { rounds },
			},
			{
				id: 'calculator',
				name: CALCULATOR,
				type: '@n8n/n8n-nodes-langchain.toolCalculator',
				typeVersion: 1,
			},
			setNode('answer', ANSWER, [{ name: 'answer', value: '={{ $json.output }}', type: 'string' }]),
		],
		{
			[TRIGGER.name]: mainTo(AGENT),
			[AGENT]: mainTo(ANSWER),
			[MODEL]: aiTo(NodeConnectionTypes.AiLanguageModel, AGENT),
			[CALCULATOR]: aiTo(NodeConnectionTypes.AiTool, AGENT),
		},
	);
}

/** Runs a v1 workflow to its end on engine v1, unattended, from its trigger. */
export async function runOnEngineV1(
	workflowData: IWorkflowBase,
	nodeTypes: INodeTypes,
	triggerItems: INodeExecutionData[] = [{ json: {} }],
) {
	const workflow = new Workflow({
		id: workflowData.id,
		nodes: workflowData.nodes,
		connections: workflowData.connections,
		nodeTypes,
		active: false,
		settings: { executionOrder: 'v1' },
	});
	const trigger = workflow.getNode(TRIGGER.name);
	if (!trigger) throw new Error(`The workflow has no node named "${TRIGGER.name}"`);

	const executionId = 'agent-v1';
	const additionalData = await testAdditionalDataFactory({
		executionId,
		workflowId: workflow.id,
		mode: 'trigger',
	});
	additionalData.hooks = new ExecutionLifecycleHooks('trigger', executionId, workflowData);
	const runExecutionData = createRunExecutionData({
		executionData: {
			nodeExecutionStack: [{ node: trigger, data: { main: [triggerItems] }, source: null }],
		},
	});
	// In `trigger` mode the trigger node passes its items through.
	return await new WorkflowExecute(
		additionalData,
		'trigger',
		runExecutionData,
	).processRunExecutionData(workflow);
}
