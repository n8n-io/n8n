import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';

import {
	computeUnavailableLocatorIssues,
	extractChatModelParameter,
} from './chat-model-validation';
import { counterpartFinder } from './workflow-node-diff';
import type { InstanceAiContext } from '../../types';
import { isChatModelNode } from '../nodes/preferred-chat-model';

/**
 * Returns the model id that the credential cannot reach on the node, or
 * undefined when the credential may be attached.
 *
 * Only chat-model nodes whose model the edit did not change are checked. An
 * untouched node then keeps what the user saved, instead of getting a
 * credential that cannot run its model. New nodes and changed models are not
 * checked: the chat-model validation blocks the build for them, so the agent
 * picks a model that the credential can reach.
 */
export type UnreachableChatModelCheck = (
	node: NodeJSON,
	credentialType: string,
	credential: { id: string; name: string },
) => Promise<string | undefined>;

export function createUnreachableChatModelCheck(
	context: InstanceAiContext,
	savedWorkflow: WorkflowJSON | undefined,
): UnreachableChatModelCheck {
	const findSaved = savedWorkflow ? counterpartFinder(savedWorkflow) : () => undefined;
	return async (node, credentialType, credential) => {
		if (!isChatModelNode(node.type)) return undefined;
		const parameters = node.parameters ?? {};
		const modelId = extractChatModelParameter(parameters)?.modelId;
		const saved = findSaved(node);
		if (
			!modelId ||
			!saved ||
			extractChatModelParameter(saved.parameters ?? {})?.modelId !== modelId
		) {
			return undefined;
		}
		const issues = await computeUnavailableLocatorIssues(
			context,
			node,
			parameters,
			node.typeVersion ?? 1,
			credentialType,
			credential,
		);
		return Object.keys(issues).length > 0 ? modelId : undefined;
	};
}
