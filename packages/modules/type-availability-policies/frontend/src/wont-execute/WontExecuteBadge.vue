<script setup lang="ts">
import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import { N8nBadge, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { EXECUTION_BLOCK_CAUSE_COPY } from './wontExecute';

const { causes } = defineProps<{ causes: WorkflowExecutionBlockCause[] }>();

const i18n = useI18n();

const labels = computed(() =>
	causes.map((cause) => i18n.baseText(EXECUTION_BLOCK_CAUSE_COPY[cause].label)),
);

const accessibleName = computed(() =>
	i18n.baseText('typeAvailabilityPolicies.wontExecute.badge.ariaLabel', {
		interpolate: {
			causes: new Intl.ListFormat(i18n.locale, { style: 'long', type: 'conjunction' }).format(
				labels.value,
			),
		},
	}),
);
</script>

<template>
	<N8nTooltip placement="top" as-child>
		<template #content>
			<ul :class="$style.causes">
				<li v-for="label in labels" :key="label">{{ label }}</li>
			</ul>
		</template>
		<N8nBadge
			variant="warning"
			leading-icon="triangle-alert"
			tabindex="0"
			role="img"
			:aria-label="accessibleName"
			:class="$style.badge"
			data-test-id="wont-execute-badge"
		>
			{{ i18n.baseText('typeAvailabilityPolicies.wontExecute.filter') }}
		</N8nBadge>
	</N8nTooltip>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

.badge {
	flex-shrink: 0;
	@include focus.focus-visible-ring-offset;
}

.causes {
	margin: 0;
	padding: 0;
	list-style: none;
}
</style>
