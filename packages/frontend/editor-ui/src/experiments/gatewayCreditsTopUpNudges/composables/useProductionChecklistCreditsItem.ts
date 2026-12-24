import { computed, ref, watch } from 'vue';
import type { INode } from 'n8n-workflow';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import { useRunsOnGatewayCredits } from '@/experiments/gatewayCreditsTopUpNudges/composables/useRunsOnGatewayCredits';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { formatUsd, getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';
import { estimateRunsLeft } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

export type ChecklistCreditsItem = {
	title: string;
	description: string;
	actionLabel: string;
	variant?: 'warning';
	completed: boolean;
};

/**
 * The "Set auto top-up" item of the production checklist. It applies to a
 * published workflow that runs on Gateway credits when the balance is low or
 * empty. It is done when auto top-up is on, and it goes away when the balance
 * is fine again, unless the user saw it before turning auto top-up on.
 * Auto top-up is set for the account, so the done item can show on any such workflow.
 */
export function useProductionChecklistCreditsItem(workflow: {
	workflowId: () => string | undefined;
	nodes: () => INode[];
	isPublished: () => boolean;
}) {
	const i18n = useI18n();
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const { fetchRunCosts } = useWorkflowRunCosts();
	const { runsOnGatewayCredits } = useRunsOnGatewayCredits();
	const { onDocumentVisible } = useDocumentVisibility();

	const averageRunCost = ref<number>();
	const level = computed(() => getBalanceLevel(aiGatewayStore.balance));

	const runsOnCredits = computed(
		() =>
			settingsStore.isAiGatewayEnabled &&
			workflow.isPublished() &&
			runsOnGatewayCredits(workflow.nodes()),
	);
	const isLow = computed(() => level.value === 'low' || level.value === 'empty');
	const applies = computed(() => runsOnCredits.value && isLow.value);

	const isAutoTopUpOn = computed(() => aiGatewayStore.autoTopUpEnabled === true);
	// Auto top-up refills the balance, so keep the item to show it as done.
	const wasShown = ref(false);
	const isVisible = computed(
		() =>
			experimentStore.shouldShowNudges &&
			runsOnCredits.value &&
			(isLow.value || (wasShown.value && isAutoTopUpOn.value)),
	);

	const item = computed<ChecklistCreditsItem | null>(() => {
		if (!isVisible.value) return null;

		if (isAutoTopUpOn.value) {
			return {
				title: i18n.baseText('aiGateway.productionChecklist.title.done'),
				description: '',
				actionLabel: '',
				completed: true,
			};
		}

		const { balance } = aiGatewayStore;
		const runsLeft = estimateRunsLeft(balance, averageRunCost.value);
		let description: string;
		if (level.value === 'empty') {
			description = i18n.baseText('aiGateway.productionChecklist.description.empty');
		} else if (runsLeft > 0) {
			description = i18n.baseText('aiGateway.productionChecklist.description.runsLeft', {
				adjustToNumber: runsLeft,
				interpolate: { count: String(runsLeft) },
			});
		} else {
			description = i18n.baseText('aiGateway.productionChecklist.description.balance', {
				interpolate: { balance: formatUsd(balance) },
			});
		}

		return {
			title: i18n.baseText('aiGateway.productionChecklist.title'),
			description,
			actionLabel: i18n.baseText('aiGateway.productionChecklist.action'),
			variant: 'warning',
			completed: false,
		};
	});

	watch(
		applies,
		(value) => {
			if (value) experimentStore.trackExposure('production_checklist');
		},
		{ immediate: true },
	);

	watch(
		isVisible,
		(value) => {
			if (value) wasShown.value = true;
		},
		{ immediate: true },
	);

	// An empty balance shows no estimate, so it needs no run costs.
	watch(
		[isVisible, workflow.workflowId, () => level.value === 'low' && !isAutoTopUpOn.value],
		async ([visible, workflowId, needsEstimate]) => {
			averageRunCost.value = undefined;
			if (!visible || !workflowId || !needsEstimate) return;

			const costs = await fetchRunCosts({ workflowId });
			// The user can open another workflow while the request runs.
			if (workflowId === workflow.workflowId()) averageRunCost.value = costs.averageRunCost;
		},
		{ immediate: true },
	);

	// Only a workflow that spends credits needs the balance. The control group needs
	// it too, to count the exposure.
	watch(
		() => runsOnCredits.value && experimentStore.isInExperiment,
		(needsBalance) => {
			if (needsBalance) void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	// The user turns on auto top-up in the Cloud Console, in another tab.
	onDocumentVisible(() => {
		if (isVisible.value && !isAutoTopUpOn.value) void aiGatewayStore.fetchWallet({ force: true });
	});

	return { item };
}
