import type {
	InstanceAiAgentNode,
	InstanceAiTimelineEntry,
	InstanceAiToolCallState,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useNow } from '@vueuse/core';
import { inject } from 'vue';
import type {
	AiActivityItem,
	AiActivityThinkingItem,
} from '../../shared/components/AiActivityTrace';
import { autoApprovalLabel, autoApprovalReason } from '../autoApproval';
import { useInstanceContextLabel } from '../instanceContextLabels';
import { useToolLabel } from '../toolLabels';
import { useActiveToolLabel } from './useRunActivity';
import { ThinkingWordKey } from '../../shared/composables/useThinkingWords';

type SegmentEntry = Extract<InstanceAiTimelineEntry, { type: 'reasoning' }>;
type SkillUpdateEntry = Extract<InstanceAiTimelineEntry, { type: 'skill-update' }>;

export interface InstanceAiActivityBlock {
	entries: InstanceAiTimelineEntry[];
	active: boolean;
	awaitingInput?: boolean;
}

/**
 * Maps the timeline entries of an Instance AI block to the rows of the shared
 * activity trace. Only the mapping is specific to Instance AI.
 */
export function useInstanceAiActivityItems(agentNode: () => InstanceAiAgentNode) {
	const i18n = useI18n();
	const { getToolLabel } = useToolLabel();
	const activeToolLabel = useActiveToolLabel();
	const { getInstanceContextLabel } = useInstanceContextLabel();
	/** A running source write rotates its label, so the label reads the clock. */
	const now = useNow({ interval: 1000 });
	/** The thread view provides a word only for the variant of the experiment. */
	const thinkingWord = inject(ThinkingWordKey, undefined);

	function skillUpdateLabel(entry: SkillUpdateEntry): string {
		return entry.name
			? i18n.baseText(`instanceAi.skillUpdate.${entry.change}`, {
					interpolate: { name: entry.name },
				})
			: i18n.baseText(`instanceAi.skillUpdate.${entry.change}.unnamed`);
	}

	function isToolCallLoading(toolCall: InstanceAiToolCallState): boolean {
		return agentNode().status === 'active' && toolCall.isLoading;
	}

	/** A running call gets the same label as the status bar; a finished one its own. */
	function toolCallLabel(toolCall: InstanceAiToolCallState): string {
		return isToolCallLoading(toolCall)
			? activeToolLabel(toolCall, agentNode(), now.value.getTime())
			: getToolLabel(toolCall.toolName, toolCall.args);
	}

	function thinkingItem(
		id: string,
		segments: SegmentEntry[],
		active: boolean,
		awaitingInput: boolean | undefined,
	): AiActivityThinkingItem {
		return {
			kind: 'thinking',
			id,
			segments,
			active,
			awaitingInput: active ? awaitingInput : undefined,
			idleLabel: thinkingWord?.value,
			testId: 'instance-ai-thinking-block',
		};
	}

	/**
	 * Rows of one block, in the order of its entries. Adjacent reasoning entries
	 * make one thinking row. Only the last row of an active block is active.
	 */
	function orderedActivityItems(
		block: InstanceAiActivityBlock,
	): Array<AiActivityItem<InstanceAiToolCallState>> {
		const toolCallsById = new Map(
			agentNode().toolCalls.map((toolCall) => [toolCall.toolCallId, toolCall]),
		);
		const rows: Array<AiActivityItem<InstanceAiToolCallState>> = [];
		let segments: SegmentEntry[] | undefined;

		for (const [index, entry] of block.entries.entries()) {
			if (entry.type === 'reasoning') {
				if (segments) {
					segments.push(entry);
					continue;
				}
				segments = [entry];
				rows.push(thinkingItem(`thinking-${index}`, segments, false, undefined));
				continue;
			}
			segments = undefined;
			if (entry.type === 'instance-context') {
				rows.push({
					kind: 'step',
					id: `context-${index}`,
					label: getInstanceContextLabel(entry),
					testId: 'instance-ai-context-step',
				});
			} else if (entry.type === 'skill-update') {
				rows.push({
					kind: 'step',
					id: `skill-${index}`,
					label: skillUpdateLabel(entry),
					description: i18n.baseText(`instanceAi.skillUpdate.${entry.change}.description`),
					testId: 'instance-ai-skill-update',
				});
			} else if (entry.type === 'tool-call') {
				const toolCall = toolCallsById.get(entry.toolCallId);
				if (!toolCall) continue;
				/** Auto mode ran this call without its approval card: say so, and why. */
				if (toolCall.autoApproval) {
					rows.push({
						kind: 'step',
						id: `approval-${toolCall.toolCallId}`,
						label: autoApprovalLabel(i18n, toolCall.autoApproval),
						description: autoApprovalReason(i18n, toolCall.autoApproval),
						testId: 'instance-ai-auto-approval',
					});
				}
				rows.push({
					kind: 'tool',
					id: toolCall.toolCallId,
					label: toolCallLabel(toolCall),
					toolName: toolCall.toolName,
					loading: isToolCallLoading(toolCall),
					error: toolCall.error,
					input: toolCall.args ?? undefined,
					output: toolCall.result,
					payload: toolCall,
				});
			}
		}

		if (!block.active) return rows;

		const last = rows.at(-1);
		if (last?.kind === 'thinking' && segments) {
			rows[rows.length - 1] = thinkingItem(last.id, segments, true, block.awaitingInput);
		} else if (!(last?.kind === 'tool' && last.loading === true)) {
			/** A running tool shows its own shimmer, so an empty thinking row would only repeat it. */
			rows.push(thinkingItem('thinking-active', [], true, block.awaitingInput));
		}
		return rows;
	}

	return { activityItems: orderedActivityItems };
}
