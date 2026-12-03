import { computed, type ComputedRef } from 'vue';
import type { InstanceAiWorkflowEditPreview } from '@n8n/api-types';

import { isPendingItemFloating } from '../confirmationKinds';
import type { ThreadRuntime } from '../instanceAi.threadRuntime';

export interface PendingWorkflowEditPreview {
	requestId: string;
	workflowId: string;
	/** Display name of the workflow, from the approval card. */
	workflowName: string | undefined;
	proposed: InstanceAiWorkflowEditPreview;
}

type PendingConfirmationThread = Pick<
	ThreadRuntime,
	'pendingConfirmations' | 'hasSessionAlwaysAllowGrant'
>;

/**
 * The workflow edit that the visible approval card asks about, with the workflow
 * the edit would save. Empty when the card has no preview, and when an Always
 * allow grant approves the edit without a card.
 *
 * The floating panel shows only the oldest floating confirmation, so only that one counts.
 */
export function usePendingWorkflowEditPreview(
	thread: PendingConfirmationThread,
): ComputedRef<PendingWorkflowEditPreview | undefined> {
	return computed(() => {
		const item = thread.pendingConfirmations.find(isPendingItemFloating);
		if (!item) return undefined;

		const { requestId, workflowId, workflowEditPreview, resourceName } = item.toolCall.confirmation;
		if (!workflowId || !workflowEditPreview) return undefined;
		if (thread.hasSessionAlwaysAllowGrant(item)) return undefined;

		return { requestId, workflowId, workflowName: resourceName, proposed: workflowEditPreview };
	});
}
