/**
 * Scripted build sessions.
 *
 * A session is the list of model calls that an agent makes to build one
 * workflow when it follows the instructions of the surface with no mistakes.
 * Each call has the tokens that the model writes and the tokens that come back.
 * The script is fixed, so the same tree always gives the same numbers.
 */

/** Price of each token class, relative to one uncached input token. */
export const PRICE = {
	input: 1,
	cacheWrite: 1.25,
	cacheRead: 0.1,
	output: 5,
} as const;

/** Tokens of tool-call framing (tool name, argument keys) for each call. */
export const CALL_OVERHEAD_TOKENS = 30;

/** Tokens of the user request. The request is the same in every arm. */
export const USER_REQUEST_TOKENS = 150;

/** Tokens of the last message, in which the agent reports the result. */
export const FINAL_ANSWER_TOKENS = 120;

export interface Step {
	label: string;
	/** Tokens that the model writes in this call. */
	output: number;
	/** Tokens of the tool result that the next call reads. */
	result: number;
}

export interface SessionCost {
	calls: number;
	/** Tokens in the context after the last call. */
	finalContext: number;
	/** Sum of the context that each call reads. */
	inputProcessed: number;
	output: number;
	/** Cost with no prompt cache, in input-token units. */
	costUncached: number;
	/** Cost with a prompt cache that holds the context of the call before. */
	costCached: number;
}

export function simulate(baseContext: number, steps: Step[]): SessionCost {
	let context = baseContext + USER_REQUEST_TOKENS;
	let cachedPrefix = 0;
	let inputProcessed = 0;
	let output = 0;
	let costCached = 0;

	for (const step of steps) {
		inputProcessed += context;
		costCached +=
			cachedPrefix * PRICE.cacheRead +
			(context - cachedPrefix) * PRICE.cacheWrite +
			step.output * PRICE.output;
		output += step.output;
		cachedPrefix = context;
		context += step.output + step.result;
	}

	return {
		calls: steps.length,
		finalContext: context,
		inputProcessed,
		output,
		costUncached: inputProcessed * PRICE.input + output * PRICE.output,
		costCached,
	};
}

export interface SessionInputs {
	/** Tokens of the SDK code for the workflow, with the import line when the arm needs one. */
	code: number;
	/** Tokens of the node list that `validate_node_config` takes. */
	nodeConfigs: number;
	searchResult: number;
	nodeTypes: number;
}

export interface McpTexts {
	instructions: number;
	reference: number;
	bestPractices: number;
}

export interface McpProtocol {
	/** The instructions tell the agent to check each node with `validate_node_config`. */
	nodeConfigCheck: boolean;
	/** The instructions tell the agent to call `validate_workflow` before the create call. */
	separateValidate: boolean;
}

const call = (label: string, output: number, result: number): Step => ({
	label,
	output: output + CALL_OVERHEAD_TOKENS,
	result,
});

export function mcpSession(
	texts: McpTexts,
	protocol: McpProtocol,
	inputs: SessionInputs,
): { baseContext: number; steps: Step[] } {
	const steps: Step[] = [
		call('get_workflow_sdk_reference', 0, texts.reference),
		call('get_workflow_best_practices', 0, texts.bestPractices),
		call('search_nodes', 0, inputs.searchResult),
		call('get_node_types', 0, inputs.nodeTypes),
	];
	if (protocol.nodeConfigCheck) {
		steps.push(call('validate_node_config', inputs.nodeConfigs, 60));
	}
	if (protocol.separateValidate) {
		steps.push(call('validate_workflow', inputs.code, 40));
	}
	steps.push(call('create_workflow_from_code', inputs.code, 150));
	steps.push({ label: 'final answer', output: FINAL_ANSWER_TOKENS, result: 0 });
	return { baseContext: texts.instructions, steps };
}

export interface InstanceAiTexts {
	skill: number;
	postBuildFlow: number;
	modelSelection: number;
}

export function instanceAiSession(
	texts: InstanceAiTexts,
	inputs: SessionInputs,
	usesChatModel: boolean,
): { baseContext: number; steps: Step[] } {
	const steps: Step[] = [
		call('load_skill workflow-builder', 0, texts.skill),
		call('search_nodes', 0, inputs.searchResult),
		// `get_node_types` adds the model-selection reference when a node needs a chat model.
		call('get_node_types', 0, inputs.nodeTypes + (usesChatModel ? texts.modelSelection : 0)),
		call('workspace_write_file', inputs.code, 20),
		// The first build that passes tells the agent to load the post-build flow.
		call('workflow_builder_build_workflow', 40, 250),
		call('load_skill post-build-flow', 0, texts.postBuildFlow),
		{ label: 'final answer', output: FINAL_ANSWER_TOKENS, result: 0 },
	];
	// The system prompt and the tool list of Instance AI do not come from the SDK
	// and are the same in every arm, so the base context is empty here.
	return { baseContext: 0, steps };
}
