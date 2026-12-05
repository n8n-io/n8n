<script lang="ts" setup>
import {
	appBlueprintSchema,
	type AppBlueprint,
	type InstanceAiAgentNode,
	type InstanceAiTimelineEntry,
	type InstanceAiToolCallState,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { computed, inject, ref } from 'vue';
import N8nChatActionCard from '@/features/agents/components/interactive/N8nChatActionCard.vue';
import type { N8nChatResumeValue } from '@/features/ai/shared/agentsChat/n8nChatInteraction';
import {
	buildTimelineBlocks,
	extractArtifacts,
	extractBuiltAgentArtifacts,
	extractBuiltWorkflowArtifacts,
	isStreamingTimelineEntry,
	ACTIVITY_INDICATOR_DELAY_MS,
	type ArtifactInfo,
	type TimelineBlock,
} from '../agentTimeline.utils';
import { isContextPreferencesEnabled } from '@/features/settings/context/context.utils';
import { INSTANCE_AI_EMBED_SUBJECT_KEY, isEmbedSubject } from '../embed/instanceAiEmbed.types';
import { useThread } from '../instanceAi.store';
import { INSTANCE_AI_PREFILL_TYPE_FALLBACK } from '../prefills';
import { parseRenderCard, renderCardActionToPrompt } from '../richCard.utils';
import AgentSection from './AgentSection.vue';
import AnsweredQuestions from './AnsweredQuestions.vue';
import { toAnsweredQuestionsToolCall } from '@/features/ai/instanceAi/assistantAgent/assistantAnsweredQuestions';
import ArtifactCard from './ArtifactCard.vue';
import InstanceAiAppBlueprint from './InstanceAiAppBlueprint.vue';
import InstanceAiMcpConnect from './InstanceAiMcpConnect.vue';
import PreferenceCard from './PreferenceCard.vue';
import TaskChecklist from './TaskChecklist.vue';
import TimelineTextSegment from './TimelineTextSegment.vue';
import { AiActivityTrace } from '../../shared/components/AiActivityTrace';
import AiTypingIndicator from '../../shared/components/AiTypingIndicator.vue';
import { useInstanceAiActivityItems } from '../composables/useInstanceAiActivityItems';
import { useQuietPeriod } from '../composables/useQuietPeriod';

const thread = useThread();
const embedSubject = inject(INSTANCE_AI_EMBED_SUBJECT_KEY, undefined);

/** Resolve artifact name from the enriched registry (falls back to extracted name). */
function resolveArtifactName(artifact: ArtifactInfo): string {
	const entry = thread.producedArtifacts.get(artifact.resourceId);
	return entry?.name ?? artifact.name;
}

const props = withDefaults(
	defineProps<{
		agentNode: InstanceAiAgentNode;
		compact?: boolean;
		/** When provided, renders only these entries instead of the full timeline. */
		visibleEntries?: InstanceAiTimelineEntry[];
		/** The message this timeline belongs to — cards act only on the latest turn. */
		messageId?: string;
		/** The run this timeline belongs to — cards append their facts to it. */
		runId?: string;
	}>(),
	{
		compact: false,
		visibleEntries: undefined,
		messageId: undefined,
		runId: undefined,
	},
);

/**
 * A preference card acts only from the transcript tail, and only when the
 * message carries the run the endpoints must append the card fact to. A later
 * turn strands the card.
 */
const canActOnPreferenceCard = computed(
	() =>
		props.runId !== undefined &&
		props.messageId !== undefined &&
		props.messageId === thread.messages.at(-1)?.id,
);

const preferencesEnabled = computed(() => isContextPreferencesEnabled());

const timelineEntries = computed(() => props.visibleEntries ?? props.agentNode.timeline);

const { activityItems } = useInstanceAiActivityItems(() => props.agentNode);

/**
 * Changes whenever the run visibly advances: a new run, a new timeline entry,
 * or more text in the tail entry. The tail entry keeps its identity while it
 * streams, so the entries alone cannot show progress.
 */
const progressToken = computed(() => {
	const entries = timelineEntries.value;
	const tail = entries.at(-1);
	const tailSize =
		tail && (tail.type === 'text' || tail.type === 'reasoning') ? tail.content.length : 0;
	return `${thread.activeRunId}:${entries.length}:${tailSize}`;
});

/** Short pauses are normal, so the typing dots wait for a real silence. */
const isQuiet = useQuietPeriod(() => progressToken.value, ACTIVITY_INDICATOR_DELAY_MS);

/** Index tool calls by ID for O(1) lookup and proper reactivity tracking. */
const toolCallsById = computed(() => {
	const map: Record<string, InstanceAiToolCallState> = {};
	for (const tc of props.agentNode.toolCalls) {
		map[tc.toolCallId] = tc;
	}
	return map;
});

/** Index children by agentId for O(1) lookup and proper reactivity tracking. */
const childrenById = computed(() => {
	const map: Record<string, InstanceAiAgentNode> = {};
	for (const child of props.agentNode.children) {
		map[child.agentId] = child;
	}
	return map;
});

const renderBlocks = computed(() =>
	buildTimelineBlocks(
		timelineEntries.value,
		toolCallsById.value,
		childrenById.value,
		props.agentNode.status,
		preferencesEnabled.value,
	),
);

/** The host page already shows its subject, so a card for it is redundant. */
function visibleArtifacts(artifacts: ArtifactInfo[]): ArtifactInfo[] {
	return artifacts.filter(
		(artifact) => !isEmbedSubject(embedSubject?.value, artifact.type, artifact.resourceId),
	);
}

function blockToolCalls(block: TimelineBlock): InstanceAiToolCallState[] {
	// A finish-setup call that ends on its questions phase renders as a questions block.
	if (block.type === 'questions') return [block.toolCall];
	if (block.type !== 'thinking') return [];
	return block.entries.flatMap((entry) =>
		entry.type === 'tool-call' && toolCallsById.value[entry.toolCallId]
			? [toolCallsById.value[entry.toolCallId]]
			: [],
	);
}

/**
 * Workflows and Agents built by this agent's own tool calls, keyed by the
 * thinking or questions block that built them. A workflow card shows only in the embedded
 * panel, because the full view opens the built workflow in its preview panel.
 * An Agent card shows in both views, after the last block that changed it,
 * once the run settles: mid-build the preview tab shows progress, and the
 * block the card anchors to can still change.
 */
const builtArtifactsByBlock = computed(() => {
	const byBlock = new Map<string, ArtifactInfo[]>();
	if (props.visibleEntries) return byBlock;

	const showAgentCards = props.agentNode.status !== 'active';
	const seenWorkflowIds = new Set<string>();
	const latestAgents = new Map<string, { blockKey: string; artifact: ArtifactInfo }>();
	for (const block of renderBlocks.value) {
		const toolCalls = blockToolCalls(block);
		if (toolCalls.length === 0) continue;

		if (embedSubject) {
			const workflows = visibleArtifacts(extractBuiltWorkflowArtifacts(toolCalls)).filter(
				(artifact) => !seenWorkflowIds.has(artifact.resourceId),
			);
			for (const artifact of workflows) seenWorkflowIds.add(artifact.resourceId);
			if (workflows.length > 0) byBlock.set(block.key, workflows);
		}

		if (!showAgentCards) continue;
		for (const artifact of visibleArtifacts(extractBuiltAgentArtifacts(toolCalls))) {
			const previous = latestAgents.get(artifact.resourceId)?.artifact;
			latestAgents.set(artifact.resourceId, {
				blockKey: block.key,
				artifact: { ...artifact, projectId: artifact.projectId ?? previous?.projectId },
			});
		}
	}

	for (const { blockKey, artifact } of latestAgents.values()) {
		byBlock.set(blockKey, [...(byBlock.get(blockKey) ?? []), artifact]);
	}
	return byBlock;
});

function blockArtifacts(block: TimelineBlock): ArtifactInfo[] {
	if (block.type === 'child') return visibleArtifacts(extractArtifacts(block.child));
	return builtArtifactsByBlock.value.get(block.key) ?? [];
}

type AnswerItem =
	| { type: 'artifact'; key: string; artifact: ArtifactInfo }
	| Extract<TimelineBlock, { type: 'text' }>;

type RenderGroup =
	| { type: 'activity'; key: string; block: TimelineBlock }
	| { type: 'answer'; key: string; items: AnswerItem[] };

/** Keep cards and adjacent answer text together without changing activity spacing. */
const renderGroups = computed(() => {
	const groups: RenderGroup[] = [];

	function appendAnswerItem(item: AnswerItem) {
		const previous = groups.at(-1);
		if (previous?.type === 'answer') {
			previous.items.push(item);
		} else {
			groups.push({ type: 'answer', key: item.key, items: [item] });
		}
	}

	for (const block of renderBlocks.value) {
		if (block.type === 'text') {
			appendAnswerItem(block);
			continue;
		}

		groups.push({ type: 'activity', key: block.key, block });
		if (block.type === 'child' && props.visibleEntries) continue;

		for (const artifact of blockArtifacts(block)) {
			appendAnswerItem({
				type: 'artifact',
				key: `${block.key}-${artifact.resourceId}`,
				artifact,
			});
		}
	}

	return groups;
});

/** An in-transcript card is read-only once its tool call has settled OR its
 *  confirmation was resolved client-side. Without the resolvedConfirmationIds
 *  check, a freshly-loading tool call could briefly re-enable the old
 *  card's footer (toolCall.isLoading flips back to true on tool-call-start
 *  before the previous card's read-only catches up). */
function isCardReadOnly(tc: InstanceAiToolCallState): boolean {
	if (!tc.isLoading) return true;
	const requestId = tc.confirmation?.requestId;
	return !!requestId && thread.resolvedConfirmationIds.has(requestId);
}

/** Approval went through, but n8n could not create the app. */
function hasAppCreateError(tc: InstanceAiToolCallState): boolean {
	return isRecord(tc.result) && tc.result.approved === true && typeof tc.result.error === 'string';
}

function resolveAppBlueprint(tc: InstanceAiToolCallState): AppBlueprint | undefined {
	if (isRecord(tc.result)) {
		const parsed = appBlueprintSchema.safeParse(tc.result.blueprint);
		if (parsed.success) return parsed.data;
	}
	return tc.confirmation?.appBlueprint;
}

const resolvedRichCards = ref<Record<string, N8nChatResumeValue>>({});

function isRichCardDisabled(toolCallId: string): boolean {
	return (
		resolvedRichCards.value[toolCallId] !== undefined ||
		!canActOnPreferenceCard.value ||
		thread.isStreaming ||
		thread.isSendingMessage
	);
}

function onRichCardSubmit(tc: InstanceAiToolCallState, resumeData: N8nChatResumeValue): void {
	const cardInput = parseRenderCard(tc.result, tc.args);
	if (!cardInput || isRichCardDisabled(tc.toolCallId)) return;
	resolvedRichCards.value = { ...resolvedRichCards.value, [tc.toolCallId]: resumeData };
	const prompt = renderCardActionToPrompt(cardInput, resumeData);
	void thread.sendMessage(prompt, {
		authorship: { kind: 'prefill', prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK },
	});
}
</script>

<template>
	<div v-if="renderBlocks.length > 0" :class="$style.timeline">
		<template v-for="group in renderGroups" :key="group.key">
			<div v-if="group.type === 'answer'" :class="$style.answerGroup">
				<template v-for="item in group.items" :key="item.key">
					<ArtifactCard
						v-if="item.type === 'artifact'"
						:type="item.artifact.type"
						:name="resolveArtifactName(item.artifact)"
						:resource-id="item.artifact.resourceId"
						:project-id="item.artifact.projectId"
						:archived="thread.producedArtifacts.get(item.artifact.resourceId)?.archived"
						:completed-at="item.artifact.completedAt"
					/>
					<TimelineTextSegment
						v-else
						:entry="item.entry"
						:compact="props.compact"
						:streaming="isStreamingTimelineEntry(props.agentNode, item.entry)"
						:class="$style.timelineItem"
					/>
				</template>
			</div>
			<template v-else>
				<template v-for="block in [group.block]" :key="block.key">
					<!-- Thinking, then the tool calls and notices of the block -->
					<AiActivityTrace
						v-if="block.type === 'thinking'"
						:items="
							activityItems({
								entries: block.entries,
								active: block.active,
								awaitingInput: block.active && thread.isAwaitingConfirmation,
							})
						"
					/>

					<TaskChecklist v-else-if="block.type === 'tasks'" :tasks="props.agentNode.tasks" />

					<InstanceAiMcpConnect
						v-else-if="
							block.type === 'mcp-connect' && block.toolCall.confirmation?.mcpConnectRequest
						"
						:key="block.toolCall.confirmation.requestId"
						:request-id="block.toolCall.confirmation.requestId"
						:input-thread-id="block.toolCall.confirmation.inputThreadId"
						:servers="block.toolCall.confirmation.mcpConnectRequest.servers"
						:read-only="isCardReadOnly(block.toolCall)"
						:expired="block.toolCall.confirmation.expired"
					/>

					<InstanceAiAppBlueprint
						v-else-if="block.type === 'app-blueprint' && block.toolCall.confirmation?.appBlueprint"
						:key="block.toolCall.confirmation.requestId"
						:request-id="block.toolCall.confirmation.requestId"
						:input-thread-id="block.toolCall.confirmation.inputThreadId"
						:blueprint="resolveAppBlueprint(block.toolCall)!"
						:failed="hasAppCreateError(block.toolCall)"
						:read-only="isCardReadOnly(block.toolCall)"
						:expired="block.toolCall.confirmation.expired"
					/>

					<!-- Answered questions (read-only after resolution) -->
					<template v-else-if="block.type === 'questions'">
						<AnsweredQuestions :tool-call="toAnsweredQuestionsToolCall(block.toolCall)" />
					</template>

					<!-- A preference the assistant saved: edit or undo it from the latest turn -->
					<PreferenceCard
						v-else-if="block.type === 'preference'"
						:tool-call="block.toolCall"
						:run-id="props.runId ?? ''"
						:read-only="!canActOnPreferenceCard"
						:class="$style.timelineItem"
					/>

					<!-- A rich summary card rendered by render_card -->
					<N8nChatActionCard
						v-else-if="
							block.type === 'rich-card' &&
							parseRenderCard(block.toolCall.result, block.toolCall.args)
						"
						:input="parseRenderCard(block.toolCall.result, block.toolCall.args)!"
						:resolved-value="resolvedRichCards[block.toolCall.toolCallId]"
						:disabled="isRichCardDisabled(block.toolCall.toolCallId)"
						:class="$style.timelineItem"
						@submit="onRichCardSubmit(block.toolCall, $event)"
					/>

					<!-- The run is live but a committed answer settled the block behind it -->
					<AiTypingIndicator
						v-else-if="block.type === 'activity' && isQuiet && !thread.isAwaitingConfirmation"
						:class="$style.typingIndicator"
					/>

					<!-- Child agent — flat section -->
					<template v-else-if="block.type === 'child'">
						<AgentSection :agent-node="block.child" />
					</template>
				</template>
			</template>
		</template>
	</div>
</template>

<style lang="scss" module>
.typingIndicator {
	margin-top: var(--spacing--xs);
}

.timeline {
	/** Keep the activity rail extension equal to the gap between blocks. */
	--n8n-ai-activity-step--gap: var(--spacing--2xs);
	display: flex;
	flex-direction: column;
	gap: var(--n8n-ai-activity-step--gap);
}

.answerGroup {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	margin-block: calc(var(--spacing--sm) - var(--n8n-ai-activity-step--gap));

	&:first-child {
		margin-top: 0;
	}

	&:last-child {
		margin-bottom: 0;
	}
}
</style>
