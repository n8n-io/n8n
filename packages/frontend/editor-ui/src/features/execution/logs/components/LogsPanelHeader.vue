<script setup lang="ts">
import { N8nText } from '@n8n/design-system';

const { title, isClickable } = defineProps<{ title?: string; isClickable: boolean }>();

defineSlots<{ actions: {}; title?: {} }>();

const emit = defineEmits<{ click: [] }>();

function handleClick() {
	if (isClickable) {
		emit('click');
	}
}
</script>

<template>
	<header :class="[$style.container, { [$style.clickable]: isClickable }]" @click="handleClick">
		<N8nText :class="$style.title" :bold="true" size="small">
			<slot name="title">{{ title }}</slot>
		</N8nText>
		<div :class="$style.actions">
			<slot name="actions" />
		</div>
	</header>
</template>

<style lang="scss" module>
.container {
	font-size: var(--font-size--2xs);
	text-align: left;
	height: var(--logs-panel--header-height);
	/* Keep the height fixed even when a sibling flex item overflows the panel */
	flex-shrink: 0;
	padding-inline: var(--spacing--2xs);
	background-color: light-dark(var(--color--neutral-white), var(--color--neutral-950));
	display: flex;
	justify-content: space-between;
	align-items: center;
	line-height: var(--line-height--sm);

	&.clickable {
		cursor: pointer;
	}

	&:not(:last-child) {
		/** Panel open */
		border-bottom: var(--border);
	}
}

.title {
	flex-grow: 1;
	flex-shrink: 1;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.actions {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	color: var(--text-color--subtle);
	max-width: 70%;
}
</style>
