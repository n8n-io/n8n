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
	const divisor = isThousands ? 1_000 : 1_000_000;
	const decimals = value < divisor * 10 ? 1 : 0;
	const step = divisor / 10 ** decimals;
	const mantissa = Math.round(value / step) / 10 ** decimals;

	return i18n.baseText(
		isThousands
			? 'executionLimits.limitSummary.thousands'
			: 'executionLimits.limitSummary.millions',
		{
			interpolate: {
				count: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(mantissa),
			},
		},
	);
}

const shortText = computed(() =>
	maxExecutions === null
		? null
		: i18n.baseText(SHORT_TEXT_KEYS[periodUnit], {
				interpolate: { count: formatCompactCount(maxExecutions, i18n.locale) },
			}),
);

const label = computed(() =>
	maxExecutions === null
		? null
		: i18n.baseText(LABEL_KEYS[periodUnit], {
				adjustToNumber: maxExecutions,
				interpolate: { count: new Intl.NumberFormat(i18n.locale).format(maxExecutions) },
			}),
);
</script>

<template>
	<N8nText
		v-if="maxExecutions === null"
		size="small"
		color="text-dark"
		data-test-id="limit-summary"
	>
		{{ i18n.baseText('executionLimits.limitSummary.noLimit') }}
	</N8nText>
	<span v-else :class="$style.summary" role="img" :aria-label="label" data-test-id="limit-summary">
		<N8nIcon icon="play" size="small" data-test-id="limit-summary-icon" />
		<N8nText size="small" color="text-dark">{{ shortText }}</N8nText>
	</span>
</template>

<style module lang="scss">
.summary {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}
</style>
