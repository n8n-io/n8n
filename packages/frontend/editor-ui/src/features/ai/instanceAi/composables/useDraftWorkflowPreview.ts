// Experiment cleanup (137_instance_ai_draft_workflow_preview)
import { computed, provide, type Ref } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useDraftWorkflowPreviewEnabled } from '@/experiments/instanceAiDraftWorkflowPreview/useDraftWorkflowPreviewEnabled';

import type { ArtifactThread } from '../artifactThread';
import type { ArtifactTurn } from '../artifactTurns';
import { getDraftWorkflowId, type WorkflowDraftsByFilePath } from '../instanceAi.workflowDrafts';
import { toStagingNodeTypeInfo } from '../instanceAi.workflowStaging';
import {
	ThinkingStreamsProgressKey,
	ThinkingWordKey,
	useThinkingWordRotation,
} from '../../shared/composables/useThinkingWords';
import { useIsWorkflowLockedByAgent } from './useIsAgentWorking';
import { useWorkflowStaging } from './useWorkflowStaging';

/** What the run shows on a workflow canvas: the building wave, or a pill that asks for the chat. */
export type CanvasRunState = 'building' | CanvasWaitingState;

/** What a run that waits on the user asks for in the chat. */
export type CanvasWaitingState = 'answer' | 'approval' | 'setup';

/** The parts of `useCanvasPreview` that tell if a workflow canvas shows. */
interface WorkflowCanvasView {
	isPreviewVisible: Ref<boolean>;
	activeWorkflowId: Ref<string | null>;
	activeWorkflowDraft: Ref<unknown>;
}

/**
 * The parts of the draft workflow preview experiment that a thread view sets
 * up: the staging canvas, the thinking words of the chat, and the options of
 * `useCanvasPreview`. Both Assistant runtimes use it with their own thread data.
 */
export function useDraftWorkflowPreview(options: {
	/** The thread that the view provides. It sets the editing lock of the saved canvas. */
	thread: ArtifactThread;
	threadId: () => string;
	turns: () => readonly ArtifactTurn[];
	workflowDrafts: () => WorkflowDraftsByFilePath;
	dismissWorkflowDrafts: (workflowId: string) => void;
	/** The agent works. A run that waits on the user still counts. */
	isRunning: () => boolean;
	isAwaitingUser: () => boolean;
	/** What the card that the run waits on asks for. */
	awaitedInput: () => CanvasWaitingState;
}) {
	const enabled = useDraftWorkflowPreviewEnabled();
	// The backend sends drafts to the variant only. The control arm ignores any that come.
	const workflowDrafts = (): WorkflowDraftsByFilePath =>
		enabled.value ? options.workflowDrafts() : {};
	const nodeTypesStore = useNodeTypesStore();
	const staging = useWorkflowStaging({
		turns: options.turns,
		workflowDrafts,
		enabled: () => enabled.value,
		describeType: (nodeType) => toStagingNodeTypeInfo(nodeTypesStore.getNodeType(nodeType)),
	});

	// Replaces the generic "Thinking" in the chat while the thread runs.
	const thinkingWord = useThinkingWordRotation({
		active: () => enabled.value && options.isRunning(),
		building: () => staging.building.value,
		threadId: options.threadId,
	});
	provide(ThinkingWordKey, thinkingWord);
	provide(ThinkingStreamsProgressKey, enabled);

	/** The build works on this saved workflow, or a draft of the thread belongs to it. */
	function isBuiltWorkflow(workflowId: string): boolean {
		return (
			staging.buildTarget.value?.workflowId === workflowId ||
			Object.values(workflowDrafts()).some((draft) => getDraftWorkflowId(draft) === workflowId)
		);
	}

	/** The run state over any workflow canvas: a saved workflow, a draft or the staging canvas. */
	function useCanvasRunState(canvas: WorkflowCanvasView) {
		const isSavedCanvasLocked = useIsWorkflowLockedByAgent(canvas.activeWorkflowId, options.thread);
		return computed((): CanvasRunState | undefined => {
			if (!canvas.isPreviewVisible.value) return undefined;
			if (canvas.activeWorkflowId.value === null && !canvas.activeWorkflowDraft.value) {
				return undefined;
			}
			// The wave shows why the saved canvas is read-only, so it follows the same lock.
			if (!enabled.value) return isSavedCanvasLocked.value ? 'building' : undefined;
			// After a reload, the chat can show the question before the run state comes back.
			if (options.isAwaitingUser()) return options.awaitedInput();
			return options.isRunning() ? 'building' : undefined;
		});
	}

	return {
		thinkingWord,
		useCanvasRunState,
		isBuiltWorkflow,
		canvasOptions: {
			workflowDrafts,
			stagingDraft: () => staging.stagingDraft.value,
			buildTarget: () => staging.buildTarget.value,
			dismissWorkflowDrafts: options.dismissWorkflowDrafts,
			isAwaitingUser: options.isAwaitingUser,
		},
	};
}
