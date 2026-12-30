<script setup lang="ts">
import { N8nIcon, N8nSpinner, N8nText } from '@n8n/design-system';

// One file chip, with the look of McpServerToolChip.
withDefaults(defineProps<{ fileName: string; busy?: boolean }>(), { busy: false });

const emit = defineEmits<{ click: [] }>();
</script>

<template>
	<!-- Raw button: N8nButton does not support a pill chip with a truncating label. -->
	<button
		type="button"
		:class="$style.chip"
		data-test-id="mcp-server-file-chip"
		:data-file-name="fileName"
		@click="emit('click')"
	>
		<N8nSpinner v-if="busy" size="small" />
		<N8nIcon v-else icon="file-text" :size="16" :class="$style.icon" />
		<N8nText size="small" color="text-dark" :class="$style.text">{{ fileName }}</N8nText>
	</button>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.chip {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	max-width: min(var(--spacing--5xl), 100%);
	height: var(--height--md);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--full);
	background: light-dark(var(--background--surface), var(--background--subtle));
	box-shadow: var(--shadow--xs);
	font-family: inherit;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.icon {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.text {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	padding-inline-end: var(--spacing--4xs);
}
</style>
