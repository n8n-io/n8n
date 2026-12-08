import { computed, onMounted, ref, watch } from 'vue';
import type { INode } from 'n8n-workflow';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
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
	variant: 'warning';
	completed: false;
};

/**
 * The "Top up Gateway credits" item of the production checklist. It applies to a
 * published workflow that runs on Gateway credits when the balance is low or
 * empty, and it goes away when the balance is fine again.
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

	const averageRunCost = ref<number>();
	const level = computed(() => getBalanceLevel(aiGatewayStore.balance));

	const applies = computed(
		() =>
			settingsStore.isAiGatewayEnabled &&
			workflow.isPublished() &&
			(level.value === 'low' || level.value === 'empty') &&
			runsOnGatewayCredits(workflow.nodes()),
	);

	const isVisible = computed(() => applies.value && experimentStore.shouldShowNudges);

	const item = computed<ChecklistCreditsItem | null>(() => {
		if (!isVisible.value) return null;

		const balance = aiGatewayStore.balance ?? 0;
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
			actionLabel: i18n.baseText('aiGateway.topUpNudge.topUp'),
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

	// An empty balance shows no estimate, so it needs no run costs.
	watch(
		[isVisible, workflow.workflowId, () => level.value === 'low'],
		async ([visible, workflowId, isLow]) => {
			averageRunCost.value = undefined;
			if (!visible || !workflowId || !isLow) return;

			const costs = await fetchRunCosts({ workflowId });
			// The user can open another workflow while the request runs.
			if (workflowId === workflow.workflowId()) averageRunCost.value = costs.averageRunCost;
		},
		{ immediate: true },
	);

	onMounted(() => {
		if (settingsStore.isAiGatewayEnabled) void aiGatewayStore.fetchWallet();
	});

	return { item };
}
