import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { AGENT_BUILDER_TOOL_NAMES, resolveBuilderToolName } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getAgent } from '@/features/agents/composables/useAgentApi';
import type { ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import {
	agentChangeOf,
	agentToOfferNodes,
	getGatewayActionsOffer,
	matchGatewayActions,
	type GatewayActionsOfferNode,
} from '@/features/ai/instanceAi/gatewayActionsOffer';
import { useGatewayActionChips } from './useGatewayActionChips';

export interface UseGatewayActionsOfferOptions {
	artifactTurns: MaybeRefOrGetter<readonly ArtifactTurn[]>;
	/** The latest user message, which the offer matches against the action tags. */
	requestText: MaybeRefOrGetter<string>;
	isStreaming: MaybeRefOrGetter<boolean>;
	/** The composer's send limits. "Add N tools" sends a message past the composer. */
	canSend: MaybeRefOrGetter<boolean>;
	/** Slugs of the actions the user moved into the prompt input. */
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
	/** Slugs of the actions the user picked in the @ menu for this draft. */
	hiddenSlugs: MaybeRefOrGetter<readonly string[]>;
}

/**
 * The Agent that the offered actions would be added to. `key` changes with each change.
 * `turnIndex` is the turn that holds the change.
 */
type OfferTarget = { id: string; projectId: string; key: string; turnIndex: number };

/** The Agent that the turns built or changed last. */
function latestTargetIn(turns: readonly ArtifactTurn[]): OfferTarget | null {
	// Only a text-only reply can refer back to a previous build. Stop at the last
	// reply with tool calls, even if a workflow failed or the user selected another Agent.
	let sawToolCall = false;
	for (let i = turns.length - 1; i >= 0; i--) {
		const { role, toolCalls } = turns[i];
		if (role === 'user' && sawToolCall) return null;
		if (toolCalls.length > 0) sawToolCall = true;
		for (let j = toolCalls.length - 1; j >= 0; j--) {
			const agent = agentChangeOf(toolCalls[j]);
			if (agent)
				return {
					id: agent.agentId,
					projectId: agent.projectId,
					key: toolCalls[j].toolCallId,
					turnIndex: i,
				};
		}
	}
	return null;
}

function hasFailedAgentCall(turns: readonly ArtifactTurn[]): boolean {
	return turns.some(({ toolCalls }) =>
		toolCalls.some(
			(toolCall) =>
				resolveBuilderToolName(toolCall.toolName) === AGENT_BUILDER_TOOL_NAMES.CALL_AGENT &&
				(toolCall.error !== undefined ||
					(isRecord(toolCall.result) && toolCall.result.status === 'error')),
		),
	);
}

/**
 * The offer of Gateway credits actions under the latest reply: one that built or
 * changed an Agent, or one that answers a question that names a fitting task.
 * Loads the action list, the wallet and the Agent only when an offer
 * could show, and treats a failed load as "no offer": the offer is an extra,
 * never an error the user has to deal with. The offer shows only in the variant
 * group of the adoption experiment.
 */
export function useGatewayActionsOffer(options: UseGatewayActionsOfferOptions) {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();

	const { actions, load: loadActions } = useGatewayActionChips();
	const builtNodes = ref<GatewayActionsOfferNode[] | undefined>();

	// Only the reply to the latest user message counts, so a new message takes the offer away.
	const replyStart = computed(
		() => toValue(options.artifactTurns).findLastIndex((turn) => turn.role === 'user') + 1,
	);
	const target = computed(() => {
		const turns = toValue(options.artifactTurns);
		if (replyStart.value >= turns.length) return null;
		return latestTargetIn(turns);
	});
	/** The latest reply built or changed the Agent, so it does not only refer back to one. */
	const replyBuilt = computed(() => !!target.value && target.value.turnIndex >= replyStart.value);
	// An Agent build has no run of its own, so it counts unless a test call of the
	// Agent failed. A text-only reply can refer back to an earlier change, so check
	// every turn from the reply that made the change.
	const targetWorks = computed(() => {
		const current = target.value;
		if (!current) return false;
		const turns = toValue(options.artifactTurns);
		const changeReplyStart =
			turns.findLastIndex((turn, index) => index < current.turnIndex && turn.role === 'user') + 1;
		return !hasFailedAgentCall(turns.slice(changeReplyStart));
	});
	const isCandidate = computed(
		() =>
			adoptionNudgesStore.isInExperiment &&
			!toValue(options.isStreaming) &&
			toValue(options.canSend) &&
			targetWorks.value &&
			settingsStore.isAiGatewayEnabled,
	);

	async function loadBuiltNodes(current: OfferTarget): Promise<void> {
		try {
			const nodes = agentToOfferNodes(
				await getAgent(rootStore.restApiContext, current.projectId, current.id),
			);
			// A newer build may have finished while this one loaded.
			if (target.value?.key !== current.key) return;
			builtNodes.value = nodes;
		} catch {
			if (target.value?.key !== current.key) return;
			builtNodes.value = undefined;
		}
	}

	// A new change of the Agent can change its tools, for example after the Assistant adds the actions.
	watch(
		[isCandidate, () => target.value?.key, () => toValue(options.requestText)],
		async ([candidate, , requestText]) => {
			// Do not count an exposure for the next build using the previous build's nodes.
			builtNodes.value = undefined;
			const current = target.value;
			if (!candidate || !current || !adoptionNudgesStore.shouldShowNudges) return;
			await loadActions();
			if (current.key !== target.value?.key || !isCandidate.value) return;
			// Skip the Agent request when the question names no task.
			if (!replyBuilt.value && matchGatewayActions(actions.value, requestText).length === 0) {
				return;
			}
			await loadBuiltNodes(current);
		},
		{ immediate: true },
	);

	const applicableOffer = computed(() => {
		if (!isCandidate.value) return null;
		const offer = getGatewayActionsOffer({
			isRunSettled: !toValue(options.isStreaming),
			latestBuildId: target.value?.id ?? null,
			replyBuilt: replyBuilt.value,
			lastRunSucceeded: targetWorks.value,
			isAiGatewayEnabled: settingsStore.isAiGatewayEnabled,
			balance: aiGatewayStore.balance,
			actions: actions.value,
			requestText: toValue(options.requestText),
			builtNodes: builtNodes.value,
			attachedSlugs: toValue(options.attachedSlugs),
			hiddenSlugs: toValue(options.hiddenSlugs),
		});
		return offer;
	});

	// Count eligible replies in both groups before matching against the variant-only catalog.
	watch(
		isCandidate,
		(candidate) => {
			if (candidate) void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);
	watch(
		() => isCandidate.value && (aiGatewayStore.balance ?? 0) > 0,
		(applies) => {
			if (applies) adoptionNudgesStore.trackExposure('assistant_offer');
		},
		{ immediate: true },
	);

	return computed(() => (adoptionNudgesStore.shouldShowNudges ? applicableOffer.value : null));
}
