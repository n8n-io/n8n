<script setup lang="ts">
import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

const { periodUnit, maxExecutions } = defineProps<{
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
}>();

const i18n = useI18n();

const SHORT_TEXT_KEYS: Record<ExecutionLimitPeriodUnit, BaseTextKey> = {
	day: 'executionLimits.limitSummary.short.day',
	week: 'executionLimits.limitSummary.short.week',
	month: 'executionLimits.limitSummary.short.month',
};

const LABEL_KEYS: Record<ExecutionLimitPeriodUnit, BaseTextKey> = {
	day: 'executionLimits.limitSummary.label.day',
	week: 'executionLimits.limitSummary.label.week',
	month: 'executionLimits.limitSummary.label.month',
};

function formatCompactCount(value: number, locale: string): string {
	if (value < 1_000) {
		return new Intl.NumberFormat(locale).format(value);
	}

	const isThousands = value < 999_500;
	const mantissa = value / (isThousands ? 1_000 : 1_000_000);

	return i18n.baseText(
		isThousands
			? 'executionLimits.limitSummary.thousands'
			: 'executionLimits.limitSummary.millions',
		{
			interpolate: {
				count: new Intl.NumberFormat(locale, {
					maximumFractionDigits: mantissa < 10 ? 1 : 0,
				}).format(mantissa),
			},
		},
	);
}

const text = computed(() => {
	if (maxExecutions === null) return null;

	return {
		short: i18n.baseText(SHORT_TEXT_KEYS[periodUnit], {
			interpolate: { count: formatCompactCount(maxExecutions, i18n.locale) },
		}),
		label: i18n.baseText(LABEL_KEYS[periodUnit], {
			adjustToNumber: maxExecutions,
			interpolate: { count: new Intl.NumberFormat(i18n.locale).format(maxExecutions) },
		}),
	};
});
</script>

<template>
	<span v-if="text" :class="$style.summary" data-test-id="limit-summary">
		<span :class="$style.label" data-test-id="limit-summary-label">{{ text.label }}</span>
		<span :class="$style.short" aria-hidden="true">
			<N8nIcon icon="play" size="small" color="text-light" data-test-id="limit-summary-icon" />
			<N8nText size="small" color="text-dark">{{ text.short }}</N8nText>
		</span>
	</span>
	<N8nText v-else size="small" color="text-light" data-test-id="limit-summary">
		{{ i18n.baseText('executionLimits.limitSummary.noLimit') }}
	</N8nText>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.summary {
	position: relative;
	display: inline-flex;
	white-space: nowrap;
	font-variant-numeric: tabular-nums;
}

.label {
	@include utils.utils-sr-only;
}

.short {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
