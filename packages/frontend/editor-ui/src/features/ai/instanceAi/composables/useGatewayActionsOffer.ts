import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { AGENT_BUILDER_TOOL_NAMES, resolveBuilderToolName } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { getWorkflow } from '@/app/api/workflows';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getAgent } from '@/features/agents/composables/useAgentApi';
import type { ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import {
	getBuildResult,
	getExecutionResultsByWorkflow,
} from '@/features/ai/instanceAi/canvasPreview.utils';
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
	/** Slugs of the actions the user moved into the prompt input. */
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
	/** Slugs of the actions the user picked in the @ menu for this draft. */
	hiddenSlugs: MaybeRefOrGetter<readonly string[]>;
}

/** What the offered actions would be added to. `key` changes with each build. */
type OfferTarget =
	| { type: 'workflow'; id: string; key: string }
	| { type: 'agent'; id: string; projectId: string; key: string };

/** The workflow or Agent that the turns built or changed last. */
function latestTargetIn(turns: readonly ArtifactTurn[]): OfferTarget | null {
	for (let i = turns.length - 1; i >= 0; i--) {
		const { toolCalls } = turns[i];
		for (let j = toolCalls.length - 1; j >= 0; j--) {
			const agent = agentChangeOf(toolCalls[j]);
			if (agent) {
				const key = toolCalls[j].toolCallId;
				return { type: 'agent', id: agent.agentId, projectId: agent.projectId, key };
			}
			const build = getBuildResult(toolCalls[j]);
			if (build) return { type: 'workflow', id: build.workflowId, key: build.toolCallId };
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
 * The offer of Gateway credits actions under the latest reply: one that built a
 * workflow or an Agent, or one that answers a question that names a fitting task.
 * Loads the action list, the wallet and the workflow or Agent only when an offer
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
	const replyTurns = computed(() => {
		const turns = toValue(options.artifactTurns);
		return turns.slice(turns.findLastIndex((turn) => turn.role === 'user') + 1);
	});
	const replyTarget = computed(() => latestTargetIn(replyTurns.value));
	// Under a reply that only answers, the offer is for what the thread built last.
	const target = computed(() => {
		if (replyTarget.value) return replyTarget.value;
		if (replyTurns.value.length === 0) return null;
		return latestTargetIn(toValue(options.artifactTurns));
	});
	const latestRun = computed(() => {
		if (target.value?.type !== 'workflow') return undefined;
		const turns = replyTarget.value ? replyTurns.value : toValue(options.artifactTurns);
		return getExecutionResultsByWorkflow(turns).get(target.value.id);
	});
	// A workflow needs a test run that worked. An Agent build has no run of its own,
	// so it counts unless a test call of the Agent in the reply failed.
	const targetWorks = computed(() => {
		if (!target.value) return false;
		if (target.value.type === 'workflow') return latestRun.value?.status === 'success';
		return !hasFailedAgentCall(replyTurns.value);
	});
	const isCandidate = computed(
		() =>
			adoptionNudgesStore.isInExperiment &&
			!toValue(options.isStreaming) &&
			targetWorks.value &&
			settingsStore.isAiGatewayEnabled,
	);

	async function loadBuiltNodes(current: OfferTarget): Promise<void> {
		try {
			const nodes =
				current.type === 'workflow'
					? (await getWorkflow(rootStore.restApiContext, current.id)).nodes
					: agentToOfferNodes(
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

	// A new build or run can change the nodes, for example after the Assistant adds the actions.
	watch(
		[
			isCandidate,
			() => target.value?.key,
			() => latestRun.value?.executionId,
			() => toValue(options.requestText),
		],
		async ([candidate, , , requestText]) => {
			// Do not count an exposure for the next build using the previous build's nodes.
			builtNodes.value = undefined;
			const current = target.value;
			if (!candidate || !current) return;
			await loadActions();
			if (current.key !== target.value?.key || !isCandidate.value) return;
			// An answer offers only for a question that names a task, so most answers load nothing more.
			if (!replyTarget.value && matchGatewayActions(actions.value, requestText).length === 0) {
				return;
			}
			await Promise.all([aiGatewayStore.fetchWallet(), loadBuiltNodes(current)]);
		},
		{ immediate: true },
	);

	const applicableOffer = computed(() => {
		if (!isCandidate.value) return null;
		const offer = getGatewayActionsOffer({
			isRunSettled: !toValue(options.isStreaming),
			latestBuildId: target.value?.id ?? null,
			replyBuilt: replyTarget.value !== null,
			lastRunSucceeded: targetWorks.value,
			isAiGatewayEnabled: settingsStore.isAiGatewayEnabled,
			balance: aiGatewayStore.balance,
			actions: actions.value,
			requestText: toValue(options.requestText),
			builtNodes: builtNodes.value,
			attachedSlugs: toValue(options.attachedSlugs),
			hiddenSlugs: toValue(options.hiddenSlugs),
		});
		// The offer line names what the actions are for.
		return offer && target.value ? { ...offer, targetType: target.value.type } : null;
	});

	// Counts the control group too, which gets no offer.
	watch(
		() => applicableOffer.value !== null,
		(applies) => {
			if (applies) adoptionNudgesStore.trackExposure('assistant_offer');
		},
		{ immediate: true },
	);

	return computed(() => (adoptionNudgesStore.shouldShowNudges ? applicableOffer.value : null));
}
