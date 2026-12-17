<script setup lang="ts">
import { N8nItemGroup, N8nText, N8nVisuallyHidden } from '@n8n/design-system';
import { useId } from 'vue';

// A surface panel of the server Build tab, matching AgentPanel in the agent builder.
const props = withDefaults(
	defineProps<{
		header: string;
		description?: string;
		headerVisibility?: 'visible' | 'visually-hidden';
		/** Adds inner padding for non-`N8nItem` content. Turn off when direct children are `N8nItem` rows. */
		padded?: boolean;
	}>(),
	{
		description: undefined,
		headerVisibility: 'visible',
		padded: true,
	},
);

defineSlots<{
	default?: () => unknown;
	'header-actions'?: () => unknown;
}>();

const headerId = useId();
</script>

<template>
	<section :class="$style.panel" :aria-labelledby="headerId">
		<N8nItemGroup :class="[$style.panelContainer, { [$style.padded]: props.padded }]">
			<N8nVisuallyHidden
				v-if="props.headerVisibility === 'visually-hidden' && !$slots['header-actions']"
				as-child
			>
				<h3 :id="headerId">{{ props.header }}</h3>
			</N8nVisuallyHidden>
			<div v-else :class="$style.headerRow">
				<N8nVisuallyHidden v-if="props.headerVisibility === 'visually-hidden'" as-child>
					<h3 :id="headerId">{{ props.header }}</h3>
				</N8nVisuallyHidden>
				<div v-else :class="$style.copy">
					<N8nText :id="headerId" tag="h3" step="sm" bold>{{ props.header }}</N8nText>
					<N8nText v-if="props.description" color="text-light">{{ props.description }}</N8nText>
				</div>
				<div v-if="$slots['header-actions']" :class="$style.actions">
					<slot name="header-actions" />
				</div>
			</div>
			<slot />
		</N8nItemGroup>
	</section>
</template>

<style lang="scss" module>
.panel {
	width: 100%;
}

.panelContainer {
	--n8n-item--spacing-block: var(--spacing--sm);

	&.padded {
		gap: var(--spacing--sm);
		padding-inline: var(--spacing--sm);
		padding-block: var(--spacing--md);
	}
}

.headerRow {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--xs);
}

.copy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	flex: 1;
	min-width: 0;
}

.actions {
	margin-inline-start: auto;
	display: flex;
	align-items: center;
	flex-shrink: 0;
}
</style>
