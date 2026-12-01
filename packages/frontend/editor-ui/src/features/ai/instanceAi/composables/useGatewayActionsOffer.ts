import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { getWorkflow } from '@/app/api/workflows';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { fetchMcpRegistryCatalog } from '@/features/shared/toolsConnection/mcpRegistry.api';
import type { ArtifactTurn } from '../artifactTurns';
import { getExecutionResultsByWorkflow, getLatestBuildResult } from '../canvasPreview.utils';
import {
	getGatewayActionsOffer,
	matchGatewayActions,
	toGatewayActionChips,
	type GatewayActionChip,
	type GatewayActionsOfferNode,
} from '../gatewayActionsOffer';

export interface UseGatewayActionsOfferOptions {
	artifactTurns: MaybeRefOrGetter<readonly ArtifactTurn[]>;
	/** The latest user message, which the offer matches against the action tags. */
	requestText: MaybeRefOrGetter<string>;
	isStreaming: MaybeRefOrGetter<boolean>;
	/** Slugs of the actions the user moved into the prompt input. */
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
}

/**
 * The offer of Gateway credits actions under the latest reply: one that built a
 * workflow, or one that answers a question that names a fitting task.
 * Loads the action list, the wallet and the workflow only when an offer could
 * show, and treats a failed load as "no offer": the offer is an extra, never an
 * error the user has to deal with.
 */
export function useGatewayActionsOffer(options: UseGatewayActionsOfferOptions) {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();

	const actions = ref<GatewayActionChip[]>([]);
	const workflowNodes = ref<GatewayActionsOfferNode[] | undefined>();
	let actionsLoad: Promise<void> | null = null;

	// Only the reply to the latest user message counts, so a new message takes the offer away.
	const replyTurns = computed(() => {
		const turns = toValue(options.artifactTurns);
		return turns.slice(turns.findLastIndex((turn) => turn.role === 'user') + 1);
	});
	const replyBuild = computed(() => getLatestBuildResult(replyTurns.value) ?? null);
	// Under a reply that only answers, the offer is for the latest workflow of the thread.
	const latestBuild = computed(() => {
		if (replyBuild.value) return replyBuild.value;
		if (replyTurns.value.length === 0) return null;
		return getLatestBuildResult(toValue(options.artifactTurns)) ?? null;
	});
	const latestRun = computed(() => {
		const workflowId = latestBuild.value?.workflowId;
		if (!workflowId) return undefined;
		const turns = replyBuild.value ? replyTurns.value : toValue(options.artifactTurns);
		return getExecutionResultsByWorkflow(turns).get(workflowId);
	});
	const isCandidate = computed(
		() =>
			!toValue(options.isStreaming) &&
			latestRun.value?.status === 'success' &&
			settingsStore.isAiGatewayEnabled,
	);

	async function loadActions(): Promise<void> {
		actionsLoad ??= fetchMcpRegistryCatalog(rootStore.restApiContext)
			.then((servers) => {
				actions.value = toGatewayActionChips(servers);
			})
			.catch(() => {
				actionsLoad = null;
			});
		await actionsLoad;
	}

	async function loadWorkflowNodes(workflowId: string): Promise<void> {
		try {
			const workflow = await getWorkflow(rootStore.restApiContext, workflowId);
			// A newer build may have finished while this one loaded.
			if (latestBuild.value?.workflowId !== workflowId) return;
			workflowNodes.value = workflow.nodes;
		} catch {
			workflowNodes.value = undefined;
		}
	}

	// A new run can change the nodes, for example after the Assistant adds the actions.
	watch(
		[
			isCandidate,
			() => latestBuild.value?.workflowId,
			() => latestRun.value?.executionId,
			() => toValue(options.requestText),
		],
		async ([candidate, workflowId, , requestText]) => {
			if (!candidate || !workflowId) return;
			await loadActions();
			// An answer offers only for a question that names a task, so most answers load nothing more.
			if (!replyBuild.value && matchGatewayActions(actions.value, requestText).length === 0) return;
			workflowNodes.value = undefined;
			await Promise.all([aiGatewayStore.fetchWallet(), loadWorkflowNodes(workflowId)]);
		},
		{ immediate: true },
	);

	return computed(() =>
		getGatewayActionsOffer({
			isRunSettled: !toValue(options.isStreaming),
			latestBuildWorkflowId: latestBuild.value?.workflowId ?? null,
			replyBuiltWorkflow: replyBuild.value !== null,
			lastRunSucceeded: latestRun.value?.status === 'success',
			isAiGatewayEnabled: settingsStore.isAiGatewayEnabled,
			balance: aiGatewayStore.balance,
			actions: actions.value,
			requestText: toValue(options.requestText),
			workflowNodes: workflowNodes.value,
			attachedSlugs: toValue(options.attachedSlugs),
		}),
	);
}
