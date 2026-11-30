import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { getWorkflow } from '@/app/api/workflows';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { fetchMcpRegistryCatalog } from '@/features/shared/toolsConnection/mcpRegistry.api';
import type { ArtifactTurn } from '../artifactTurns';
import { getExecutionResultsByWorkflow, getLatestBuildResult } from '../canvasPreview.utils';
import {
	gatewayActionsOfferKey,
	getGatewayActionsOffer,
	toGatewayActionChips,
	type GatewayActionChip,
} from '../gatewayActionsOffer';
import { getDismissedContextKeys } from '../instanceAi.handoffContext';
import { useInstanceAiStore } from '../instanceAi.store';

export interface UseGatewayActionsOfferOptions {
	threadId: MaybeRefOrGetter<string>;
	artifactTurns: MaybeRefOrGetter<readonly ArtifactTurn[]>;
	isStreaming: MaybeRefOrGetter<boolean>;
	/** Slugs of the actions the user moved into the prompt input. */
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
}

/**
 * The offer of Gateway credits actions after a build whose test run worked.
 * Loads the action list, the wallet and the workflow only when an offer could
 * show, and treats a failed load as "no offer": the offer is an extra, never an
 * error the user has to deal with.
 */
export function useGatewayActionsOffer(options: UseGatewayActionsOfferOptions) {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const store = useInstanceAiStore();

	const actions = ref<GatewayActionChip[]>([]);
	const workflowNodeTypes = ref<string[] | undefined>();
	let actionsLoad: Promise<void> | null = null;

	const latestBuild = computed(() => getLatestBuildResult(toValue(options.artifactTurns)) ?? null);
	const latestRun = computed(() => {
		const workflowId = latestBuild.value?.workflowId;
		return workflowId
			? getExecutionResultsByWorkflow(toValue(options.artifactTurns)).get(workflowId)
			: undefined;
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

	async function loadWorkflowNodeTypes(workflowId: string): Promise<void> {
		try {
			const workflow = await getWorkflow(rootStore.restApiContext, workflowId);
			// A newer build may have finished while this one loaded.
			if (latestBuild.value?.workflowId !== workflowId) return;
			workflowNodeTypes.value = workflow.nodes.map((node) => node.type);
		} catch {
			workflowNodeTypes.value = undefined;
		}
	}

	// A new run can change the nodes, for example after the Assistant adds the actions.
	watch(
		[isCandidate, () => latestBuild.value?.workflowId, () => latestRun.value?.executionId],
		async ([candidate, workflowId]) => {
			if (!candidate || !workflowId) return;
			workflowNodeTypes.value = undefined;
			await Promise.all([
				loadActions(),
				aiGatewayStore.fetchWallet(),
				loadWorkflowNodeTypes(workflowId),
			]);
		},
		{ immediate: true },
	);

	const offer = computed(() =>
		getGatewayActionsOffer({
			isRunSettled: !toValue(options.isStreaming),
			latestBuildWorkflowId: latestBuild.value?.workflowId ?? null,
			lastRunSucceeded: latestRun.value?.status === 'success',
			isAiGatewayEnabled: settingsStore.isAiGatewayEnabled,
			balance: aiGatewayStore.balance,
			actions: actions.value,
			workflowNodeTypes: workflowNodeTypes.value,
			attachedSlugs: toValue(options.attachedSlugs),
			dismissedKeys: getDismissedContextKeys(store.getThreadMetadata(toValue(options.threadId))),
		}),
	);

	async function dismiss(): Promise<void> {
		const workflowId = offer.value?.workflowId;
		if (!workflowId) return;
		const threadId = toValue(options.threadId);
		const dismissedKeys = new Set(getDismissedContextKeys(store.getThreadMetadata(threadId)));
		dismissedKeys.add(gatewayActionsOfferKey(workflowId));
		await store.updateThreadMetadata(threadId, { dismissedContextKeys: [...dismissedKeys] });
	}

	return { offer, dismiss };
}
