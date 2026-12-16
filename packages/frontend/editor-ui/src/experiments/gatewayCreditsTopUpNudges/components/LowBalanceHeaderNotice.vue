<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import TopUpButton from '@/experiments/gatewayCreditsTopUpNudges/components/TopUpButton.vue';
import { useRunsOnGatewayCredits } from '@/experiments/gatewayCreditsTopUpNudges/composables/useRunsOnGatewayCredits';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { formatUsd, getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';
import { estimateRunsLeft } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

const props = defineProps<{ workflowId: string }>();

const i18n = useI18n();
const settingsStore = useSettingsStore();
const aiGatewayStore = useAiGatewayStore();
const experimentStore = useGatewayCreditsTopUpNudgesStore();
const { openTopUp } = useAiGatewayTopUp();
const { fetchRunCosts } = useWorkflowRunCosts();
const { runsOnGatewayCredits } = useRunsOnGatewayCredits();

const workflowDocumentStore = computed(() =>
	useWorkflowDocumentStore(createWorkflowDocumentId(props.workflowId)),
);

const level = computed(() => getBalanceLevel(aiGatewayStore.balance));

/** A published workflow that runs on Gateway credits, with a low or empty balance. */
const applies = computed(
	() =>
		settingsStore.isAiGatewayEnabled &&
		workflowDocumentStore.value.active &&
		(level.value === 'low' || level.value === 'empty') &&
		runsOnGatewayCredits(workflowDocumentStore.value.allNodes),
);

const isVisible = computed(() => applies.value && experimentStore.shouldShowNudges);

const averageRunCost = ref<number>();

const label = computed(() => {
	const { balance } = aiGatewayStore;
	if (level.value === 'empty') {
		return i18n.baseText('aiGateway.lowBalanceHeader.empty');
	}

	const runsLeft = estimateRunsLeft(balance, averageRunCost.value);
	if (runsLeft > 0) {
		return i18n.baseText('aiGateway.lowBalanceHeader.runsLeft', {
			adjustToNumber: runsLeft,
			interpolate: { count: String(runsLeft) },
		});
	}
	return i18n.baseText('aiGateway.wallet.balanceRemaining', {
		interpolate: { balance: formatUsd(balance) },
	});
});

watch(
	applies,
	(value) => {
		if (value) experimentStore.trackExposure('editor_header');
	},
	{ immediate: true },
);

// An empty balance shows no estimate, so it needs no run costs.
watch(
	[isVisible, () => props.workflowId, () => level.value === 'low'],
	async ([visible, workflowId, isLow]) => {
		averageRunCost.value = undefined;
		if (!visible || !isLow) return;

		const costs = await fetchRunCosts({ workflowId });
		// The user can open another workflow while the request runs.
		if (workflowId === props.workflowId) averageRunCost.value = costs.averageRunCost;
	},
	{ immediate: true },
);

onMounted(() => {
	if (settingsStore.isAiGatewayEnabled) void aiGatewayStore.fetchWallet();
});
</script>

<template>
	<div v-if="isVisible" :class="$style.notice" data-test-id="ai-gateway-low-balance-header-notice">
		<!-- The label hides on a narrow header, so the icon shows it on hover. -->
		<N8nTooltip :content="label" placement="bottom">
			<N8nIcon icon="circles" size="small" :color="level === 'empty' ? 'danger' : 'warning'" />
		</N8nTooltip>
		<N8nText :class="$style.label" size="small" color="text-base">{{ label }}</N8nText>
		<TopUpButton
			data-test-id="ai-gateway-low-balance-header-top-up"
			data-attr="ai-gateway-low-balance-header-top-up"
			@click="openTopUp({ source: 'editor_header' })"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.notice {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	white-space: nowrap;
}

// `workflow-header` is the container of WorkflowDetails. The header actions do not
// shrink, so the notice gives up its space before the workflow name does.
@container workflow-header (max-width: 992px) {
	.label {
		@include utils.utils-sr-only;
	}
}

@container workflow-header (max-width: 480px) {
	.notice {
		display: none;
	}
}
</style>
