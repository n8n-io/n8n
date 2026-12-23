<script setup lang="ts">
/**
 * When the quality checks of the agent run, and the cap of one check. A check replays the examples on
 * the tried models. It spends credits with nobody there, so a check that runs has a cap. The line below
 * says when the next check runs and what the last one did.
 */
import {
	QUALITY_CHECK_MAX_SPEND_CAP_USD,
	type QualityCheckCadence,
	type QualityCheckSchedule,
} from '@n8n/api-types';
import { N8nInputNumber, N8nSelect2, N8nText } from '@n8n/design-system';
import type { SelectItem } from '@n8n/design-system/v2/components/Select/Select.types';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';

const props = defineProps<{
	schedule: QualityCheckSchedule | null;
	/** Why the checks cannot be set now. `null` when they can. */
	disabledReason: string | null;
	/** The user cannot change the agent: the controls show the schedule, read-only. */
	readOnly?: boolean;
}>();

const emit = defineEmits<{
	save: [body: { cadence: QualityCheckCadence; spendCapUsd: number }];
}>();

const DEFAULT_CAP_USD = 5;
const CADENCES: QualityCheckCadence[] = ['disabled', 'weekly', 'monthly'];

const i18n = useI18n();

const cadence = computed<QualityCheckCadence>(() => props.schedule?.cadence ?? 'disabled');
const cap = ref(props.schedule?.spendCapUsd ?? DEFAULT_CAP_USD);
watch(
	() => props.schedule?.spendCapUsd,
	(value) => {
		// No schedule (another agent, or none saved yet) starts from the default cap.
		cap.value = value ?? DEFAULT_CAP_USD;
	},
);

const items = computed<SelectItem[]>(() =>
	CADENCES.map((value) => ({
		value,
		label: i18n.baseText(`agentQuality.check.cadence.${value}`),
	})),
);

const isCadence = (value: unknown): value is QualityCheckCadence =>
	CADENCES.some((item) => item === value);

function setCadence(value: unknown) {
	if (isCadence(value) && value !== cadence.value) {
		emit('save', { cadence: value, spendCapUsd: cap.value });
	}
}

function setCap(value: number | null | undefined) {
	if (typeof value === 'number' && value > 0) cap.value = value;
}

function saveCap() {
	// With no schedule yet, the cap waits for the first cadence: a save would store a schedule that
	// runs nothing.
	if (!props.schedule) return;
	if (cap.value !== props.schedule.spendCapUsd) {
		emit('save', { cadence: cadence.value, spendCapUsd: cap.value });
	}
}

/** Shows the saved cap again, after the server refused a new one. */
function resetCap() {
	cap.value = props.schedule?.spendCapUsd ?? DEFAULT_CAP_USD;
}

defineExpose({ resetCap });

const controlsDisabled = computed(() => props.readOnly === true || props.disabledReason !== null);

const formatDate = (iso: string) =>
	new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The next check, then what the last check did. */
const status = computed(() => {
	const parts: string[] = [];
	const { nextRunAt, lastOutcome } = props.schedule ?? {};
	if (nextRunAt && cadence.value !== 'disabled') {
		parts.push(
			i18n.baseText('agentQuality.check.next', { interpolate: { date: formatDate(nextRunAt) } }),
		);
	}
	if (lastOutcome) parts.push(i18n.baseText(`agentQuality.check.outcome.${lastOutcome}`));
	return parts.join(' · ');
});
</script>

<template>
	<section :class="$style.checks" data-test-id="agent-quality-check-schedule">
		<div :class="$style.row">
			<N8nText tag="label" for="agent-quality-check-cadence" step="sm" color="text-dark">{{
				i18n.baseText('agentQuality.check.label')
			}}</N8nText>
			<N8nSelect2
				id="agent-quality-check-cadence"
				:model-value="cadence"
				:items="items"
				:disabled="controlsDisabled"
				size="small"
				:class="$style.control"
				data-test-id="agent-quality-check-cadence"
				@update:model-value="setCadence"
			/>
		</div>
		<!-- Shown while the checks are off too, so the cap is set before the first check. -->
		<div :class="$style.row" data-test-id="agent-quality-check-cap">
			<N8nText tag="label" for="agent-quality-check-cap" step="sm" color="text-dark">{{
				i18n.baseText('agentQuality.check.cap.label')
			}}</N8nText>
			<N8nInputNumber
				id="agent-quality-check-cap"
				:model-value="cap"
				:min="0.01"
				:max="QUALITY_CHECK_MAX_SPEND_CAP_USD"
				:precision="2"
				:controls="false"
				:disabled="controlsDisabled"
				size="small"
				:class="$style.control"
				@update:model-value="setCap"
				@blur="saveCap"
			/>
		</div>
		<N8nText v-if="disabledReason" step="sm" color="text-light">{{ disabledReason }}</N8nText>
		<N8nText
			v-else-if="status"
			step="sm"
			color="text-light"
			data-test-id="agent-quality-check-status"
			>{{ status }}</N8nText
		>
	</section>
</template>

<style module lang="scss">
.checks {
	--quality-settings--label: 4rem;

	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

// A label, then its control, as in the other rows of the Improve settings. A longer translated label
// wraps in its column.
.row {
	display: grid;
	grid-template-columns: var(--quality-settings--label) minmax(0, 15rem);
	align-items: center;
	column-gap: var(--spacing--sm);
	min-height: var(--height--lg);
}

.control {
	width: 100%;
}
</style>
