<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { N8nIcon, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { formatUsd, getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';
import { estimateRunsLeft } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

const props = defineProps<{
	/** Executions of the test cases of the evaluation run. */
	executionIds: string[];
	/** True when the evaluation run has finished. */
	isFinished: boolean;
}>();

const i18n = useI18n();
const settingsStore = useSettingsStore();
const aiGatewayStore = useAiGatewayStore();
const experimentStore = useGatewayCreditsTopUpNudgesStore();
const { openTopUp } = useAiGatewayTopUp();
const { fetchEvaluationRunCost } = useWorkflowRunCosts();

const runCost = ref<number>();

const runsLeft = computed(() => estimateRunsLeft(aiGatewayStore.balance ?? 0, runCost.value));

/**
 * The run used Gateway credits, and the balance is low or does not pay for
 * another run. An evaluation costs more than a single run, so the fixed
 * threshold alone would miss most of them.
 */
const applies = computed(() => {
	const level = getBalanceLevel(aiGatewayStore.balance);
	return (
		runCost.value !== undefined &&
		runCost.value > 0 &&
		level !== undefined &&
		(level !== 'ok' || runsLeft.value === 0)
	);
});

const isVisible = computed(() => applies.value && experimentStore.shouldShowNudges);

const balanceText = computed(() => {
	const interpolate = {
		balance: formatUsd(aiGatewayStore.balance ?? 0),
		count: String(runsLeft.value),
	};
	return runsLeft.value > 0
		? i18n.baseText('aiGateway.evaluationRunNote.runsLeft', {
				adjustToNumber: runsLeft.value,
				interpolate,
			})
		: i18n.baseText('aiGateway.evaluationRunNote.notEnough', { interpolate });
});

watch(applies, (value) => {
	if (value) experimentStore.trackExposure('evaluation_run');
});

watch(
	() => [props.isFinished, props.executionIds.join()] as const,
	async ([isFinished]) => {
		runCost.value = undefined;
		if (!settingsStore.isAiGatewayEnabled || !isFinished || props.executionIds.length === 0) {
			return;
		}
		const executionIds = props.executionIds;
		const cost = await fetchEvaluationRunCost(executionIds);
		// The user can open another run while the request runs.
		if (executionIds === props.executionIds) runCost.value = cost;
	},
	{ immediate: true },
);

onMounted(() => {
	// The run has just spent credits, so the cached balance can be out of date.
	if (settingsStore.isAiGatewayEnabled) void aiGatewayStore.fetchWallet({ force: true });
});
</script>

<template>
	<div
		v-if="isVisible && runCost"
		:class="$style.note"
		data-test-id="ai-gateway-evaluation-run-note"
	>
		<N8nText size="small" color="text-light">
			{{
				i18n.baseText('aiGateway.evaluationRunNote.runCost', {
					interpolate: { cost: formatUsd(runCost) },
				})
			}}
		</N8nText>
		<span :class="$style.warning">
			<N8nIcon icon="triangle-alert" size="small" color="warning" />
			<N8nText size="small" color="warning">{{ balanceText }}</N8nText>
			<N8nLink
				theme="text"
				size="small"
				underline
				data-test-id="ai-gateway-evaluation-run-top-up"
				data-attr="ai-gateway-evaluation-run-top-up"
				@click="openTopUp({ source: 'evaluation_run' })"
			>
				{{ i18n.baseText('aiGateway.topUpNudge.topUp') }}
			</N8nLink>
		</span>
	</div>
</template>

<style lang="scss" module>
.note {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.warning {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
