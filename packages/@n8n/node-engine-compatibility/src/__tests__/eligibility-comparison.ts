/*
 * Compares `@n8n/workflow-engine-check` with what engine v2 runs. The check must
 * never refuse a workflow that engine v2 runs, but it may accept one that fails
 * later, at run time.
 *
 * Workflows that engine v2 runs come from two sources:
 * - `playwrightCorpus`: JSON files from `packages/quality/testing/playwright/workflows/`.
 *   The list is kept by hand.
 * - `converterCorpus`: the workflows that `acceptance-fixtures.ts` builds for the
 *   converter acceptance tests.
 *
 * Workflows that engine v2 refuses are in `engine-refusals.ts`.
 */

import { validateExecutableGraph } from '@n8n/engine';
import { checkEngineV2Eligibility } from '@n8n/workflow-engine-check';
import type {
	IConnections,
	INodeConnections,
	IWorkflowBase,
	NodeConnectionType,
} from 'n8n-workflow';
import { isTriggerNodeType } from 'n8n-workflow';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

import { V1WorkflowConverter } from '../v1-workflow-converter';
import {
	branchyLoopV1Workflow,
	chainedLoopsV1Workflow,
	loopNode,
	loopV1Workflow,
	mainTo,
	selfLoopV1Workflow,
	setV1Workflow,
	TRIGGER,
} from './acceptance-fixtures';
import type { EngineRefusal } from './engine-refusals';
import { v1Workflow } from './fixtures';

const converter = new V1WorkflowConverter();

const PLAYWRIGHT_WORKFLOWS_DIR = join(
	__dirname,
	'../../../../quality/testing/playwright/workflows',
);

/**
 * Workflow files that `@engine:v2` and `@engine:v2-only` Playwright tests import.
 * When you tag a test that imports another file, add the file here.
 */
export const playwrightCorpus = [
	'Check_manual_node_run_for_pinned_and_rundata.json',
	'Execute_once.json',
	'Execute_once_continue_on_fail.json',
	'Manual_long_wait_set.json',
	'Manual_wait_set.json',
	'Multiple_trigger_node_rerun.json',
	'NDV-debug-generate-data.json',
	'Same_slot_convergence.json',
	'Same_slot_convergence_one_branch.json',
	'Test_Workflow_pairedItem_incomplete_manual_bug.json',
	'Test_workflow_partial_execution_v2.json',
	'Test_workflow_partial_execution_with_missing_credentials.json',
	'Two_schedule_triggers.json',
	'Webhook_wait_set.json',
	'binary-data-download.json',
	'data-table-node.json',
	'manual-partial-execution.json',
	'partial-execution-disabled-pinned-parent.json',
	'send-and-wait-step-bound.json',
	'send-and-wait-step-bound-agent.json',
	'send-and-wait-telegram-chat-approval.json',
	'simple-webhook-test.json',
	'subworkflow-parent-no-wait.json',
	'subworkflow-version-child.json',
	'subworkflow-version-parent.json',
	'subworkflow-wait-child.json',
	'wait-form-resume.json',
	'wait-webhook-deadline.json',
	'wait-webhook-early-resume.json',
	'wait-webhook-resume.json',
	'webhook-misconfiguration-test.json',
	'webhook-origin-isolation.json',
	'webhook-streaming.json',
];

export function loadPlaywrightWorkflow(file: string): IWorkflowBase {
	return JSON.parse(readFileSync(join(PLAYWRIGHT_WORKFLOWS_DIR, file), 'utf8')) as IWorkflowBase;
}

const aiNode = (name: string, type: string, typeVersion: number) => ({
	id: name,
	name,
	type: `@n8n/n8n-nodes-langchain.${type}`,
	typeVersion,
});
const aiTo = (target: string, type: NodeConnectionType, index = 0): INodeConnections => ({
	[type]: [[{ node: target, type, index }]],
});

/**
 * AI Agent workflows with the tools and sub-nodes that engine v2 runs (see
 * `agent-acceptance.integration.test.ts` and `agent-sub-node-acceptance.integration.test.ts`),
 * with a real chat model type. The converter does not run nodes, so the model type does not
 * change what it accepts.
 */
