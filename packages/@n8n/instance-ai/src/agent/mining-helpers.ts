/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * The inline helpers of an automation mining run: the Assistant hands each one a slice
 * to read (one Slack channel, one Gmail week, one Notion page) and gets back its ledger.
 * A helper starts with a fresh context and inherits only the read tools below; every
 * other tool of the Assistant is blocked for it, so it can read and nothing else.
 */
import { createDelegateSubAgentTool } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../tools/tool-ids';

/** The only Assistant tools a mining helper inherits. */
export const MINING_HELPER_TOOLS: ReadonlySet<string> = new Set([
	DOMAIN_TOOL_IDS.READ_NODE,
	DOMAIN_TOOL_IDS.GET_NODE_TYPES,
	DOMAIN_TOOL_IDS.SEARCH_NODES,
	DOMAIN_TOOL_IDS.GET_NODE_PARAMETER_OPTIONS,
	DOMAIN_TOOL_IDS.LIST_CREDENTIALS,
]);

/**
 * Whether this run gets mining helpers. A sandbox workspace does not turn them off: on Cloud
 * every run has one, because the workflow builder needs it. Its tools are blocked for helpers
 * instead (see createMiningHelperTool).
 */
export function miningHelpersEnabled(run: {
	automationMiningEnabled: boolean;
	hasReadNode: boolean;
}): boolean {
	return run.automationMiningEnabled && run.hasReadNode;
}

/** At most this many helpers run for one hand-off call. */
export const MINING_HELPER_MAX_CHILDREN = 5;

/**
 * Every tool name of the Assistant except the read tools. A tool added to the Assistant
 * later is blocked for helpers until it is put on the list above.
 */
export function miningHelperBlockedTools(toolNames: Iterable<string>): string[] {
	return [...toolNames].filter((name) => !MINING_HELPER_TOOLS.has(name));
}

const MINING_HELPER_INSTRUCTION = [
	'You can hand a reading slice of an automation mining run to an inline helper with `delegate_subagent` (subAgentId "inline").',
	'Use it only while the automation-mining skill runs, one helper per slice: one Slack channel, one Gmail week, one Notion page or database, or one calendar month.',
	'A helper can only read, with `read_node`; it cannot ask the user anything. Put the worker brief of the skill, the answer on where to read, the slice, the credential to use and the ledger format in the call.',
	'The helper returns its ledger as its final answer. Merge the ledgers yourself.',
].join(' ');

/**
 * The hand-off tool of a mining run, with every non-read tool blocked for its helpers.
 * The SDK adds the sandbox workspace tools (write files, run commands) after this tool is
 * made, so their names come in apart from the Assistant's own tools and are blocked too.
 */
export function createMiningHelperTool(
	toolNames: Iterable<string>,
	workspaceToolNames: Iterable<string> = [],
) {
	return createDelegateSubAgentTool({
		systemInstruction: MINING_HELPER_INSTRUCTION,
		inlineSubAgentBlockedTools: miningHelperBlockedTools([...toolNames, ...workspaceToolNames]),
		policy: { maxChildren: MINING_HELPER_MAX_CHILDREN },
	});
}
