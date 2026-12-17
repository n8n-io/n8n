<!-- An offer above the composer: an icon and a title, an optional body, and the actions. -->
<script setup lang="ts">
import { N8nCard, N8nIcon, N8nText, type IconName } from '@n8n/design-system';
import ConfirmationFooter from './ConfirmationFooter.vue';

withDefaults(
	defineProps<{
		icon: IconName;
		title: string;
		tone?: 'danger' | 'primary';
	}>(),
	{ tone: 'primary' },
);

defineSlots<{ default?: () => unknown; actions: () => unknown }>();
</script>

<template>
	<N8nCard :class="$style.root">
		<div :class="$style.header">
			<N8nIcon :icon="icon" size="medium" :class="[$style.headerIcon, $style[tone]]" />
			<N8nText bold tag="span" :class="$style.title">{{ title }}</N8nText>
		</div>
		<div v-if="$slots.default" :class="$style.body">
			<slot />
		</div>
		<ConfirmationFooter layout="row-end" bordered>
			<slot name="actions" />
		</ConfirmationFooter>
	</N8nCard>
</template>

<style module lang="scss">
.root {
	padding: 0;
	box-shadow: none;
	border: var(--border);
	border-radius: var(--radius--lg);
	margin: var(--spacing--2xs) 0;
	overflow: hidden;
	background-color: var(--color--background--light-3);
	max-width: 90%;
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	border-bottom: var(--border);
}

.headerIcon {
	flex-shrink: 0;
}

.danger {
	color: var(--color--danger);
}

.primary {
	color: var(--color--primary);
}

.title {
	flex: 1;
	min-width: 0;
}

.body {
	padding: var(--spacing--2xs) var(--spacing--sm);
}
</style>