function agentV1Workflow({
	tools = true,
	fallback = false,
	inLoop = false,
	subNodes = [],
}: {
	tools?: boolean;
	fallback?: boolean;
	inLoop?: boolean;
	/**
	 * More sub-nodes: the node, its connection type, and the node it connects to. The
	 * default is the AI Agent.
	 */
	subNodes?: Array<[Parameters<typeof v1Workflow>[0][number], NodeConnectionType, string?]>;
} = {}): IWorkflowBase {
	const nodes: Parameters<typeof v1Workflow>[0] = [
		TRIGGER,
		aiNode('AI Agent', 'agent', 3.1),
		aiNode('Chat Model', 'lmChatOpenAi', 1.2),
	];
	const connections: IConnections = {
		[TRIGGER.name]: mainTo(inLoop ? 'Loop Over Items' : 'AI Agent'),
		'Chat Model': aiTo('AI Agent', 'ai_languageModel'),
	};
	if (tools) {
		nodes.push(aiNode('Calculator', 'toolCalculator', 1), {
			id: 'echo',
			name: 'Echo',
			type: 'n8n-nodes-base.httpRequestTool',
			typeVersion: 4.2,
		});
		connections.Calculator = aiTo('AI Agent', 'ai_tool');
		connections.Echo = aiTo('AI Agent', 'ai_tool');
	}
	if (fallback) {
		nodes.push(aiNode('Fallback Model', 'lmChatAnthropic', 1.3));
		connections['Fallback Model'] = aiTo('AI Agent', 'ai_languageModel', 1);
	}
	for (const [node, connectionType, target = 'AI Agent'] of subNodes) {
		nodes.push(node);
		connections[node.name] = aiTo(target, connectionType);
	}
	if (inLoop) {
		nodes.push(loopNode('loop', 'Loop Over Items', 1));
		connections['Loop Over Items'] = {
			main: [[], [{ node: 'AI Agent', type: 'main', index: 0 }]],
		};
		connections['AI Agent'] = mainTo('Loop Over Items');
	}
	return v1Workflow(nodes, connections);
}

