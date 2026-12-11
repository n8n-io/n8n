<script setup lang="ts">
import { N8nSelect2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { FilterTypeCombinator } from 'n8n-workflow';
import { computed } from 'vue';

interface Props {
	options: FilterTypeCombinator[];
	selected: FilterTypeCombinator;
	readOnly: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
	combinatorChange: [value: FilterTypeCombinator];
}>();

const i18n = useI18n();

const combinatorItems = computed(() =>
	props.options.map((option) => ({
		value: option,
		label: i18n.baseText(`filter.combinator.${option}`),
	})),
);

function isFilterCombinator(value: unknown): value is FilterTypeCombinator {
	return value === 'and' || value === 'or';
}

function onCombinatorChange(value: unknown): void {
	if (!isFilterCombinator(value)) return;
	emit('combinatorChange', value);
}
</script>

<template>
	<div data-test-id="filter-combinator-select" :class="$style.combinatorSelect">
		<div v-if="readOnly || options.length === 1">
			{{ i18n.baseText(`filter.combinator.${selected}`) }}
		</div>
		<N8nSelect2
			v-else
			size="small"
			:model-value="selected"
			:items="combinatorItems"
			content-class="ignore-key-press-canvas"
			@update:model-value="onCombinatorChange"
		/>
	</div>
</template>

<style lang="scss" module>
.combinatorSelect {
	max-width: 80px;
	line-height: var(--line-height--xl);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}
</style>
