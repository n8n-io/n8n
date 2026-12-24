<script setup lang="ts">
import { DialogTitle } from 'reka-ui';

export interface DialogTitleProps {
	/**
	 * Merge props onto child element
	 */
	asChild?: boolean;
}

defineProps<DialogTitleProps>();
</script>

<template>
	<DialogTitle :as-child="asChild" :class="$style.title">
		<slot />
	</DialogTitle>
</template>

<style module>
.title {
	min-width: 0;
	margin: 0;
	overflow-wrap: anywhere;
	font-size: var(--font-size--lg);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xl);
	/* An editable title keeps the title line height, which the dialog header uses for its layout. */
	--n8n-inline-text-edit--line-height: var(--line-height--xl);
	color: light-dark(var(--color--neutral-900), var(--color--neutral-100));
}
</style>
