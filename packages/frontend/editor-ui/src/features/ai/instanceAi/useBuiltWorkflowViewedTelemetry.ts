import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { AssistantRuntime } from '@n8n/telemetry';
import { computed, watch } from 'vue';

import type { ArtifactTurn } from './artifactTurns';
import { getLatestBuildResult } from './canvasPreview.utils';

/**
 * Sends 'User viewed new builder workflow', the FE counterpart of the backend
 * 'Builder created workflow' event. That event carries no session id and so
 * can't filter PostHog session recordings — this FE-sent event does. It fires
 * the moment the builder produces a workflow, i.e. when the canvas preview
 * opens: the tool call of the latest build changes only on a live build, so
 * re-hydrating past messages or rebuilding the same workflow won't re-fire.
 * Emitted once per workflow id for this thread.
 */
export function useBuiltWorkflowViewedTelemetry(options: {
	threadId: string;
	artifactTurns: () => readonly ArtifactTurn[];
	isHydratingThread: () => boolean;
	/** Absent on the current runtime, whose event carries no `runtime`. */
	runtime?: AssistantRuntime;
}) {
	const telemetry = useTelemetry();
	const rootStore = useRootStore();
	const latestBuildResult = computed(() => getLatestBuildResult(options.artifactTurns()) ?? null);
	const reportedBuiltWorkflowIds = new Set<string>();

	watch(
		() => latestBuildResult.value?.toolCallId,
		(toolCallId) => {
			// `flush: 'sync'` mirrors useCanvasPreview: hydration assigns messages and
			// flips hydrationStatus to 'ready' within the same tick, so only a
			// synchronous callback still sees the hydrating flag and skips past builds.
			if (!toolCallId || options.isHydratingThread()) return;
			const workflowId = latestBuildResult.value?.workflowId;
			if (!workflowId || reportedBuiltWorkflowIds.has(workflowId)) return;
			reportedBuiltWorkflowIds.add(workflowId);
			telemetry.track('User viewed new builder workflow', {
				thread_id: options.threadId,
				instance_id: rootStore.instanceId,
				workflow_id: workflowId,
				...(options.runtime ? { runtime: options.runtime } : {}),
			});
		},
		{ flush: 'sync' },
	);
}
