<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { N8nIcon, N8nText } from '@n8n/design-system';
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

const props = defineProps<{
	workflowId: string;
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
const { runsOnGatewayCredits } = useRunsOnGatewayCredits();

const runCost = ref<number>();
const isCostChecked = ref(false);

const level = computed(() => getBalanceLevel(aiGatewayStore.balance));
const runsLeft = computed(() => estimateRunsLeft(aiGatewayStore.balance, runCost.value));

const usesGatewayCredits = computed(() =>
	runsOnGatewayCredits(
		useWorkflowDocumentStore(createWorkflowDocumentId(props.workflowId)).allNodes,
	),
);

/**
 * With a known run cost: the balance is low or does not pay for another run.
 * An evaluation costs more than a single run, so the fixed threshold alone
 * would miss most of them. Not every Gateway backend returns usage, so without
 * a cost the workflow nodes and the threshold decide.
 */
const applies = computed(() => {
	if (!props.isFinished || !isCostChecked.value || level.value === undefined) return false;
	if (runCost.value !== undefined && runCost.value > 0) {
		return level.value !== 'ok' || runsLeft.value === 0;
	}
	return usesGatewayCredits.value && level.value !== 'ok';
});

const isVisible = computed(() => applies.value && experimentStore.shouldShowNudges);

const balanceText = computed(() => {
	const interpolate = {
		balance: formatUsd(aiGatewayStore.balance),
		count: String(runsLeft.value),
	};
	if (!runCost.value) {
		return level.value === 'empty'
			? i18n.baseText('aiGateway.evaluationRunNote.empty')
			: i18n.baseText('aiGateway.evaluationRunNote.balance', { interpolate });
	}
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

// The run view builds a new ID array on each poll, so compare the IDs as a string.
watch(
	[() => props.isFinished, () => props.executionIds.join(), () => experimentStore.isInExperiment],
	async ([isFinished, idsKey, isInExperiment]) => {
		runCost.value = undefined;
		isCostChecked.value = false;
		// Users outside the experiment make no usage requests.
		if (
			!settingsStore.isAiGatewayEnabled ||
			!isInExperiment ||
			!isFinished ||
			props.executionIds.length === 0
		) {
			return;
		}
		const executionIds = props.executionIds;
		// The run has just spent credits, so the cached balance can be out of date.
		const [cost] = await Promise.all([
			fetchEvaluationRunCost(executionIds),
			aiGatewayStore.fetchWallet({ force: true }),
		]);
		// The user can open another run while the request runs.
		if (idsKey !== props.executionIds.join()) return;
		runCost.value = cost;
		isCostChecked.value = true;
	},
	{ immediate: true },
);
</script>

<template>
	<div v-if="isVisible" :class="$style.note" data-test-id="ai-gateway-evaluation-run-note">
		<N8nText v-if="runCost" size="small" color="text-light">
			{{
				i18n.baseText('aiGateway.evaluationRunNote.runCost', {
					interpolate: { cost: formatUsd(runCost) },
				})
			}}
		</N8nText>
		<span :class="$style.warning">
			<N8nIcon icon="triangle-alert" size="small" color="warning" />
			<N8nText size="small" color="warning">{{ balanceText }}</N8nText>
			<TopUpButton
				data-test-id="ai-gateway-evaluation-run-top-up"
				data-attr="ai-gateway-evaluation-run-top-up"
				@click="openTopUp({ source: 'evaluation_run' })"
			/>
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
