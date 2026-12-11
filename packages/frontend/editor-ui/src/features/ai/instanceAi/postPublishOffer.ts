import { WORKFLOW_BUILDER_TOOL_NAMES, resolveBuilderToolName } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { ArtifactTurn } from './artifactTurns';

/**
 * Dismissal key for the post-publish "What do you want to do next?" offer, stored in
 * `dismissedContextKeys`. Scoped per workflow, so a workflow published later in the
 * same thread gets its own offer.
 */
export function postPublishOfferKey(workflowId: string): string {
	return `post-publish:${workflowId}`;
}

/**
 * The workflow that the agent published after the latest user message. Older turns
 * do not count, so the offer does not come back once the user moves on.
 */
export function getWorkflowPublishedInCurrentTurn(
	turns: readonly ArtifactTurn[],
): string | undefined {
	const lastUserIndex = turns.findLastIndex((turn) => turn.role === 'user');
	const unpublished = new Set<string>();
	for (const turn of turns.slice(lastUserIndex + 1).reverse()) {
		for (const call of [...turn.toolCalls].reverse()) {
			const workflowId = call.args.workflowId;
			if (call.isLoading || typeof workflowId !== 'string') continue;
			if (!isRecord(call.result) || call.result.success !== true) continue;

			const toolName = resolveBuilderToolName(call.toolName, call.args.action);
			if (toolName === WORKFLOW_BUILDER_TOOL_NAMES.UNPUBLISH_WORKFLOW) {
				unpublished.add(workflowId);
			} else if (
				toolName === WORKFLOW_BUILDER_TOOL_NAMES.PUBLISH_WORKFLOW &&
				!unpublished.has(workflowId)
			) {
				return workflowId;
			}
		}
	}
	return undefined;
}
