// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import {
	ERROR_TRIGGER_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPES,
	isTriggerNodeType,
} from 'n8n-workflow';

type NodeLike = { type: string; disabled?: boolean };

/**
 * Triggers that never start a workflow on their own. The server uses the same list
 * (unpublished-workflows-reminder-eligibility.ts), so the surfaces agree.
 */
const IGNORED_TRIGGER_TYPES = new Set([
	ERROR_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	'n8n-nodes-base.start',
	'@n8n/n8n-nodes-langchain.manualChatTrigger',
]);

/** `true` when the workflow can start only from a click on Execute. */
export function hasOnlyManualTrigger(nodes: readonly NodeLike[]): boolean {
	const triggers = nodes.filter(
		(node) =>
			!node.disabled && isTriggerNodeType(node.type) && !IGNORED_TRIGGER_TYPES.has(node.type),
	);
	return (
		triggers.length > 0 && triggers.every((node) => MANUAL_TRIGGER_NODE_TYPES.includes(node.type))
	);
}

/** `true` when an active trigger can start the workflow without a click on Execute. */
export function canRunOnItsOwn(nodes: readonly NodeLike[]): boolean {
	return nodes.some(
		(node) =>
			!node.disabled &&
			isTriggerNodeType(node.type) &&
			!IGNORED_TRIGGER_TYPES.has(node.type) &&
			!MANUAL_TRIGGER_NODE_TYPES.includes(node.type),
	);
}

/** Workflow ids of one user, stored as `<userId>:<workflowId>` entries. */
export function readUserWorkflowIds(stored: string | null, userId: string | undefined): string[] {
	if (!stored || !userId) return [];
	const prefix = `${userId}:`;
	return stored
		.split(',')
		.filter((entry) => entry.startsWith(prefix))
		.map((entry) => entry.slice(prefix.length));
}

/** Adds one workflow id of the user. Entries of other users stay. */
export function addUserWorkflowId(
	stored: string | null,
	userId: string,
	workflowId: string,
): string {
	const entries = stored ? stored.split(',').filter(Boolean) : [];
	const entry = `${userId}:${workflowId}`;
	return entries.includes(entry) ? entries.join(',') : [...entries, entry].join(',');
}
// EOF Experiment cleanup
