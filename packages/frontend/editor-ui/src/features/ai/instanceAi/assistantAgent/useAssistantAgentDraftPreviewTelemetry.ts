// Experiment cleanup (137_instance_ai_draft_workflow_preview)
import { ASSISTANT_RUN_EVENT, type AgentSseEvent } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { ref } from 'vue';

import {
	findWorkflowBuildStartInToolCalls,
	useDraftWorkflowPreviewTelemetry,
} from '@/experiments/instanceAiDraftWorkflowPreview/useDraftWorkflowPreviewTelemetry';
import { artifactToolCalls, type ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';

/**
 * The draft workflow preview telemetry of an Assistant agent thread. The chat
 * stream gives the runs, and the tool calls of the thread give the build step.
 */
export function useAssistantAgentDraftPreviewTelemetry(options: {
	threadId: string;
	artifactTurns: () => readonly ArtifactTurn[];
	/** The chat posts a message and the server has not accepted it yet. */
	isSubmitting: () => boolean;
}) {
	// The run of the turn that streams. A turn that resumes a card continues its run.
	let streamingRunId: string | null = null;
	const activeRunId = ref<string | null>(null);
	const cancelledRunId = ref<string | null>(null);
	// The tool calls of the thread name no run. Those that a run finds at its start are older.
	let earlierToolCallIds = new Set<string>();

	const { trackCanvasRendered } = useDraftWorkflowPreviewTelemetry({
		threadId: options.threadId,
		activeRunId: () => activeRunId.value,
		isSendingMessage: options.isSubmitting,
		buildStartOf: () =>
			findWorkflowBuildStartInToolCalls(
				[...artifactToolCalls(options.artifactTurns())].filter(
					({ toolCallId }) => !earlierToolCallIds.has(toolCallId),
				),
			),
		isRunCancelled: (runId) => cancelledRunId.value === runId,
		runtime: 'agents',
	});

	function startRun(runId: string): void {
		if (runId !== streamingRunId) {
			earlierToolCallIds = new Set(
				[...artifactToolCalls(options.artifactTurns())].map(({ toolCallId }) => toolCallId),
			);
		}
		streamingRunId = runId;
		activeRunId.value = runId;
	}

	/** Call with each event of the chat stream, as received. */
	function handleStreamEvent(event: AgentSseEvent): void {
		if (event.type === 'transient-host-event' && event.name === ASSISTANT_RUN_EVENT) {
			if (isRecord(event.payload) && typeof event.payload.runId === 'string') {
				startRun(event.payload.runId);
			}
		} else if (event.type === 'finish' || event.type === 'error') {
			// A run that waits on a card is still active, so that leaving it counts.
			if (event.type === 'finish' && event.finishReason === 'paused') return;
			if (event.type === 'finish' && event.finishReason === 'cancelled') {
				cancelledRunId.value = activeRunId.value;
			}
			activeRunId.value = null;
		}
	}

	return { trackCanvasRendered, handleStreamEvent };
}
