import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';

import { useArtifactThread, type ArtifactThread } from '../artifactThread';
import { isAgentEditingWorkflow } from '../canvasPreview.utils';

/**
 * Whether the agent is busy anywhere in this thread — the lock signal shared by
 * every artifact preview, so user edits can't race agent mutations.
 *
 * Thread-wide rather than per-artifact: keying off tool calls that name a
 * resource id left long stretches unlocked. Hydration counts as busy, since an
 * in-flight run isn't known until thread status resolves after a reload.
 *
 * `isAwaitingConfirmation` is deliberately unused — it can linger on
 * confirmations left unresolved by a finished run. A live confirmation keeps
 * `activeRunId` set, so `isStreaming` already covers that case.
 *
 * Pass `runtime` from the component that *provides* the thread — it can't
 * inject what it provides, and forking this logic there would leave two copies
 * to keep in sync. Everything below it just calls this with no argument.
 */
export function useIsAgentWorking(runtime?: ArtifactThread): ComputedRef<boolean> {
	const thread = runtime ?? useArtifactThread();

	return computed(() => thread.isHydratingThread || thread.isStreaming || thread.isSendingMessage);
}

/**
 * Whether the agent locks the canvas of this saved workflow: it works anywhere
 * in the thread, or a live turn edits this workflow. The canvas preview and the
 * building wave over it both read this, so the wave shows exactly when edits are locked.
 */
export function useIsWorkflowLockedByAgent(
	workflowId: MaybeRefOrGetter<string | null | undefined>,
	runtime?: ArtifactThread,
): ComputedRef<boolean> {
	const thread = runtime ?? useArtifactThread();
	const isAgentWorking = useIsAgentWorking(thread);

	return computed(() => {
		if (isAgentWorking.value) return true;
		const id = toValue(workflowId);
		return !!id && isAgentEditingWorkflow(thread.artifactTurns, id);
	});
}
