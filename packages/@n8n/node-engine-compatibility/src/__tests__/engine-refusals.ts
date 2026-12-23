import type { EngineV2ReasonCode } from '@n8n/workflow-engine-check';
import type {
	IConnections,
	IDataObject,
	INodeConnections,
	IWorkflowBase,
	NodeConnectionType,
} from 'n8n-workflow';

import { mainTo, TRIGGER } from './acceptance-fixtures';
import { v1Workflow } from './fixtures';

/**
 * A workflow that the converter or `validateExecutableGraph` refuses, and the
 * eligibility rule that mirrors the refusal.
 */
export interface EngineRefusal {
	name: string;
	workflow: IWorkflowBase;
	/** A substring or pattern of the error that the converter or the engine throws. */
	engineError: string | RegExp;
	/** The reason code of the mirroring rule, or the ticket that plans the rule. */
	check: { code: EngineV2ReasonCode } | { plannedIn: string };
}

const node = (name: string, type: string, typeVersion = 1, parameters: IDataObject = {}) => ({
	id: name,
	name,
	type,
	typeVersion,
	parameters,
});
const noOp = (name: string) => node(name, 'n8n-nodes-base.noOp');
const merge = (mode: string) => node('Merge', 'n8n-nodes-base.merge', 3, { mode });
const splitInBatches = (
	name: string,
	parameters: IDataObject = { batchSize: 1 },
	typeVersion = 3,
) => node(name, 'n8n-nodes-base.splitInBatches', typeVersion, parameters);

const to = (name: string, index = 0) => ({ node: name, type: 'main' as const, index });
/** One array of targets for each output slot. */
const outputs = (...slots: Array<Array<ReturnType<typeof to>>>) => ({ main: slots });

/** The trigger feeds `first`. */
const fromTrigger = (
	first: string,
	nodes: Parameters<typeof v1Workflow>[0],
	connections: Record<string, ReturnType<typeof outputs>> = {},
) => v1Workflow([TRIGGER, ...nodes], { [TRIGGER.name]: mainTo(first), ...connections });

const AI_TYPE = (name: string) => `@n8n/n8n-nodes-langchain.${name}`;
const chatModel = node('Model', AI_TYPE('lmChatOpenAi'), 1.2);
const aiTo = (target: string, type: NodeConnectionType): INodeConnections => ({
	[type]: [[{ node: target, type, index: 0 }]],
});

/**
 * Trigger -> AI Agent v3.1, with a chat model and one more sub-node `extra` that connects
 * to the agent over `type`.
 */
const agentWith = (
	extra: Parameters<typeof v1Workflow>[0][number],
	type: NodeConnectionType,
	connections: IConnections = {},
) =>
	v1Workflow([TRIGGER, node('Agent', AI_TYPE('agent'), 3.1), chatModel, extra], {
		[TRIGGER.name]: mainTo('Agent'),
		Model: aiTo('Agent', 'ai_languageModel'),
		[extra.name]: aiTo('Agent', type),
		...connections,
	});

/** The Split In Batches node "Loop" with these parameters, right after the trigger. */
const batchNode = (parameters: IDataObject, typeVersion = 3) =>
	fromTrigger('Loop', [splitInBatches('Loop', parameters, typeVersion)]);

