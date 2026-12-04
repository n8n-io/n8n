<script setup lang="ts">
import { N8nAvatar, N8nIcon } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.row">
		<button type="button" :class="$style.trigger">
			<N8nAvatar first-name="Alex" last-name="Morgan" size="xxsmall" />
			<span :class="$style.name">Alex Morgan</span>
			<N8nIcon icon="chevrons-up-down" size="large" :class="$style.chevron" />
		</button>
		<button type="button" :class="$style.trigger" aria-label="Alex Morgan">
			<N8nAvatar first-name="Alex" last-name="Morgan" size="small" />
		</button>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--lg);
}

.trigger {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--3xs) var(--spacing--2xs);
	border: none;
	border-radius: var(--radius);
	background: transparent;
	color: var(--color--text--shade-1);
	font-size: var(--font-size--sm);
	cursor: pointer;

	&:hover {
		background: var(--color--foreground--tint-1);
	}
}

.name {
	text-align: left;
}

.chevron {
	color: var(--color--text--tint-1);
}
</style>
