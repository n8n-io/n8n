<script setup lang="ts">
import { N8nBadge, N8nText } from '@n8n/design-system';

import { toneToBadgeVariant } from '../badgeVariant';
import type { GenUiTone } from '../genUiCatalog';

defineProps<{
	label: string;
	value: string;
	detail?: string;
	tone?: GenUiTone;
}>();
</script>

<template>
	<div :class="$style.metric" data-test-id="gen-ui-metric">
		<N8nText step="xs" color="text-light" :class="$style.label">{{ label }}</N8nText>
		<div :class="$style.valueRow">
			<N8nText step="md" bold :class="$style.value">{{ value }}</N8nText>
			<N8nBadge v-if="detail && tone" :variant="toneToBadgeVariant(tone)" size="xsmall">
				{{ detail }}
			</N8nBadge>
		</div>
		<N8nText v-if="detail && !tone" step="xs" color="text-light">{{ detail }}</N8nText>
	</div>
</template>

<style lang="scss" module>
.metric {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	background-color: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius);
	min-width: 0;
}

.label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.valueRow {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.value {
	font-variant-numeric: tabular-nums;
}
</style>
