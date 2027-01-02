<script setup lang="ts">
import { ref } from 'vue';
import { CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import { N8nAnimatedCollapsibleContent, N8nButton } from '@n8n/design-system';

defineProps<{
	/** The question that the hint answers. It is the label of the toggle. */
	title: string;
	/** The `data-attr` of the toggle. PostHog autocapture uses it to identify the click. */
	trackingId?: string;
}>();

const open = ref(false);
</script>

<template>
	<CollapsibleRoot v-model:open="open" :class="$style.hint">
		<CollapsibleTrigger as-child>
			<N8nButton
				variant="ghost"
				size="small"
				:icon="open ? 'chevron-down' : 'chevron-right'"
				:data-attr="trackingId"
				:class="$style.toggle"
				data-test-id="mcp-setup-hint-toggle"
			>
				{{ title }}
			</N8nButton>
		</CollapsibleTrigger>
		<N8nAnimatedCollapsibleContent blur>
			<div :class="$style.content" data-test-id="mcp-setup-hint-content">
				<slot />
			</div>
		</N8nAnimatedCollapsibleContent>
	</CollapsibleRoot>
</template>

<style lang="scss" module>
/* Moves the toggle left by its own padding, so that its chevron lines up with the text around it. */
.toggle {
	margin-inline-start: calc(-1 * var(--spacing--xs));
}

.hint {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	width: 100%;
}

/* The space above the answer is inside the animated region, so it opens and closes with the answer. */
.content {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	width: 100%;
	padding-block-start: var(--spacing--3xs);
}
</style>
