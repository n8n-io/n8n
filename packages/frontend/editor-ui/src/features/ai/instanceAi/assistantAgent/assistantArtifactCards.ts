import {
	instanceAiNodeVersionChangesResultSchema,
	WORKFLOW_BUILDER_TOOL_NAMES,
	type InstanceAiNodeVersionChange,
} from '@n8n/api-types';
import {
	computed,
	defineAsyncComponent,
	inject,
	provide,
	type ComputedRef,
	type InjectionKey,
} from 'vue';

import {
	extractBuiltAgentArtifacts,
	extractBuiltWorkflowArtifacts,
	type ArtifactInfo,
} from '@/features/ai/instanceAi/agentTimeline.utils';
import type { ArtifactThread } from '@/features/ai/instanceAi/artifactThread';
import { artifactToolCalls, type ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import {
	INSTANCE_AI_EMBED_SUBJECT_KEY,
	isEmbedSubject,
	type InstanceAiEmbedSubject,
} from '@/features/ai/instanceAi/embed/instanceAiEmbed.types';
import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';

/** The artifact cards of the open thread, by the tool call that shows each card. */
export const ASSISTANT_ARTIFACT_CARDS: InjectionKey<
	ComputedRef<ReadonlyMap<string, ArtifactInfo>>
> = Symbol('assistantArtifactCards');

/** The node version changes of the open thread, by the save call that made them. */
export const ASSISTANT_NODE_VERSION_CHANGES: InjectionKey<
	ComputedRef<ReadonlyMap<string, InstanceAiNodeVersionChange[]>>
> = Symbol('assistantNodeVersionChanges');

/**
 * The artifact cards of an Assistant agent thread, by the tool call that shows
 * each card:
 * - A workflow card shows only in an embedded panel, because the full view
 *   opens the built workflow in its preview panel. It shows at the first
 *   successful build of the workflow in a turn.
 * - An Agent card shows at the latest finished call of a turn that changed the
 *   Agent. It does not wait for the turn to end, so it moves when a later call
 *   changes the Agent again.
 * - The subject of the embedded panel gets no card: the user already sees it.
 */
export function findAssistantArtifactCards(
	turns: readonly ArtifactTurn[],
	embedSubject: InstanceAiEmbedSubject | undefined,
): Map<string, ArtifactInfo> {
	const isVisible = (artifact: ArtifactInfo) =>
		!isEmbedSubject(embedSubject, artifact.type, artifact.resourceId);
	const cards = new Map<string, ArtifactInfo>();
	for (const turn of turns) {
		if (turn.role !== 'assistant') continue;
		const seenWorkflowIds = new Set<string>();
		const latestAgents = new Map<string, { toolCallId: string; artifact: ArtifactInfo }>();
		for (const toolCall of turn.toolCalls) {
			const [workflow] = embedSubject ? extractBuiltWorkflowArtifacts([toolCall]) : [];
			if (workflow && isVisible(workflow) && !seenWorkflowIds.has(workflow.resourceId)) {
				seenWorkflowIds.add(workflow.resourceId);
				cards.set(toolCall.toolCallId, workflow);
			}

			const [agent] = extractBuiltAgentArtifacts([toolCall]);
			if (!agent || !isVisible(agent)) continue;
			const previous = latestAgents.get(agent.resourceId)?.artifact;
			latestAgents.set(agent.resourceId, {
				toolCallId: toolCall.toolCallId,
				artifact: { ...agent, projectId: agent.projectId ?? previous?.projectId },
			});
		}
		for (const { toolCallId, artifact } of latestAgents.values()) cards.set(toolCallId, artifact);
	}
	return cards;
}

/**
 * The node version changes of each save of the thread whose result has a change
 * list. The save tool adds the list only on success. Only a save counts,
 * because the result of another tool can have the same key.
 */
function findNodeVersionChanges(
	turns: readonly ArtifactTurn[],
): Map<string, InstanceAiNodeVersionChange[]> {
	const changes = new Map<string, InstanceAiNodeVersionChange[]>();
	for (const toolCall of artifactToolCalls(turns)) {
		// Stored calls without an id would share one entry.
		if (!toolCall.toolCallId || toolCall.toolName !== WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW) {
			continue;
		}
		const parsed = instanceAiNodeVersionChangesResultSchema.safeParse(toolCall.result);
		if (parsed.success && parsed.data.nodeVersionChanges?.length) {
			changes.set(toolCall.toolCallId, parsed.data.nodeVersionChanges);
		}
	}
	return changes;
}

/**
 * Provides the artifact cards and the node version changes of `thread` to the
 * footer component, and returns the chat extension that shows them as the
 * footer of their tool step. Call it in the setup of the chat host: it also
 * reads the subject of the embedded panel.
 */
export function provideAssistantArtifactCards(
	thread: ArtifactThread,
): AgentsChatInteractionExtension {
	const embedSubject = inject(INSTANCE_AI_EMBED_SUBJECT_KEY, undefined);
	const cards = computed(() =>
		findAssistantArtifactCards(thread.artifactTurns, embedSubject?.value),
	);
	provide(ASSISTANT_ARTIFACT_CARDS, cards);
	const versionChanges = computed(() => findNodeVersionChanges(thread.artifactTurns));
	provide(ASSISTANT_NODE_VERSION_CHANGES, versionChanges);

	return {
		key: 'assistant_artifact_card',
		matchToolFooter: (toolCall) =>
			cards.value.has(toolCall.toolCallId) || versionChanges.value.has(toolCall.toolCallId),
		toolFooterComponent: defineAsyncComponent(
			async () => await import('./AssistantToolFooter.vue'),
		),
	};
}