export const engineRefusals: EngineRefusal[] = [
	{
		name: 'a node sends errors to an error output',
		workflow: v1Workflow([TRIGGER, { ...noOp('Node'), onError: 'continueErrorOutput' }], {
			[TRIGGER.name]: mainTo('Node'),
		}),
		engineError: 'onError=continueErrorOutput',
		check: { code: 'CONTINUE_ERROR_OUTPUT' },
	},
	{
		name: 'a node has Retry On Fail and continues on failure',
		workflow: fromTrigger('Node', [
			{ ...noOp('Node'), retryOnFail: true, onError: 'continueRegularOutput' },
		]),
		engineError: 'Retry On Fail with On Error set to continue',
		check: { code: 'RETRY_ON_FAIL_WITH_CONTINUE' },
	},
	{
		name: 'a Split In Batches node has Execute Once on',
		workflow: fromTrigger('Loop', [{ ...splitInBatches('Loop'), executeOnce: true }]),
		engineError: 'Split In Batches node with Execute Once',
		check: { code: 'SPLIT_IN_BATCHES_EXECUTE_ONCE' },
	},
	{
		name: 'a Split In Batches node has Retry On Fail on',
		workflow: fromTrigger('Loop', [{ ...splitInBatches('Loop'), retryOnFail: true }]),
		engineError: 'Split In Batches node with Retry On Fail',
		check: { code: 'SPLIT_IN_BATCHES_RETRY_ON_FAIL' },
	},
	{
		name: 'a Merge node uses mode chooseBranch',
		workflow: fromTrigger('Merge', [merge('chooseBranch')]),
		engineError: 'Merge mode "chooseBranch"',
		check: { code: 'MERGE_CHOOSE_BRANCH' },
	},
	{
		name: 'a Merge node sets its mode with an expression',
		workflow: fromTrigger('Merge', [merge('={{ "append" }}')]),
		engineError: 'sets its Merge mode with an expression',
		check: { code: 'MERGE_MODE_EXPRESSION' },
	},
	{
		name: 'a Split In Batches node has a version other than 3',
		workflow: batchNode({ batchSize: 1 }, 2),
		engineError: 'only version 3 is supported',
		check: { code: 'SPLIT_IN_BATCHES_VERSION' },
	},
	{
		name: 'a Split In Batches node sets its options from an expression',
		workflow: batchNode({ batchSize: 1, options: '={{ {} }}' }),
		engineError: /sets its options from an expression\. .*Use fixed options\./,
		check: { code: 'SPLIT_IN_BATCHES_OPTIONS_EXPRESSION' },
	},
	{
		name: 'a Split In Batches node uses the reset option',
		workflow: batchNode({ batchSize: 1, options: { reset: true } }),
		engineError: 'uses the reset option',
		check: { code: 'SPLIT_IN_BATCHES_RESET' },
	},
	{
		name: 'a Split In Batches node sets its batch size from an expression',
		workflow: batchNode({ batchSize: '={{ 1 }}' }),
		engineError: /sets its batch size from an expression\. .*Use a fixed batch size\./,
		check: { code: 'SPLIT_IN_BATCHES_BATCH_SIZE' },
	},
	{
		name: 'a Split In Batches node has Always Output Data on',
		workflow: fromTrigger('Loop', [{ ...splitInBatches('Loop'), alwaysOutputData: true }]),
		engineError: 'Split In Batches node with Always Output Data',
		check: { code: 'SPLIT_IN_BATCHES_ALWAYS_OUTPUT_DATA' },
	},
	{
		name: 'a Split In Batches node has a batch size below 1',
		workflow: batchNode({ batchSize: 0 }),
		engineError: 'must be a whole number of at least 1',
		check: { code: 'SPLIT_IN_BATCHES_BATCH_SIZE' },
	},
	{
		name: 'a node the trigger reaches has a connection other than main',
		workflow: v1Workflow([TRIGGER, noOp('Tool'), node('Agent', '@n8n/n8n-nodes-langchain.agent')], {
			[TRIGGER.name]: mainTo('Tool'),
			Tool: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
		}),
		engineError: 'A node reached over a "main" connection cannot also be a sub-node',
		check: { code: 'NON_MAIN_CONNECTION' },
	},
	{
		name: 'a cycle has no Split In Batches node',
		workflow: fromTrigger('A', [noOp('A'), noOp('B')], {
			A: outputs([to('B')]),
			B: outputs([to('A')]),
		}),
		engineError: 'Only Split In Batches loops are currently supported',
		check: { code: 'CYCLE_WITHOUT_SPLIT_IN_BATCHES' },
	},
	{
		name: 'a loop is entered at a node other than its Split In Batches node',
		workflow: fromTrigger('Body', [splitInBatches('Loop'), noOp('Body'), noOp('After')], {
			Loop: outputs([to('After')], [to('Body')]),
			Body: outputs([to('Loop')]),
		}),
		engineError: 'must be entered only through its Split In Batches node',
		check: { code: 'LOOP_ENTERED_MID_BODY' },
	},
	{
		name: 'a loop has two entry edges',
		workflow: fromTrigger(
			'A',
			[noOp('A'), noOp('B'), splitInBatches('Loop'), noOp('Body'), noOp('After')],
			{
				A: outputs([to('B'), to('Loop')]),
				B: outputs([to('Loop')]),
				Loop: outputs([to('After')], [to('Body')]),
				Body: outputs([to('Loop')]),
			},
		),
		engineError: 'converging entries on its input slot is not supported yet',
		check: { code: 'LOOP_MULTIPLE_ENTRIES' },
	},
	{
		name: 'a loop has two return edges',
		workflow: fromTrigger('Loop', [splitInBatches('Loop'), noOp('A'), noOp('B'), noOp('After')], {
			Loop: outputs([to('After')], [to('A'), to('B')]),
			A: outputs([to('Loop')]),
			B: outputs([to('Loop')]),
		}),
		engineError: 'multiple returns converge on one input slot',
		check: { code: 'LOOP_MULTIPLE_RETURNS' },
	},
	{
		name: 'a loop sits inside another loop',
		workflow: fromTrigger(
			'Outer',
			[splitInBatches('Outer'), splitInBatches('Inner'), noOp('Body'), noOp('After')],
			{
				Outer: outputs([to('After')], [to('Inner')]),
				Inner: outputs([to('Outer')], [to('Body')]),
				Body: outputs([to('Inner')]),
			},
		),
		engineError: 'nested loops are not supported yet',
		check: { code: 'NESTED_LOOP' },
	},
	{
		name: 'an edge leaves a loop from a node in its body',
		workflow: fromTrigger(
			'Loop',
			[splitInBatches('Loop'), noOp('Body'), noOp('Side'), noOp('After')],
			{
				Loop: outputs([to('After')], [to('Body')]),
				Body: outputs([to('Loop'), to('Side')]),
			},
		),
		engineError: 'mid-body',
		check: { code: 'LOOP_EXITS_MID_BODY' },
	},
	{
		name: 'an edge leaves a loop from the loop output of its Split In Batches node',
		workflow: fromTrigger(
			'Loop',
			[splitInBatches('Loop'), noOp('Body'), noOp('Side'), noOp('After')],
			{
				Loop: outputs([to('After')], [to('Body'), to('Side')]),
				Body: outputs([to('Loop')]),
			},
		),
		engineError: 'leaves the loop from the loop slot',
		check: { code: 'LOOP_EXITS_MID_BODY' },
	},
	{
		name: 'a Split In Batches node has no return edge',
		workflow: fromTrigger('Loop', [splitInBatches('Loop'), noOp('Body'), noOp('After')], {
			Loop: outputs([to('After')], [to('Body')]),
		}),
		engineError: 'has no back-edge returning to it',
		check: { code: 'LOOP_WITHOUT_RETURN' },
	},
	{
		name: 'a return edge feeds an input of the Split In Batches node other than the first',
		workflow: fromTrigger('Loop', [splitInBatches('Loop'), noOp('Body'), noOp('After')], {
			Loop: outputs([to('After')], [to('Body')]),
			Body: outputs([to('Loop', 1)]),
		}),
		engineError: "returns feed the batch node's slot 0",
		check: { code: 'LOOP_INPUT_NOT_FIRST' },
	},
	{
		name: 'an edge leaves a Split In Batches node from an output other than done and loop',
		workflow: fromTrigger('Loop', [splitInBatches('Loop'), noOp('Body'), noOp('After')], {
			Loop: outputs([to('After')], [to('Body')], [to('Body', 1)]),
			Body: outputs([to('Loop')]),
		}),
		engineError: 'which has only done (0) and loop (1)',
		check: { code: 'LOOP_OUTPUT_NOT_DONE_OR_LOOP' },
	},
	{
		name: 'the done output of a Split In Batches node feeds its own loop',
		workflow: fromTrigger('Loop', [splitInBatches('Loop'), noOp('Body')], {
			Loop: outputs([to('Body', 1)], [to('Body')]),
			Body: outputs([to('Loop')]),
		}),
		engineError: 'a member of its own loop',
		check: { code: 'LOOP_DONE_OUTPUT_FEEDS_BODY' },
	},
	{
		// Only the first input of a disabled node passes data on, so Side loses its way in.
		name: 'a node is reached only through a later input of a disabled node',
		workflow: v1Workflow(
			[TRIGGER, noOp('A'), { ...noOp('Disabled'), disabled: true }, noOp('Side'), noOp('Join')],
			{
				[TRIGGER.name]: mainTo('A'),
				A: outputs([to('Disabled', 1), to('Join')]),
				Disabled: outputs([to('Side')]),
				Side: outputs([to('Join', 1)]),
			},
		),
		engineError: 'feeds a node the trigger reaches from one it cannot reach',
		check: { code: 'NODE_REACHED_ONLY_THROUGH_DISABLED_NODE' },
	},
	{
		name: 'a sub-node has Retry On Fail on',
		workflow: agentWith(
			{ ...node('Calculator', AI_TYPE('toolCalculator')), retryOnFail: true },
			'ai_tool',
		),
		engineError: 'Retry On Fail',
		check: { code: 'SUB_NODE_RETRY_ON_FAIL' },
	},
	{
		name: 'a sub-node has Execute Once on',
		workflow: agentWith(
			{ ...node('Calculator', AI_TYPE('toolCalculator')), executeOnce: true },
			'ai_tool',
		),
		engineError: 'Execute Once',
		check: { code: 'SUB_NODE_EXECUTE_ONCE' },
	},
	{
		name: 'a tool has an onError setting',
		workflow: agentWith(
			{ ...node('Calculator', AI_TYPE('toolCalculator')), onError: 'continueRegularOutput' },
			'ai_tool',
		),
		engineError: 'explicit continueOnFail or onError setting',
		check: { code: 'AI_TOOL_ERROR_SETTING' },
	},
	{
		name: 'a sub-node is a Call n8n Workflow tool',
		workflow: agentWith(node('Workflow Tool', AI_TYPE('toolWorkflow'), 2.2), 'ai_tool'),
		engineError: 'Call n8n Workflow tool',
		check: { code: 'AI_WORKFLOW_TOOL' },
	},
	{
		name: 'a sub-node is a trigger',
		workflow: agentWith(node('Webhook', 'n8n-nodes-base.webhook', 2), 'ai_tool'),
		engineError: 'is a trigger, so it cannot be a sub-node',
		check: { code: 'SUB_NODE_INVALID' },
	},
	{
		name: 'a sub-node is a Split In Batches node',
		workflow: agentWith(splitInBatches('Loop'), 'ai_tool'),
		engineError: 'is a Split In Batches node, so it cannot be a sub-node',
		check: { code: 'SUB_NODE_INVALID' },
	},
	{
		name: 'sub-nodes connect to each other in a cycle',
		workflow: agentWith(node('Embeddings', AI_TYPE('embeddingsOpenAi')), 'ai_embedding', {
			Model: { ...aiTo('Agent', 'ai_languageModel'), ...aiTo('Embeddings', 'ai_embedding') },
			Embeddings: aiTo('Model', 'ai_embedding'),
		}),
		engineError: 'connect to each other in a cycle',
		check: { code: 'SUB_NODE_INVALID' },
	},
	{
		name: 'a sub-node connection is stored under a key other than its type',
		workflow: agentWith(node('Calculator', AI_TYPE('toolCalculator')), 'ai_tool', {
			Calculator: { ai_tool: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
		}),
		engineError: 'Engine v2 cannot tell which type to use',
		check: { code: 'SUB_NODE_INVALID' },
	},
];

/*
 * Engine v2 also refuses the following, but `assertEngineAccepts` cannot see it,
 * because the refusal happens in the cli dispatcher or while a run is in progress.
 * No test ties a check rule to these refusals.
 *
 * - A trigger that takes credentials from the request:
 *   `EngineV2Dispatcher.assertSupported` in cli. Check rule: TRIGGER_EXTERNAL_IDENTITY.
 * - A run that starts at a pinned node, and a workflow that runs as an AI tool:
 *   `EngineV2Dispatcher.assertSupported` in cli. These depend on the run, so the
 *   check has no rule for them.
 * - A node type without an execute method, and a node without sub-nodes that sends
 *   engine requests: `v1-step-executor.ts`. Other node types run but miss a feature
 *   they need. Check rules: the entries of `node-type-denylist.ts` and COMMUNITY_NODE.
 * - A trigger that waits for its run to finish: `EngineV2ActiveTriggers` in cli.
 *   Check rule: the TRIGGER_WAITS_FOR_RUN entries of `node-type-denylist.ts`. They
 *   block these triggers in every mode.
 * - A wait for a sub-execution that waits, a send-and-wait approval, a wait that
 *   nothing can end, and a wait date that is not valid: `v1-step-executor.ts`. A
 *   signed resume URL without a resume secret: `v1-adapters.ts`. No check rule.
 * - An inline sub-workflow, and a sub-workflow called more than once for one run of a
 *   node: `sub-workflow-calls.ts`. Check rules: SUB_WORKFLOW_NOT_IN_DATABASE, and
 *   SUB_WORKFLOW_FOR_EACH_ITEM for "Run once for each item".
 * - A sub-workflow call from a node other than Execute Sub-workflow:
 *   `sub-workflow-calls.ts`. No check rule.
 *
 * Not refused: engine v2 ignores these settings without an error, so no engine
 * error can pin their check rules. The rules stay until engine v2 supports the
 * setting.
 *
 * - REDACTION_POLICY (a warning): the cli redacts a v2 execution when it is read,
 *   but engine v2 is not fully tested with redaction.
 * - END_USER_CREDENTIALS: engine v2 runs the workflow without the credential
 *   resolver, so it does not use the end user's credentials.
 *
 * Not refused: engine v2 runs these AI nodes, but no test covers them yet. The check
 * refuses the sub-nodes of `ai-sub-node-denylist.ts` in `@n8n/workflow-engine-check`.
 * An entry stays until a test covers the sub-node.
 *
 * - AI_AGENT_VERSION: an AI Agent before version 3.
 * - AI_MEMORY_NODE: Simple Memory, which keeps its state in the process, and the memory
 *   sub-nodes that no test covers on engine v2 yet.
 * - AI_OUTPUT_PARSER: an output parser on the denylist. At the moment, no output parser
 *   is on it.
 * - AI_TOOL_NOT_SUPPORTED: a tool on the denylist, or a tool of a node that engine v2
 *   does not run.
 * - AI_NODE: the AI nodes of the main flow in `node-type-denylist.ts`, and the other
 *   sub-nodes on the denylist.
 */
