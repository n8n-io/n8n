import { isRecord } from '@n8n/utils/is-record';
import { useNow } from '@vueuse/core';

import type {
	AgentToolStep,
	AgentToolStepLabeler,
} from '@/features/agents/components/agentChatInjectionKeys';

import type { ArtifactTurn } from '../artifactTurns';
import { useNodeTypeRotationLabel } from '../composables/useRunActivity';
import { namesOtherFileThanWorkflowSource, useToolLabel } from '../toolLabels';

/**
 * The tool step labels that the Assistant gives the Agents chat. A node lookup or
 * a workflow source write names what it works on. A running source write names
 * the node types that its turn read, a different one every few seconds, as on
 * the current runtime. The control arm of the experiment gets no labels.
 */
export function useAssistantToolStepLabel(
	turns: () => readonly ArtifactTurn[],
): AgentToolStepLabeler {
	const { getSpecificToolLabel } = useToolLabel();
	const nodeTypeRotationLabel = useNodeTypeRotationLabel();
	// The label reads the clock only while it rotates, so other steps do not update each second.
	const now = useNow({ interval: 1000 });

	/** The live turn that holds the step. A step of an earlier turn does not rotate. */
	function liveTurnOf(step: AgentToolStep): ArtifactTurn | undefined {
		return turns().find(
			(turn) => turn.isLive && turn.toolCalls.some((call) => call.toolCallId === step.toolCallId),
		);
	}

	function rotatingLabel(
		toolName: string,
		args: Record<string, unknown> | undefined,
		step: AgentToolStep,
	): string | undefined {
		// The chat also writes files that are not workflow source, for example notes.
		if (!step.running || namesOtherFileThanWorkflowSource(args)) return undefined;
		const turn = liveTurnOf(step);
		if (!turn) return undefined;
		return nodeTypeRotationLabel({ toolName, args: args ?? {} }, turn.toolCalls, () =>
			now.value.getTime(),
		);
	}

	return (toolName, input, step) => {
		const args = isRecord(input) ? input : undefined;
		return rotatingLabel(toolName, args, step) ?? getSpecificToolLabel(toolName, args);
	};
}