/** The workflows the converter acceptance tests run on engine v2. */
export const converterCorpus: Array<[string, IWorkflowBase]> = [
	['set', setV1Workflow([{ name: 'greeting', value: 'hello', type: 'string' }])],
	['loop', loopV1Workflow(1)],
	['branchy loop', branchyLoopV1Workflow(1)],
	['chained loops', chainedLoopsV1Workflow(1)],
	['self loop', selfLoopV1Workflow(1)],
	['AI Agent with a chat model and no tool', agentV1Workflow({ tools: false })],
	['AI Agent with the Calculator and the HTTP Request tool', agentV1Workflow()],
	['AI Agent with a fallback chat model', agentV1Workflow({ fallback: true })],
	['AI Agent with tools in a Loop Over Items', agentV1Workflow({ inLoop: true })],
	...(
		[
			['Postgres Chat Memory', 'memoryPostgresChat', 1.3],
			['Redis Chat Memory', 'memoryRedisChat', 1.5],
			['MongoDB Chat Memory', 'memoryMongoDbChat', 1.1],
		] as const
	).map(([name, type, version]): [string, IWorkflowBase] => [
		`AI Agent with the ${name}`,
		agentV1Workflow({ tools: false, subNodes: [[aiNode(name, type, version), 'ai_memory']] }),
	]),
	[
		'AI Agent with the Structured Output Parser',
		agentV1Workflow({
			tools: false,
			subNodes: [[aiNode('Parser', 'outputParserStructured', 1.3), 'ai_outputParser']],
		}),
	],
	[
		'AI Agent with the Structured Output Parser with Auto-Fix Format on, and its own chat model',
		agentV1Workflow({
			tools: false,
			subNodes: [
				[
					{ ...aiNode('Parser', 'outputParserStructured', 1.3), parameters: { autoFix: true } },
					'ai_outputParser',
				],
				[aiNode('Fix Model', 'lmChatOpenAi', 1.2), 'ai_languageModel', 'Parser'],
			],
		}),
	],
	[
		'AI Agent with the Auto-fixing Output Parser, its own chat model and output parser',
		agentV1Workflow({
			tools: false,
			subNodes: [
				[aiNode('Auto-fixing', 'outputParserAutofixing', 1), 'ai_outputParser'],
				[aiNode('Fix Model', 'lmChatOpenAi', 1.2), 'ai_languageModel', 'Auto-fixing'],
				[aiNode('Parser', 'outputParserStructured', 1.3), 'ai_outputParser', 'Auto-fixing'],
			],
		}),
	],
	[
		'AI Agent with the Item List Output Parser',
		agentV1Workflow({
			tools: false,
			subNodes: [[aiNode('Parser', 'outputParserItemList', 1), 'ai_outputParser']],
		}),
	],
	[
		'AI Agent with the PGVector Store as a tool, and the Vector Store Question Answer Tool',
		agentV1Workflow({
			tools: false,
			subNodes: [
				[
					{
						...aiNode('Knowledge Base', 'vectorStorePGVector', 1.3),
						parameters: { mode: 'retrieve-as-tool' },
					},
					'ai_tool',
				],
				[aiNode('Embeddings', 'embeddingsOpenAi', 1.2), 'ai_embedding', 'Knowledge Base'],
				[aiNode('Ask', 'toolVectorStore', 1.1), 'ai_tool'],
				[
					{
						...aiNode('Vector Store', 'vectorStorePGVector', 1.3),
						parameters: { mode: 'retrieve' },
					},
					'ai_vectorStore',
					'Ask',
				],
				[aiNode('Store Embeddings', 'embeddingsOpenAi', 1.2), 'ai_embedding', 'Vector Store'],
				[aiNode('Ask Model', 'lmChatOpenAi', 1.2), 'ai_languageModel', 'Ask'],
			],
		}),
	],
	[
		'AI Agent with the Code Tool and the Date & Time node as a tool',
		agentV1Workflow({
			tools: false,
			subNodes: [
				[aiNode('Code Tool', 'toolCode', 1.3), 'ai_tool'],
				[
					{ id: 'date', name: 'Date & Time', type: 'n8n-nodes-base.dateTimeTool', typeVersion: 2 },
					'ai_tool',
				],
			],
		}),
	],
	[
		'AI Agent with the Think tool, the MCP Client tool and the Slack node as a tool',
		agentV1Workflow({
			tools: false,
			subNodes: [
				[aiNode('Think', 'toolThink', 1.1), 'ai_tool'],
				[aiNode('MCP Client', 'mcpClientTool', 1.4), 'ai_tool'],
				[
					{ id: 'slack', name: 'Slack', type: 'n8n-nodes-base.slackTool', typeVersion: 2.3 },
					'ai_tool',
				],
			],
		}),
	],
];

/** Throws when the converter or the engine refuses the workflow for any of its triggers. */
export function assertEngineAccepts(workflow: IWorkflowBase): void {
	const triggerNames = workflow.nodes
		.filter((node) => node.disabled !== true && isTriggerNodeType(node.type))
		.map((node) => node.name);
	for (const triggerName of triggerNames.length > 0 ? triggerNames : [undefined]) {
		validateExecutableGraph(converter.convert(workflow, triggerName));
	}
}

export function expectEngineAndCheckAccept(workflow: IWorkflowBase): void {
	expect(() => assertEngineAccepts(workflow)).not.toThrow();
	const { eligible, reasons } = checkEngineV2Eligibility(workflow);
	expect(reasons.filter((reason) => reason.severity === 'blocking')).toEqual([]);
	expect(eligible).toBe(true);
}

/**
 * Asserts that the converter or the engine still refuses the row's workflow with
 * its `engineError`, and that the check reports the row's code. When engine v2
 * starts to run the workflow, the failure says what to remove.
 */
export function expectRefusalHolds({ workflow, engineError, check }: EngineRefusal): void {
	const whenAccepted =
		'code' in check
			? `Remove the ${check.code} rule from @n8n/workflow-engine-check and this row from engine-refusals.ts.`
			: `Remove this row from engine-refusals.ts, and do not add the rule planned in ${check.plannedIn}.`;
	expect(
		() => assertEngineAccepts(workflow),
		`Engine v2 now runs this workflow. ${whenAccepted}`,
	).toThrow();
	expect(
		() => assertEngineAccepts(workflow),
		'Engine v2 refuses this workflow with a different error',
	).toThrow(engineError);

	if ('code' in check) {
		const { reasons } = checkEngineV2Eligibility(workflow);
		expect(
			reasons.map((reason) => reason.code),
			`The check does not report ${check.code}`,
		).toContain(check.code);
	}
}
