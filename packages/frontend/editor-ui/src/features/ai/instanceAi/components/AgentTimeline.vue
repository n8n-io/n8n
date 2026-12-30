<script lang="ts" setup>
import {
	appBlueprintSchema,
	type AppBlueprint,
	type InstanceAiAgentNode,
	type InstanceAiTimelineEntry,
	type InstanceAiToolCallState,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';
import { computed, inject, type FunctionalComponent } from 'vue';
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
import AgentAssistantTestRunCard from '@/features/agents/components/AgentAssistantTestRunCard.vue';
import { isContextPreferencesEnabled } from '@/features/settings/context/context.utils';
import type { AssistantTestRunCardView } from '../assistantTestRunCard.utils';
import { INSTANCE_AI_EMBED_SUBJECT_KEY, isEmbedSubject } from '../embed/instanceAiEmbed.types';
import { useThread } from '../instanceAi.store';
import AgentSection from './AgentSection.vue';
import AnsweredQuestions from './AnsweredQuestions.vue';
import { toAnsweredQuestionsToolCall } from '@/features/ai/instanceAi/assistantAgent/assistantAnsweredQuestions';
import ArtifactCard from './ArtifactCard.vue';
import InstanceAiAppBlueprint from './InstanceAiAppBlueprint.vue';
import InstanceAiMcpConnect from './InstanceAiMcpConnect.vue';
import PreferenceCard from './PreferenceCard.vue';
import TaskChecklist from './TaskChecklist.vue';
import TimelineTextSegment from './TimelineTextSegment.vue';
import { elapsedSec } from '@/features/ai/shared/elapsedSec';
import {
	AiActivityTrace,
	AiActivityWorkGroup,
	splitSettledTurn,
	type AiTurnPartRole,
	type AiTurnSection,
} from '../../shared/components/AiActivityTrace';
import AiTypingIndicator from '../../shared/components/AiTypingIndicator.vue';
import { useInstanceAiActivityItems } from '../composables/useInstanceAiActivityItems';
import { useQuietPeriod } from '../composables/useQuietPeriod';

const i18n = useI18n();
const thread = useThread();
const embedSubject = inject(INSTANCE_AI_EMBED_SUBJECT_KEY, undefined);
const openAgentChatPreview = inject<
	((id: string, projectId: string, sessionId?: string) => boolean) | undefined
>('openAgentChatPreview', undefined);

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
		true,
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

type TurnPart = AnswerItem | { type: 'block'; key: string; block: TimelineBlock };

type RenderGroup =
	| { type: 'activity'; key: string; block: TimelineBlock }
	| { type: 'answer'; key: string; items: AnswerItem[] };

interface RenderSection {
	key: string;
	/** Settled work collapses into one closed step. */
	collapsed: boolean;
	durationSec?: number;
	groups: RenderGroup[];
}

/** Blocks and built artifacts, in the order they show. */
const turnParts = computed(() => {
	const parts: TurnPart[] = [];
	for (const block of renderBlocks.value) {
		if (block.type === 'text') {
			parts.push(block);
			continue;
		}

		parts.push({ type: 'block', key: block.key, block });
		if (block.type === 'child' && props.visibleEntries) continue;

		for (const artifact of blockArtifacts(block)) {
			parts.push({ type: 'artifact', key: `${block.key}-${artifact.resourceId}`, artifact });
		}
	}
	return parts;
});

function turnPartRole(part: TurnPart): AiTurnPartRole {
	if (part.type === 'text') return 'text';
	if (part.type === 'artifact') return 'stop';
	const { type } = part.block;
	return type === 'thinking' || type === 'child' || type === 'activity' ? 'work' : 'stop';
}

/**
 * Only a confirmation of this message pauses the turn. A confirmation of an
 * other message, such as a background task, must not hide live progress.
 * Inline cards, such as MCP connect and app blueprint, also pause the turn.
 */
const isAwaitingConfirmation = computed(() => {
	if (props.messageId === undefined) return thread.isAwaitingConfirmation;
	return thread.actionableConfirmations.some(({ messageId }) => messageId === props.messageId);
});

/**
 * In the variant of the activity trace v2 experiment, the work of a turn
 * collapses once the turn is over or waits for the user.
 * A failed turn stays open, so the steps that led to the error stay in view.
 */
const collapsesWork = computed(() => {
	if (props.visibleEntries) return false;
	const { status } = props.agentNode;
	if (status === 'error') return false;
	return status !== 'active' || isAwaitingConfirmation.value;
});

function partToolCall(part: TurnPart | undefined): InstanceAiToolCallState | undefined {
	return part?.type === 'block' && 'toolCall' in part.block ? part.block.toolCall : undefined;
}

function toMs(iso: string | undefined): number | undefined {
	const time = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(time) ? undefined : time;
}

function toolCompletedAt(toolCall: InstanceAiToolCallState | undefined): number | undefined {
	// A swept interrupted call has an end time long after the work stopped.
	return toolCall?.interrupted ? undefined : toMs(toolCall?.completedAt);
}

/** Earliest start and latest end of the tool calls in the parts. */
function toolCallBounds(parts: TurnPart[]): { start?: number; end?: number } {
	let start: number | undefined;
	let end: number | undefined;
	const toolCalls = parts.flatMap((part) =>
		part.type === 'block' ? blockToolCalls(part.block) : [],
	);
	for (const toolCall of toolCalls) {
		const startedAt = toMs(toolCall.startedAt);
		const completedAt = toolCompletedAt(toolCall);
		if (startedAt !== undefined) start = Math.min(start ?? startedAt, startedAt);
		if (completedAt !== undefined) end = Math.max(end ?? completedAt, completedAt);
	}
	return { start, end };
}

function runIdsOf(toolCalls: InstanceAiToolCallState[]) {
	return new Set(toolCalls.flatMap((toolCall) => (toolCall.runId ? [toolCall.runId] : [])));
}

/**
 * How long a work section ran: from the stop before it, or the start of the
 * turn, to the stop after it, or the end of the turn. A section between two
 * stops without times falls back to the times of its own tool calls.
 */
function workDurationSec(section: AiTurnSection<TurnPart>, isFirst: boolean, isLast: boolean) {
	const sectionToolCalls = section.parts.flatMap((part) =>
		part.type === 'block' ? blockToolCalls(part.block) : [],
	);
	/** An approval or a gap between runs includes idle time, so no duration shows. */
	if (sectionToolCalls.some((toolCall) => toolCall.confirmation !== undefined)) return undefined;
	if (runIdsOf(sectionToolCalls).size > 1) return undefined;

	// The root runId is the latest run. A tool call of an earlier run means the
	// root times also cover the gap before a follow-up run, even a text-only one.
	const toolCallRunIds = runIdsOf(props.agentNode.toolCalls);
	const rootRunId = props.agentNode.runId;
	const useRootTimes = rootRunId
		? [...toolCallRunIds].every((runId) => runId === rootRunId)
		: toolCallRunIds.size <= 1;
	const parts = turnParts.value;
	const own = toolCallBounds(section.parts);
	const start =
		toolCompletedAt(partToolCall(parts[section.start - 1])) ??
		(isFirst && useRootTimes ? toMs(props.agentNode.startedAt) : undefined) ??
		own.start;
	const end =
		toMs(partToolCall(parts[section.end])?.startedAt) ??
		(isLast && useRootTimes ? toMs(props.agentNode.completedAt) : undefined) ??
		own.end;
	return elapsedSec(start, end);
}

/** Keep cards and adjacent answer text together without changing activity spacing. */
function toRenderGroups(parts: TurnPart[]): RenderGroup[] {
	const groups: RenderGroup[] = [];
	for (const part of parts) {
		if (part.type === 'block') {
			groups.push({ type: 'activity', key: part.key, block: part.block });
			continue;
		}
		const previous = groups.at(-1);
		if (previous?.type === 'answer') previous.items.push(part);
		else groups.push({ type: 'answer', key: part.key, items: [part] });
	}
	return groups;
}

const renderSections = computed((): RenderSection[] => {
	const parts = turnParts.value;
	if (!collapsesWork.value) {
		return [{ key: 'turn', collapsed: false, groups: toRenderGroups(parts) }];
	}
	const sections = splitSettledTurn(parts, turnPartRole);
	const work = sections.filter((section) => section.kind === 'work');
	return sections.map((section) => ({
		key: `${section.kind}-${section.start}`,
		collapsed: section.kind === 'work',
		durationSec:
			section.kind === 'work'
				? workDurationSec(section, section === work[0], section === work.at(-1))
				: undefined,
		groups: toRenderGroups(section.parts),
	}));
});

/** Renders the groups of a section that stays open without a wrapper. */
const PassThrough: FunctionalComponent = (_, { slots }) => slots.default?.();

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

function testRunAgentName(card: AssistantTestRunCardView): string {
	return (
		card.agentName ??
		(card.agentId ? thread.producedArtifacts.get(card.agentId)?.name : undefined) ??
		i18n.baseText('agents.assistantTestRun.badge')
	);
}

function handleOpenTestChat(card: AssistantTestRunCardView, testChatId: string): void {
	if (!card.agentId || !card.projectId) return;
	openAgentChatPreview?.(card.agentId, card.projectId, testChatId);
}
</script>

<template>
	<div v-if="renderBlocks.length > 0" :class="$style.timeline">
		<template v-for="section in renderSections" :key="section.key">
			<component
				:is="section.collapsed ? AiActivityWorkGroup : PassThrough"
				v-bind="section.collapsed ? { durationSec: section.durationSec } : {}"
			>
				<template v-for="group in section.groups" :key="group.key">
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
										awaitingInput: block.active && isAwaitingConfirmation,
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
								v-else-if="
									block.type === 'app-blueprint' && block.toolCall.confirmation?.appBlueprint
								"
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

							<!-- Simulated agent test run card -->
							<AgentAssistantTestRunCard
								v-else-if="block.type === 'assistant-test-run'"
								:agent-name="testRunAgentName(block.card)"
								:calls="block.card.calls"
								:test-chat-id="block.card.testChatId"
								:class="$style.timelineItem"
								@open-test-chat="(testChatId) => handleOpenTestChat(block.card, testChatId)"
							/>

							<!-- The run is live but a committed answer settled the block behind it -->
							<AiTypingIndicator
								v-else-if="block.type === 'activity' && isQuiet && !isAwaitingConfirmation"
								:class="$style.typingIndicator"
							/>

							<!-- Child agent — flat section -->
							<template v-else-if="block.type === 'child'">
								<AgentSection :agent-node="block.child" />
							</template>
						</template>
					</template>
				</template>
			</component>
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
