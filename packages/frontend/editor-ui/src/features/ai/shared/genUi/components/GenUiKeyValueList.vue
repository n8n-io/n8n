<script setup lang="ts">
import { N8nMarkdown, N8nText } from '@n8n/design-system';

defineProps<{
	items: Array<{ label: string; value: string }>;
}>();
</script>

<template>
	<div :class="$style.list" data-test-id="gen-ui-kv-list">
		<div v-for="(item, idx) in items" :key="`${item.label}-${idx}`" :class="$style.row">
			<N8nText step="sm" color="text-light" :class="$style.label">{{ item.label }}</N8nText>
			<div :class="$style.value">
				<N8nMarkdown :content="item.value" class="n8n-markdown" :class="$style.markdown" />
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.list {
	display: grid;
	grid-template-columns: minmax(var(--height--5xl), auto) minmax(0, 1fr);
	gap: var(--spacing--3xs) var(--spacing--md);
	align-items: baseline;
}

.row {
	display: contents;
}

.label {
	white-space: nowrap;
}

.value {
	min-width: 0;
	color: var(--text-color);
}

.markdown {
	--n8n-markdown--font-size--base: var(--font-size--sm);
	--n8n-markdown--line-height: var(--line-height--lg);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--3xs);
}
</style>
